/**
 * ============================================================================
 * Isolated HTTP Test Server & Deterministic Request Lifecycle Helper
 * File: backend/tests/helpers/httpTestServer.ts
 * ============================================================================
 * Prevents Windows/Node.js Keep-Alive stale-socket ECONNRESET races across
 * synchronous SQLite test blocks and cleanly drains active requests on close.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { configureHttpServerTimeouts } from '../../src/server.ts';

export interface HttpTestResponse {
  status: number;
  data: any;
  rawText: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface HttpCallOptions {
  method?: string;
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
  keepAliveAgent?: http.Agent;
}

export interface IsolatedHttpTestServer {
  server: http.Server;
  baseUrl: string;
  port: number;
  getInFlightCount: () => number;
  request: (endpoint: string, options?: HttpCallOptions) => Promise<HttpTestResponse>;
  close: (options?: { drainTimeoutMs?: number }) => Promise<void>;
}

function parseJsonSafe(rawText: string): any {
  if (!rawText) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return rawText;
  }
}

export function formatFetchTransportError(
  method: string,
  targetUrl: string,
  err: unknown
): Error {
  const baseMsg = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  const causeObj = cause && typeof cause === 'object' ? (cause as Record<string, unknown>) : undefined;
  const causeCode = causeObj && causeObj.code ? String(causeObj.code) : '';
  const causeErrno = causeObj && causeObj.errno !== undefined ? String(causeObj.errno) : '';
  const causeSyscall = causeObj && causeObj.syscall ? String(causeObj.syscall) : '';
  const causeMsg = cause instanceof Error ? cause.message : '';
  const details = [causeCode, causeErrno ? `errno=${causeErrno}` : '', causeSyscall, causeMsg]
    .filter(Boolean)
    .join(' ');
  return new Error(
    `[httpTestServer] ${method} ${targetUrl} transport failed: ${baseMsg}${details ? ` (${details})` : ''}`,
    { cause: err }
  );
}

export async function requestViaIsolatedHttpAgent(
  targetUrl: string,
  options: HttpCallOptions = {}
): Promise<HttpTestResponse> {
  const parsed = new URL(targetUrl);
  const method = (options.method || 'GET').toUpperCase();
  const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (payload !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf8'));
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  return await new Promise<HttpTestResponse>((resolve, reject) => {
    const req = http.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        agent: options.keepAliveAgent ?? false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('aborted', () => {
          reject(
            formatFetchTransportError(method, targetUrl, new Error('aborted response (ECONNRESET)'))
          );
        });
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode || 0,
            data: parseJsonSafe(rawText),
            rawText,
            headers: res.headers as Record<string, string | string[] | undefined>,
          });
        });
      }
    );

    req.on('error', (err) => {
      reject(formatFetchTransportError(method, targetUrl, err));
    });

    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

export async function startIsolatedTestServer(
  app: Express,
  options?: { keepAliveTimeoutMs?: number; headersTimeoutMs?: number; requestTimeoutMs?: number }
): Promise<IsolatedHttpTestServer> {
  const server = configureHttpServerTimeouts(http.createServer(app), options);
  let inFlightRequests = 0;

  server.on('request', (_req, res) => {
    inFlightRequests += 1;
    let decremented = false;
    const decrement = () => {
      if (decremented) return;
      decremented = true;
      inFlightRequests = Math.max(0, inFlightRequests - 1);
    };
    res.once('finish', decrement);
    res.once('close', decrement);
  });

  await new Promise<void>((resolve, reject) => {
    const onBootError = (err: Error) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onBootError);
      resolve();
    };
    server.once('error', onBootError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });

  const addr = server.address() as AddressInfo;
  const port = addr.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const request = async (
    endpoint: string,
    callOpts: HttpCallOptions = {}
  ): Promise<HttpTestResponse> => {
    const targetUrl = endpoint.startsWith('http://') || endpoint.startsWith('https://')
      ? endpoint
      : `${baseUrl}${endpoint}`;
    if (callOpts.keepAliveAgent) {
      return await requestViaIsolatedHttpAgent(targetUrl, callOpts);
    }
    const method = (callOpts.method || 'GET').toUpperCase();
    const headers: Record<string, string> = {
      Connection: 'close',
      ...(callOpts.headers || {}),
    };
    if (callOpts.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }
    if (callOpts.token) {
      headers.Authorization = `Bearer ${callOpts.token}`;
    }

    let res: globalThis.Response;
    let rawText = '';
    try {
      res = await fetch(targetUrl, {
        method,
        headers,
        body: callOpts.body !== undefined ? JSON.stringify(callOpts.body) : undefined,
      });
      rawText = await res.text();
    } catch (err) {
      throw formatFetchTransportError(method, targetUrl, err);
    }

    const headerObj: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headerObj[k] = v;
    });

    return {
      status: res.status,
      data: parseJsonSafe(rawText),
      rawText,
      headers: headerObj,
    };
  };

  const close = async (closeOpts?: { drainTimeoutMs?: number }): Promise<void> => {
    const drainTimeoutMs = Math.max(100, closeOpts?.drainTimeoutMs ?? 5_000);
    const deadline = Date.now() + drainTimeoutMs;
    while (inFlightRequests > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!server.listening) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        clearInterval(idleSweepTimer);
        resolve();
      };
      const forceTimer = setTimeout(() => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        finish();
      }, drainTimeoutMs);
      forceTimer.unref?.();

      const idleSweepTimer = setInterval(() => {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      }, 25);
      idleSweepTimer.unref?.();

      server.close(() => finish());
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    });
  };

  return {
    server,
    baseUrl,
    port,
    getInFlightCount: () => inFlightRequests,
    request,
    close,
  };
}
