/**
 * ============================================================================
 * HOTFIX #22.1 FINAL — SECURITY & DATA INTEGRITY HARDENING Regression Suite
 * Covers HF221-01 .. HF221-37 (HF22-R01 .. HF22-R07)
 * File: backend/tests/security-integrity-hf221.test.ts
 * ============================================================================
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_hf221_sec_${TEST_RUN_ID}.sqlite`);
const SCHEMA006_DB_PATH = path.join(os.tmpdir(), `sam_att_hf221_s006_${TEST_RUN_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hf221_security_integrity_jwt_secret_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf221_security_scanner_token_min_24_chars';

import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
  setSimulatedDatabaseDown,
  ImmutableTableViolationError,
  checkPendingMigrationsReadOnly,
  inspectMigrationsDetailedReadOnly,
  runProductionDatabasePreflightReadOnly,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import {
  configureHttpServerTimeouts,
  DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS,
  gracefulShutdownServers,
} from '../src/server.ts';
import { reprocessAttendanceRange } from '../src/modules/attendance/processor.ts';
import { evaluateCompletenessSnapshot } from '../src/modules/attendance/completeness.ts';
import {
  HolidayDataUnavailableError,
  loadHospitalHolidaysForRange,
} from '../src/modules/holidays/service.ts';
import {
  fetchOfficialHolidaySource,
  isBareOfficialHomepageUrl,
  isPrivateOrReservedIp,
  setHolidayDnsLookupForTests,
  setHolidayHttpFetcherForTests,
  setHolidayHttpsRequesterForTests,
  setHolidaySyncTimeoutMsForTests,
  validateOfficialHolidayUrl,
} from '../src/modules/holidays/syncService.ts';
import {
  PeriodLockUnavailableError,
  findClosedPeriodsInRange,
  isPeriodClosed,
  listAllClosedPeriods,
} from '../src/modules/periods/lock.ts';
import {
  startIsolatedTestServer,
  type HttpCallOptions,
  type HttpTestResponse,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';

let activeTestServer: IsolatedHttpTestServer | null = null;

function cleanupTempSqliteFiles(basePath: string): void {
  for (const candidate of [basePath, `${basePath}-wal`, `${basePath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // ignore transient cleanup failure
    }
  }
}

async function apiCall(
  endpoint: string,
  options: HttpCallOptions = {}
): Promise<HttpTestResponse> {
  if (!activeTestServer) {
    throw new Error('Test HTTP server is not initialized');
  }
  return await activeTestServer.request(endpoint, options);
}

interface MockHttpsPlan {
  statusCode: number;
  headers: Record<string, string>;
  chunks?: Array<Buffer | string>;
  remoteAddress?: string;
  hang?: boolean;
  onCreate?: (
    url: URL,
    opts: https.RequestOptions,
    req: EventEmitter & { destroy: (err?: Error) => unknown }
  ) => void;
}

function createMockHttpsRequester(handler: (url: URL, opts: https.RequestOptions) => MockHttpsPlan) {
  return (url: URL, opts: https.RequestOptions, cb: (res: http.IncomingMessage) => void) => {
    const plan = handler(url, opts);
    const req = new EventEmitter() as http.ClientRequest & {
      destroyed: boolean;
      end: () => void;
      destroy: (err?: Error) => void;
    };
    req.destroyed = false;
    req.destroy = ((err?: Error) => {
      req.destroyed = true;
      if (err) {
        queueMicrotask(() => req.emit('error', err));
      }
      return req;
    }) as any;

    const fakeSocket = new EventEmitter() as any;
    fakeSocket.remoteAddress = plan.remoteAddress ?? '203.151.10.20';

    req.end = (() => {
      plan.onCreate?.(url, opts, req);
      // Invoke lookup to validate pinning callback inside syncService
      const lookupFn = opts.lookup as any;
      if (typeof lookupFn === 'function') {
        lookupFn(url.hostname, { all: false }, (lookupErr: Error | null) => {
          if (lookupErr) {
            queueMicrotask(() => req.emit('error', lookupErr));
            return;
          }
          queueMicrotask(() => {
            if (req.destroyed) return;
            req.emit('socket', fakeSocket);
            fakeSocket.emit('connect');
            if (req.destroyed || plan.hang) return;

            const res = new EventEmitter() as http.IncomingMessage & {
              destroyed: boolean;
              destroy: () => void;
              pipe: (dest: NodeJS.WritableStream) => any;
            };
            res.statusCode = plan.statusCode;
            res.headers = plan.headers;
            res.socket = fakeSocket;
            res.destroyed = false;
            res.destroy = (() => {
              res.destroyed = true;
              return res;
            }) as any;
            res.pipe = ((dest: NodeJS.WritableStream) => {
              res.on('data', (chunk) => {
                if (!res.destroyed) dest.write(chunk);
              });
              res.on('end', () => {
                if (!res.destroyed) dest.end();
              });
              return dest;
            }) as any;

            cb(res);

            queueMicrotask(async () => {
              const chunks = plan.chunks || [];
              for (const ch of chunks) {
                if (req.destroyed || res.destroyed) return;
                res.emit('data', Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
                await new Promise((r) => setImmediate(r));
              }
              if (!req.destroyed && !res.destroyed) {
                res.emit('end');
              }
            });
          });
        });
      }
      return req;
    }) as any;

    return req;
  };
}

test('HOTFIX #22.1 FINAL — Security & Data Integrity Hardening (HF221-01..HF221-37)', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  const testServer = await startIsolatedTestServer(app);
  activeTestServer = testServer;

  try {
    const adminLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    // Seed isolated personnel, shifts, closed period 2098-03, open period 2098-04
    await dbExecute(
      `INSERT OR IGNORE INTO shifts (shift_code, shift_name, shift_category, start_time, end_time, grace_minutes, cutoff_time, is_cross_midnight, is_active)
       VALUES
         ('HF221_MOR', 'เวรเช้า HF221', 'MORNING', '08:00', '16:00', 15, '11:00', 0, 1),
         ('HF221_AFT', 'เวรบ่าย HF221', 'AFTERNOON', '16:00', '00:00', 15, '19:00', 1, 1)`
    );
    const shiftRows = await dbQuery<{ id: number; shift_code: string }>(
      `SELECT id, shift_code FROM shifts WHERE shift_code LIKE 'HF221_%'`
    );
    const morShiftId = Number(shiftRows.find((r) => r.shift_code === 'HF221_MOR')!.id);
    const aftShiftId = Number(shiftRows.find((r) => r.shift_code === 'HF221_AFT')!.id);

    await dbExecute(
      `INSERT OR IGNORE INTO personnel (
        person_id, fingle_id, first_name, last_name, full_name, department_name, work_group_name,
        personnel_type_code, personnel_type_name, mapping_status, is_active
      ) VALUES
        ('HF221_STAFF_1', '99221', 'ทดสอบหนึ่ง', 'ปลอดภัย', 'นายทดสอบหนึ่ง ปลอดภัย', 'กลุ่มงานทดสอบHF221', 'กลุ่มสนับสนุน', 'CIVIL_SERVANT', 'ข้าราชการ', 'VALID', 1),
        ('HF221_STAFF_2', '99222', 'ทดสอบสอง', 'ปลอดภัย', 'นายทดสอบสอง ปลอดภัย', 'กลุ่มงานทดสอบHF221', 'กลุ่มสนับสนุน', 'CIVIL_SERVANT', 'ข้าราชการ', 'VALID', 1)`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (person_id, fingle_id, effective_from, source, created_by)
       VALUES
         ('HF221_STAFF_1', '99221', '2098-01-01', 'TEST', 'admin'),
         ('HF221_STAFF_2', '99222', '2098-01-01', 'TEST', 'admin')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by, closed_at)
       VALUES ('2098-03', 'CLOSED', 'admin', CURRENT_TIMESTAMP)`
    );

    // =========================================================================
    // GROUP A: SSRF & DNS Rebinding Protection (HF221-01 .. HF221-09)
    // =========================================================================
    await t.test('HF221-01..05: Scheme, IP literal, credentials, port, IDN allowlist, private IPv4/IPv6 checks', async () => {
      setHolidayDnsLookupForTests(async () => [{ address: '203.151.10.20', family: 4 }]);

      // HF221-01: Non-HTTPS blocked
      const rHttp = await validateOfficialHolidayUrl('http://data.go.th/api/holidays.json');
      assert.equal(rHttp.ok, false);
      assert.equal(rHttp.errorCode, 'SSRF_HTTPS_REQUIRED');

      // HF221-02: IPv4/IPv6 literals blocked
      const rIpv4 = await validateOfficialHolidayUrl('https://203.151.10.20/api/holidays.json');
      assert.equal(rIpv4.ok, false);
      assert.equal(rIpv4.errorCode, 'SSRF_IP_FORBIDDEN');
      const rIpv6 = await validateOfficialHolidayUrl('https://[::1]/api/holidays.json');
      assert.equal(rIpv6.ok, false);
      assert.equal(rIpv6.errorCode, 'SSRF_IP_FORBIDDEN');

      // HF221-03: Embedded credentials & non-443 ports blocked
      const rCred = await validateOfficialHolidayUrl('https://user:pass@data.go.th/api/holidays.json');
      assert.equal(rCred.ok, false);
      assert.equal(rCred.errorCode, 'SSRF_CREDENTIALS_FORBIDDEN');
      const rPort = await validateOfficialHolidayUrl('https://data.go.th:8443/api/holidays.json');
      assert.equal(rPort.ok, false);
      assert.equal(rPort.errorCode, 'SSRF_PORT_FORBIDDEN');

      // HF221-04: Domain allowlist boundary & IDN homograph checks
      for (const badHost of [
        'https://evil-data.go.th/holidays.json',
        'https://data.go.th.evil.com/holidays.json',
        'https://dаta.go.th/holidays.json', // Cyrillic 'а'
      ]) {
        const res = await validateOfficialHolidayUrl(badHost);
        assert.equal(res.ok, false, `Must reject ${badHost}`);
        assert.equal(res.errorCode, 'SSRF_DOMAIN_NOT_ALLOWED');
      }
      const okSubdomain = await validateOfficialHolidayUrl('https://opendata.data.go.th/api/holidays.json');
      assert.equal(okSubdomain.ok, true);

      // HF221-05: Comprehensive private/reserved IPv4 & IPv6 blocking
      const blockedIps = [
        '127.0.0.1',
        '10.0.0.5',
        '172.16.0.1',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '198.18.0.1',
        '192.0.2.1',
        '0.0.0.0',
        '::1',
        '::',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%eth0',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '64:ff9b::10.0.0.1',
      ];
      for (const ip of blockedIps) {
        assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
      }
      assert.equal(isPrivateOrReservedIp('203.151.10.20'), false);
    });

    await t.test('HF221-06..09: Socket IP pinning, rebinding detection, redirect revalidation & max 3 hops', async () => {
      setHolidayDnsLookupForTests(async (hostname) => {
        if (hostname === 'rebind.data.go.th') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '203.151.10.20', family: 4 }];
      });

      // HF221-06: Verify pinned lookup, SNI servername, rejectUnauthorized, keepAlive:false
      let capturedOpts: https.RequestOptions | undefined;
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester((_url, opts) => {
          capturedOpts = opts;
          return {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            remoteAddress: '203.151.10.20',
            chunks: [
              JSON.stringify({
                holidays: [
                  {
                    holiday_date: '2098-05-05',
                    holiday_name: 'วันฉัตรมงคล HF221',
                    category: 'NATIONAL',
                  },
                ],
              }),
            ],
          };
        })
      );
      const pinnedOk = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/holidays-2098.json',
        targetYearCe: 2098,
      });
      assert.equal(pinnedOk.ok, true);
      assert.equal(capturedOpts?.servername, 'opendata.data.go.th');
      assert.equal(capturedOpts?.rejectUnauthorized, true);
      assert.equal((capturedOpts?.agent as https.Agent & { keepAlive?: boolean })?.keepAlive, false);

      // HF221-07: Socket remoteAddress mismatch (DNS rebinding / TOCTOU) aborts immediately
      let destroyedOnRebind = false;
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          remoteAddress: '169.254.169.254',
          chunks: ['{"holidays":[]}'],
          onCreate: (_u, _o, req) => {
            const origDestroy = req.destroy;
            req.destroy = ((...args: any[]) => {
              destroyedOnRebind = true;
              return origDestroy.apply(req, args as any);
            }) as any;
          },
        }))
      );
      const socketRebind = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/holidays-2098.json',
        targetYearCe: 2098,
      });
      assert.equal(socketRebind.ok, false);
      assert.equal(socketRebind.reasonCode, 'SSRF_DNS_REBINDING_BLOCKED');
      assert.equal(destroyedOnRebind, true);

      // HF221-08: Redirect to private/rebound host blocked at hop revalidation
      let redirectHits = 0;
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => {
          redirectHits += 1;
          return {
            statusCode: 302,
            headers: { location: 'https://rebind.data.go.th/secret' },
            remoteAddress: '203.151.10.20',
          };
        })
      );
      const redirBlock = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/start.json',
        targetYearCe: 2098,
      });
      assert.equal(redirBlock.ok, false);
      assert.equal(redirBlock.reasonCode, 'SSRF_PRIVATE_IP_BLOCKED');
      assert.equal(redirectHits, 1);

      // HF221-09: > 3 redirect hops blocked with TOO_MANY_REDIRECTS
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester((u) => ({
          statusCode: 302,
          headers: { location: `https://opendata.data.go.th/api/hop?n=${u.searchParams.get('n') || '0'}1` },
          remoteAddress: '203.151.10.20',
        }))
      );
      const tooMany = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/hop?n=0',
        targetYearCe: 2098,
      });
      assert.equal(tooMany.ok, false);
      assert.equal(tooMany.reasonCode, 'TOO_MANY_REDIRECTS');
    });

    // =========================================================================
    // GROUP B: Streaming Size Limit, Timeout & Strict MIME (HF221-10 .. HF221-16)
    // =========================================================================
    await t.test('HF221-10..16: 2MB Content-Length & streaming/zlib abort, timeout, MIME rules & staging', async () => {
      setHolidayDnsLookupForTests(async () => [{ address: '203.151.10.20', family: 4 }]);

      // HF221-10: Content-Length > 2 MB pre-check
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(2 * 1024 * 1024 + 10),
          },
          remoteAddress: '203.151.10.20',
          chunks: ['{}'],
        }))
      );
      const clOver = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/big.json',
        targetYearCe: 2098,
      });
      assert.equal(clOver.ok, false);
      assert.equal(clOver.reasonCode, 'RESPONSE_TOO_LARGE');

      // HF221-11: Streaming wire chunks > 2 MB without Content-Length aborts mid-stream
      const bigChunk = Buffer.alloc(600 * 1024, 'a');
      let streamDestroyed = false;
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'text/plain' },
          remoteAddress: '203.151.10.20',
          chunks: [bigChunk, bigChunk, bigChunk, bigChunk, bigChunk],
          onCreate: (_u, _o, req) => {
            const origDestroy = req.destroy;
            req.destroy = ((...args: any[]) => {
              streamDestroyed = true;
              return origDestroy.apply(req, args as any);
            }) as any;
          },
        }))
      );
      const streamOver = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/stream.csv',
        targetYearCe: 2098,
      });
      assert.equal(streamOver.ok, false);
      assert.equal(streamOver.reasonCode, 'RESPONSE_TOO_LARGE');
      assert.equal(streamDestroyed, true);

      // HF221-12: Gzip bomb (tiny compressed payload -> > 2 MB decompressed) aborts
      const bombPayload = Buffer.alloc(2 * 1024 * 1024 + 65536, 'A');
      const gzBomb = zlib.gzipSync(bombPayload);
      assert.ok(gzBomb.byteLength < 100_000, 'Compressed bomb payload must be compact');
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'text/csv', 'content-encoding': 'gzip' },
          remoteAddress: '203.151.10.20',
          chunks: [gzBomb],
        }))
      );
      const gzRes = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/bomb.csv.gz',
        targetYearCe: 2098,
      });
      assert.equal(gzRes.ok, false);
      assert.equal(gzRes.reasonCode, 'RESPONSE_TOO_LARGE');

      // HF221-13: Timeout aborts cleanly and destroys request
      setHolidaySyncTimeoutMsForTests(60);
      let destroyedOnTimeout = false;
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          remoteAddress: '203.151.10.20',
          hang: true,
          onCreate: (_u, _o, req) => {
            const origDestroy = req.destroy;
            req.destroy = ((...args: any[]) => {
              destroyedOnTimeout = true;
              return origDestroy.apply(req, args as any);
            }) as any;
          },
        }))
      );
      const timeoutRes = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/slow.json',
        targetYearCe: 2098,
      });
      setHolidaySyncTimeoutMsForTests(null);
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.reasonCode, 'HONEST_UPSTREAM_LIMITATION');
      assert.equal(destroyedOnTimeout, true);

      // HF221-14: HTML returns HONEST_UPSTREAM_LIMITATION (HTTP 422 on sync-now)
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          remoteAddress: '203.151.10.20',
          chunks: ['<html><body>HTML Webpage</body></html>'],
        }))
      );
      const htmlRes = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: { sourceUrl: 'https://www.thaigov.go.th/holidays', targetYearCe: 2098 },
      });
      assert.equal(htmlRes.status, 422);
      assert.equal(htmlRes.data.error, 'HONEST_UPSTREAM_LIMITATION');

      // HF221-15: XML rejected with UNSUPPORTED_CONTENT_TYPE
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'application/xml' },
          remoteAddress: '203.151.10.20',
          chunks: ['<holidays/>'],
        }))
      );
      const xmlRes = await fetchOfficialHolidaySource({
        sourceUrl: 'https://opendata.data.go.th/api/holidays.xml',
        targetYearCe: 2098,
      });
      assert.equal(xmlRes.ok, false);
      assert.equal(xmlRes.reasonCode, 'UNSUPPORTED_CONTENT_TYPE');

      // HF221-16: Valid CSV <= 2 MB stages ONLY as PENDING_APPROVAL (not live)
      setHolidayHttpsRequesterForTests(
        createMockHttpsRequester(() => ({
          statusCode: 200,
          headers: { 'content-type': 'text/csv; charset=utf-8' },
          remoteAddress: '203.151.10.20',
          chunks: [
            'holiday_date,holiday_name,category,scope_type,override_policy\n2098-10-23,วันปิยมหาราช HF221,NATIONAL,ALL,EXEMPT\n',
          ],
        }))
      );
      const csvSync = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: { sourceUrl: 'https://opendata.data.go.th/api/holidays-2098.csv', targetYearCe: 2098 },
      });
      assert.equal(csvSync.status, 200);
      assert.equal(csvSync.data.status, 'STAGED_PENDING_APPROVAL');
      const liveOct = await loadHospitalHolidaysForRange('2098-10-01', '2098-10-31');
      assert.equal(liveOct.some((h) => h.holiday_date === '2098-10-23'), false);

      setHolidayHttpsRequesterForTests(null);
    });

    // =========================================================================
    // GROUP C: Holiday Approval & Period Lock Fail-Closed (HF221-17 .. HF221-21)
    // =========================================================================
    await t.test('HF221-17..18: NULL, PENDING, and REJECTED hospital_holidays are strictly excluded fail-closed', async () => {
      await dbExecute(
        `INSERT INTO hospital_holidays (
          holiday_date, holiday_name, category, scope_type, override_policy, is_active, approval_status, created_by
        ) VALUES
          ('2098-06-02', 'วันหยุด PENDING', 'SPECIAL', 'ALL', 'EXEMPT', 1, 'PENDING', 'admin'),
          ('2098-06-03', 'วันหยุด REJECTED', 'SPECIAL', 'ALL', 'EXEMPT', 1, 'REJECTED', 'admin'),
          ('2098-06-04', 'วันหยุด APPROVED', 'SPECIAL', 'ALL', 'EXEMPT', 1, 'APPROVED', 'admin')`
      );

      const loaded = await loadHospitalHolidaysForRange('2098-06-01', '2098-06-10');
      assert.equal(loaded.some((h) => h.holiday_date === '2098-06-02'), false);
      assert.equal(loaded.some((h) => h.holiday_date === '2098-06-03'), false);
      assert.equal(loaded.some((h) => h.holiday_date === '2098-06-04'), true);

      const apiList = await apiCall('/api/Sam_Att/holidays?year=2098', { token: staffToken });
      assert.equal(apiList.status, 200);
      assert.equal(apiList.data.items.some((h: any) => h.holiday_date === '2098-06-02'), false);
      assert.equal(apiList.data.items.some((h: any) => h.holiday_date === '2098-06-04'), true);

      // Verify NULL approval_status in a nullable schema is also excluded fail-closed (HF221-17)
      const nullDbPath = path.join(os.tmpdir(), `sam_att_hf221_null_${TEST_RUN_ID}.sqlite`);
      resetSqliteInstanceForTests(nullDbPath);
      try {
        await dbExecute(
          `CREATE TABLE hospital_holidays (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             holiday_date TEXT NOT NULL,
             holiday_name TEXT NOT NULL,
             category TEXT NOT NULL DEFAULT 'NATIONAL',
             scope_type TEXT NOT NULL DEFAULT 'ALL',
             department_name TEXT NULL,
             person_id TEXT NULL,
             override_policy TEXT NOT NULL DEFAULT 'EXEMPT',
             is_active INTEGER NOT NULL DEFAULT 1,
             notes TEXT NULL,
             source_name TEXT NULL,
             source_url TEXT NULL,
             announcement_ref TEXT NULL,
             published_date TEXT NULL,
             retrieved_date TEXT NULL,
             import_batch_id INTEGER NULL,
             approval_status TEXT NULL,
             approved_by TEXT NULL,
             approved_at TEXT NULL,
             source_hash TEXT NULL,
             created_by TEXT NOT NULL,
             updated_by TEXT NULL,
             created_at TEXT DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT DEFAULT CURRENT_TIMESTAMP
           )`
        );
        await dbExecute(
          `INSERT INTO hospital_holidays (holiday_date, holiday_name, category, scope_type, override_policy, is_active, approval_status, created_by)
           VALUES
             ('2098-06-01', 'วันหยุด NULL', 'SPECIAL', 'ALL', 'EXEMPT', 1, NULL, 'admin'),
             ('2098-06-04', 'วันหยุด APPROVED', 'SPECIAL', 'ALL', 'EXEMPT', 1, 'APPROVED', 'admin')`
        );
        const nullCheckRows = await loadHospitalHolidaysForRange('2098-06-01', '2098-06-10');
        assert.equal(nullCheckRows.some((h) => h.holiday_date === '2098-06-01'), false);
        assert.equal(nullCheckRows.some((h) => h.holiday_date === '2098-06-04'), true);
      } finally {
        resetSqliteInstanceForTests(TEST_DB_PATH);
        cleanupTempSqliteFiles(nullDbPath);
      }
    });

    await t.test('HF221-19..21: Missing holiday/period tables & simulated DB down fail closed (HTTP 503)', async () => {
      // HF221-20: Simulated DB down propagates DatabaseUnavailableError -> HTTP 503 DB_UNAVAILABLE
      setSimulatedDatabaseDown(true);
      try {
        const downHol = await apiCall('/api/Sam_Att/holidays?year=2098', { token: staffToken });
        assert.equal(downHol.status, 503);
        assert.equal(downHol.data.error, 'DB_UNAVAILABLE');
        await assert.rejects(() => isPeriodClosed('2098-04-01'));
      } finally {
        setSimulatedDatabaseDown(false);
      }

      // Create an isolated migrated DB to corrupt hospital_holidays & attendance_periods without breaking main DB
      const brokenDbPath = path.join(os.tmpdir(), `sam_att_hf221_broken_${TEST_RUN_ID}.sqlite`);
      resetSqliteInstanceForTests(brokenDbPath);
      try {
        await runMigrations();
        await ensureBaselineSystemCatalog();
        await seedDemoSyntheticData();
        // Drop hospital_holidays while schema_migrations retains '007' -> HF221-19 fail-closed 503
        await dbExecute('DROP TABLE hospital_holidays');

        await assert.rejects(
          () => loadHospitalHolidaysForRange('2098-04-01', '2098-04-30'),
          HolidayDataUnavailableError
        );
        const hol503 = await apiCall('/api/Sam_Att/holidays?year=2098', { token: staffToken });
        assert.equal(hol503.status, 503);
        assert.equal(hol503.data.error, 'HOLIDAY_DATA_UNAVAILABLE');

        const meAtt503 = await apiCall('/api/Sam_Att/me/attendance?dateFrom=2098-04-01&dateTo=2098-04-05', {
          token: staffToken,
        });
        assert.equal(meAtt503.status, 503);
        assert.equal(meAtt503.data.error, 'HOLIDAY_DATA_UNAVAILABLE');

        const close503 = await apiCall('/api/Sam_Att/attendance-periods/2098-04/close', {
          method: 'POST',
          token: adminToken,
        });
        assert.equal(close503.status, 503);
        assert.equal(close503.data.error, 'HOLIDAY_DATA_UNAVAILABLE');

        await assert.rejects(
          () => evaluateCompletenessSnapshot({ dateFrom: '2098-04-01', dateTo: '2098-04-05' }),
          HolidayDataUnavailableError
        );
        await assert.rejects(
          () =>
            reprocessAttendanceRange({
              dateFrom: '2098-04-01',
              dateTo: '2098-04-05',
              actorUsername: 'admin',
            }),
          HolidayDataUnavailableError
        );

        // HF221-21: Drop attendance_periods while schema_migrations retains '002' -> PeriodLockUnavailableError
        await dbExecute('DROP TABLE attendance_periods');
        await assert.rejects(() => isPeriodClosed('2098-04-01'), PeriodLockUnavailableError);
        await assert.rejects(
          () => findClosedPeriodsInRange('2098-04-01', '2098-04-30'),
          PeriodLockUnavailableError
        );
        await assert.rejects(() => listAllClosedPeriods(), PeriodLockUnavailableError);
      } finally {
        resetSqliteInstanceForTests(TEST_DB_PATH);
        cleanupTempSqliteFiles(brokenDbPath);
      }
    });

    // =========================================================================
    // GROUP D: Migration 007 & Production Startup Safety (HF221-22 .. HF221-26)
    // =========================================================================
    await t.test('HF221-22..26: Migration 007 immutability, read-only preflight, Schema 006 fallback & NULL default sync URL', async () => {
      // HF221-22: Migration 007 checksum matches schema_migrations & disk file
      const m007Path = path.resolve(process.cwd(), 'database/migrations/007_smart_shift_and_holiday_management.sql');
      assert.equal(fs.existsSync(m007Path), true, 'Migration 007 file must exist');
      const m007Sql = fs.readFileSync(m007Path, 'utf8');
      const diskSha = crypto.createHash('sha256').update(m007Sql).digest('hex');
      const dbMigRows = await dbQuery<{ version: string; checksum: string }>(
        "SELECT version, checksum FROM schema_migrations WHERE version = '007' LIMIT 1"
      );
      assert.equal(dbMigRows.length, 1);
      assert.equal(dbMigRows[0].checksum, diskSha);

      // HF221-23: Read-only preflight & checkPendingMigrationsReadOnly succeed without mutating schema
      const pending = await checkPendingMigrationsReadOnly();
      assert.equal(pending.pendingFiles.length, 0);
      const preflight = await runProductionDatabasePreflightReadOnly();
      assert.equal(preflight.ok, true);

      // HF221-25: Extra migration version '007' row tolerated during inspection (rollback #20/#21 compatibility)
      const inspect = await inspectMigrationsDetailedReadOnly();
      assert.equal(inspect.checksumMismatches.length, 0);
      assert.equal(inspect.pendingFiles.length, 0);

      // HF221-26: Runtime ensureBaselineSystemCatalog seeds holiday_sync_settings with official_source_url = NULL
      const baselineDbPath = path.join(os.tmpdir(), `sam_att_hf221_base_${TEST_RUN_ID}.sqlite`);
      resetSqliteInstanceForTests(baselineDbPath);
      try {
        await runMigrations();
        await dbExecute('DELETE FROM holiday_sync_settings');
        await ensureBaselineSystemCatalog();
        const syncRows = await dbQuery<{ official_source_url: string | null }>(
          'SELECT official_source_url FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
        );
        assert.equal(syncRows.length, 1);
        assert.equal(syncRows[0].official_source_url, null);
      } finally {
        resetSqliteInstanceForTests(TEST_DB_PATH);
        cleanupTempSqliteFiles(baselineDbPath);
      }

      // HF221-24: Schema 006 compatibility (hospital_holidays without approval_status column)
      resetSqliteInstanceForTests(SCHEMA006_DB_PATH);
      try {
        await dbExecute(
          `CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, filename TEXT NOT NULL, checksum TEXT NOT NULL)`
        );
        await dbExecute(
          `INSERT INTO schema_migrations (version, filename, checksum) VALUES ('006', '006_hospital_holidays.sql', 'abc')`
        );
        await dbExecute(
          `CREATE TABLE hospital_holidays (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             holiday_date TEXT NOT NULL,
             holiday_name TEXT NOT NULL,
             category TEXT NOT NULL DEFAULT 'NATIONAL',
             scope_type TEXT NOT NULL DEFAULT 'ALL',
             department_name TEXT NULL,
             person_id TEXT NULL,
             override_policy TEXT NOT NULL DEFAULT 'EXEMPT',
             is_active INTEGER NOT NULL DEFAULT 1,
             notes TEXT NULL,
             created_by TEXT NOT NULL,
             updated_by TEXT NULL,
             created_at TEXT DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT DEFAULT CURRENT_TIMESTAMP
           )`
        );
        await dbExecute(
          `INSERT INTO hospital_holidays (holiday_date, holiday_name, category, scope_type, override_policy, is_active, created_by)
           VALUES ('2098-04-13', 'วันสงกรานต์ S006', 'NATIONAL', 'ALL', 'EXEMPT', 1, 'admin')`
        );
        const s006Rows = await loadHospitalHolidaysForRange('2098-04-01', '2098-04-30');
        assert.equal(s006Rows.length, 1);
        assert.equal(s006Rows[0].holiday_name, 'วันสงกรานต์ S006');
      } finally {
        resetSqliteInstanceForTests(TEST_DB_PATH);
        cleanupTempSqliteFiles(SCHEMA006_DB_PATH);
      }
    });

    // =========================================================================
    // GROUP E: Government Holiday Source Verification (HF221-27 .. HF221-29)
    // =========================================================================
    await t.test('HF221-27..29: Reject bare gov homepages & unconfigured sync-now; honest sourceStatus', async () => {
      assert.equal(isBareOfficialHomepageUrl('https://data.go.th'), true);
      assert.equal(isBareOfficialHomepageUrl('https://data.go.th/'), true);
      assert.equal(isBareOfficialHomepageUrl('https://soc.go.th'), true);
      assert.equal(isBareOfficialHomepageUrl('https://www.thaigov.go.th/'), true);
      assert.equal(isBareOfficialHomepageUrl('https://data.go.th/api/holidays.json'), false);

      // HF221-27: PUT /holidays/sync-settings rejects bare homepage
      for (const bareUrl of [
        'https://data.go.th',
        'https://soc.go.th/',
        'https://www.thaigov.go.th',
        'https://ratchakitcha.soc.go.th/',
      ]) {
        const putBare = await apiCall('/api/Sam_Att/holidays/sync-settings', {
          method: 'PUT',
          token: adminToken,
          body: { isEnabled: false, frequency: 'MANUAL', officialSourceUrl: bareUrl },
        });
        assert.equal(putBare.status, 400);
        assert.equal(putBare.data.error, 'INVALID_HOMEPAGE_ENDPOINT');

        const syncBare = await apiCall('/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: { sourceUrl: bareUrl, targetYearCe: 2098 },
        });
        assert.equal(syncBare.status, 400);
        assert.equal(syncBare.data.error, 'INVALID_HOMEPAGE_ENDPOINT');
      }

      // HF221-28: sync-now without configured URL -> 400 SOURCE_NOT_CONFIGURED
      const unconfRes = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: { targetYearCe: 2098 },
      });
      assert.equal(unconfRes.status, 400);
      assert.equal(unconfRes.data.error, 'SOURCE_NOT_CONFIGURED');

      // HF221-29: GET /holidays/sync-settings returns sourceStatus = 'SOURCE_NOT_CONFIGURED' & autoSyncSupported = false
      const getSyncDefault = await apiCall('/api/Sam_Att/holidays/sync-settings', { token: staffToken });
      assert.equal(getSyncDefault.status, 200);
      assert.equal(getSyncDefault.data.sourceStatus, 'SOURCE_NOT_CONFIGURED');
      assert.equal(getSyncDefault.data.autoSyncSupported, false);
      assert.equal(getSyncDefault.data.settings.official_source_url, null);

      // Even if legacy DB row contains bare 'https://data.go.th', runtime reports SOURCE_NOT_CONFIGURED
      await dbExecute(
        "UPDATE holiday_sync_settings SET official_source_url = 'https://data.go.th' WHERE id = 1"
      );
      const getLegacyRow = await apiCall('/api/Sam_Att/holidays/sync-settings', { token: staffToken });
      assert.equal(getLegacyRow.status, 200);
      assert.equal(getLegacyRow.data.sourceStatus, 'SOURCE_NOT_CONFIGURED');
      assert.equal(getLegacyRow.data.settings.official_source_url, null);
      await dbExecute('UPDATE holiday_sync_settings SET official_source_url = NULL WHERE id = 1');
    });

    // =========================================================================
    // GROUP F: Historical Shift, Policy & Attendance Integrity (HF221-30 .. HF221-37)
    // =========================================================================
    await t.test('HF221-30..31: Work policy closed-period locks, future effectiveTo exception & stale previewDigest', async () => {
      // Closed period is 2098-03. Creating policy starting 2098-03-15 -> 409 PERIOD_CLOSED
      const closedCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'DEPARTMENT',
          departmentName: 'กลุ่มงานทดสอบHF221',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2098-03-15',
          confirmPolicyChange: true,
        },
      });
      assert.equal(closedCreate.status, 409);
      assert.equal(closedCreate.data.error, 'PERIOD_CLOSED');

      // Preview & create open-period policy starting 2098-04-01 with previewDigest
      const prevRes = await apiCall('/api/Sam_Att/shifts/work-policies/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'DEPARTMENT',
          departmentName: 'กลุ่มงานทดสอบHF221',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2098-04-01',
        },
      });
      assert.equal(prevRes.status, 200);
      assert.ok(typeof prevRes.data.previewDigest === 'string' && prevRes.data.previewDigest.length === 64);

      // Stale previewDigest rejected (409 STALE_PREVIEW)
      const staleCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'DEPARTMENT',
          departmentName: 'กลุ่มงานทดสอบHF221',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2098-04-01',
          confirmPolicyChange: true,
          previewDigest: '0000000000000000000000000000000000000000000000000000000000000000',
        },
      });
      assert.equal(staleCreate.status, 409);
      assert.equal(staleCreate.data.error, 'STALE_PREVIEW');

      // Valid digest succeeds
      const okCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'DEPARTMENT',
          departmentName: 'กลุ่มงานทดสอบHF221',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2098-04-01',
          confirmPolicyChange: true,
          previewDigest: prevRes.data.previewDigest,
        },
      });
      assert.equal(okCreate.status, 201);
      const deptPolicyId = Number(okCreate.data.id);

      // Create historical policy BEFORE 2098-06 closes, then close 2098-06 to test closed policy guards
      const histCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'PERSONNEL',
          personId: 'HF221_STAFF_2',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2098-06-01',
          confirmPolicyChange: true,
        },
      });
      assert.equal(histCreate.status, 201);
      const histPolicyId = Number(histCreate.data.id);
      await dbExecute(
        `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by, closed_at)
         VALUES ('2098-06', 'CLOSED', 'admin', CURRENT_TIMESTAMP)`
      );

      // Cannot deactivate policy overlapping closed period 2098-06
      const deactClosed = await apiCall(`/api/Sam_Att/shifts/work-policies/${histPolicyId}/deactivate`, {
        method: 'POST',
        token: staffToken,
        body: { reason: 'ลองปิดย้อนหลัง' },
      });
      assert.equal(deactClosed.status, 409);
      assert.equal(deactClosed.data.error, 'PERIOD_CLOSED');

      // Cannot revert-to-parent when active policy overlaps closed period
      const revClosed = await apiCall('/api/Sam_Att/shifts/work-policies/revert-to-parent', {
        method: 'POST',
        token: staffToken,
        body: { scopeLevel: 'PERSONNEL', personId: 'HF221_STAFF_2' },
      });
      assert.equal(revClosed.status, 409);
      assert.equal(revClosed.data.error, 'PERIOD_CLOSED');

      // Cannot retroactively alter scheduleMode on policy overlapping closed period
      const editModeClosed = await apiCall(`/api/Sam_Att/shifts/work-policies/${histPolicyId}`, {
        method: 'PUT',
        token: staffToken,
        body: { scheduleMode: 'SHIFT', confirmPolicyChange: true },
      });
      assert.equal(editModeClosed.status, 409);
      assert.equal(editModeClosed.data.error, 'PERIOD_CLOSED');

      // ALLOWED exception: setting future effectiveTo >= lastClosedMonthEnd without altering historical rules
      const endDateOnly = await apiCall(`/api/Sam_Att/shifts/work-policies/${histPolicyId}`, {
        method: 'PUT',
        token: staffToken,
        body: { effectiveTo: '2098-07-31', confirmPolicyChange: true },
      });
      assert.equal(endDateOnly.status, 200);

      // Legacy transition overlapping closed month rejected
      const ltClosed = await apiCall('/api/Sam_Att/shifts/work-policies/legacy-transition/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          confirmTransition: true,
          items: [{ personnelTypeCode: 'CIVIL_SERVANT', scheduleMode: 'SHIFT', effectiveFrom: '2098-03-01' }],
        },
      });
      assert.equal(ltClosed.status, 409);
      assert.equal(ltClosed.data.error, 'PERIOD_CLOSED');

      // Concurrent modification check on open policy via expectedUpdatedAt
      const badUpdAt = await apiCall(`/api/Sam_Att/shifts/work-policies/${deptPolicyId}`, {
        method: 'PUT',
        token: staffToken,
        body: {
          effectiveTo: '2098-12-31',
          expectedUpdatedAt: '1999-01-01 00:00:00',
          confirmPolicyChange: true,
        },
      });
      assert.equal(badUpdAt.status, 409);
      assert.equal(badUpdAt.data.error, 'CONCURRENT_MODIFICATION');
    });

    await t.test('HF221-32 & HF221-37: Concurrent holiday batch approve/reject atomicity, stale digest & closed period recheck', async () => {
      const preview = await apiCall('/api/Sam_Att/holidays/import/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          mode: 'CSV',
          targetYearCe: 2098,
          sourceName: 'Concurrent Batch Test',
          csvText:
            'holiday_date,holiday_name,category,scope_type,override_policy\n2098-11-11,วันทดสอบ Atomic HF221,SPECIAL,ALL,EXEMPT\n',
        },
      });
      assert.equal(preview.status, 201);
      const batchId = Number(preview.data.batchId);
      assert.ok(typeof preview.data.previewDigest === 'string');

      // Stale previewDigest on approve -> 409 STALE_PREVIEW
      const staleApprove = await apiCall(`/api/Sam_Att/holidays/import/${batchId}/approve`, {
        method: 'POST',
        token: staffToken,
        body: { previewDigest: 'deadbeef' },
      });
      assert.equal(staleApprove.status, 409);
      assert.equal(staleApprove.data.error, 'STALE_PREVIEW');

      // Concurrent approve race -> exactly 1 succeeds, other fails with 409
      const [resA, resB] = await Promise.all([
        apiCall(`/api/Sam_Att/holidays/import/${batchId}/approve`, {
          method: 'POST',
          token: staffToken,
          body: { previewDigest: preview.data.previewDigest },
        }),
        apiCall(`/api/Sam_Att/holidays/import/${batchId}/approve`, {
          method: 'POST',
          token: staffToken,
          body: { previewDigest: preview.data.previewDigest },
        }),
      ]);
      const statuses = [resA.status, resB.status].sort();
      assert.deepEqual(statuses, [200, 409]);

      // Rejecting already finalized batch fails with 409 BATCH_ALREADY_FINALIZED
      const rejectFinal = await apiCall(`/api/Sam_Att/holidays/import/${batchId}/reject`, {
        method: 'POST',
        token: staffToken,
        body: { reason: 'ช้าเกินไป' },
      });
      assert.equal(rejectFinal.status, 409);
      assert.equal(rejectFinal.data.error, 'BATCH_ALREADY_FINALIZED');

      // HF221-37: Previewed when open, then period closes before approval -> 409 PERIOD_CLOSED
      const openPrev = await apiCall('/api/Sam_Att/holidays/import/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          mode: 'CSV',
          targetYearCe: 2098,
          sourceName: 'Close-Before-Approve Test',
          csvText:
            'holiday_date,holiday_name,category,scope_type,override_policy\n2098-12-10,วันรัฐธรรมนูญ HF221,NATIONAL,ALL,EXEMPT\n',
        },
      });
      assert.equal(openPrev.status, 201);
      await dbExecute(
        `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by, closed_at)
         VALUES ('2098-12', 'CLOSED', 'admin', CURRENT_TIMESTAMP)`
      );
      const approveAfterClose = await apiCall(
        `/api/Sam_Att/holidays/import/${openPrev.data.batchId}/approve`,
        { method: 'POST', token: staffToken, body: {} }
      );
      assert.equal(approveAfterClose.status, 409);
      assert.equal(approveAfterClose.data.error, 'PERIOD_CLOSED');
    });

    await t.test('HF221-33..36: Protected VERIFIED_APPROVED / is_locked_period shifts, processor lock, ATT-13 & raw_scans immutability', async () => {
      // Create active shift assignment on open date 2098-04-10 for HF221_STAFF_1
      const assignRes = await apiCall('/api/Sam_Att/shift-assignments', {
        method: 'POST',
        token: staffToken,
        body: { personId: 'HF221_STAFF_1', shiftId: morShiftId, workDate: '2098-04-10' },
      });
      assert.equal(assignRes.status, 201);
      const assignId = Number(assignRes.data.id);

      // Insert VERIFIED_APPROVED attendance row on 2098-04-10
      await dbExecute(
        `INSERT INTO attendance (
          person_id, work_date, shift_assignment_id, shift_code, shift_name,
          scheduled_start, scheduled_end, status, attendance_status,
          late_minutes, review_status, is_locked_period
        ) VALUES (
          'HF221_STAFF_1', '2098-04-10', ?, 'HF221_MOR', 'เวรเช้า HF221',
          '2098-04-10 08:00:00', '2098-04-10 16:00:00', 'PRESENT', 'ON_TIME',
          0, 'VERIFIED_APPROVED', 1
        )`,
        [assignId]
      );

      // HF221-33: All cancellation / replacement endpoints reject 409 VERIFIED_ATTENDANCE_PROTECTED
      const delRes = await apiCall(`/api/Sam_Att/shift-assignments/${assignId}`, {
        method: 'DELETE',
        token: staffToken,
        body: { cancelReason: 'ทดสอบลบ' },
      });
      assert.equal(delRes.status, 409);
      assert.equal(delRes.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      const cellSyncRes = await apiCall('/api/Sam_Att/shift-assignments/daily-cell-sync', {
        method: 'POST',
        token: staffToken,
        body: {
          personId: 'HF221_STAFF_1',
          workDate: '2098-04-10',
          selectedTemplateIds: [aftShiftId],
          reason: 'แทนที่กะ',
        },
      });
      assert.equal(cellSyncRes.status, 409);
      assert.equal(cellSyncRes.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      const cellActRes = await apiCall('/api/Sam_Att/shift-assignments/daily-cell-action', {
        method: 'POST',
        token: staffToken,
        body: {
          personId: 'HF221_STAFF_1',
          workDate: '2098-04-10',
          action: 'CLEAR_ALL_SHIFTS',
          reason: 'ล้างกะ',
        },
      });
      assert.equal(cellActRes.status, 409);
      assert.equal(cellActRes.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      const bulkRes = await apiCall('/api/Sam_Att/shift-assignments/bulk', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF221_STAFF_1'],
          workDates: ['2098-04-10'],
          operationMode: 'CLEAR_ALL_SHIFTS',
          confirmAction: true,
          reason: 'ล้างกลุ่ม',
        },
      });
      assert.equal(bulkRes.status, 409);
      assert.equal(bulkRes.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      // Seed source month 2098-05 for copy-month + rotating-pattern stale preview & verified protection
      await apiCall('/api/Sam_Att/shift-assignments', {
        method: 'POST',
        token: staffToken,
        body: { personId: 'HF221_STAFF_1', shiftId: aftShiftId, workDate: '2098-05-10' },
      });
      const copyPrev = await apiCall('/api/Sam_Att/shift-assignments/copy-month/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2098-05',
          targetMonth: '2098-04',
          personIds: ['HF221_STAFF_1'],
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'REPLACE_EXISTING',
        },
      });
      assert.equal(copyPrev.status, 200);
      assert.ok(typeof copyPrev.data.previewDigest === 'string');

      const copyStale = await apiCall('/api/Sam_Att/shift-assignments/copy-month/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2098-05',
          targetMonth: '2098-04',
          personIds: ['HF221_STAFF_1'],
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'REPLACE_EXISTING',
          previewDigest: 'stale_digest',
        },
      });
      assert.equal(copyStale.status, 409);
      assert.equal(copyStale.data.error, 'STALE_PREVIEW');

      const copyProtected = await apiCall('/api/Sam_Att/shift-assignments/copy-month/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2098-05',
          targetMonth: '2098-04',
          personIds: ['HF221_STAFF_1'],
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'REPLACE_EXISTING',
          previewDigest: copyPrev.data.previewDigest,
        },
      });
      assert.equal(copyProtected.status, 409);
      assert.equal(copyProtected.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      const rotPrev = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF221_STAFF_1'],
          startDate: '2098-04-10',
          endDate: '2098-04-10',
          steps: [{ type: 'SHIFT', shiftId: aftShiftId, days: 1 }],
          conflictStrategy: 'REPLACE_EXISTING',
        },
      });
      assert.equal(rotPrev.status, 200);
      const rotProtected = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF221_STAFF_1'],
          startDate: '2098-04-10',
          endDate: '2098-04-10',
          steps: [{ type: 'SHIFT', shiftId: aftShiftId, days: 1 }],
          conflictStrategy: 'REPLACE_EXISTING',
          previewDigest: rotPrev.data.previewDigest,
        },
      });
      assert.equal(rotProtected.status, 409);
      assert.equal(rotProtected.data.error, 'VERIFIED_ATTENDANCE_PROTECTED');

      // HF221-34: processor.ts skips mutating is_locked_period = 1 even when period is OPEN
      await dbExecute(
        `INSERT INTO raw_scans (
          event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
          verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
        ) VALUES
          ('hf221_locked_in', 1, '99221', '2098-04-10 09:05:00', '2098-04-10 09:05:00', 1, 0, 0, '{"raw":1}', NULL, 'IMMUTABLE_RAW'),
          ('hf221_locked_out', 1, '99221', '2098-04-10 16:05:00', '2098-04-10 16:05:00', 1, 1, 0, '{"raw":2}', NULL, 'IMMUTABLE_RAW')`
      );
      const reprocLocked = await reprocessAttendanceRange({
        dateFrom: '2098-04-10',
        dateTo: '2098-04-10',
        personId: 'HF221_STAFF_1',
        actorUsername: 'admin',
      });
      assert.equal(reprocLocked.closedPeriodSkippedCount, 1);
      const lockedAfter = await dbQuery<{
        review_status: string;
        late_scan_review_required: number;
        attendance_status: string;
      }>(
        "SELECT review_status, late_scan_review_required, attendance_status FROM attendance WHERE person_id = 'HF221_STAFF_1' AND work_date = '2098-04-10'"
      );
      assert.equal(lockedAfter[0].review_status, 'VERIFIED_APPROVED');
      assert.equal(lockedAfter[0].attendance_status, 'ON_TIME');
      assert.equal(Number(lockedAfter[0].late_scan_review_required), 1);

      // HF221-35: ATT-13 preserved on open period (is_locked_period = 0)
      const openAssign = await apiCall('/api/Sam_Att/shift-assignments', {
        method: 'POST',
        token: staffToken,
        body: { personId: 'HF221_STAFF_1', shiftId: morShiftId, workDate: '2098-04-11' },
      });
      assert.equal(openAssign.status, 201);
      await dbExecute(
        `INSERT INTO attendance (
          person_id, work_date, shift_assignment_id, shift_code, shift_name,
          scheduled_start, scheduled_end, status, attendance_status,
          late_minutes, review_status, is_locked_period
        ) VALUES (
          'HF221_STAFF_1', '2098-04-11', ?, 'HF221_MOR', 'เวรเช้า HF221',
          '2098-04-11 08:00:00', '2098-04-11 16:00:00', 'ABSENT', 'ABSENT',
          0, 'VERIFIED_APPROVED', 0
        )`,
        [openAssign.data.id]
      );
      await dbExecute(
        `INSERT INTO raw_scans (
          event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
          verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
        ) VALUES
          ('hf221_open_in', 1, '99221', '2098-04-11 08:02:00', '2098-04-11 08:02:00', 1, 0, 0, '{"raw":3}', NULL, 'IMMUTABLE_RAW'),
          ('hf221_open_out', 1, '99221', '2098-04-11 16:02:00', '2098-04-11 16:02:00', 1, 1, 0, '{"raw":4}', NULL, 'IMMUTABLE_RAW')`
      );
      await reprocessAttendanceRange({
        dateFrom: '2098-04-11',
        dateTo: '2098-04-11',
        personId: 'HF221_STAFF_1',
        actorUsername: 'admin',
      });
      const openAfter = await dbQuery<{ review_status: string; attendance_status: string }>(
        "SELECT review_status, attendance_status FROM attendance WHERE person_id = 'HF221_STAFF_1' AND work_date = '2098-04-11'"
      );
      assert.equal(openAfter[0].review_status, 'NEEDS_RE_REVIEW');

      // HF221-36: raw_scans immutability guard
      await assert.rejects(
        () => dbExecute("UPDATE raw_scans SET mapping_state = 'MUTATED' WHERE event_dedup_key = 'hf221_open_in'"),
        ImmutableTableViolationError
      );
      await assert.rejects(
        () => dbExecute("DELETE FROM raw_scans WHERE event_dedup_key = 'hf221_open_in'"),
        ImmutableTableViolationError
      );
    });

    // =========================================================================
    // GROUP G: HOTFIX #24.3.5 FINAL — HTTP 503 Fail-Closed & Lifecycle Hardening
    // =========================================================================
    await t.test('HF2435-01: Sanitized complete JSON HTTP 503 under DB outage & missing tables (no credential/SQL/stack leakage)', async () => {
      const assertSanitized503 = (resp: HttpTestResponse, expectedError: string) => {
        assert.equal(resp.status, 503, `Expected HTTP 503, got ${resp.status}: ${resp.rawText}`);
        assert.equal(typeof resp.data, 'object');
        assert.notEqual(resp.data, null);
        assert.equal(resp.data.error, expectedError);
        assert.equal(typeof resp.data.message, 'string');
        assert.ok(resp.data.message.length > 0);
        assert.equal(typeof resp.data.requestId, 'string');
        const lowerRaw = resp.rawText.toLowerCase();
        assert.equal(lowerRaw.includes('samchuk_attendance_v2'), false, 'Must not leak schema name');
        assert.equal(lowerRaw.includes('select '), false, 'Must not leak SQL text');
        assert.equal(lowerRaw.includes('at '), false, 'Must not leak JS stack trace');
        assert.equal(lowerRaw.includes('password'), false, 'Must not leak credential text');
        assert.equal(lowerRaw.includes('sam-p001'), false, 'Must not serve demo fallback records');
      };

      setSimulatedDatabaseDown(true);
      try {
        const health503 = await apiCall('/api/Sam_Att/health');
        assertSanitized503(health503, 'DB_UNAVAILABLE');
        assert.equal(health503.data.status, 'FAIL_CLOSED');

        const holDown503 = await apiCall('/api/Sam_Att/holidays?year=2098', { token: staffToken });
        assertSanitized503(holDown503, 'DB_UNAVAILABLE');

        const meDown503 = await apiCall('/api/Sam_Att/me/attendance?dateFrom=2098-04-01&dateTo=2098-04-05', {
          token: staffToken,
        });
        assertSanitized503(meDown503, 'DB_UNAVAILABLE');
      } finally {
        setSimulatedDatabaseDown(false);
      }

      const missingTablesDbPath = path.join(os.tmpdir(), `sam_att_hf2435_missing_${TEST_RUN_ID}.sqlite`);
      resetSqliteInstanceForTests(missingTablesDbPath);
      try {
        await runMigrations();
        await ensureBaselineSystemCatalog();
        await seedDemoSyntheticData();
        await dbExecute('DROP TABLE attendance_periods');

        const readiness503 = await apiCall('/api/Sam_Att/attendance-periods/2098-04/readiness', {
          token: adminToken,
        });
        assertSanitized503(readiness503, 'PERIOD_LOCK_UNAVAILABLE');
        assert.equal(readiness503.data.failClosed, true);

        const closePeriodMissing503 = await apiCall('/api/Sam_Att/attendance-periods/2098-04/close', {
          method: 'POST',
          token: adminToken,
        });
        assertSanitized503(closePeriodMissing503, 'PERIOD_LOCK_UNAVAILABLE');
        assert.equal(closePeriodMissing503.data.failClosed, true);
      } finally {
        resetSqliteInstanceForTests(TEST_DB_PATH);
        cleanupTempSqliteFiles(missingTablesDbPath);
      }
    });

    await t.test('HF2435-02: headersSent guard prevents ERR_HTTP_HEADERS_SENT socket reset when error follows started response', async () => {
      const probeApp = express();
      let leakedNextErr: unknown = null;
      probeApp.get('/partial-fail', (_req, res, next) => {
        res.status(200);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.write('{"partial":true}');
        next(new HolidayDataUnavailableError('Simulated error after headers flushed'));
      });
      probeApp.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (res.headersSent) {
          next(err);
          return;
        }
        res.status(503).json({
          error: 'HOLIDAY_DATA_UNAVAILABLE',
          requestId: req.requestId || 'probe',
        });
      });
      probeApp.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        leakedNextErr = err;
        if (!res.writableEnded) {
          res.end();
        }
      });

      const probeSrv = await startIsolatedTestServer(probeApp);
      try {
        const res = await probeSrv.request('/partial-fail');
        assert.equal(res.status, 200);
        assert.equal(res.rawText, '{"partial":true}');
        assert.ok(leakedNextErr instanceof HolidayDataUnavailableError);
      } finally {
        await probeSrv.close();
      }
    });

    await t.test('HF2435-03: Production Keep-Alive timeouts stay enabled & persistent Keep-Alive + graceful drain avoid ECONNRESET', async () => {
      const dummyServer = configureHttpServerTimeouts(http.createServer((_req, res) => res.end('ok')));
      assert.equal(dummyServer.keepAliveTimeout, DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS);
      assert.ok(dummyServer.keepAliveTimeout >= 60_000, 'Production keepAliveTimeout must remain enabled (>= 60s)');
      assert.ok(dummyServer.headersTimeout > dummyServer.keepAliveTimeout, 'headersTimeout must exceed keepAliveTimeout');

      const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 2 });
      try {
        setSimulatedDatabaseDown(true);
        const r1 = await apiCall('/api/Sam_Att/health', { keepAliveAgent });
        const r2 = await apiCall('/api/Sam_Att/holidays?year=2098', {
          token: staffToken,
          keepAliveAgent,
        });
        const r3 = await apiCall('/api/Sam_Att/me/attendance?dateFrom=2098-04-01&dateTo=2098-04-05', {
          token: staffToken,
          keepAliveAgent,
        });
        assert.equal(r1.status, 503);
        assert.equal(r1.data.error, 'DB_UNAVAILABLE');
        assert.equal(r2.status, 503);
        assert.equal(r2.data.error, 'DB_UNAVAILABLE');
        assert.equal(r3.status, 503);
        assert.equal(r3.data.error, 'DB_UNAVAILABLE');
      } finally {
        setSimulatedDatabaseDown(false);
        keepAliveAgent.destroy();
      }

      // Verify gracefulShutdownServers drains active in-flight response before closing socket
      const drainApp = express();
      let releaseHandler!: () => void;
      const handlerGate = new Promise<void>((resolve) => {
        releaseHandler = resolve;
      });
      drainApp.get('/slow-503', async (_req, res) => {
        await handlerGate;
        res.status(503).json({ error: 'DB_UNAVAILABLE', failClosed: true });
      });
      const drainSrv = await startIsolatedTestServer(drainApp);
      const drainAgent = new http.Agent({ keepAlive: true });
      try {
        const pendingResPromise = drainSrv.request('/slow-503', { keepAliveAgent: drainAgent });
        await new Promise((r) => setTimeout(r, 25));
        const shutdownPromise = gracefulShutdownServers('SIGTERM', { previewServer: drainSrv.server }, { drainTimeoutMs: 2_000 });
        releaseHandler();
        const completed = await pendingResPromise;
        await shutdownPromise;
        assert.equal(completed.status, 503);
        assert.equal(completed.data.error, 'DB_UNAVAILABLE');
        assert.equal(completed.data.failClosed, true);
      } finally {
        drainAgent.destroy();
        await drainSrv.close();
      }
    });

    await t.test('HF2435-04: Transport helper NEVER masks or retries ECONNRESET (fails loudly)', async () => {
      const resetTcpServer = net.createServer((socket) => {
        socket.once('data', () => {
          socket.resetAndDestroy?.();
          if (!socket.destroyed) {
            socket.destroy(new Error('Forced reset'));
          }
        });
      });
      await new Promise<void>((resolve) => resetTcpServer.listen(0, '127.0.0.1', resolve));
      const port = (resetTcpServer.address() as net.AddressInfo).port;
      try {
        await assert.rejects(
          () => activeTestServer!.request(`http://127.0.0.1:${port}/must-fail`),
          (err: Error) => {
            const causeMsg = err.cause instanceof Error ? err.cause.message : '';
            const causeCode =
              err.cause && typeof err.cause === 'object' && 'code' in err.cause
                ? String((err.cause as { code?: unknown }).code)
                : '';
            const combined = `${err.message} ${causeCode} ${causeMsg}`;
            return /transport failed/i.test(err.message) && /ECONNRESET|socket hang up|terminated|fetch failed/i.test(combined);
          }
        );
      } finally {
        await new Promise<void>((resolve) => resetTcpServer.close(() => resolve()));
      }
    });
  } finally {
    setHolidayHttpFetcherForTests(null);
    setHolidayHttpsRequesterForTests(null);
    setHolidayDnsLookupForTests(null);
    setHolidaySyncTimeoutMsForTests(null);
    setSimulatedDatabaseDown(false);
    activeTestServer = null;
    await testServer.close();
    await closeDatabaseConnections();
    resetSqliteInstanceForTests();
    cleanupTempSqliteFiles(TEST_DB_PATH);
    cleanupTempSqliteFiles(SCHEMA006_DB_PATH);
  }
});

