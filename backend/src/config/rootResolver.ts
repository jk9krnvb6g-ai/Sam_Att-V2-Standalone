/**
 * ============================================================================
 * SAM-DEV V1.4 — Dynamic Application Root Resolver & Private Runtime Inspector
 * ไฟล์: backend/src/config/rootResolver.ts
 * ============================================================================
 * หลักการ "ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD":
 * - รองรับการติดตั้งบนทุก Drive และทุกโฟลเดอร์ รวมถึงพาธที่มีช่องว่าง
 * - ห้าม Hardcode Drive Letter, IP, Credential หรือ Absolute Path ใน Business Logic
 * - ป้องกัน Path Traversal และ Symlink / Junction / Reparse Point ทุกจุด
 * - แยกจัดการ Private Node.js Runtime ภายใน ApplicationRoot\Runtime\Node
 * - รองรับ Read-Only Discovery สำหรับ Legacy Multi-Root Architecture เพื่อย้ายสู่ Unified Root อย่างปลอดภัย
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SOURCE_REPOSITORY_ROOT = path.resolve(MODULE_DIR, '..', '..', '..');

export type ArchitectureLayoutMode = 'SAM_DEV_V1_4_UNIFIED' | 'LEGACY_COMPAT_MULTI_ROOT';

export interface UnifiedApplicationPaths {
  applicationRoot: string;
  layoutMode: ArchitectureLayoutMode;
  appDir: string;
  appFrontendDir: string;
  appBackendDir: string;
  appDependenciesDir: string;
  configDir: string;
  envFilePath: string;
  centralConfigPath: string;
  runtimeDir: string;
  runtimeNodeDir: string;
  runtimeComponentsDir: string;
  serviceDir: string;
  serviceWinswDir: string;
  serviceConfigDir: string;
  certsDir: string;
  dataDir: string;
  stateDir: string;
  automationStateDir: string;
  logsDir: string;
  updateDir: string;
  updateEngineDir: string;
  updateDownloadsDir: string;
  updateReleasesDir: string;
  updateStagingDir: string;
  updateRequestsDir: string;
  updatePolicyDir: string;
  updateHistoryDir: string;
  backupsDir: string;
  backupsAppDir: string;
  backupsDbDir: string;
  backupsFullDir: string;
  toolsDir: string;
  docsDir: string;
  manifestPath: string;
}

export interface PrivateRuntimeStatus {
  privateRuntimeConfigured: boolean;
  privateRuntimePresent: boolean;
  privateNodePath: string | null;
  activeNodePath: string;
  activeNodeVersion: string;
  nodeVersionCompatible: boolean;
  globalPathRequired: boolean;
  productionDependenciesPresent: boolean;
  missingCoreModules: string[];
  scannerSyncCliPresent: boolean;
  scannerTimeCliPresent: boolean;
  osPrerequisitesRequired: string[];
}

export interface LegacyMultiRootDiscoveryItem {
  key: 'app' | 'deployments' | 'backups' | 'installers';
  legacyPath: string;
  exists: boolean;
  isReparsePoint: boolean;
  recommendedTargetSubpath: string;
  notesThai: string;
}

export interface LegacyMultiRootDiscoveryReport {
  discoveredAt: string;
  hasLegacyMultiRootArtifacts: boolean;
  items: LegacyMultiRootDiscoveryItem[];
}

export function isWindowsStylePath(targetPath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(targetPath) || /^\\\\/.test(targetPath);
}

export function joinPlatformPath(basePath: string, ...segments: string[]): string {
  if (isWindowsStylePath(basePath)) {
    return path.win32.join(basePath, ...segments);
  }
  return path.join(basePath, ...segments);
}

export function resolvePlatformPath(basePath: string, targetPath: string): string {
  if (isWindowsStylePath(basePath) || isWindowsStylePath(targetPath)) {
    return path.win32.resolve(basePath, targetPath);
  }
  return path.resolve(basePath, targetPath);
}

/**
 * ตรวจสอบว่า candidatePath อยู่ภายใน baseDir อย่างแท้จริง (ป้องกัน Path Traversal และ Cross-Drive Escape)
 */
