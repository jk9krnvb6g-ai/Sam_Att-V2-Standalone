/**
 * ============================================================================
 * โมดูลกำหนดเส้นทาง Express Application หลัก (Express App, Security Headers & Sanitized Error Handler)
 * ไฟล์: backend/src/app.ts
 * ============================================================================
 * หน้าที่หลัก:
 * 1. กำหนด HTTP Security Headers ครบถ้วน: CSP, HSTS, X-Frame-Options, X-Content-Type-Options,
 *    Referrer-Policy และ Permissions-Policy (แก้ไขปัญหา P1 ข้อ 13)
 * 2. ผูกหมายเลขคำขอ (Request ID) เข้ากับทุก HTTP Request
 * 3. เปิดจุดตรวจสอบสถานะระบบ (Health Check) ที่ /api/Sam_Att/health
 * 4. ผูก Router ของทั้ง 8 โมดูลธุรกิจเข้ากับพาธ /api/Sam_Att/*
 * 5. เสิร์ฟไฟล์หน้าเว็บ React ที่ผ่านการ Build แล้ว (โฟลเดอร์ dist/) ที่พาธ /Sam_Att/
 * 6. ดักจับข้อผิดพลาดระดับระบบด้วยกลไก Fail-Closed และป้องกันการรั่วไหลของ Stack Trace
 *    หรือข้อมูลการเชื่อมต่อฐานข้อมูลสู่ผู้ใช้ (Error Leakage Prevention — แก้ไขปัญหา P1 ข้อ 14)
 */
import fs from 'fs';
import path from 'path';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { loadConfig } from './config/env.ts';
import { getInstalledReleaseMetadata } from './config/release.ts';
import { dbQuery, DatabaseUnavailableError, ImmutableTableViolationError } from './database/adapter.ts';
import { attachRequestId } from './middleware/auth.ts';
import { authRouter } from './modules/auth/routes.ts';
import { personnelRouter } from './modules/personnel/routes.ts';
import { shiftsRouter } from './modules/shifts/routes.ts';
import { shiftSubmissionsRouter } from './modules/shifts/submissions.ts';
import { scannersRouter } from './modules/scanners/routes.ts';
import { attendanceRouter } from './modules/attendance/routes.ts';
import { reportsRouter } from './modules/reports/routes.ts';
import { hosofficeRouter } from './modules/hosoffice/routes.ts';
import { settingsRouter } from './modules/settings/routes.ts';
import { effectiveDateRouter } from './modules/settings/effectiveDate.ts';
import { holidaysRouter } from './modules/holidays/routes.ts';
import { HolidayDataUnavailableError } from './modules/holidays/service.ts';
import { periodsRouter } from './modules/periods/routes.ts';
import { PeriodLockUnavailableError } from './modules/periods/lock.ts';
import { completenessRouter } from './modules/attendance/completeness.ts';
import { hrWorkCenterRouter } from './modules/hr/workCenter.ts';
import { automationRouter } from './modules/automation/routes.ts';
import { notificationsRouter } from './modules/notifications/routes.ts';

