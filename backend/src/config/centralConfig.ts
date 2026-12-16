/**
 * ============================================================================
 * SAM-DEV V1.4 — Central Configuration Loader, Schema Validator & Secret Guard
 * ไฟล์: backend/src/config/centralConfig.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - รวมศูนย์การตั้งค่าทั้ง 17 หมวดภายใต้ Config Directory (<ApplicationRoot>\Config)
 * - ตรวจสอบ Schema Validation และแยก Secret ออกจากค่าที่ไม่เป็นความลับ
 * - ห้ามส่ง Secret (รหัสผ่านฐานข้อมูล, JWT_SECRET, GITHUB_TOKEN, Backup Key) ไปยัง Frontend เด็ดขาด
 * - รองรับ Backward Compatibility และการปรับปรุงค่าที่ไม่เป็นความลับโดยไม่เขียนทับค่าผู้ดูแลโดยพลการ
 */
import fs from 'fs';
import path from 'path';
import {
  loadConfig,
  maskTokenHint,
  resolveDotEnvFilePath,
  validateTlsCertificatePair,
  type AppConfig,
} from './env.ts';
import {
  assertNoSymlinkOrReparsePoint,
  assertPathWithinBase,
  inspectPrivateRuntime,
  resolveUnifiedRootPaths,
  type PrivateRuntimeStatus,
  type UnifiedApplicationPaths,
} from './rootResolver.ts';

export interface CentralApplicationConfigFile {
  schemaVersion: 1;
  architectureStandard: 'SAM-DEV V1.4';
  application: {
    name: string;
    publicBasePath: string;
    apiBasePath: string;
    timezone: string;
    dataMode: 'REAL' | 'DEMO';
  };
  server: {
    host: string;
    httpsPort: number;
    windowsServiceName: string;
  };
  database: {
    engine: 'mysql' | 'sqlite_sandbox';
    host: string;
    port: number;
    name: string;
    backupTool: string;
    dumpExecutablePath?: string;
    clientExecutablePath?: string;
  };
  hosoffice: {
    host: string;
    port: number;
    database: string;
    hrPersonTable: string;
    livePushEnabled: boolean;
  };
  scanner: {
    syncEnabled: boolean;
    autoSchedulerEnabled: boolean;
    syncDays: number;
    maxRangeDays: number;
    timeToleranceSeconds: number;
  };
  tls: {
    certRelativePath: string;
    keyRelativePath: string;
  };
  backup: {
    retentionCount: number;
    externalDestination: string;
    encryptionEnabled: boolean;
    encryptionAlgorithm: 'aes-256-gcm';
    encryptionKeyRelativePath: string;
    outdatedThresholdHours: number;
  };
  update: {
    autoUpdate: false;
    webUpdateEnabled: boolean;
    channels: Array<'GITHUB_RELEASE' | 'ZIP_UPLOAD' | 'LOCAL_PACKAGE'>;
    maxUploadMb: number;
    requireDetachedTrustAnchor: boolean;
  };
  github: {
    repository: string;
    branch: string;
    apiTimeoutMs: number;
    cacheTtlMs: number;
  };
  logging: {
    level: 'info' | 'warn' | 'error' | 'debug';
    retentionDays: number;
    redactSecrets: true;
  };
  automation: {
    attendanceWindowDays: number;
    schedulerPaused: boolean;
  };
  monitoring: {
    samMonitorEnabled: boolean;
    endpointPath: string;
    independentOperation: true;
  };
  security: {
    sessionTtlMinutes: number;
    authRateLimitWindowMinutes: number;
    authRateLimitMaxAttempts: number;
    crossApplicationIsolation: true;
  };
}

export interface CentralConfigurationValidationReport {
  valid: boolean;
  checkedAt: string;
  architectureStandard: 'SAM-DEV V1.4';
  envFilePath: string;
  envFilePresent: boolean;
  centralConfigPath: string;
  centralConfigPresent: boolean;
  errors: string[];
  warnings: string[];
}

