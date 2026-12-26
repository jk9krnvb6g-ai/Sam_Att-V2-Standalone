/**
 * ============================================================================
 * โมดูลจัดการเซิร์ฟเวอร์หลัก (Standalone HTTPS Server Bootstrapper)
 * ไฟล์: backend/src/server.ts
 * ============================================================================
 * หน้าที่หลัก:
 * 1. โหลดและตรวจสอบค่าตั้งค่าจากไฟล์ .env ผ่าน `loadConfig()` และ `validateProductionConfig()`
 *    หากในโหมด Production ตั้งค่าไม่ครบหรือใช้ Secret ไม่ปลอดภัยจะหยุดทำงานแบบ Fail-Closed ทันที (แก้ไข P1 ข้อ 15)
 * 2. รันสคริปต์สร้างตารางฐานข้อมูลอัตโนมัติ (`runMigrations`)
 * 3. ในโหมดพัฒนา/ทดสอบ (ไม่ใช่ Production) จะเติมข้อมูลทดสอบเริ่มต้นและสร้างใบรับรองชั่วคราวใน `os.tmpdir()`
 *    (ไม่สร้างไฟล์ `.key` หรือ `.sqlite` ทิ้งไว้ในโฟลเดอร์ Git Repository — แก้ไข P0 ข้อ 01–02)
 * 4. เริ่มต้นการทำงานของระบบตั้งเวลาซิงก์เครื่องสแกนอัตโนมัติ (`startAutomaticScannerScheduler` — แก้ไข P1 ข้อ 09)
 * 5. เปิดเซิร์ฟเวอร์ HTTPS พอร์ต 4101 พอร์ตเดียวสำหรับให้บริการทั้ง Frontend (/Sam_Att/) และ API (/api/Sam_Att/*)
 */
import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import crypto from 'crypto';
import express from 'express';
import { loadConfig, reloadEnvConfig, validateProductionConfig } from './config/env.ts';
import {
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  closeDatabaseConnections,
} from './database/adapter.ts';
import { reprocessAttendanceRange } from './modules/attendance/processor.ts';
import {
  startAutomaticScannerScheduler,
  stopAutomaticScannerScheduler,
} from './modules/scanners/scheduler.ts';
import {
  recoverAutomationEngineAfterRestart,
  startAutomationEngineTicker,
  stopAutomationEngineTicker,
} from './modules/automation/engine.ts';
import { createExpressApp } from './app.ts';
import { appLogger } from './utils/logger.ts';

function encodeDerLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len <= 0xff) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(content.length), content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  const normalized = bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes;
  return derTag(0x02, normalized);
}

function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function parseIpv4Bytes(ip: string): Buffer | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return Buffer.from(nums);
}

/**
 * สร้างใบรับรอง X.509 v3 Self-Signed และ RSA 2048-bit Private Key ด้วย Pure Node.js (`node:crypto`)
 * รองรับ SAN สำหรับ DNS:localhost, IP:127.0.0.1 และ IP:10.2.0.23 (หรือ IP เซิร์ฟเวอร์ที่ระบุ)
 */