export function createExpressApp(options?: {
  serveStaticBuild?: boolean;
  waitUntilReady?: () => Promise<void>;
}): Express {
  const app = express();
  const cfg = loadConfig();

  // ปิดการแสดงชื่อซอฟต์แวร์เซิร์ฟเวอร์ใน Header เพื่อความปลอดภัย
  app.disable('x-powered-by');

  // แนบรหัสอ้างอิงคำขอ (X-Request-Id) และจำกัดขนาดอัปโหลดเฉพาะ endpoint แพ็กเกจไม่เกิน 64MB (ส่วนอื่นสูงสุด 5MB)
  app.use(attachRequestId);
  if (options?.waitUntilReady) {
    const waitUntilReady = options.waitUntilReady;
    app.use((req, _res, next) => {
      const needsDb =
        req.path.startsWith(cfg.apiBasePath) ||
        req.path.startsWith('/api/') ||
        req.path === '/Sam_Att/health';
      if (!needsDb || req.path === `${cfg.apiBasePath}/health/live`) {
        next();
        return;
      }
      waitUntilReady().then(() => next(), next);
    });
  }
  app.use(`${cfg.apiBasePath}/management/packages/upload`, express.json({ limit: '64mb' }));
  app.use(express.json({ limit: '5mb' }));

  // ตั้งค่า HTTP Security Headers มาตรฐานระดับองค์กร (แก้ไขปัญหา P1 ข้อ 13)
  // หมายเหตุ: ในโหมด Production และทุก API Endpoint บังคับ X-Frame-Options: DENY และ frame-ancestors 'none'
  // ส่วนหน้าเว็บ HTML ในโหมด Development Preview อนุญาตให้แสดงผลใน iFrame ของระบบพรีวิวได้
  app.use((req, res, next) => {
    const isApiRoute = req.path.startsWith(cfg.apiBasePath) || req.path.startsWith('/api/');
    const disallowFraming = cfg.nodeEnv === 'production' || isApiRoute;

    if (isApiRoute && !req.path.endsWith('.csv') && !req.path.endsWith('.xlsx')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (disallowFraming) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const frameAncestorsDirective = disallowFraming
      ? "frame-ancestors 'none'"
      : "frame-ancestors 'self' https://*.google.com https://*.googleapis.com https://*.run.app";

    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' ws: wss:; ${frameAncestorsDirective}; base-uri 'self'; form-action 'self'`
    );

    if (req.secure || req.headers['x-forwarded-proto'] === 'https' || cfg.nodeEnv === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  const resolveInstalledRelease = () => getInstalledReleaseMetadata(process.cwd());

  const buildScannerHealthPayload = () => {
    const exeExists = fs.existsSync(cfg.scanner.readerExePath);
    const mode = cfg.scanner.autoSchedulerEnabled
      ? 'ACTIVE_SCHEDULER'
      : cfg.scanner.syncEnabled
        ? 'STANDBY_MANUAL_ONLY'
        : 'STANDBY_DISABLED';
    return {
      status: 'READY_OR_STANDBY',
      mode,
      syncEnabled: cfg.scanner.syncEnabled,
      autoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
      exePresent: exeExists,
      standbySafeForCutover: !cfg.scanner.autoSchedulerEnabled,
    };
  };

  /**
   * จุดตรวจสอบ Liveness (GET /api/Sam_Att/health/live)
   * ยืนยันว่าโปรเซส Node.js ของ Sam_Att V2 Standalone ทำงานอยู่
   */
  app.get(`${cfg.apiBasePath}/health/live`, (req: Request, res: Response) => {
    const releaseMeta = resolveInstalledRelease();
    res.status(200).json({
      status: 'OK',
      liveness: 'ALIVE',
      service: 'Sam_Att V2 Standalone',
      applicationName: 'Sam_Att V2 Standalone',
      hospitalName: cfg.hospitalName,
      hospitalProvince: cfg.hospitalProvince,
      version: releaseMeta.version,
      releaseChannel: releaseMeta.releaseChannel,
      candidateDesignation: releaseMeta.candidateDesignation,
      releaseId: releaseMeta.releaseId,
      commitHash: releaseMeta.commitShort,
      commitSha: releaseMeta.commitSha,
      releaseSource: releaseMeta.source,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      runtimeNodeVersion: process.version,
      httpsPort: cfg.port,
      requestId: req.requestId,
    });
  });

  /**
   * จุดตรวจสอบสถานะความพร้อมของระบบ (Public Health & Readiness Endpoints:
   * GET /api/Sam_Att/health และ GET /api/Sam_Att/health/ready)
   * ทดสอบการคิวรีฐานข้อมูลจริงด้วย SELECT 1 หากฐานข้อมูลล่มจะตอบกลับ HTTP 503 (FAIL_CLOSED)
   * โดยหาก Scanner อยู่ในโหมด Standby (SCANNER_AUTO_SCHEDULER_ENABLED=false) ระบบหลักยังคงถือว่าพร้อมใช้งาน (OK)
   */
  const handleReadinessAndHealth = async (req: Request, res: Response) => {
    const releaseMeta = resolveInstalledRelease();
    try {
      const check = await dbQuery<{ ok: number }>('SELECT 1 AS ok');
      const dbConnected = check.length > 0;
      const scannerHealth = buildScannerHealthPayload();
      res.status(200).json({
        status: 'OK',
        readiness: 'READY',
        service: 'Sam_Att V2 Standalone',
        applicationName: 'Sam_Att V2 Standalone',
        hospitalName: cfg.hospitalName,
        hospitalProvince: cfg.hospitalProvince,
        version: releaseMeta.version,
        releaseChannel: releaseMeta.releaseChannel,
        candidateDesignation: releaseMeta.candidateDesignation,
        releaseId: releaseMeta.releaseId,
        commitHash: releaseMeta.commitShort,
        commitSha: releaseMeta.commitSha,
        releaseSource: releaseMeta.source,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        dataMode: cfg.dataMode,
        nodeEnv: cfg.nodeEnv,
        isProduction: cfg.nodeEnv === 'production',
        previewModeAvailable: cfg.nodeEnv !== 'production',
        targetNodeEngine: '26.13.1',
        runtimeNodeVersion: process.version,
        httpsPort: cfg.port,
        publicBasePath: cfg.publicBasePath,
        apiBasePath: cfg.apiBasePath,
        centralGatewayUsed: false,
        database: {
          status: dbConnected ? 'CONNECTED' : 'DISCONNECTED',
          connected: dbConnected,
          engine: cfg.dbEngine,
          databaseName: cfg.samAttDb.database,
          readOnlyStartupEnforced: true,
        },
        scanner: scannerHealth,
        featureFlags: {
          scannerSyncEnabled: cfg.scanner.syncEnabled,
          scannerAutoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
          hosofficeLivePushEnabled: cfg.hosofficePush.livePushEnabled,
        },
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      console.error(`[HealthCheck Error][Ref:${req.requestId}]`, err);
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      res.status(503).json({
        status: 'FAIL_CLOSED',
        readiness: 'NOT_READY',
        service: 'Sam_Att V2 Standalone',
        applicationName: 'Sam_Att V2 Standalone',
        version: releaseMeta.version,
        releaseId: releaseMeta.releaseId,
        commitHash: releaseMeta.commitShort,
        commitSha: releaseMeta.commitSha,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        error: 'DB_UNAVAILABLE',
        message: 'ไม่สามารถเชื่อมต่อฐานข้อมูลหลักของระบบได้ในขณะนี้ (Fail-Closed Mode)',
        centralGatewayUsed: false,
        requestId: req.requestId,
      });
    }
  };

  app.get(`${cfg.apiBasePath}/health`, handleReadinessAndHealth);
  app.get(`${cfg.apiBasePath}/health/ready`, handleReadinessAndHealth);
  app.get('/Sam_Att/health', handleReadinessAndHealth);

  // ผูก Router ของทุกโมดูลเข้าภายใต้พาธ /api/Sam_Att
  const apiPrefix = cfg.apiBasePath;
  app.use(apiPrefix, authRouter);         // โมดูลเข้าสู่ระบบและจัดการผู้ใช้
  app.use(apiPrefix, personnelRouter);    // โมดูลทะเบียนบุคลากรและซิงก์ HOSOffice
  app.use(apiPrefix, holidaysRouter);     // โมดูลปฏิทินวันหยุดโรงพยาบาลและขอบเขต (B1)
  app.use(apiPrefix, periodsRouter);      // โมดูลปิดรอบบัญชีเวลาประจำเดือนและล็อกงวด (B8)
  app.use(apiPrefix, shiftsRouter);       // โมดูลแม่แบบกะทำงานและมอบหมายตารางเวร
  app.use(apiPrefix, shiftSubmissionsRouter); // โมดูลส่งและประมวลผลตารางเวรระดับหน่วยงาน (V1.2)
  app.use(apiPrefix, scannersRouter);     // โมดูลเครื่องสแกนและรับข้อมูลสแกนดิบ 6 ฟิลด์
  app.use(apiPrefix, completenessRouter); // โมดูลตรวจสอบความครบถ้วนข้อมูลย้อนหลัง (B3)
  app.use(apiPrefix, effectiveDateRouter); // โมดูลวันเริ่มใช้งานระบบจริง (REQ-04)
  app.use(apiPrefix, attendanceRouter);   // โมดูลตรวจสอบเวลาปฏิบัติงานและ Reprocess
  app.use(apiPrefix, hrWorkCenterRouter); // โมดูลศูนย์ปฏิบัติการ HR รายวัน (B4)
  app.use(apiPrefix, reportsRouter);      // โมดูลรายงานสถิติ 11 ประเภทและส่งออก .xlsx/.csv
  app.use(apiPrefix, hosofficeRouter);    // โมดูลจำลองและส่งข้อมูลกลับ HOSOffice
  app.use(apiPrefix, settingsRouter);     // โมดูลตั้งค่าระบบ บันทึกความปลอดภัย สุขภาพระบบ และอัปเดต
  app.use(apiPrefix, automationRouter);   // โมดูลศูนย์ควบคุมระบบอัตโนมัติ (Central Automation Engine)
  app.use(apiPrefix, notificationsRouter); // โมดูลศูนย์แจ้งเตือนอัจฉริยะ (Notification Center)

  // กรณีเรียก API ที่ไม่มีอยู่ในระบบ ให้ตอบกลับ HTTP 404 แบบ JSON
  app.use(apiPrefix, (req: Request, res: Response) => {
    res.status(404).json({
      error: 'API_ENDPOINT_NOT_FOUND',
      message: `ไม่พบ API Endpoint: ${req.method} ${req.originalUrl}`,
      requestId: req.requestId,
    });
  });

  // เสิร์ฟ favicon.ico แบบ Explicit ทั้ง /favicon.ico และ /Sam_Att/favicon.ico (ไม่ติด Auth และไม่เกิด 404)
  const distDir = path.resolve(process.cwd(), 'dist');
  const sendFavicon = (_req: Request, res: Response) => {
    const distFavicon = path.join(distDir, 'favicon.ico');
    const publicFavicon = path.resolve(process.cwd(), 'public', 'favicon.ico');
    const targetFavicon = fs.existsSync(distFavicon) ? distFavicon : publicFavicon;
    if (!fs.existsSync(targetFavicon)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'image/x-icon');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(targetFavicon);
  };
  app.get('/favicon.ico', sendFavicon);
  app.get('/Sam_Att/favicon.ico', sendFavicon);

  // เสิร์ฟไฟล์หน้าเว็บ Frontend ที่คอมไพล์แล้ว (โฟลเดอร์ dist/) ที่พาธ /Sam_Att/
  if (options?.serveStaticBuild !== false && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use('/Sam_Att', express.static(distDir, { index: 'index.html' }));
    app.use('/', express.static(distDir, { index: 'index.html' }));

    app.get('/Sam_Att/*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });

    app.get(['/shift-submit', '/shift-submit/*'], (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  /**
   * Middleware ดักจับข้อผิดพลาดส่วนกลาง (Global Fail-Closed & Error Sanitization Handler)
   * บันทึกรายละเอียดจริงและ Stack Trace ลง Server Log เท่านั้น ห้ามส่งออกไปให้ Client (แก้ไข P1 ข้อ 14)
   */
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      console.error(`[Unhandled Error After Headers Sent][Ref:${req.requestId}]`, err);
      next(err);
      return;
    }

    if (
      err instanceof DatabaseUnavailableError ||
      err instanceof HolidayDataUnavailableError ||
      err instanceof PeriodLockUnavailableError
    ) {
      console.error(`[Fail-Closed 503][Ref:${req.requestId}] ${err.internalDiagnosticMessage}`);
      res.status(503).json({
        error: err.code,
        message: err.PublicSafeMessage,
        failClosed: true,
        requestId: req.requestId,
      });
      return;
    }

    if (err instanceof ImmutableTableViolationError) {
      res.status(409).json({
        error: err.code,
        message: err.message,
        requestId: req.requestId,
      });
      return;
    }

    const bodyErr = err as { type?: string; status?: number; statusCode?: number };
    if (bodyErr && bodyErr.type === 'entity.too.large') {
      res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'ขนาดข้อมูลคำขอเกินขีดจำกัดที่ระบบอนุญาต (สูงสุด 5MB)',
        requestId: req.requestId,
      });
      return;
    }
    if (err instanceof SyntaxError && (bodyErr.status === 400 || bodyErr.type === 'entity.parse.failed')) {
      res.status(400).json({
        error: 'INVALID_JSON_BODY',
        message: 'รูปแบบข้อมูล JSON ในคำขอไม่ถูกต้อง',
        requestId: req.requestId,
      });
      return;
    }

    console.error(`[Unhandled Server Error][Ref:${req.requestId}]`, err);
    res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: `เกิดข้อผิดพลาดภายในระบบ กรุณาติดต่อผู้ดูแลระบบ (รหัสอ้างอิง: ${req.requestId})`,
      requestId: req.requestId,
    });
  });

  return app;
}