export interface SanitizedCentralConfigurationView {
  architectureStandard: 'SAM-DEV V1.4';
  applicationName: string;
  applicationRoot: string;
  layoutMode: UnifiedApplicationPaths['layoutMode'];
  paths: UnifiedApplicationPaths;
  privateRuntime: PrivateRuntimeStatus;
  validation: CentralConfigurationValidationReport;
  domains: {
    application: CentralApplicationConfigFile['application'];
    server: CentralApplicationConfigFile['server'];
    database: CentralApplicationConfigFile['database'] & {
      user: string;
      passwordConfigured: boolean;
      dumpExecutablePath: string;
      clientExecutablePath: string;
    };
    hosoffice: CentralApplicationConfigFile['hosoffice'] & {
      readUser: string;
      readPasswordConfigured: boolean;
      pushWriteUser: string;
      pushWritePasswordConfigured: boolean;
      targetTableConfigured: boolean;
    };
    scanner: CentralApplicationConfigFile['scanner'] & {
      readerExePath: string;
      timeCliExePath: string;
      ingestTokenConfigured: boolean;
    };
    tls: {
      certPath: string;
      keyPath: string;
      certificateValid: boolean;
      validTo: string | null;
      errors: string[];
    };
    backup: CentralApplicationConfigFile['backup'] & {
      resolvedBackupDir: string;
      encryptionKeyConfigured: boolean;
    };
    update: CentralApplicationConfigFile['update'] & {
      resolvedUpdateDir: string;
    };
    github: CentralApplicationConfigFile['github'] & {
      tokenConfigured: boolean;
      tokenMaskedHint: string | null;
    };
    logging: CentralApplicationConfigFile['logging'] & {
      resolvedLogsDir: string;
    };
    automation: CentralApplicationConfigFile['automation'] & {
      resolvedStateDir: string;
    };
    monitoring: CentralApplicationConfigFile['monitoring'];
    security: CentralApplicationConfigFile['security'] & {
      jwtSecretConfigured: boolean;
    };
  };
}

function readOptionalCentralConfigJson(filePath: string): Partial<CentralApplicationConfigFile> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    assertNoSymlinkOrReparsePoint(filePath, 'CONFIG_SYMLINK_FORBIDDEN');
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Partial<CentralApplicationConfigFile>;
  } catch {
    return null;
  }
}