export function assertPathWithinBase(baseDir: string, candidatePath: string, label = 'path'): string {
  if (!baseDir || !candidatePath) {
    throw new Error(`INVALID_PATH_BOUNDARY: ${label} must not be empty`);
  }
  const useWin32 = isWindowsStylePath(baseDir) || isWindowsStylePath(candidatePath);
  const resolvedBase = useWin32 ? path.win32.resolve(baseDir) : path.resolve(baseDir);
  const resolvedCandidate = useWin32
    ? path.win32.resolve(resolvedBase, candidatePath)
    : path.resolve(resolvedBase, candidatePath);

  const rel = useWin32
    ? path.win32.relative(resolvedBase.toLowerCase(), resolvedCandidate.toLowerCase())
    : path.relative(resolvedBase, resolvedCandidate);

  if (rel === '') {
    return resolvedCandidate;
  }
  const escaped = useWin32
    ? rel.startsWith('..') || path.win32.isAbsolute(rel)
    : rel.startsWith('..') || path.isAbsolute(rel);

  if (escaped) {
    throw new Error(
      `PATH_TRAVERSAL_REJECTED: ${label} '${candidatePath}' escapes allowed root '${resolvedBase}'`
    );
  }
  return resolvedCandidate;
}

/**
 * ตรวจสอบ Symlink / Junction / Reparse Point ตลอดลำดับชั้นของพาธที่มีอยู่จริงบนดิสก์
 */
