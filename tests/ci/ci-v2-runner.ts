/**
 * ============================================================================
 * Master CI Refactor V2.0 - Parallel Failure-Collection Runner, Dependency Graph,
 * Focused Retest Engine, Consolidated Reporter & Strict Final Quality Gate
 * File: tests/ci/ci-v2-runner.ts
 * ============================================================================
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VALID_CI_TEST_STATUSES = ['PASS', 'FAIL', 'BLOCKED', 'SKIPPED', 'NOT_VERIFIED', 'NOT_APPLICABLE'] as const;
export type CiTestStatus = (typeof VALID_CI_TEST_STATUSES)[number];

export const VALID_CI_SCOPES = ['app-deploy', 'database', 'full'] as const;
export type CiScope = (typeof VALID_CI_SCOPES)[number];

export interface CiTestResultRecord {
  testId: string;
  testName: string;
  testGroup: string;
  status: CiTestStatus;
  mandatory: boolean;
  durationMs: number;
  commitSha: string;
  artifactSha256: string;
  dependencyIds: string[];
  errorCode: string | null;
  errorMessage: string | null;
  expectedResult: string;
  actualResult: string;
  diagnosticLogPath: string | null;
  sourceLocation: string;
  reproductionCommand: string;
  sharedRootCauseGroup: string | null;
}

export interface CiConsolidatedSummary {
  schemaVersion: 1;
  generatedAt: string;
  mode: 'diagnostic-collect-all' | 'focused-retest' | 'final-release-acceptance';
  ciScope: CiScope;
  commitSha: string;
  artifactSha256: string;
  buildConfigHash: string;
  totalDurationMs: number;
  sequentialBaselineEstimateMs: number;
  parallelSpeedupFactor: number;
  invalidatedPreviousResults: boolean;
  invalidationReason: string | null;
  releasePublicationAllowed: boolean;
  qualityGate: {
    passed: boolean;
    reasonCode: string | null;
    blockingStatuses: CiTestStatus[];
    missingMandatoryIds: string[];
    failedMandatoryIds: string[];
    blockedMandatoryIds: string[];
    skippedMandatoryIds: string[];
    notVerifiedMandatoryIds: string[];
    notApplicableMandatoryIds: string[];
    invalidNotApplicableMandatoryIds: string[];
  };
  counts: {
    total: number;
    pass: number;
    fail: number;
    blocked: number;
    skipped: number;
    notVerified: number;
    notApplicable: number;
  };
  rootCauseGroups: Array<{
    rootCauseGroup: string;
    errorCodes: string[];
    affectedTestIds: string[];
    count: number;
  }>;
  results: CiTestResultRecord[];
}

export interface CatalogTestDefinition {
  testId: string;
  testName: string;
  testGroup: string;
  mandatory: boolean;
  dependencyIds: string[];
  expectedResult: string;
  sourceLocation: string;
  reproductionCommand: string;
  platformRequirement: 'any' | 'win32_ps51' | 'mariadb';
  estimatedSequentialMs: number;
  testFile?: string;
  fastEligible?: boolean;
}

export const CI_V2_TEST_GROUPS = [
  'app-business-logic',
  'ts-lint-frontend-build',
  'powershell-compatibility',
  'security-approved-release',
  'git-ancestry-provenance',
  'scanner-integrity',
  'package-integrity',
  'dryrun-contracts',
  'path-b-staging',
  'winsw-lifecycle',
  'sqlite-migrations',
  'mariadb-migrations',
  'backup-restore',
  'rollback-recovery',
  'concurrency-locking',
  'service-isolation',
  'legacy-updater-compat',
  'negative-acceptance',
] as const;

export const CI_V2_CATALOG: CatalogTestDefinition[] = [
  {
    testId: 'BUILD-01',
    testName: 'TypeScript Typecheck & Lint (tsc --noEmit)',
    testGroup: 'ts-lint-frontend-build',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'Zero TypeScript errors across frontend, backend & tests',
    sourceLocation: 'tsconfig.json',
    reproductionCommand: 'npm run typecheck',
    platformRequirement: 'any',
    estimatedSequentialMs: 4500,
    fastEligible: true,
  },
  {
    testId: 'BUILD-02',
    testName: 'Authoritative Production Frontend Build (vite build)',
    testGroup: 'ts-lint-frontend-build',
    mandatory: true,
    dependencyIds: ['BUILD-01'],
    expectedResult: 'Clean dist/index.html & asset bundle emitted',
    sourceLocation: 'vite.config.ts',
    reproductionCommand: 'npm run build',
    platformRequirement: 'any',
    estimatedSequentialMs: 5500,
  },
  {
    testId: 'APP-01',
    testName: 'Core Attendance Matching & Shift Logic',
    testGroup: 'app-business-logic',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'All attendance matching & shift tests pass',
    sourceLocation: 'backend/tests/attendance-matching.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/attendance-matching.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2200,
    testFile: 'backend/tests/attendance-matching.test.ts',
  },
  {
    testId: 'APP-02',
    testName: 'Scanner Sync & Historical Mapping Suite',
    testGroup: 'app-business-logic',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'All scanner-sync & historical mapping tests pass',
    sourceLocation: 'backend/tests/scanner-sync.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/scanner-sync.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2200,
    testFile: 'backend/tests/scanner-sync.test.ts',
  },
  {
    testId: 'PS51-01',
    testName: 'PowerShell 5.1 Encoding, BOM, New-Object & Workflow AST Guard',
    testGroup: 'powershell-compatibility',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'All .ps1 & .yml files are 7-bit ASCII, no BOM, no ::new(, valid PS 5.1 contracts',
    sourceLocation: 'scripts/Test_Workflow_PowerShell_Ast.ps1',
    reproductionCommand: 'node --import tsx tests/ci/phase02b-fast-acceptance.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 1200,
    fastEligible: true,
  },
  {
    testId: 'SEC-01',
    testName: 'Approved Release Policy, Security Integrity & AutoUpdate=false',
    testGroup: 'security-approved-release',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'approved-releases.json fail-closed & security invariants pass',
    sourceLocation: 'backend/tests/security-integrity-hf221.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/security-integrity-hf221.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 3200,
    testFile: 'backend/tests/security-integrity-hf221.test.ts',
  },
  {
    testId: 'ANC-01',
    testName: 'Git Ancestry 7-Scenario & Case G Online-Compare Fail-Closed Matrix',
    testGroup: 'git-ancestry-provenance',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'All 7 ancestry scenarios pass and Case G rejects invalid explicit proof even when GITHUB_COMPARE is available',
    sourceLocation: 'backend/src/modules/deployment/releaseSelection.ts',
    reproductionCommand: 'node --import tsx --test tests/ci/phase02b-fast-acceptance.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 1800,
    testFile: 'tests/ci/phase02b-fast-acceptance.test.ts',
    fastEligible: true,
  },
  {
    testId: 'SCN-01',
    testName: 'ScannerSyncCli Preserved Hash & ScannerTimeCli Commit Parity Contract',
    testGroup: 'scanner-integrity',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'ScannerSyncCli SHA-256 unchanged (40b7d076...) & authoritative manifest provenance enforced',
    sourceLocation: 'scripts/Build_And_Verify_ScannerTimeCli_CI.ps1',
    reproductionCommand: 'node --import tsx --test backend/tests/scanner-time-management-hf24.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2800,
    fastEligible: true,
  },
  {
    testId: 'PKG-01',
    testName: 'Prebuilt & Self-Contained Package Classification & Integrity Guard',
    testGroup: 'package-integrity',
    mandatory: true,
    dependencyIds: ['BUILD-02', 'SCN-01'],
    expectedResult: 'Package classified VERIFIED_SELF_CONTAINED with complete dist/ & integrity manifest',
    sourceLocation: 'backend/tests/prebuilt-deployment-compatibility.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/prebuilt-deployment-compatibility.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2500,
    testFile: 'backend/tests/prebuilt-deployment-compatibility.test.ts',
  },
  {
    testId: 'DRY-01',
    testName: 'Staging & Upgrade DryRun JSON Contract + Redaction Guards',
    testGroup: 'dryrun-contracts',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'DryRun JSON enforces all 12 checks and redacts secrets',
    sourceLocation: 'scripts/Test_Staging_Contract_And_Live_CI.ps1',
    reproductionCommand: 'node --import tsx --test tests/ci/phase02b-fast-acceptance.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 1800,
  },
  {
    testId: 'STG-01',
    testName: 'Path B Verified Prebuilt Staging Isolation & Bounds',
    testGroup: 'path-b-staging',
    mandatory: true,
    dependencyIds: ['PKG-01', 'ANC-01'],
    expectedResult: 'Path B staging reuses verified artifacts and blocks unverified downgrades',
    sourceLocation: 'scripts/Stage_Build_Sam_Att.ps1',
    reproductionCommand: 'node --import tsx --test backend/tests/ci103-provenance-forward-only.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 4200,
    testFile: 'backend/tests/ci103-provenance-forward-only.test.ts',
  },
  {
    testId: 'WIN-01',
    testName: 'Live Windows PowerShell 5.1 WinSW Service Lifecycle & TLS Health',
    testGroup: 'winsw-lifecycle',
    mandatory: true,
    dependencyIds: ['PKG-01', 'PS51-01'],
    expectedResult: 'Isolated WinSW service boots with private Node v26.13.1 and returns HTTPS 200',
    sourceLocation: 'scripts/Test_Live_Lifecycle_CI.ps1',
    reproductionCommand: 'powershell -File scripts/Test_Parallel_CollectAll_CI.ps1 -TestGroup winsw-lifecycle',
    platformRequirement: 'win32_ps51',
    estimatedSequentialMs: 48000,
  },
  {
    testId: 'SQL-01',
    testName: 'Isolated os.tmpdir() SQLite Migration (001->008 & 007->008) & Traversal Guards',
    testGroup: 'sqlite-migrations',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'SQLite migrations 001->008 & 007->008 pass; outside/traversal/symlink paths rejected',
    sourceLocation: 'backend/tests/gate7n-fixture-isolation.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/gate7n-fixture-isolation.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 3600,
    testFile: 'backend/tests/gate7n-fixture-isolation.test.ts',
  },
  {
    testId: 'MDB-01',
    testName: 'Isolated Real MariaDB Schema 007->008 Migration Verification',
    testGroup: 'mariadb-migrations',
    mandatory: true,
    dependencyIds: ['SQL-01'],
    expectedResult: 'Real MariaDB instance verifies schema 007->008 upgrade & rollback compatibility',
    sourceLocation: 'backend/src/database/cli-migrate.ts',
    reproductionCommand: 'node --import tsx backend/src/database/cli-migrate.ts --verify-schema --json',
    platformRequirement: 'mariadb',
    estimatedSequentialMs: 18000,
  },
  {
    testId: 'BKP-01',
    testName: 'Backup, Restore & Metadata Reconciliation Integrity',
    testGroup: 'backup-restore',
    mandatory: true,
    dependencyIds: ['PS51-01'],
    expectedResult: 'Backup & Restore metadata verification passes without host mutations',
    sourceLocation: 'backend/tests/safe-deployment-migration.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/safe-deployment-migration.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2400,
    testFile: 'backend/tests/safe-deployment-migration.test.ts',
  },
  {
    testId: 'RBK-01',
    testName: 'LKG Snapshot Rollback & Pre-Stop Validation Contracts',
    testGroup: 'rollback-recovery',
    mandatory: true,
    dependencyIds: ['BKP-01', 'SCN-01'],
    expectedResult: 'Rollback validates snapshot & scanner integrity before stopping service',
    sourceLocation: 'backend/tests/p0-windows-upgrade-remediation.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/p0-windows-upgrade-remediation.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2800,
    testFile: 'backend/tests/p0-windows-upgrade-remediation.test.ts',
  },
  {
    testId: 'LCK-01',
    testName: 'Atomic Lifecycle Lock Concurrency & Stale Recovery',
    testGroup: 'concurrency-locking',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'UpdateWorker lifecycle locks serialize concurrent runs and recover stale locks',
    sourceLocation: 'backend/tests/p0-update-worker-remediation.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/p0-update-worker-remediation.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2200,
    testFile: 'backend/tests/p0-update-worker-remediation.test.ts',
  },
  {
    testId: 'ISO-01',
    testName: 'Co-Hosted Service & Repository Test Isolation Guards',
    testGroup: 'service-isolation',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'Service isolation and tests/ exclusion invariants verified',
    sourceLocation: 'backend/tests/sam-dev-v14-architecture.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/sam-dev-v14-architecture.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2600,
    testFile: 'backend/tests/sam-dev-v14-architecture.test.ts',
  },
  {
    testId: 'LEG-01',
    testName: 'Legacy Updater & Compatibility Shim Verification',
    testGroup: 'legacy-updater-compat',
    mandatory: true,
    dependencyIds: [],
    expectedResult: 'Legacy updater shims delegate cleanly to SAM-DEV V1.4 entrypoints',
    sourceLocation: 'backend/tests/sam-dev-v12-compliance.test.ts',
    reproductionCommand: 'node --import tsx --test backend/tests/sam-dev-v12-compliance.test.ts',
    platformRequirement: 'any',
    estimatedSequentialMs: 2100,
    testFile: 'backend/tests/sam-dev-v12-compliance.test.ts',
  },
  {
    testId: 'NEG-01',
    testName: 'Negative Matrix (Cases A..L), P0-05 Exit Isolation & Case G Enforcement',
    testGroup: 'negative-acceptance',
    mandatory: true,
    dependencyIds: ['ANC-01', 'SCN-01'],
    expectedResult: 'All negative fail-closed gates fail with explicit error codes and zero false-greens',
    sourceLocation: 'tests/ci/repository-ci-compliance.test.ts',
    reproductionCommand: 'npm run test:ci',
    platformRequirement: 'any',
    estimatedSequentialMs: 8500,
    testFile: 'tests/ci/repository-ci-compliance.test.ts',
  },
];

function classifySharedRootCause(errorCode: string | null, errorMessage: string | null): string | null {
  if (!errorCode && !errorMessage) return null;
  const hay = `${errorCode || ''} ${errorMessage || ''}`.toUpperCase();
  if (hay.includes('SCANNER_MANIFEST') || hay.includes('SCANNER_TIME') || hay.includes('SCANNER_SYNC')) {
    return 'ROOT_CAUSE_SCANNER_BUILD_OR_MANIFEST_PARITY';
  }
  if (hay.includes('ANCESTRY') || hay.includes('ORDERING_UNPROVABLE') || hay.includes('DOWNGRADE_NOT_ALLOWED')) {
    return 'ROOT_CAUSE_FORWARD_ANCESTRY_CONTRACT';
  }
  if (hay.includes('PREREQUISITE_FAILED')) {
    return 'ROOT_CAUSE_UPSTREAM_PREREQUISITE_FAILURE';
  }
  if (hay.includes('WIN32_PS51_UNAVAILABLE') || hay.includes('WINSW')) {
    return 'ROOT_CAUSE_WINDOWS_PS51_RUNTIME_REQUIRED';
  }
  if (hay.includes('MARIADB')) {
    return 'ROOT_CAUSE_MARIADB_INFRA_UNAVAILABLE';
  }
  if (hay.includes('TYPESCRIPT') || hay.includes('BUILD') || hay.includes('DIST')) {
    return 'ROOT_CAUSE_BUILD_OR_TYPECHECK';
  }
  return `ROOT_CAUSE_${errorCode || 'GENERAL_FAILURE'}`;
}

export function isNotApplicableAllowedForTest(testId: string, ciScope: CiScope): boolean {
  if (ciScope !== 'app-deploy') {
    return false;
  }
  const def = CI_V2_CATALOG.find((c) => c.testId === testId);
  return def?.platformRequirement === 'mariadb';
}

export function evaluateQualityGate(
  results: CiTestResultRecord[],
  expectedMandatoryIds: string[],
  ciScope: CiScope = 'app-deploy'
): CiConsolidatedSummary['qualityGate'] {
  const severity: Record<CiTestStatus, number> = {
    FAIL: 5,
    BLOCKED: 4,
    NOT_VERIFIED: 3,
    SKIPPED: 2,
    NOT_APPLICABLE: 1,
    PASS: 0,
  };
  const byId = new Map<string, CiTestResultRecord>();
  for (const r of results) {
    const prev = byId.get(r.testId);
    if (!prev || severity[r.status] > severity[prev.status]) {
      byId.set(r.testId, r);
    }
  }
  const missingMandatoryIds: string[] = [];
  const failedMandatoryIds: string[] = [];
  const blockedMandatoryIds: string[] = [];
  const skippedMandatoryIds: string[] = [];
  const notVerifiedMandatoryIds: string[] = [];
  const notApplicableMandatoryIds: string[] = [];
  const invalidNotApplicableMandatoryIds: string[] = [];

  for (const id of expectedMandatoryIds) {
    const rec = byId.get(id);
    if (!rec) {
      missingMandatoryIds.push(id);
      continue;
    }
    if (rec.status === 'FAIL') failedMandatoryIds.push(id);
    else if (rec.status === 'BLOCKED') blockedMandatoryIds.push(id);
    else if (rec.status === 'SKIPPED') skippedMandatoryIds.push(id);
    else if (rec.status === 'NOT_VERIFIED') notVerifiedMandatoryIds.push(id);
    else if (rec.status === 'NOT_APPLICABLE') {
      notApplicableMandatoryIds.push(id);
      if (!isNotApplicableAllowedForTest(id, ciScope)) {
        invalidNotApplicableMandatoryIds.push(id);
      }
    }
  }

  for (const [id, rec] of byId.entries()) {
    if (!rec.mandatory) continue;
    if (expectedMandatoryIds.includes(id)) continue;
    if (rec.status === 'FAIL') failedMandatoryIds.push(id);
    else if (rec.status === 'BLOCKED') blockedMandatoryIds.push(id);
    else if (rec.status === 'SKIPPED') skippedMandatoryIds.push(id);
    else if (rec.status === 'NOT_VERIFIED') notVerifiedMandatoryIds.push(id);
    else if (rec.status === 'NOT_APPLICABLE') {
      notApplicableMandatoryIds.push(id);
      if (!isNotApplicableAllowedForTest(id, ciScope)) {
        invalidNotApplicableMandatoryIds.push(id);
      }
    }
  }

  const passed =
    missingMandatoryIds.length === 0 &&
    failedMandatoryIds.length === 0 &&
    blockedMandatoryIds.length === 0 &&
    skippedMandatoryIds.length === 0 &&
    notVerifiedMandatoryIds.length === 0 &&
    invalidNotApplicableMandatoryIds.length === 0;

  let reasonCode: string | null = null;
  if (!passed) {
    if (failedMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_FAILED';
    else if (blockedMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_BLOCKED';
    else if (notVerifiedMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_NOT_VERIFIED';
    else if (invalidNotApplicableMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_NOT_APPLICABLE';
    else if (skippedMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_SKIPPED';
    else if (missingMandatoryIds.length > 0) reasonCode = 'MANDATORY_TESTS_MISSING';
  }

  return {
    passed,
    reasonCode,
    blockingStatuses: ['FAIL', 'BLOCKED', 'SKIPPED', 'NOT_VERIFIED'],
    missingMandatoryIds,
    failedMandatoryIds,
    blockedMandatoryIds,
    skippedMandatoryIds,
    notVerifiedMandatoryIds,
    notApplicableMandatoryIds,
    invalidNotApplicableMandatoryIds,
  };
}

export function buildConsolidatedSummary(params: {
  mode: CiConsolidatedSummary['mode'];
  ciScope?: CiScope;
  commitSha: string;
  artifactSha256: string;
  buildConfigHash: string;
  totalDurationMs: number;
  results: CiTestResultRecord[];
  expectedMandatoryIds?: string[];
  invalidatedPreviousResults?: boolean;
  invalidationReason?: string | null;
}): {
  summary: CiConsolidatedSummary;
  markdown: string;
  failedTests: CiTestResultRecord[];
  blockedTests: CiTestResultRecord[];
  durationReport: {
    totalDurationMs: number;
    sequentialBaselineEstimateMs: number;
    parallelSpeedupFactor: number;
    perGroupDurationMs: Record<string, number>;
    slowestTests: Array<{ testId: string; testGroup: string; durationMs: number; status: CiTestStatus }>;
  };
} {
  const ciScope: CiScope = params.ciScope || 'app-deploy';
  const enriched = params.results.map((r) => {
    const allowedNa = r.status === 'NOT_APPLICABLE' && isNotApplicableAllowedForTest(r.testId, ciScope);
    return {
      ...r,
      sharedRootCauseGroup:
        r.status === 'PASS' || allowedNa
          ? null
          : r.sharedRootCauseGroup || classifySharedRootCause(r.errorCode, r.errorMessage),
    };
  });

  const expectedIds =
    params.expectedMandatoryIds ?? CI_V2_CATALOG.filter((c) => c.mandatory).map((c) => c.testId);

  const qualityGate = evaluateQualityGate(enriched, expectedIds, ciScope);

  const counts = {
    total: enriched.length,
    pass: enriched.filter((r) => r.status === 'PASS').length,
    fail: enriched.filter((r) => r.status === 'FAIL').length,
    blocked: enriched.filter((r) => r.status === 'BLOCKED').length,
    skipped: enriched.filter((r) => r.status === 'SKIPPED').length,
    notVerified: enriched.filter((r) => r.status === 'NOT_VERIFIED').length,
    notApplicable: enriched.filter((r) => r.status === 'NOT_APPLICABLE').length,
  };

  const rootCauseMap = new Map<string, { errorCodes: Set<string>; testIds: string[] }>();
  for (const r of enriched) {
    if (r.status === 'PASS') continue;
    if (r.status === 'NOT_APPLICABLE' && isNotApplicableAllowedForTest(r.testId, ciScope)) continue;
    const grp = r.sharedRootCauseGroup || 'ROOT_CAUSE_UNCLASSIFIED';
    const entry = rootCauseMap.get(grp) || { errorCodes: new Set<string>(), testIds: [] };
    if (r.errorCode) entry.errorCodes.add(r.errorCode);
    entry.testIds.push(r.testId);
    rootCauseMap.set(grp, entry);
  }
  const rootCauseGroups = Array.from(rootCauseMap.entries()).map(([rootCauseGroup, data]) => ({
    rootCauseGroup,
    errorCodes: Array.from(data.errorCodes),
    affectedTestIds: data.testIds,
    count: data.testIds.length,
  }));

  const sequentialEstimate = enriched.reduce((acc, r) => {
    const def = CI_V2_CATALOG.find((c) => c.testId === r.testId);
    return acc + Math.max(r.durationMs, def?.estimatedSequentialMs || 0);
  }, 0);
  const speedup = params.totalDurationMs > 0 ? Number((sequentialEstimate / params.totalDurationMs).toFixed(2)) : 1;

  const perGroupDurationMs: Record<string, number> = {};
  for (const r of enriched) {
    perGroupDurationMs[r.testGroup] = (perGroupDurationMs[r.testGroup] || 0) + r.durationMs;
  }
  const slowestTests = [...enriched]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 15)
    .map((r) => ({ testId: r.testId, testGroup: r.testGroup, durationMs: r.durationMs, status: r.status }));

  const summary: CiConsolidatedSummary = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: params.mode,
    ciScope,
    commitSha: params.commitSha,
    artifactSha256: params.artifactSha256,
    buildConfigHash: params.buildConfigHash,
    totalDurationMs: params.totalDurationMs,
    sequentialBaselineEstimateMs: sequentialEstimate,
    parallelSpeedupFactor: speedup,
    invalidatedPreviousResults: Boolean(params.invalidatedPreviousResults),
    invalidationReason: params.invalidationReason || null,
    releasePublicationAllowed: qualityGate.passed && params.mode !== 'focused-retest',
    qualityGate,
    counts,
    rootCauseGroups,
    results: enriched,
  };

  const lines: string[] = [
    `# SAM_ATT V2 Standalone — CI V2.0 Consolidated Report (${params.mode})`,
    '',
    `- **CI Scope**: \`${ciScope}\``,
    `- **Commit SHA**: \`${params.commitSha}\``,
    `- **Artifact SHA-256**: \`${params.artifactSha256}\``,
    `- **Quality Gate**: **${qualityGate.passed ? 'PASS' : `FAIL (${qualityGate.reasonCode})`}**`,
    `- **Release Publication Allowed**: **${summary.releasePublicationAllowed ? 'YES' : 'NO (BLOCKED)'}**`,
    `- **Counts**: PASS=${counts.pass}, NOT_APPLICABLE=${counts.notApplicable}, FAIL=${counts.fail}, BLOCKED=${counts.blocked}, NOT_VERIFIED=${counts.notVerified}, SKIPPED=${counts.skipped} (Total=${counts.total})`,
    `- **Wall-Clock Duration**: ${params.totalDurationMs} ms (Estimated Sequential Baseline: ${sequentialEstimate} ms)`,
    '',
    '## Test Results',
    '| Test ID | Group | Status | Duration (ms) | Error Code | Source |',
    '|---|---|---|---|---|---|',
    ...enriched.map(
      (r) =>
        `| \`${r.testId}\` | ${r.testGroup} | **${r.status}** | ${r.durationMs} | ${r.errorCode || '-'} | \`${r.sourceLocation}\` |`
    ),
  ];

  if (rootCauseGroups.length > 0) {
    lines.push('', '## Failures & Blockers Grouped by Likely Shared Root Cause');
    for (const grp of rootCauseGroups) {
      lines.push(
        `- **${grp.rootCauseGroup}** (${grp.count}): tests=[${grp.affectedTestIds.join(', ')}], errorCodes=[${grp.errorCodes.join(', ')}]`
      );
    }
  }

  return {
    summary,
    markdown: lines.join('\n') + '\n',
    failedTests: enriched.filter((r) => r.status === 'FAIL'),
    blockedTests: enriched.filter((r) => r.status === 'BLOCKED' || r.status === 'NOT_VERIFIED'),
    durationReport: {
      totalDurationMs: params.totalDurationMs,
      sequentialBaselineEstimateMs: sequentialEstimate,
      parallelSpeedupFactor: speedup,
      perGroupDurationMs,
      slowestTests,
    },
  };
}

function writeReportBundle(outDir: string, bundle: ReturnType<typeof buildConsolidatedSummary>): void {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'ci-summary.json'), JSON.stringify(bundle.summary, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'ci-summary.md'), bundle.markdown, 'utf8');
  fs.writeFileSync(
    path.join(outDir, 'failed-tests.json'),
    JSON.stringify({ count: bundle.failedTests.length, tests: bundle.failedTests }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'blocked-tests.json'),
    JSON.stringify({ count: bundle.blockedTests.length, tests: bundle.blockedTests }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(outDir, 'test-duration-report.json'),
    JSON.stringify(bundle.durationReport, null, 2) + '\n',
    'utf8'
  );
}

function runCommandAsync(params: {
  cmd: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ status: number | null; stdout: string; stderr: string; durationMs: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(params.cmd, params.args, {
      cwd: params.cwd,
      env: params.env || process.env,
      shell: false,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout?.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr?.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', (err) => {
      resolve({
        status: 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: `${Buffer.concat(errChunks).toString('utf8')}\n${err.message}`,
        durationMs: Date.now() - started,
      });
    });
    child.on('close', (code) => {
      resolve({
        status: code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        durationMs: Date.now() - started,
      });
    });
  });
}

function computeRepoStateHash(repoRoot: string): string {
  const pkg = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
  const scannerManifest = fs.existsSync(path.join(repoRoot, 'ScannerReader', 'ScannerTimeCli.manifest.json'))
    ? fs.readFileSync(path.join(repoRoot, 'ScannerReader', 'ScannerTimeCli.manifest.json'), 'utf8')
    : '';
  return crypto.createHash('sha256').update(pkg).update(scannerManifest).digest('hex');
}

async function executeDefinition(params: {
  def: CatalogTestDefinition;
  repoRoot: string;
  sandboxRoot: string;
  logDir: string;
  commitSha: string;
  artifactSha256: string;
  injectedFailures: Set<string>;
  ciScope: CiScope;
}): Promise<CiTestResultRecord> {
  const { def, repoRoot, sandboxRoot, logDir, commitSha, artifactSha256, injectedFailures, ciScope } = params;
  const isoDir = path.join(sandboxRoot, def.testId);
  fs.mkdirSync(isoDir, { recursive: true });
  const logPath = path.join(logDir, `${def.testId}.log`);

  // Inject failure ONLY when explicitly requested in diagnostic failure-collection drill mode
  if (injectedFailures.has(def.testId)) {
    const msg = `INJECTED_DIAGNOSTIC_FAILURE (${def.testId}): Deliberate diagnostic fault injected for collect-all verification.`;
    fs.writeFileSync(logPath, msg + '\n', 'utf8');
    return {
      testId: def.testId,
      testName: def.testName,
      testGroup: def.testGroup,
      status: 'FAIL',
      mandatory: def.mandatory,
      durationMs: 12,
      commitSha,
      artifactSha256,
      dependencyIds: def.dependencyIds,
      errorCode: 'INJECTED_DIAGNOSTIC_FAILURE',
      errorMessage: msg,
      expectedResult: def.expectedResult,
      actualResult: msg,
      diagnosticLogPath: logPath,
      sourceLocation: def.sourceLocation,
      reproductionCommand: def.reproductionCommand,
      sharedRootCauseGroup: null,
    };
  }

  if (def.platformRequirement === 'win32_ps51' && process.platform !== 'win32') {
    return {
      testId: def.testId,
      testName: def.testName,
      testGroup: def.testGroup,
      status: 'BLOCKED',
      mandatory: def.mandatory,
      durationMs: 0,
      commitSha,
      artifactSha256,
      dependencyIds: def.dependencyIds,
      errorCode: 'WIN32_PS51_UNAVAILABLE',
      errorMessage: 'Windows Server / Windows PowerShell 5.1 + WinSW host required; unavailable in Linux container.',
      expectedResult: def.expectedResult,
      actualResult: 'BLOCKED (non-Windows container)',
      diagnosticLogPath: null,
      sourceLocation: def.sourceLocation,
      reproductionCommand: def.reproductionCommand,
      sharedRootCauseGroup: 'ROOT_CAUSE_WINDOWS_PS51_RUNTIME_REQUIRED',
    };
  }

  if (def.platformRequirement === 'mariadb' && !process.env.SAM_ATT_MARIADB_TEST_URL) {
    if (ciScope === 'app-deploy') {
      return {
        testId: def.testId,
        testName: def.testName,
        testGroup: def.testGroup,
        status: 'NOT_APPLICABLE',
        mandatory: def.mandatory,
        durationMs: 0,
        commitSha,
        artifactSha256,
        dependencyIds: def.dependencyIds,
        errorCode: 'MARIADB_NOT_APPLICABLE_IN_APP_DEPLOY_SCOPE',
        errorMessage:
          'MariaDB runtime verification is out of scope for ordinary application/deployment CI (ciScope=app-deploy). Conditional MariaDB acceptance runs in .github/workflows/database-acceptance.yml.',
        expectedResult: 'NOT_APPLICABLE in app-deploy scope',
        actualResult: 'NOT_APPLICABLE (ciScope=app-deploy)',
        diagnosticLogPath: null,
        sourceLocation: def.sourceLocation,
        reproductionCommand: def.reproductionCommand,
        sharedRootCauseGroup: null,
      };
    }
    return {
      testId: def.testId,
      testName: def.testName,
      testGroup: def.testGroup,
      status: 'NOT_VERIFIED',
      mandatory: def.mandatory,
      durationMs: 0,
      commitSha,
      artifactSha256,
      dependencyIds: def.dependencyIds,
      errorCode: 'MARIADB_INSTANCE_UNAVAILABLE',
      errorMessage: 'Isolated MariaDB service (SAM_ATT_MARIADB_TEST_URL) is not available in this container.',
      expectedResult: def.expectedResult,
      actualResult: 'NOT_VERIFIED (MariaDB unavailable)',
      diagnosticLogPath: null,
      sourceLocation: def.sourceLocation,
      reproductionCommand: def.reproductionCommand,
      sharedRootCauseGroup: 'ROOT_CAUSE_MARIADB_INFRA_UNAVAILABLE',
    };
  }

  const tsxBin = path.resolve(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const viteJs = path.resolve(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    SAM_ATT_TEST_ISOLATION: 'true',
    SAM_ATT_DB_ENGINE: 'sqlite_sandbox',
    SAM_ATT_DATA_MODE: 'REAL',
    SAM_ATT_SQLITE_PATH: path.join(isoDir, `${def.testId}.sqlite`).replace(/\\/g, '/'),
  };

  let res: { status: number | null; stdout: string; stderr: string; durationMs: number };
  if (def.testId === 'BUILD-01') {
    res = await runCommandAsync({ cmd: tsxBin, args: ['--noEmit'], cwd: repoRoot, env });
  } else if (def.testId === 'BUILD-02') {
    const tmpDist = path.join(isoDir, 'dist');
    res = await runCommandAsync({ cmd: process.execPath, args: [viteJs, 'build', '--outDir', tmpDist], cwd: repoRoot, env });
  } else if (def.testFile) {
    res = await runCommandAsync({
      cmd: process.execPath,
      args: ['--import', pathToFileURL(path.resolve(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, '--test', path.resolve(repoRoot, def.testFile)],
      cwd: repoRoot,
      env,
    });
  } else {
    // PS51-01 / SCN-01 / DRY-01 static+contract cross-platform execution via phase02b-fast-acceptance
    res = await runCommandAsync({
      cmd: process.execPath,
      args: [
        '--import',
        pathToFileURL(path.resolve(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href,
        '--test',
        path.resolve(repoRoot, 'tests', 'ci', 'phase02b-fast-acceptance.test.ts'),
      ],
      cwd: repoRoot,
      env,
    });
  }

  fs.writeFileSync(logPath, `${res.stdout}\n${res.stderr}\n`, 'utf8');
  if (res.status === 0) {
    return {
      testId: def.testId,
      testName: def.testName,
      testGroup: def.testGroup,
      status: 'PASS',
      mandatory: def.mandatory,
      durationMs: res.durationMs,
      commitSha,
      artifactSha256,
      dependencyIds: def.dependencyIds,
      errorCode: null,
      errorMessage: null,
      expectedResult: def.expectedResult,
      actualResult: def.expectedResult,
      diagnosticLogPath: logPath,
      sourceLocation: def.sourceLocation,
      reproductionCommand: def.reproductionCommand,
      sharedRootCauseGroup: null,
    };
  }

  const combined = `${res.stderr}\n${res.stdout}`.trim().slice(0, 600);
  return {
    testId: def.testId,
    testName: def.testName,
    testGroup: def.testGroup,
    status: 'FAIL',
    mandatory: def.mandatory,
    durationMs: res.durationMs,
    commitSha,
    artifactSha256,
    dependencyIds: def.dependencyIds,
    errorCode: `${def.testId}_FAILED`,
    errorMessage: combined || `Exited with status ${res.status}`,
    expectedResult: def.expectedResult,
    actualResult: combined || `Exit ${res.status}`,
    diagnosticLogPath: logPath,
    sourceLocation: def.sourceLocation,
    reproductionCommand: def.reproductionCommand,
    sharedRootCauseGroup: null,
  };
}

export async function runParallelCollectAll(options: {
  repoRoot: string;
  outDir: string;
  mode: CiConsolidatedSummary['mode'];
  ciScope?: CiScope;
  commitSha?: string;
  artifactSha256?: string;
  concurrency?: number;
  selectedGroups?: string[];
  failedIds?: string[];
  dependencyAware?: boolean;
  previousSummaryPath?: string;
  injectFailures?: string[];
  fastOnly?: boolean;
}): Promise<{ summary: CiConsolidatedSummary; exitCode: number }> {
  const startedAll = Date.now();
  const ciScope: CiScope = options.ciScope || 'app-deploy';
  const buildConfigHash = computeRepoStateHash(options.repoRoot);
  const commitSha = options.commitSha || process.env.GITHUB_SHA || 'uncommitted-local-workspace';
  const artifactSha256 = options.artifactSha256 || buildConfigHash;

  const injectedSet = new Set<string>(
    process.env.SAM_ATT_CI_V2_DIAGNOSTIC_DRILL === 'true' && options.mode !== 'final-release-acceptance'
      ? options.injectFailures || []
      : []
  );

  let targetDefs = [...CI_V2_CATALOG];
  let invalidatedPreviousResults = false;
  let invalidationReason: string | null = null;
  const previousResultsMap = new Map<string, CiTestResultRecord>();

  if (options.fastOnly) {
    targetDefs = targetDefs.filter((d) => d.fastEligible);
  } else if (options.previousSummaryPath && fs.existsSync(options.previousSummaryPath)) {
    const prev = JSON.parse(fs.readFileSync(options.previousSummaryPath, 'utf8')) as CiConsolidatedSummary;
    if (prev.commitSha !== commitSha || prev.artifactSha256 !== artifactSha256 || prev.buildConfigHash !== buildConfigHash) {
      invalidatedPreviousResults = true;
      invalidationReason = `Previous summary invalidated (commit/artifact/config mismatch: prev=${prev.commitSha}/${prev.artifactSha256.slice(0, 12)} vs curr=${commitSha}/${artifactSha256.slice(0, 12)}).`;
    } else {
      for (const r of prev.results) {
        previousResultsMap.set(r.testId, r);
      }
    }
  }

  const wantedIds = new Set<string>(options.failedIds || []);
  const wantedGroups = new Set<string>(options.selectedGroups || []);
  const hasFilter = wantedIds.size > 0 || wantedGroups.size > 0;
  const toRunSet = new Set<string>();

  if (!hasFilter) {
    for (const d of targetDefs) toRunSet.add(d.testId);
  } else {
    for (const d of targetDefs) {
      if (wantedIds.has(d.testId) || wantedGroups.has(d.testGroup)) {
        toRunSet.add(d.testId);
      }
      if (!invalidatedPreviousResults && options.dependencyAware) {
        const prevRec = previousResultsMap.get(d.testId);
        if (prevRec && (prevRec.status === 'FAIL' || prevRec.status === 'BLOCKED')) {
          const hitsDep = d.dependencyIds.some((dep) => toRunSet.has(dep) || wantedIds.has(dep));
          if (hitsDep || prevRec.status === 'BLOCKED') {
            toRunSet.add(d.testId);
          }
        }
      }
    }
  }

  const sandboxRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_ci_v2_sandbox_'));
  const logDir = path.join(options.outDir, 'logs');
  fs.mkdirSync(logDir, { recursive: true });

  const resultsById = new Map<string, CiTestResultRecord>();
  const concurrency = Math.max(1, options.concurrency || Math.min(6, Math.max(2, os.cpus().length)));

  try {
    // Carry over valid unchanged PASS results ONLY when in focused-retest AND cache not invalidated
    for (const def of targetDefs) {
      if (!toRunSet.has(def.testId)) {
        const prev = previousResultsMap.get(def.testId);
        if (!invalidatedPreviousResults && prev && prev.status === 'PASS') {
          resultsById.set(def.testId, prev);
        } else {
          resultsById.set(def.testId, {
            testId: def.testId,
            testName: def.testName,
            testGroup: def.testGroup,
            status: 'SKIPPED',
            mandatory: def.mandatory,
            durationMs: 0,
            commitSha,
            artifactSha256,
            dependencyIds: def.dependencyIds,
            errorCode: 'SKIPPED_BY_FILTER',
            errorMessage: 'Not selected in focused retest filter.',
            expectedResult: def.expectedResult,
            actualResult: 'SKIPPED',
            diagnosticLogPath: null,
            sourceLocation: def.sourceLocation,
            reproductionCommand: def.reproductionCommand,
            sharedRootCauseGroup: null,
          });
        }
      }
    }

    // Topological parallel wave execution respecting dependencyIds & blocking downstream unsafe ops
    const pending = targetDefs.filter((d) => toRunSet.has(d.testId));
    while (pending.length > 0) {
      const runnable: CatalogTestDefinition[] = [];
      const blockedNow: CatalogTestDefinition[] = [];

      for (const def of pending) {
        const unresolvedDep = def.dependencyIds.some((dep) => toRunSet.has(dep) && !resultsById.has(dep));
        if (unresolvedDep) continue;

        const failedDep = def.dependencyIds
          .map((dep) => resultsById.get(dep))
          .find((r) => r && (r.status === 'FAIL' || r.status === 'BLOCKED'));

        if (failedDep) {
          blockedNow.push(def);
        } else {
          runnable.push(def);
        }
      }

      for (const bDef of blockedNow) {
        const failedDep = bDef.dependencyIds.map((d) => resultsById.get(d)).find((r) => r && (r.status === 'FAIL' || r.status === 'BLOCKED'))!;
        resultsById.set(bDef.testId, {
          testId: bDef.testId,
          testName: bDef.testName,
          testGroup: bDef.testGroup,
          status: 'BLOCKED',
          mandatory: bDef.mandatory,
          durationMs: 0,
          commitSha,
          artifactSha256,
          dependencyIds: bDef.dependencyIds,
          errorCode: 'PREREQUISITE_FAILED',
          errorMessage: `Blocked safely because prerequisite '${failedDep.testId}' has status ${failedDep.status}.`,
          expectedResult: bDef.expectedResult,
          actualResult: `BLOCKED by ${failedDep.testId} (${failedDep.errorCode || failedDep.status})`,
          diagnosticLogPath: null,
          sourceLocation: bDef.sourceLocation,
          reproductionCommand: bDef.reproductionCommand,
          sharedRootCauseGroup: 'ROOT_CAUSE_UPSTREAM_PREREQUISITE_FAILURE',
        });
      }

      if (runnable.length === 0 && blockedNow.length === 0) {
        // Fallback safety in case of filter without dependency ancestor
        for (const rem of pending) {
          const r = await executeDefinition({
            def: rem,
            repoRoot: options.repoRoot,
            sandboxRoot,
            logDir,
            commitSha,
            artifactSha256,
            injectedFailures: injectedSet,
            ciScope,
          });
          resultsById.set(rem.testId, r);
        }
        break;
      }

      for (let i = 0; i < runnable.length; i += concurrency) {
        const slice = runnable.slice(i, i + concurrency);
        const waveResults = await Promise.all(
          slice.map((def) =>
            executeDefinition({
              def,
              repoRoot: options.repoRoot,
              sandboxRoot,
              logDir,
              commitSha,
              artifactSha256,
              injectedFailures: injectedSet,
              ciScope,
            })
          )
        );
        for (const r of waveResults) {
          resultsById.set(r.testId, r);
        }
      }

      for (let i = pending.length - 1; i >= 0; i--) {
        if (resultsById.has(pending[i].testId)) pending.splice(i, 1);
      }
    }
  } finally {
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }

  const orderedResults = targetDefs.map((d) => resultsById.get(d.testId)!);
  const bundle = buildConsolidatedSummary({
    mode: options.mode,
    ciScope,
    commitSha,
    artifactSha256,
    buildConfigHash,
    totalDurationMs: Date.now() - startedAll,
    results: orderedResults,
    expectedMandatoryIds: options.fastOnly
      ? targetDefs.map((d) => d.testId)
      : CI_V2_CATALOG.filter((c) => c.mandatory).map((c) => c.testId),
    invalidatedPreviousResults,
    invalidationReason,
  });

  writeReportBundle(options.outDir, bundle);
  return {
    summary: bundle.summary,
    exitCode: bundle.summary.qualityGate.passed ? 0 : 1,
  };
}

function readArg(flag: string): string {
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length).trim();
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return String(process.argv[idx + 1] || '').trim();
  return '';
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function collectJsonFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsonFilesRecursive(full));
    else if (entry.isFile() && entry.name.endsWith('.results.json')) out.push(full);
  }
  return out;
}

const PRE_PACKAGING_TEST_IDS = new Set([
  'AST-PS-01',
  'CONTRACT-PS-01',
  'FAST-01',
  'SCN-BUILD-01',
  'BUILD-01',
  'BUILD-LINT-01',
  'BUILD-02',
  'BUILD-PKG-01',
]);

function makeConsolidateSyntheticFailure(params: {
  testId: string;
  testName: string;
  errorCode: string;
  errorMessage: string;
  commitSha: string;
  artifactSha256: string;
  sourceLocation: string;
}): CiTestResultRecord {
  return {
    testId: params.testId,
    testName: params.testName,
    testGroup: 'ci-consolidation-gate',
    status: 'FAIL',
    mandatory: true,
    durationMs: 0,
    commitSha: params.commitSha,
    artifactSha256: params.artifactSha256,
    dependencyIds: [],
    errorCode: params.errorCode,
    errorMessage: params.errorMessage,
    expectedResult: 'Valid complete Collect-All result artifact(s)',
    actualResult: `${params.errorCode}: ${params.errorMessage}`,
    diagnosticLogPath: null,
    sourceLocation: params.sourceLocation,
    reproductionCommand: 'node --import tsx tests/ci/ci-v2-runner.ts consolidate --strict-gate',
    sharedRootCauseGroup: 'ROOT_CAUSE_CONSOLIDATION_GATE_FAILURE',
  };
}

export function consolidateResultArtifacts(params: {
  inputDir: string;
  outDir: string;
  commitSha: string;
  artifactSha256: string;
  mode: CiConsolidatedSummary['mode'];
  ciScope?: CiScope;
  repoRoot: string;
  totalDurationMs?: number;
  expectedMandatoryIds?: string[];
  strictGate?: boolean;
}): { bundle: ReturnType<typeof buildConsolidatedSummary>; exitCode: number } {
  const ciScope: CiScope = params.ciScope || 'app-deploy';
  const inputDirResolved = params.inputDir ? path.resolve(params.repoRoot, params.inputDir) : '';
  const merged: CiTestResultRecord[] = [];
  const validStatusSet = new Set<string>(VALID_CI_TEST_STATUSES);
  const expectedCommit = String(params.commitSha || '').trim().toLowerCase();
  const expectedArtifact = String(params.artifactSha256 || '').trim().toLowerCase();
  const enforceCommit = expectedCommit.length > 0 && expectedCommit !== 'unknown';
  const enforceArtifact =
    expectedArtifact.length > 0 &&
    expectedArtifact !== 'unknown' &&
    expectedArtifact !== 'missing' &&
    expectedArtifact !== 'upstream_build_failed';

  if (!inputDirResolved || !fs.existsSync(inputDirResolved)) {
    merged.push(
      makeConsolidateSyntheticFailure({
        testId: 'CONSOLIDATE-MISSING-INPUT',
        testName: 'Collect-All Results Input Directory Existence Check',
        errorCode: 'MISSING_COLLECT_ALL_RESULTS',
        errorMessage: `Collect-All results directory does not exist: '${inputDirResolved || '(empty)'}'.`,
        commitSha: params.commitSha,
        artifactSha256: params.artifactSha256,
        sourceLocation: inputDirResolved || 'input-dir',
      })
    );
  } else {
    const jsonFiles = collectJsonFilesRecursive(inputDirResolved);
    if (jsonFiles.length === 0) {
      merged.push(
        makeConsolidateSyntheticFailure({
          testId: 'CONSOLIDATE-NO-ARTIFACTS',
          testName: 'Collect-All *.results.json Artifacts Presence Check',
          errorCode: 'MISSING_COLLECT_ALL_RESULTS',
          errorMessage: `No *.results.json result artifacts found under '${inputDirResolved}'.`,
          commitSha: params.commitSha,
          artifactSha256: params.artifactSha256,
          sourceLocation: inputDirResolved,
        })
      );
    }

    for (let fileIdx = 0; fileIdx < jsonFiles.length; fileIdx++) {
      const file = jsonFiles[fileIdx];
      const relFile = path.relative(inputDirResolved, file) || path.basename(file);
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        merged.push(
          makeConsolidateSyntheticFailure({
            testId: `CONSOLIDATE-MALFORMED-${fileIdx + 1}`,
            testName: `Parse Result Artifact (${relFile})`,
            errorCode: 'MALFORMED_RESULT_ARTIFACT',
            errorMessage: `Malformed JSON in '${relFile}': ${err instanceof Error ? err.message : String(err)}`,
            commitSha: params.commitSha,
            artifactSha256: params.artifactSha256,
            sourceLocation: relFile,
          })
        );
        continue;
      }

      const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
      if (!Array.isArray(parsed) || arr.length === 0) {
        merged.push(
          makeConsolidateSyntheticFailure({
            testId: `CONSOLIDATE-EMPTY-${fileIdx + 1}`,
            testName: `Validate Non-Empty Result Artifact (${relFile})`,
            errorCode: 'EMPTY_RESULT_ARTIFACT',
            errorMessage: `Result artifact '${relFile}' must be a non-empty JSON array of test result records.`,
            commitSha: params.commitSha,
            artifactSha256: params.artifactSha256,
            sourceLocation: relFile,
          })
        );
        continue;
      }

      for (let itemIdx = 0; itemIdx < arr.length; itemIdx++) {
        const raw = arr[itemIdx];
        if (!raw || typeof raw !== 'object') {
          merged.push(
            makeConsolidateSyntheticFailure({
              testId: `CONSOLIDATE-INVALID-ITEM-${fileIdx + 1}-${itemIdx + 1}`,
              testName: `Validate Result Item (${relFile}[${itemIdx}])`,
              errorCode: 'EMPTY_RESULT_ARTIFACT',
              errorMessage: `Entry ${itemIdx} in '${relFile}' is not an object.`,
              commitSha: params.commitSha,
              artifactSha256: params.artifactSha256,
              sourceLocation: relFile,
            })
          );
          continue;
        }
        const item = raw as Record<string, unknown>;
        const testId = typeof item.testId === 'string' ? item.testId.trim() : '';
        const testGroup = typeof item.testGroup === 'string' ? item.testGroup.trim() : '';
        const rawStatus = typeof item.status === 'string' ? item.status.trim() : '';
        if (!testId || !testGroup) {
          merged.push(
            makeConsolidateSyntheticFailure({
              testId: testId || `CONSOLIDATE-MISSING-FIELDS-${fileIdx + 1}-${itemIdx + 1}`,
              testName: typeof item.testName === 'string' && item.testName ? item.testName : `Result Schema Check (${relFile}[${itemIdx}])`,
              errorCode: 'EMPTY_RESULT_ARTIFACT',
              errorMessage: `Entry ${itemIdx} in '${relFile}' is missing required non-empty 'testId' or 'testGroup'.`,
              commitSha: params.commitSha,
              artifactSha256: params.artifactSha256,
              sourceLocation: relFile,
            })
          );
          continue;
        }

        let status = rawStatus as CiTestStatus;
        let errorCode = typeof item.errorCode === 'string' && item.errorCode.trim() ? item.errorCode.trim() : null;
        let errorMessage = typeof item.errorMessage === 'string' && item.errorMessage.trim() ? item.errorMessage.trim() : null;
        let actualResult = typeof item.actualResult === 'string' ? item.actualResult : rawStatus;

        if (!validStatusSet.has(rawStatus)) {
          status = 'FAIL';
          errorCode = 'INVALID_RESULT_STATUS';
          errorMessage = `Result '${testId}' in '${relFile}' reported unsupported status '${rawStatus || '(empty)'}'.`;
          actualResult = errorMessage;
        } else {
          const itemCommit = typeof item.commitSha === 'string' ? item.commitSha.trim().toLowerCase() : '';
          const itemArtifact = typeof item.artifactSha256 === 'string' ? item.artifactSha256.trim().toLowerCase() : '';
          const commitMismatch = enforceCommit && itemCommit !== expectedCommit;
          const allowPrePackagingPlaceholder =
            PRE_PACKAGING_TEST_IDS.has(testId) &&
            (itemArtifact === 'pending-build-once' || itemArtifact === 'upstream_build_failed');
          const allowUpstreamBlockedPlaceholder =
            status === 'BLOCKED' &&
            (itemArtifact === 'upstream_build_failed' || itemArtifact === 'missing' || itemArtifact === '');
          const artifactMismatch =
            enforceArtifact &&
            !allowPrePackagingPlaceholder &&
            !allowUpstreamBlockedPlaceholder &&
            itemArtifact !== expectedArtifact;

          if (commitMismatch || artifactMismatch) {
            status = 'FAIL';
            errorCode = 'RESULT_PROVENANCE_MISMATCH';
            errorMessage = `Result '${testId}' provenance mismatch in '${relFile}' (commit='${itemCommit || '(empty)'}' expected='${expectedCommit}', artifact='${itemArtifact || '(empty)'}' expected='${expectedArtifact}').`;
            actualResult = errorMessage;
          }
        }

        merged.push({
          testId,
          testName: typeof item.testName === 'string' && item.testName ? item.testName : testId,
          testGroup,
          status,
          mandatory: typeof item.mandatory === 'boolean' ? item.mandatory : true,
          durationMs: typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) ? item.durationMs : 0,
          commitSha: typeof item.commitSha === 'string' ? item.commitSha : '',
          artifactSha256: typeof item.artifactSha256 === 'string' ? item.artifactSha256 : '',
          dependencyIds: Array.isArray(item.dependencyIds) ? item.dependencyIds.map(String) : [],
          errorCode,
          errorMessage,
          expectedResult: typeof item.expectedResult === 'string' ? item.expectedResult : 'PASS',
          actualResult,
          diagnosticLogPath: typeof item.diagnosticLogPath === 'string' ? item.diagnosticLogPath : null,
          sourceLocation: (typeof item.sourceLocation === 'string' && item.sourceLocation) || relFile,
          reproductionCommand: typeof item.reproductionCommand === 'string' ? item.reproductionCommand : '',
          sharedRootCauseGroup: typeof item.sharedRootCauseGroup === 'string' ? item.sharedRootCauseGroup : null,
        });
      }
    }
  }

  const totalMs =
    typeof params.totalDurationMs === 'number' && Number.isFinite(params.totalDurationMs) && params.totalDurationMs > 0
      ? params.totalDurationMs
      : merged.reduce((a, r) => Math.max(a, r.durationMs), 0);

  const bundle = buildConsolidatedSummary({
    mode: params.mode,
    ciScope,
    commitSha: params.commitSha,
    artifactSha256: params.artifactSha256,
    buildConfigHash: computeRepoStateHash(params.repoRoot),
    totalDurationMs: totalMs,
    results: merged,
    expectedMandatoryIds: params.expectedMandatoryIds,
  });
  writeReportBundle(params.outDir, bundle);
  const exitCode = params.strictGate && !bundle.summary.qualityGate.passed ? 1 : 0;
  return { bundle, exitCode };
}

export function isCliEntrypoint(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  try {
    const scriptPath = path.resolve(fileURLToPath(moduleUrl));
    const invokedPath = path.resolve(argv1);
    const norm = (p: string): string => {
      let resolved = p;
      try {
        resolved = fs.realpathSync(p);
      } catch {
        // Fallback to path.resolve if path doesn't exist in synthetic unit test
      }
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return norm(scriptPath) === norm(invokedPath);
  } catch {
    return false;
  }
}

function parseCiScopeArg(raw: string): CiScope {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed) {
    const envScope = String(process.env.SAM_ATT_CI_SCOPE || '').trim().toLowerCase();
    if ((VALID_CI_SCOPES as readonly string[]).includes(envScope)) {
      return envScope as CiScope;
    }
    if (String(process.env.SAM_ATT_RUN_MARIADB || '').trim().toLowerCase() === 'true') {
      return 'full';
    }
    return 'app-deploy';
  }
  if (!(VALID_CI_SCOPES as readonly string[]).includes(trimmed)) {
    throw new Error(`INVALID_CI_SCOPE: Unsupported --ci-scope '${raw}'. Expected one of: ${VALID_CI_SCOPES.join(', ')}.`);
  }
  return trimmed as CiScope;
}

async function main(): Promise<void> {
  const cmd = String(process.argv[2] || 'run').trim();
  const repoRoot = process.cwd();
  const outDir = path.resolve(repoRoot, readArg('--out-dir') || path.join(os.tmpdir(), 'sam_att_ci_v2_reports'));
  const ciScope = parseCiScopeArg(readArg('--ci-scope'));

  if (cmd === 'consolidate') {
    const inputArg = readArg('--input-dir');
    const commitSha = readArg('--commit-sha') || process.env.GITHUB_SHA || 'unknown';
    const artifactSha = readArg('--artifact-sha256') || 'unknown';
    const modeRaw = (readArg('--mode') || 'diagnostic-collect-all') as CiConsolidatedSummary['mode'];
    const strictGate = hasFlag('--strict-gate');
    const totalMsArg = Number(readArg('--total-duration-ms') || 0) || undefined;

    const { bundle, exitCode } = consolidateResultArtifacts({
      inputDir: inputArg,
      outDir,
      commitSha,
      artifactSha256: artifactSha,
      mode: modeRaw,
      ciScope,
      repoRoot,
      totalDurationMs: totalMsArg,
      strictGate,
    });

    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, bundle.markdown, 'utf8');
    }
    process.stdout.write(
      JSON.stringify({
        ok: bundle.summary.qualityGate.passed,
        ciScope: bundle.summary.ciScope,
        releasePublicationAllowed: bundle.summary.releasePublicationAllowed,
        counts: bundle.summary.counts,
        qualityGate: bundle.summary.qualityGate,
      }) + '\n'
    );
    process.exit(exitCode);
  }

  const fastOnly = hasFlag('--fast') || cmd === 'fast';
  const failedIds = readArg('--failed-ids')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const selectedGroups = readArg('--groups')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const injectFailures = readArg('--inject-fail')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const mode: CiConsolidatedSummary['mode'] = hasFlag('--release-gate')
    ? 'final-release-acceptance'
    : failedIds.length > 0 || selectedGroups.length > 0
      ? 'focused-retest'
      : 'diagnostic-collect-all';

  const { summary, exitCode } = await runParallelCollectAll({
    repoRoot,
    outDir,
    mode,
    ciScope,
    commitSha: readArg('--commit-sha') || undefined,
    artifactSha256: readArg('--artifact-sha256') || undefined,
    selectedGroups,
    failedIds,
    dependencyAware: hasFlag('--dependency-aware'),
    previousSummaryPath: readArg('--previous-summary') || undefined,
    injectFailures,
    fastOnly,
  });

  process.stdout.write(
    JSON.stringify(
      {
        mode: summary.mode,
        ciScope: summary.ciScope,
        totalDurationMs: summary.totalDurationMs,
        sequentialBaselineEstimateMs: summary.sequentialBaselineEstimateMs,
        parallelSpeedupFactor: summary.parallelSpeedupFactor,
        counts: summary.counts,
        qualityGate: summary.qualityGate,
        outDir,
      },
      null,
      2
    ) + '\n'
  );
  process.exit(exitCode);
}

const isEntrypoint = isCliEntrypoint(process.argv[1], import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.stack || err.message : String(err)}\n`);
    process.exit(1);
  });
}