export function loadCentralConfiguration(options?: {
  applicationRoot?: string;
  forceUnifiedMode?: boolean;
}): SanitizedCentralConfigurationView {
  const cfg: AppConfig = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options?.applicationRoot || cfg.paths.samAttRoot,
    forceUnifiedMode: options?.forceUnifiedMode,
    envOverrides: {
      appDir: cfg.paths.appDir,
      configDir: cfg.paths.configDir,
      logsDir: cfg.paths.logsDir,
      serviceDir: cfg.paths.serviceDir,
      certsDir: cfg.paths.certsDir,
      backupDir: cfg.paths.backupDir,
      deploymentsDir: cfg.paths.deploymentsDir,
      automationStateDir: process.env.SAM_ATT_AUTOMATION_STATE_DIR,
    },
  });

  const envFilePath = resolveDotEnvFilePath();
  const envFilePresent = fs.existsSync(envFilePath);
  const centralJson = readOptionalCentralConfigJson(paths.centralConfigPath);
  const privateRuntime = inspectPrivateRuntime(paths);
  const tlsCheck = validateTlsCertificatePair(cfg.tlsCertPath, cfg.tlsKeyPath);

  const backupEncryptionEnabled =
    process.env.SAM_ATT_BACKUP_ENCRYPTION_ENABLED?.trim().toLowerCase() === 'false'
      ? false
      : centralJson?.backup?.encryptionEnabled ?? true;

  const externalDest =
    process.env.SAM_ATT_EXTERNAL_BACKUP_DIR?.trim() ||
    centralJson?.backup?.externalDestination?.trim() ||
    '';

  const backupKeyPath =
    process.env.SAM_ATT_BACKUP_ENCRYPTION_KEY_PATH?.trim() ||
    path.join(paths.certsDir, 'backup-archive.key');

  const backupKeyConfigured =
    Boolean(process.env.SAM_ATT_BACKUP_ENCRYPTION_KEY?.trim()) ||
    fs.existsSync(backupKeyPath);

  const retentionCount = Math.max(
    1,
    Math.min(
      365,
      Number(process.env.SAM_ATT_BACKUP_RETENTION_COUNT || centralJson?.backup?.retentionCount || 10)
    )
  );

  const samMonitorEnabled =
    process.env.SAM_MONITOR_ENABLED?.trim().toLowerCase() === 'false'
      ? false
      : centralJson?.monitoring?.samMonitorEnabled ?? true;

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    errors.push(`INVALID_PORT: พอร์ต ${cfg.port} ไม่อยู่ในช่วง 1-65535`);
  }
  if (!privateRuntime.nodeVersionCompatible) {
    errors.push(
      `INCOMPATIBLE_NODE_VERSION: Node.js ${privateRuntime.activeNodeVersion} อยู่นอกช่วง >=22.0.0 <27.0.0`
    );
  }
  if (!privateRuntime.privateRuntimePresent) {
    warnings.push(
      `PRIVATE_RUNTIME_NOT_BUNDLED: ยังไม่พบ Private Node.js ใน ${paths.runtimeNodeDir} (ใช้งาน OS Node ปัจจุบันแทน)`
    );
  }
  if (!privateRuntime.productionDependenciesPresent) {
    warnings.push(
      `MISSING_CORE_DEPENDENCIES: ไม่พบโมดูล ${privateRuntime.missingCoreModules.join(', ')}`
    );
  }
  if (cfg.nodeEnv === 'production') {
    if (!cfg.auth.jwtSecretExplicitlyConfigured) {
      errors.push('MISSING_JWT_SECRET: โหมด Production ต้องกำหนด JWT_SECRET อย่างปลอดภัย');
    }
    if (!tlsCheck.valid) {
      errors.push(...tlsCheck.errors);
    }
  } else if (!tlsCheck.valid) {
    warnings.push('TLS_CERT_NOT_PROVISIONED: ยังไม่มีใบรับรอง TLS ใช้งาน (รองรับเฉพาะ non-production)');
  }
  if (!envFilePresent) {
    warnings.push(`ENV_FILE_MISSING: ยังไม่พบไฟล์ ${envFilePath}`);
  }

  return {
    architectureStandard: 'SAM-DEV V1.4',
    applicationName: centralJson?.application?.name || 'Sam_Att V2 Standalone',
    applicationRoot: paths.applicationRoot,
    layoutMode: paths.layoutMode,
    paths,
    privateRuntime,
    validation: {
      valid: errors.length === 0,
      checkedAt: new Date().toISOString(),
      architectureStandard: 'SAM-DEV V1.4',
      envFilePath,
      envFilePresent,
      centralConfigPath: paths.centralConfigPath,
      centralConfigPresent: Boolean(centralJson),
      errors,
      warnings,
    },
    domains: {
      application: {
        name: centralJson?.application?.name || 'Sam_Att V2 Standalone',
        publicBasePath: cfg.publicBasePath,
        apiBasePath: cfg.apiBasePath,
        timezone: centralJson?.application?.timezone || 'Asia/Bangkok',
        dataMode: cfg.dataMode,
      },
      server: {
        host: cfg.host,
        httpsPort: cfg.port,
        windowsServiceName:
          process.env.SAM_ATT_SERVICE_NAME?.trim() ||
          centralJson?.server?.windowsServiceName ||
          'SamAttV2Standalone',
      },
      database: {
        engine: cfg.dbEngine,
        host: cfg.samAttDb.host,
        port: cfg.samAttDb.port,
        name: cfg.samAttDb.database,
        backupTool: centralJson?.database?.backupTool || 'mariadb-dump',
        dumpExecutablePath:
          process.env.SAM_ATT_DB_DUMP_PATH?.trim() ||
          centralJson?.database?.dumpExecutablePath?.trim() ||
          '',
        clientExecutablePath:
          process.env.SAM_ATT_DB_CLIENT_PATH?.trim() ||
          centralJson?.database?.clientExecutablePath?.trim() ||
          '',
        user: cfg.samAttDb.user,
        passwordConfigured: Boolean(cfg.samAttDb.password && cfg.samAttDb.password !== 'CHANGE_ME'),
      },
      hosoffice: {
        host: cfg.hosofficeDb.host,
        port: cfg.hosofficeDb.port,
        database: cfg.hosofficeDb.database,
        hrPersonTable: cfg.hosofficeDb.hrPersonTable,
        livePushEnabled: cfg.hosofficePush.livePushEnabled,
        readUser: cfg.hosofficeDb.user,
        readPasswordConfigured: Boolean(
          cfg.hosofficeDb.password && cfg.hosofficeDb.password !== 'CHANGE_ME'
        ),
        pushWriteUser: cfg.hosofficeDb.pushWriteUser,
        pushWritePasswordConfigured: Boolean(
          cfg.hosofficeDb.pushWritePassword && cfg.hosofficeDb.pushWritePassword !== 'CHANGE_ME'
        ),
        targetTableConfigured: Boolean(cfg.hosofficePush.targetTable),
      },
      scanner: {
        syncEnabled: cfg.scanner.syncEnabled,
        autoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
        syncDays: cfg.scanner.syncDays,
        maxRangeDays: cfg.scanner.maxRangeDays,
        timeToleranceSeconds: cfg.scanner.timeToleranceSeconds,
        readerExePath: cfg.scanner.readerExePath,
        timeCliExePath: cfg.scanner.timeCliExePath,
        ingestTokenConfigured: cfg.scanner.ingestTokenExplicitlyConfigured,
      },
      tls: {
        certPath: cfg.tlsCertPath,
        keyPath: cfg.tlsKeyPath,
        certificateValid: tlsCheck.valid,
        validTo: tlsCheck.validTo || null,
        errors: tlsCheck.errors,
      },
      backup: {
        retentionCount,
        externalDestination: externalDest,
        encryptionEnabled: backupEncryptionEnabled,
        encryptionAlgorithm: 'aes-256-gcm',
        encryptionKeyRelativePath:
          centralJson?.backup?.encryptionKeyRelativePath || 'Certs/backup-archive.key',
        outdatedThresholdHours: Math.max(
          1,
          Number(centralJson?.backup?.outdatedThresholdHours || 48)
        ),
        resolvedBackupDir: paths.backupsDir,
        encryptionKeyConfigured: backupKeyConfigured,
      },
      update: {
        autoUpdate: false,
        webUpdateEnabled: cfg.deployment.webUpdateEnabled,
        channels: ['GITHUB_RELEASE', 'ZIP_UPLOAD', 'LOCAL_PACKAGE'],
        maxUploadMb: Math.max(10, Math.min(1024, Number(centralJson?.update?.maxUploadMb || 512))),
        requireDetachedTrustAnchor: centralJson?.update?.requireDetachedTrustAnchor ?? true,
        resolvedUpdateDir: paths.updateDir,
      },
      github: {
        repository: cfg.github.repo,
        branch: cfg.github.branch,
        apiTimeoutMs: cfg.github.timeoutMs,
        cacheTtlMs: cfg.github.cacheTtlMs,
        tokenConfigured: cfg.github.tokenConfigured,
        tokenMaskedHint: cfg.github.tokenConfigured ? maskTokenHint(cfg.github.token) : null,
      },
      logging: {
        level: (centralJson?.logging?.level || 'info') as 'info' | 'warn' | 'error' | 'debug',
        retentionDays: Math.max(7, Number(centralJson?.logging?.retentionDays || 30)),
        redactSecrets: true,
        resolvedLogsDir: paths.logsDir,
      },
      automation: {
        attendanceWindowDays: Math.max(
          1,
          Math.min(7, Number(process.env.SAM_ATT_AUTOMATION_ATTENDANCE_WINDOW_DAYS || 2))
        ),
        schedulerPaused: Boolean(centralJson?.automation?.schedulerPaused),
        resolvedStateDir: paths.automationStateDir,
      },
      monitoring: {
        samMonitorEnabled,
        endpointPath: `${cfg.apiBasePath}/monitoring/sam-monitor`,
        independentOperation: true,
      },
      security: {
        sessionTtlMinutes: cfg.auth.sessionTtlMinutes,
        authRateLimitWindowMinutes: cfg.auth.rateLimitWindowMinutes,
        authRateLimitMaxAttempts: cfg.auth.rateLimitMaxAttempts,
        crossApplicationIsolation: true,
        jwtSecretConfigured: cfg.auth.jwtSecretExplicitlyConfigured,
      },
    },
  };
}