export function assertNoSymlinkOrReparsePoint(
  targetPath: string,
  errorCode = 'SYMLINK_OR_REPARSE_FORBIDDEN'
): void {
  if (!targetPath || !targetPath.trim()) return;
  const resolved = path.resolve(targetPath);
  let cursor = resolved;
  const visited = new Set<string>();

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    if (fs.existsSync(cursor)) {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`${errorCode}: Path '${cursor}' is a symbolic link or junction`);
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

/**
 * ค้นหา ApplicationRoot แบบไดนามิกโดยไม่ Hardcode พาธ:
 * 1. ค่า explicitRoot ที่ส่งเข้ามา
 * 2. Environment Variable SAM_ATT_ROOT
 * 3. หาก process ปัจจุบันอยู่ภายใน <ApplicationRoot>/App ให้ย้อนขึ้นไป 1 ระดับ
 * 4. ตรวจหา application-manifest.json ใน CWD หรือ Parent
 * 5. คืนค่า fallbackRoot (หากระบุ) หรือ process.cwd() / SOURCE_REPOSITORY_ROOT
 */
export function resolveApplicationRoot(options?: {
  explicitRoot?: string;
  cwd?: string;
  fallbackRoot?: string;
}): string {
  const explicit = options?.explicitRoot?.trim();
  if (explicit) {
    return isWindowsStylePath(explicit) ? path.win32.normalize(explicit) : path.resolve(explicit);
  }

  const envRoot = process.env.SAM_ATT_ROOT?.trim();
  if (envRoot) {
    return isWindowsStylePath(envRoot) ? path.win32.normalize(envRoot) : path.resolve(envRoot);
  }

  const cwd = path.resolve(options?.cwd || process.cwd());
  const cwdBase = path.basename(cwd);
  if (cwdBase.toLowerCase() === 'app') {
    const parentDir = path.dirname(cwd);
    const parentManifest = path.join(parentDir, 'application-manifest.json');
    const parentConfig = path.join(parentDir, 'Config');
    if (fs.existsSync(parentManifest) || fs.existsSync(parentConfig)) {
      return parentDir;
    }
  }

  if (
    process.env.SAM_ATT_UNIFIED_ROOT?.trim().toLowerCase() === 'true' &&
    fs.existsSync(path.join(cwd, 'application-manifest.json'))
  ) {
    return cwd;
  }

  if (options?.fallbackRoot?.trim()) {
    const fb = options.fallbackRoot.trim();
    return isWindowsStylePath(fb) ? path.win32.normalize(fb) : path.resolve(fb);
  }

  if (fs.existsSync(path.join(cwd, 'application-manifest.json'))) {
    return cwd;
  }

  return cwd;
}

export function resolveUnifiedRootPaths(options?: {
  applicationRoot?: string;
  cwd?: string;
  fallbackRoot?: string;
  forceUnifiedMode?: boolean;
  envOverrides?: {
    appDir?: string;
    configDir?: string;
    logsDir?: string;
    serviceDir?: string;
    certsDir?: string;
    backupDir?: string;
    deploymentsDir?: string;
    automationStateDir?: string;
    runtimeDir?: string;
    dataDir?: string;
    stateDir?: string;
    toolsDir?: string;
    docsDir?: string;
  };
}): UnifiedApplicationPaths {
  const applicationRoot = resolveApplicationRoot({
    explicitRoot: options?.applicationRoot,
    cwd: options?.cwd,
    fallbackRoot: options?.fallbackRoot,
  });

  const ov = options?.envOverrides;
  const manifestPath = joinPlatformPath(applicationRoot, 'application-manifest.json');
  const unifiedUpdateExists = fs.existsSync(joinPlatformPath(applicationRoot, 'Update'));
  const unifiedBackupsExists = fs.existsSync(joinPlatformPath(applicationRoot, 'Backups'));
  const unifiedRuntimeExists = fs.existsSync(joinPlatformPath(applicationRoot, 'Runtime'));
  const unifiedEnvRequested =
    options?.forceUnifiedMode === true ||
    process.env.SAM_ATT_UNIFIED_ROOT?.trim().toLowerCase() === 'true' ||
    process.env.SAM_ATT_ARCHITECTURE?.trim().toLowerCase() === 'v1.4' ||
    Boolean(process.env.SAM_ATT_ROOT?.trim()) ||
    unifiedUpdateExists ||
    unifiedBackupsExists ||
    unifiedRuntimeExists ||
    fs.existsSync(manifestPath);

  const layoutMode: ArchitectureLayoutMode = unifiedEnvRequested
    ? 'SAM_DEV_V1_4_UNIFIED'
    : 'LEGACY_COMPAT_MULTI_ROOT';

  const appDir = ov?.appDir?.trim() || joinPlatformPath(applicationRoot, 'App');
  const configDir = ov?.configDir?.trim() || joinPlatformPath(applicationRoot, 'Config');
  const runtimeDir = ov?.runtimeDir?.trim() || joinPlatformPath(applicationRoot, 'Runtime');
  const serviceDir = ov?.serviceDir?.trim() || joinPlatformPath(applicationRoot, 'Service');
  const certsDir = ov?.certsDir?.trim() || joinPlatformPath(applicationRoot, 'Certs');
  const dataDir = ov?.dataDir?.trim() || joinPlatformPath(applicationRoot, 'Data');
  const stateDir = ov?.stateDir?.trim() || joinPlatformPath(applicationRoot, 'State');
  const logsDir = ov?.logsDir?.trim() || joinPlatformPath(applicationRoot, 'Logs');
  const updateDir = ov?.deploymentsDir?.trim() || joinPlatformPath(applicationRoot, 'Update');
  const backupsDir = ov?.backupDir?.trim() || joinPlatformPath(applicationRoot, 'Backups');
  const toolsDir = ov?.toolsDir?.trim() || joinPlatformPath(applicationRoot, 'Tools');
  const docsDir = ov?.docsDir?.trim() || joinPlatformPath(applicationRoot, 'Docs');

  const appFrontendCandidate = joinPlatformPath(appDir, 'Frontend');
  const appBackendCandidate = joinPlatformPath(appDir, 'Backend');
  const appDepsCandidate = joinPlatformPath(appDir, 'ApplicationDependencies');

  return {
    applicationRoot,
    layoutMode,
    appDir,
    appFrontendDir: fs.existsSync(appFrontendCandidate)
      ? appFrontendCandidate
      : joinPlatformPath(appDir, 'dist'),
    appBackendDir: fs.existsSync(appBackendCandidate)
      ? appBackendCandidate
      : joinPlatformPath(appDir, 'backend'),
    appDependenciesDir: fs.existsSync(appDepsCandidate)
      ? appDepsCandidate
      : joinPlatformPath(appDir, 'node_modules'),
    configDir,
    envFilePath: joinPlatformPath(configDir, '.env'),
    centralConfigPath: joinPlatformPath(configDir, 'application.config.json'),
    runtimeDir,
    runtimeNodeDir: joinPlatformPath(runtimeDir, 'Node'),
    runtimeComponentsDir: joinPlatformPath(runtimeDir, 'RequiredRuntimeComponents'),
    serviceDir,
    serviceWinswDir: joinPlatformPath(serviceDir, 'WinSW'),
    serviceConfigDir: joinPlatformPath(serviceDir, 'ServiceConfiguration'),
    certsDir,
    dataDir,
    stateDir,
    automationStateDir:
      ov?.automationStateDir?.trim() || joinPlatformPath(stateDir, 'automation'),
    logsDir,
    updateDir,
    updateEngineDir: joinPlatformPath(updateDir, 'Engine'),
    updateDownloadsDir: joinPlatformPath(updateDir, 'Downloads'),
    updateReleasesDir: joinPlatformPath(updateDir, 'Releases'),
    updateStagingDir: joinPlatformPath(updateDir, 'Staging'),
    updateRequestsDir: joinPlatformPath(updateDir, 'Requests'),
    updatePolicyDir: joinPlatformPath(updateDir, 'Policy'),
    updateHistoryDir: joinPlatformPath(updateDir, 'History'),
    backupsDir,
    backupsAppDir: joinPlatformPath(backupsDir, 'Application'),
    backupsDbDir: joinPlatformPath(backupsDir, 'Database'),
    backupsFullDir: joinPlatformPath(backupsDir, 'Full'),
    toolsDir,
    docsDir,
    manifestPath,
  };
}

export function isCompatibleNodeVersion(versionStr: string): boolean {
  const clean = versionStr.trim().replace(/^v/i, '');
  const major = Number(clean.split('.')[0]);
  return Number.isInteger(major) && major >= 22 && major < 27;
}

export function inspectPrivateRuntime(paths: UnifiedApplicationPaths): PrivateRuntimeStatus {
  const winNodeExe = joinPlatformPath(paths.runtimeNodeDir, 'node.exe');
  const posixNodeBin = joinPlatformPath(paths.runtimeNodeDir, 'node');
  const configuredNodeEnv = process.env.SAM_ATT_RUNTIME_NODE_PATH?.trim() || '';

  let privateNodePath: string | null = null;
  if (configuredNodeEnv && fs.existsSync(configuredNodeEnv)) {
    privateNodePath = configuredNodeEnv;
  } else if (fs.existsSync(winNodeExe)) {
    privateNodePath = winNodeExe;
  } else if (fs.existsSync(posixNodeBin)) {
    privateNodePath = posixNodeBin;
  }

  const requiredModules = ['express', 'mysql2', 'dotenv', 'tsx'];
  const missingCoreModules: string[] = [];
  for (const modName of requiredModules) {
    const modDirApp = joinPlatformPath(paths.appDir, 'node_modules', modName);
    const modDirV14 = joinPlatformPath(paths.appDependenciesDir, modName);
    const modDirRepo = path.join(SOURCE_REPOSITORY_ROOT, 'node_modules', modName);
    if (!fs.existsSync(modDirApp) && !fs.existsSync(modDirV14) && !fs.existsSync(modDirRepo)) {
      missingCoreModules.push(modName);
    }
  }

  const scannerSyncCandidates = [
    joinPlatformPath(paths.appDir, 'ScannerReader', 'ScannerSyncCli.exe'),
    path.join(SOURCE_REPOSITORY_ROOT, 'ScannerReader', 'ScannerSyncCli.exe'),
  ];
  const scannerTimeCandidates = [
    joinPlatformPath(paths.appDir, 'ScannerReader', 'ScannerTimeCli.exe'),
    path.join(SOURCE_REPOSITORY_ROOT, 'ScannerReader', 'ScannerTimeCli.exe'),
  ];

  const scannerSyncCliPresent = scannerSyncCandidates.some((p) => fs.existsSync(p));
  const scannerTimeCliPresent = scannerTimeCandidates.some((p) => fs.existsSync(p));

  const osPrerequisitesRequired = [
    'Windows PowerShell 5.1 or newer',
    '.NET 10.0 Desktop/Runtime (x86) for ScannerTimeCli.exe & legacy ZK SDK',
    'WinSW service wrapper inside Service\\WinSW (isolated to SamAttV2Standalone)',
  ];

  return {
    privateRuntimeConfigured: Boolean(configuredNodeEnv || fs.existsSync(paths.runtimeNodeDir)),
    privateRuntimePresent: Boolean(privateNodePath),
    privateNodePath,
    activeNodePath: process.execPath,
    activeNodeVersion: process.version,
    nodeVersionCompatible: isCompatibleNodeVersion(process.version),
    globalPathRequired: !privateNodePath,
    productionDependenciesPresent: missingCoreModules.length === 0,
    missingCoreModules,
    scannerSyncCliPresent,
    scannerTimeCliPresent,
    osPrerequisitesRequired,
  };
}

/**
 * ตรวจสอบตำแหน่งติดตั้ง Legacy Multi-Root แบบ Read-Only โดยไม่แตะต้องหรือลบไฟล์เดิม
 */
export function discoverLegacyMultiRoots(customCandidates?: {
  appRoot?: string;
  deploymentsDir?: string;
  backupsDir?: string;
  installersDir?: string;
}): LegacyMultiRootDiscoveryReport {
  const candidates: Array<{
    key: 'app' | 'deployments' | 'backups' | 'installers';
    legacyPath: string;
    recommendedTargetSubpath: string;
    notesThai: string;
  }> = [
    {
      key: 'app',
      legacyPath: customCandidates?.appRoot || 'D:\\WebApps\\Sam_Att',
      recommendedTargetSubpath: 'App / Config / Certs / Logs / Service',
      notesThai: 'โครงสร้าง Application เดิม คงค่า Config และ Certs ใน Root เดียวกัน',
    },
    {
      key: 'deployments',
      legacyPath: customCandidates?.deploymentsDir || 'D:\\Deployments\\Sam_Att',
      recommendedTargetSubpath: 'Update\\ + State\\automation',
      notesThai: 'ย้ายคิวคำขออัปเดต, staging, approved-releases policy และสถานะ automation เข้า ApplicationRoot\\Update และ State',
    },
    {
      key: 'backups',
      legacyPath: customCandidates?.backupsDir || 'D:\\Backups\\Sam_Att',
      recommendedTargetSubpath: 'Backups\\Application + Backups\\Database + Backups\\Full',
      notesThai: 'ย้าย Application Snapshot และ Database Backup มาไว้ใต้ ApplicationRoot\\Backups (หรือใช้เป็น External NAS ได้)',
    },
    {
      key: 'installers',
      legacyPath: customCandidates?.installersDir || 'D:\\Installers\\Sam_Att',
      recommendedTargetSubpath: 'Update\\Downloads + Tools',
      notesThai: 'ย้ายไฟล์แพ็กเกจติดตั้งแบบออฟไลน์และเครื่องมือเสริมเข้ามาใน Update\\Downloads และ Tools',
    },
  ];

  const items: LegacyMultiRootDiscoveryItem[] = candidates.map((entry) => {
    let exists = false;
    let isReparsePoint = false;
    try {
      if (fs.existsSync(entry.legacyPath)) {
        exists = true;
        isReparsePoint = fs.lstatSync(entry.legacyPath).isSymbolicLink();
      }
    } catch {
      exists = false;
    }
    return {
      key: entry.key,
      legacyPath: entry.legacyPath,
      exists,
      isReparsePoint,
      recommendedTargetSubpath: entry.recommendedTargetSubpath,
      notesThai: entry.notesThai,
    };
  });

  return {
    discoveredAt: new Date().toISOString(),
    hasLegacyMultiRootArtifacts: items.some((i) => i.key !== 'app' && i.exists),
    items,
  };
}