export function generateSelfSignedX509CertAndKey(
  commonName = 'localhost',
  extraIpSans: string[] = ['10.2.0.23']
): { certPem: string; keyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // sha256WithRSAEncryption (1.2.840.113549.1.1.11)
  const sha256RsaAlgId = derSequence([
    derTag(0x06, Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b])),
    Buffer.from([0x05, 0x00]),
  ]);

  const rdnOrg = derSet([
    derSequence([
      derTag(0x06, Buffer.from([0x55, 0x04, 0x0a])),
      derTag(0x0c, Buffer.from('SamchukHospital', 'utf8')),
    ]),
  ]);
  const rdnCn = derSet([
    derSequence([
      derTag(0x06, Buffer.from([0x55, 0x04, 0x03])),
      derTag(0x0c, Buffer.from(commonName, 'utf8')),
    ]),
  ]);
  const nameSeq = derSequence([rdnOrg, rdnCn]);

  const now = new Date();
  const notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + 3650 * 24 * 60 * 60 * 1000);
  const validitySeq = derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]);

  // SubjectAltName (2.5.29.17): DNS:localhost, IP:127.0.0.1, plus extra IP SANs (e.g. 10.2.0.23)
  const sanEntries: Buffer[] = [
    derTag(0x82, Buffer.from('localhost', 'ascii')),
    derTag(0x87, Buffer.from([127, 0, 0, 1])),
  ];
  const seenIps = new Set<string>(['127.0.0.1']);
  for (const ip of extraIpSans) {
    if (!ip || seenIps.has(ip.trim())) continue;
    const ipBuf = parseIpv4Bytes(ip);
    if (ipBuf) {
      seenIps.add(ip.trim());
      sanEntries.push(derTag(0x87, ipBuf));
    }
  }
  const sanValue = derSequence(sanEntries);
  const sanExt = derSequence([
    derTag(0x06, Buffer.from([0x55, 0x1d, 0x11])),
    derTag(0x04, sanValue),
  ]);
  const extensions = derTag(0xa3, derSequence([sanExt]));

  const serialBytes = crypto.randomBytes(16);
  serialBytes[0] &= 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 1;

  const tbsCertificate = derSequence([
    derTag(0xa0, derTag(0x02, Buffer.from([0x02]))), // v3
    derInteger(serialBytes),
    sha256RsaAlgId,
    nameSeq,
    validitySeq,
    nameSeq,
    publicKey,
    extensions,
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([
    tbsCertificate,
    sha256RsaAlgId,
    derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature])),
  ]);

  const b64Lines = certDer.toString('base64').match(/.{1,64}/g) || [];
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64Lines.join('\n')}\n-----END CERTIFICATE-----\n`;
  return { certPem, keyPem: privateKey };
}

/**
 * ฟังก์ชันตรวจสอบไฟล์ใบรับรองความปลอดภัย HTTPS (server.crt และ server.key)
 * - หากมีไฟล์อยู่แล้วจะใช้งานไฟล์เดิมทันทีโดยไม่เขียนทับ
 * - ในโหมด Production ปกติ (เมื่อไม่ได้ระบุ allowExplicitGenerateInProduction) ห้ามสร้าง Self-Signed Certificate อัตโนมัติ
 *   เพื่อให้ validateProductionConfig() ทำงานแบบ Fail-Closed หากผู้ดูแลระบบยังไม่ได้วางใบรับรองใน D:\WebApps\Sam_Att\Certs
 */
export function ensureTlsCertificates(
  certPath: string,
  keyPath: string,
  nodeEnv = process.env.NODE_ENV || 'development',
  options?: { allowExplicitGenerateInProduction?: boolean; commonName?: string; extraIpSans?: string[] }
): void {
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return;
  }
  if (nodeEnv === 'production' && !options?.allowExplicitGenerateInProduction) {
    return;
  }
  const certDir = path.dirname(certPath);
  if (!fs.existsSync(certDir)) {
    fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
  }
  const keyDir = path.dirname(keyPath);
  if (!fs.existsSync(keyDir)) {
    fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  }

  const { certPem, keyPem } = generateSelfSignedX509CertAndKey(
    options?.commonName || '10.2.0.23',
    options?.extraIpSans || ['10.2.0.23']
  );
  fs.writeFileSync(certPath, certPem, { encoding: 'utf8' });
  fs.writeFileSync(keyPath, keyPem, { encoding: 'utf8', mode: 0o600 });

  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    // ignore on platforms without POSIX chmod
  }
}

let shutdownHandlersRegistered = false;

export const DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
export const DEFAULT_HTTP_HEADERS_TIMEOUT_MS = 70_000;
export const DEFAULT_HTTP_REQUEST_TIMEOUT_MS = 120_000;

export function configureHttpServerTimeouts<T extends http.Server | https.Server>(
  srv: T,
  options?: {
    keepAliveTimeoutMs?: number;
    headersTimeoutMs?: number;
    requestTimeoutMs?: number;
  }
): T {
  const keepAliveTimeoutMs = Math.max(1_000, options?.keepAliveTimeoutMs ?? DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS);
  const headersTimeoutMs = Math.max(
    keepAliveTimeoutMs + 5_000,
    options?.headersTimeoutMs ?? DEFAULT_HTTP_HEADERS_TIMEOUT_MS
  );
  const requestTimeoutMs = Math.max(
    headersTimeoutMs,
    options?.requestTimeoutMs ?? DEFAULT_HTTP_REQUEST_TIMEOUT_MS
  );
  srv.keepAliveTimeout = keepAliveTimeoutMs;
  srv.headersTimeout = headersTimeoutMs;
  srv.requestTimeout = requestTimeoutMs;
  return srv;
}

export async function gracefulShutdownServers(
  signal: string,
  servers: {
    httpsServer?: https.Server;
    previewServer?: http.Server;
    viteServer?: { close: () => Promise<void> };
  },
  options?: { drainTimeoutMs?: number }
): Promise<void> {
  appLogger.info('SERVER_SHUTDOWN_INITIATED', `Received ${signal}. Stopping Sam_Att V2 Standalone gracefully...`, {
    signal,
  });
  stopAutomaticScannerScheduler();
  stopAutomationEngineTicker();

  const drainTimeoutMs = Math.max(100, options?.drainTimeoutMs ?? 5_000);
  const closeServer = (srv?: http.Server | https.Server) =>
    new Promise<void>((resolve) => {
      if (!srv || !srv.listening) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        clearInterval(idleSweepTimer);
        resolve();
      };
      const forceTimer = setTimeout(() => {
        if (typeof srv.closeAllConnections === 'function') {
          srv.closeAllConnections();
        }
        done();
      }, drainTimeoutMs);
      forceTimer.unref?.();

      const idleSweepTimer = setInterval(() => {
        if (typeof srv.closeIdleConnections === 'function') {
          srv.closeIdleConnections();
        }
      }, 25);
      idleSweepTimer.unref?.();

      srv.close(() => done());
      if (typeof srv.closeIdleConnections === 'function') {
        srv.closeIdleConnections();
      }
    });

  await Promise.all([
    closeServer(servers.httpsServer),
    closeServer(servers.previewServer),
    servers.viteServer ? servers.viteServer.close().catch(() => {}) : Promise.resolve(),
  ]);
  await closeDatabaseConnections();
  appLogger.info('SERVER_SHUTDOWN_COMPLETED', 'Sam_Att V2 Standalone shut down cleanly.', { signal });
}

/**
 * ฟังก์ชันเริ่มต้นการทำงานของเซิร์ฟเวอร์ Sam_Att V2 Standalone
 */
export async function startStandaloneServers(): Promise<{
  httpsServer: https.Server;
  previewServer?: http.Server;
}> {
  // หากระบุ SAM_ATT_ENV_PATH ไว้ชัดเจนสำหรับโหมด Standalone/Isolated Sandbox Service ให้โหลดที่จุดเริ่มต้นเซิร์ฟเวอร์
  // (ไม่โหลดตอน import env.ts เพื่อรักษาสัญญา Automated Test Isolation และ UNSAFE_TEST_ENV_PATH)
  if (process.env.SAM_ATT_ENV_PATH?.trim()) {
    reloadEnvConfig({ override: false });
  }
  const cfg = loadConfig();

  const distPath = path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distPath, 'index.html'));

  const initializeDatabaseAndSchedulers = async () => {
    // ขั้นตอนที่ 3: ตรวจสอบสถานะฐานข้อมูลแบบ Read-Only (MySQL Production/Standalone ห้ามแก้ Schema หรือ Insert ข้อมูลอัตโนมัติตอน Startup)
    await runMigrations({ startupReadOnlyOnMysql: true });
    await ensureBaselineSystemCatalog({ startupReadOnlyOnMysql: true });

    if (cfg.dataMode === 'DEMO' && cfg.nodeEnv !== 'production' && cfg.dbEngine === 'sqlite_sandbox') {
      const demoSeed = await seedDemoSyntheticData();
      if (demoSeed.seeded) {
        await reprocessAttendanceRange({
          dateFrom: '2026-11-12',
          dateTo: '2026-11-13',
          referenceNowBkk: '2026-11-13 18:00:00',
          actorUsername: 'system_demo_startup',
        });
      }
    }

    // ขั้นตอนที่ 4: เริ่มต้น Background Scheduler สำหรับดึงข้อมูลสแกนนิ้วอัตโนมัติ (ใน Production เริ่มในโหมด Standby เว้นแต่เปิด SCANNER_AUTO_SCHEDULER_ENABLED=true)
    startAutomaticScannerScheduler();

    // ขั้นตอนที่ 4.5: กู้คืนสถานะงานที่ค้างจากรอบก่อนและเริ่มตัวจับเวลา Central Automation Engine (ทุกกฎปิดเป็นค่าเริ่มต้น)
    recoverAutomationEngineAfterRestart();
    startAutomationEngineTicker();
  };

  let app: express.Express;
  let previewServer: http.Server | undefined;
  let viteServer: { close: () => Promise<void> } | undefined;

  if (cfg.nodeEnv === 'development') {
    // ในโหมด Development: ตรวจสอบค่าตั้งค่าเบื้องต้น แล้วเริ่มเตรียมฐานข้อมูล, TLS และ Vite แบบขนาน
    // พร้อมเปิดพอร์ต Preview (3000) ทันทีเพื่อไม่ให้การตรวจจับความพร้อม (Readiness Timeout) ล้มเหลวเมื่อ Cold Start
    validateProductionConfig(cfg);
    const dbInitPromise = initializeDatabaseAndSchedulers();
    const tlsInitPromise = Promise.resolve().then(() =>
      ensureTlsCertificates(cfg.tlsCertPath, cfg.tlsKeyPath, cfg.nodeEnv)
    );

    app = createExpressApp({
      serveStaticBuild: cfg.nodeEnv !== 'development' && hasBuiltDist,
      waitUntilReady: () => dbInitPromise,
    });

    if (cfg.nodeEnv === 'development' && cfg.previewHttpPort !== cfg.port) {
      previewServer = configureHttpServerTimeouts(http.createServer(app));
    }

    const viteInitPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : previewServer ? { server: previewServer } : true,
        },
        appType: 'spa',
      });
      viteServer = vite;
      return vite;
    })();

    app.use((req, res, next) => {
      viteInitPromise.then((vite) => vite.middlewares(req, res, next)).catch(next);
    });

    const rootIndexPath = path.resolve(process.cwd(), 'index.html');
    app.get(['/', '/shift-submit', '/shift-submit/*'], async (req, res, next) => {
      try {
        const vite = await viteInitPromise;
        const template = fs.readFileSync(rootIndexPath, 'utf8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(html);
      } catch (err) {
        next(err);
      }
    });

    if (previewServer) {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        previewServer!.once('error', onError);
        previewServer!.listen(cfg.previewHttpPort, '0.0.0.0', () => {
          previewServer!.off('error', onError);
          console.log(
            `[Sam_Att V2 Standalone] Preview bridge listening on http://0.0.0.0:${cfg.previewHttpPort}`
          );
          resolve();
        });
      });
    }

    try {
      await Promise.all([dbInitPromise, tlsInitPromise, viteInitPromise]);
    } catch (err) {
      await gracefulShutdownServers('STARTUP_ERROR', { previewServer, viteServer }).catch(() => {});
      throw err;
    }
  } else {
    // ขั้นตอนที่ 1: เตรียมใบรับรอง HTTPS เฉพาะโหมดพัฒนา/ทดสอบ (ในโหมด Production จะไม่สร้างใบรับรองอัตโนมัติ)
    ensureTlsCertificates(cfg.tlsCertPath, cfg.tlsKeyPath, cfg.nodeEnv);

    // ขั้นตอนที่ 2: ตรวจสอบความถูกต้องของค่าตั้งค่าและคู่ใบรับรอง TLS ก่อนเปิด Listener (Fail-Closed Production Validation)
    validateProductionConfig(cfg);

    await initializeDatabaseAndSchedulers();

    // ขั้นตอนที่ 5: สร้างอินสแตนซ์ของ Express Application
    // สำคัญ: ในโหมด development ต้องให้ Vite Middleware เสิร์ฟโค้ดล่าสุดเสมอ ห้ามเอา dist/ เก่ามาบัง
    app = createExpressApp({
      serveStaticBuild: cfg.nodeEnv !== 'development' && hasBuiltDist,
    });
  }

  const tlsOptions = {
    key: fs.readFileSync(cfg.tlsKeyPath),
    cert: fs.readFileSync(cfg.tlsCertPath),
  };

  // ขั้นตอนที่ 7: เปิดพอร์ตหลัก HTTPS 4101 (ให้บริการทั้งหน้าเว็บ /Sam_Att/ และ API /api/Sam_Att/*)
  const httpsServer = configureHttpServerTimeouts(https.createServer(tlsOptions, app));
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    httpsServer.once('error', onError);
    httpsServer.listen(cfg.port, cfg.host, () => {
      httpsServer.off('error', onError);
      const msg = `[Sam_Att V2 Standalone] HTTPS Single-Port Server listening at https://${cfg.host}:${cfg.port}${cfg.publicBasePath} and ${cfg.apiBasePath}`;
      console.log(msg);
      appLogger.info('SERVER_STARTED', msg, {
        nodeEnv: cfg.nodeEnv,
        dataMode: cfg.dataMode,
        port: cfg.port,
        dbEngine: cfg.dbEngine,
        scannerAutoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
      });
      resolve();
    });
  });

  const isUnitTestRunner =
    process.execArgv.includes('--test') || process.argv.some((arg) => arg.endsWith('.test.ts'));
  if (!shutdownHandlersRegistered && !isUnitTestRunner) {
    shutdownHandlersRegistered = true;
    const onSignal = (sig: string) => {
      gracefulShutdownServers(sig, { httpsServer, previewServer, viteServer })
        .catch(() => {})
        .finally(() => {
          process.exit(0);
        });
    };
    process.once('SIGINT', () => onSignal('SIGINT'));
    process.once('SIGTERM', () => onSignal('SIGTERM'));
  }

  return { httpsServer, previewServer };
}
