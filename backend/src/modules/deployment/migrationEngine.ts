/**
 * ============================================================================
 * SAM-DEV V1.4 — Legacy Multi-Root Discovery & Non-Destructive Migration Planner
 * ไฟล์: backend/src/modules/deployment/migrationEngine.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - สำรวจโครงสร้าง Multi-Root เดิม (D:\WebApps\Sam_Att, D:\Deployments\Sam_Att, D:\Backups\Sam_Att, D:\Installers\Sam_Att)
 * - สร้างแผน Migration สู่ Unified Root (<ApplicationRoot>) แบบ Dry-Run (Read-Only)
 * - ยืนยันหลักความปลอดภัย: COPY -> CONFIGURE -> REGISTER -> START (ไม่ลบไฟล์เดิม และห้ามรัน 2 Service พร้อมกันบนฐานข้อมูลจริง)
 */
import path from 'path';
import {
  discoverLegacyMultiRoots,
  resolveUnifiedRootPaths,
  type LegacyMultiRootDiscoveryReport,
} from '../../config/rootResolver.ts';

export interface MigrationPlanStep {
  stepNumber: number;
  phase: 'DISCOVER' | 'COPY' | 'CONFIGURE' | 'REGISTER' | 'START' | 'VERIFY';
  titleThai: string;
  sourcePath: string;
  targetPath: string;
  destructive: false;
}

export interface UnifiedMigrationPlanReport {
  checkedAt: string;
  readOnly: true;
  dryRunOnly: true;
  targetApplicationRoot: string;
  discovery: LegacyMultiRootDiscoveryReport;
  steps: MigrationPlanStep[];
  singleInstanceWarningsThai: string[];
  cliCommands: {
    discoverLegacy: string;
    dryRunPlan: string;
    executeLegacyToUnified: string;
    serverExport: string;
    serverImport: string;
  };
}

export function buildLegacyToUnifiedMigrationPlan(options?: {
  targetRoot?: string;
  customLegacyCandidates?: {
    appRoot?: string;
    deploymentsDir?: string;
    backupsDir?: string;
    installersDir?: string;
  };
}): UnifiedMigrationPlanReport {
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options?.targetRoot,
    forceUnifiedMode: true,
  });
  const discovery = discoverLegacyMultiRoots(options?.customLegacyCandidates);

  const byKey = new Map(discovery.items.map((item) => [item.key, item]));
  const appLegacy = byKey.get('app')?.legacyPath || 'D:\\WebApps\\Sam_Att';
  const depLegacy = byKey.get('deployments')?.legacyPath || 'D:\\Deployments\\Sam_Att';
  const bakLegacy = byKey.get('backups')?.legacyPath || 'D:\\Backups\\Sam_Att';
  const insLegacy = byKey.get('installers')?.legacyPath || 'D:\\Installers\\Sam_Att';

  const joinTarget = (sub: string) =>
    /^[A-Za-z]:[\\/]/.test(paths.applicationRoot)
      ? path.win32.join(paths.applicationRoot, sub)
      : path.join(paths.applicationRoot, sub);

  const steps: MigrationPlanStep[] = [
    {
      stepNumber: 1,
      phase: 'DISCOVER',
      titleThai: 'สำรวจโครงสร้าง Legacy Multi-Root และตรวจสอบพอร์ต/เซอร์วิสเดิม (Read-Only)',
      sourcePath: `${appLegacy} | ${depLegacy}`,
      targetPath: paths.applicationRoot,
      destructive: false,
    },
    {
      stepNumber: 2,
      phase: 'COPY',
      titleThai: 'คัดลอก Application, Config และ Certs มายัง Unified Root (ไม่ลบต้นฉบับ)',
      sourcePath: appLegacy,
      targetPath: `${joinTarget('App')} + ${joinTarget('Config')} + ${joinTarget('Certs')}`,
      destructive: false,
    },
    {
      stepNumber: 3,
      phase: 'COPY',
      titleThai: 'คัดลอกคิวคำขออัปเดตและ approved-releases.json มายัง Update\\Policy และ Update\\History',
      sourcePath: depLegacy,
      targetPath: `${joinTarget('Update')} + ${joinTarget('State')}`,
      destructive: false,
    },
    {
      stepNumber: 4,
      phase: 'COPY',
      titleThai: 'คัดลอกฐานข้อมูลสำรองและตัวติดตั้งออฟไลน์มายัง Backups\\ และ Update\\Downloads',
      sourcePath: `${bakLegacy} | ${insLegacy}`,
      targetPath: `${joinTarget('Backups')} + ${joinTarget('Update\\Downloads')}`,
      destructive: false,
    },
    {
      stepNumber: 5,
      phase: 'CONFIGURE',
      titleThai: 'สร้าง Config\\.env, application.config.json และ Render WinSW XML แบบ Relative Root',
      sourcePath: joinTarget('Config'),
      targetPath: joinTarget('Service\\ServiceConfiguration\\winsw-sam-att.xml'),
      destructive: false,
    },
    {
      stepNumber: 6,
      phase: 'REGISTER',
      titleThai: 'หยุด Legacy Service ชั่วคราวก่อนลงทะเบียน SamAttV2Standalone ภายใต้ Root ใหม่',
      sourcePath: 'SamAttV2Standalone (Legacy)',
      targetPath: `SamAttV2Standalone (${paths.applicationRoot})`,
      destructive: false,
    },
    {
      stepNumber: 7,
      phase: 'START',
      titleThai: 'เริ่มบริการ SamAttV2Standalone จาก Unified Root และทดสอบ /api/Sam_Att/health',
      sourcePath: joinTarget('Service'),
      targetPath: 'HTTPS /api/Sam_Att/health + HealthCheck.ps1',
      destructive: false,
    },
  ];

  return {
    checkedAt: new Date().toISOString(),
    readOnly: true,
    dryRunOnly: true,
    targetApplicationRoot: paths.applicationRoot,
    discovery,
    steps,
    singleInstanceWarningsThai: [
      'ห้ามรัน Sam_Att V2 ทั้งโครงสร้างเก่า (Multi-Root) และโครงสร้างใหม่ (Unified Root) พร้อมกันบนฐานข้อมูลจริงเด็ดขาด',
      'ขั้นตอน COPY จะไม่ลบไฟล์ใน D:\\WebApps\\Sam_Att, D:\\Deployments\\Sam_Att, D:\\Backups\\Sam_Att หรือ D:\\Installers\\Sam_Att เพื่อรองรับการ Rollback กลับระบบเดิมได้ทันที',
      'การ Cutover จริงต้องดำเนินการผ่าน PowerShell (Migrate.ps1 -Mode LegacyToUnified) โดยผู้ดูแลระบบเท่านั้น',
    ],
    cliCommands: {
      discoverLegacy: '.\\Migrate.ps1 -Mode DiscoverLegacy',
      dryRunPlan: `.\\Migrate.ps1 -Mode LegacyToUnified -TargetRoot "${paths.applicationRoot}" -DryRun`,
      executeLegacyToUnified: `.\\Migrate.ps1 -Mode LegacyToUnified -TargetRoot "${paths.applicationRoot}" -ConfirmCutover`,
      serverExport: '.\\Migrate.ps1 -Mode ServerExport -BundlePath "<ExportFile.zip>"',
      serverImport: `.\\Migrate.ps1 -Mode ServerImport -BundlePath "<ExportFile.zip>" -TargetRoot "${paths.applicationRoot}" -ConfirmCutover`,
    },
  };
}