/**
 * บันทึกการตั้งค่าที่ไม่ใช่ความลับ (Non-Secret Configuration) ลงใน Config/application.config.json
 * โดยไม่อนุญาตให้เก็บ Secret หรือเขียนทับไฟล์นอก Config Directory
 */
export function saveNonSecretCentralConfig(
  targetConfigDir: string,
  patch: {
    backup?: { retentionCount?: number; externalDestination?: string; encryptionEnabled?: boolean };
    monitoring?: { samMonitorEnabled?: boolean };
    logging?: { level?: 'info' | 'warn' | 'error' | 'debug'; retentionDays?: number };
  }
): { configPath: string; savedAt: string } {
  const resolvedDir = path.resolve(targetConfigDir);
  assertNoSymlinkOrReparsePoint(resolvedDir, 'CONFIG_SYMLINK_FORBIDDEN');
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o750 });
  }
  const targetFile = assertPathWithinBase(resolvedDir, 'application.config.json', 'centralConfig');
  assertNoSymlinkOrReparsePoint(targetFile, 'CONFIG_SYMLINK_FORBIDDEN');

  const existing = readOptionalCentralConfigJson(targetFile) || {};
  const nextDoc = {
    schemaVersion: 1,
    architectureStandard: 'SAM-DEV V1.4',
    ...existing,
    backup: {
      retentionCount: 10,
      externalDestination: '',
      encryptionEnabled: true,
      encryptionAlgorithm: 'aes-256-gcm',
      encryptionKeyRelativePath: 'Certs/backup-archive.key',
      outdatedThresholdHours: 48,
      ...(existing.backup || {}),
      ...(patch.backup || {}),
    },
    monitoring: {
      samMonitorEnabled: true,
      endpointPath: '/api/Sam_Att/monitoring/sam-monitor',
      independentOperation: true,
      ...(existing.monitoring || {}),
      ...(patch.monitoring || {}),
    },
    logging: {
      level: 'info',
      retentionDays: 30,
      redactSecrets: true,
      ...(existing.logging || {}),
      ...(patch.logging || {}),
    },
  };

  // Enforce strict invariant: autoUpdate must ALWAYS remain false
  if (nextDoc.update && typeof nextDoc.update === 'object') {
    nextDoc.update.autoUpdate = false;
  }

  const tmpFile = `${targetFile}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextDoc, null, 2) + '\n', { encoding: 'utf8', mode: 0o640 });
  fs.renameSync(tmpFile, targetFile);
  return {
    configPath: targetFile,
    savedAt: new Date().toISOString(),
  };
}
