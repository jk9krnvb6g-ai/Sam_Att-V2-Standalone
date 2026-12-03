/**
 * ============================================================================
 * CLI Helper สำหรับ Isolated Staging & Privileged Activation Worker
 * (SAM-DEV V1.2 Remediation: P0-02, P0-03, P0-04, P0-05)
 * ไฟล์: backend/src/modules/deployment/cli-stage.ts
 * ============================================================================
 * คำสั่งย่อย:
 * - verify-release  : ตรวจ approved-releases.json + artifact archive SHA-256 (optional)
 * - verify-rollback : ตรวจ snapshotDir กับ approved-releases.json + rollbackAllowed=true
 * - write-staged    : สร้าง staged-verification.json + release-manifest.json + .sha256 หลัง Build ใน Staging (ห้ามรันใน SYSTEM)
 * - verify-staged   : ตรวจความถูกต้องของ staged-verification.json และไฟล์ทั้งหมดใน Staging (รันโดย SYSTEM Worker ก่อน Activate)
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { writeReleaseManifest } from '../../config/release.ts';
import {
  assertNoReparsePoint,
  loadApprovedReleasePolicy,
  verifyApprovedReleaseForUpdate,
} from './releasePolicy.ts';
import {
  assertNonSystemBuildIdentity,
  collectDirectoryDigests,
  computeFileSha256,
  DEFAULT_EXCLUDED_STAGE_TOP_DIRS,
  verifyRollbackCandidateAgainstPolicy,
  verifyStagedReleaseIntegrity,
  type StagedVerificationRecord,
} from './isolatedStaging.ts';

function readArg(flag: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return String(process.argv[idx + 1] || '').trim();
  }
  return '';
}

function main(): void {
  const mode = String(process.argv[2] || '').trim();
  const policyFile = readArg('--policy');
  if (policyFile) {
    process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyFile;
  }

  try {
    const policyStatus = loadApprovedReleasePolicy();

    if (mode === 'verify-release') {
      const releaseId = readArg('--release-id');
      const archivePath = readArg('--archive');
      const entry = verifyApprovedReleaseForUpdate(policyStatus, releaseId);
      let actualArchiveSha: string | null = null;
      if (archivePath) {
        actualArchiveSha = computeFileSha256(archivePath);
        if (actualArchiveSha !== entry.artifactSha256!.toLowerCase()) {
          throw Object.assign(
            new Error(
              `ARTIFACT_SHA256_MISMATCH: ค่า SHA-256 จริง (${actualArchiveSha}) ไม่ตรงกับ approved-releases.json (${entry.artifactSha256})`
            ),
            { code: 'ARTIFACT_SHA256_MISMATCH' }
          );
        }
      }
      process.stdout.write(
        JSON.stringify({
          ok: true,
          approvedEntry: entry,
          actualArchiveSha,
          allowedRepository: policyStatus.policy.allowedRepository,
          allowedBranch: policyStatus.policy.allowedBranch,
        }) + '\n'
      );
      process.exit(0);
    }

    if (mode === 'verify-rollback') {
      const snapshotDir = readArg('--snapshot-dir');
      const releaseId = readArg('--release-id');
      const verified = verifyRollbackCandidateAgainstPolicy({
        policyStatus,
        snapshotDir,
        requestedReleaseId: releaseId || null,
      });
      process.stdout.write(JSON.stringify({ ok: true, ...verified }) + '\n');
      process.exit(0);
    }

    if (mode === 'write-staged') {
      const stagedReleaseDir = path.resolve(readArg('--staged-dir'));
      const releaseId = readArg('--release-id');
      const commitSha = readArg('--commit-sha').toLowerCase();
      const artifactSha = readArg('--artifact-sha').toLowerCase();
      const version = readArg('--version') || '2.0.0';
      const provenance = readArg('--provenance') || 'Stage_Build_Sam_Att.ps1';
      const activeAppDir = readArg('--active-app-dir');

      const builder = assertNonSystemBuildIdentity({
        username: readArg('--builder-user') || process.env.USERNAME || process.env.USER,
        userSid: readArg('--builder-sid') || null,
      });
      const entry = verifyApprovedReleaseForUpdate(policyStatus, releaseId);
      if (commitSha !== entry.commitSha.toLowerCase()) {
        throw Object.assign(
          new Error(`COMMIT_MISMATCH: Source commit '${commitSha}' != approved '${entry.commitSha}'`),
          { code: 'COMMIT_MISMATCH' }
        );
      }
      if (artifactSha !== entry.artifactSha256!.toLowerCase()) {
        throw Object.assign(
          new Error(`ARTIFACT_SHA256_MISMATCH: Archive SHA '${artifactSha}' != approved '${entry.artifactSha256}'`),
          { code: 'ARTIFACT_SHA256_MISMATCH' }
        );
      }

      const stagedAppDir = path.join(stagedReleaseDir, 'app');
      assertNoReparsePoint(stagedReleaseDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      assertNoReparsePoint(stagedAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

      writeReleaseManifest(
        {
          serviceName: 'Sam_Att V2 Standalone',
          version,
          releaseId: entry.id,
          commitSha,
          buildTimestamp: new Date().toISOString(),
          provenance: `isolated-staging:${provenance}:sha256=${artifactSha}`,
        },
        path.join(stagedAppDir, 'release-manifest.json')
      );

      const files = collectDirectoryDigests(stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS));
      const verification: StagedVerificationRecord = {
        schemaVersion: 1,
        releaseId: path.basename(stagedReleaseDir),
        approvedReleaseId: entry.id,
        version,
        commitSha,
        artifactSha256: artifactSha,
        provenance: entry.provenance,
        stagedAt: new Date().toISOString(),
        builtAsSystem: false,
        builderUsername: builder.username,
        builderSid: builder.userSid,
        activeAppHasGit: activeAppDir ? fs.existsSync(path.join(activeAppDir, '.git')) : false,
        dbPreflightPassed: true,
        minSchemaVersion: entry.minSchemaVersion,
        fileCount: files.length,
        files,
      };
      const verPath = path.join(stagedReleaseDir, 'staged-verification.json');
      const verJson = JSON.stringify(verification, null, 2) + '\n';
      fs.writeFileSync(verPath, verJson, 'utf8');
      const verSha = crypto.createHash('sha256').update(verJson, 'utf8').digest('hex').toLowerCase();
      fs.writeFileSync(`${verPath}.sha256`, `${verSha}  staged-verification.json\n`, 'utf8');

      process.stdout.write(JSON.stringify({ ok: true, verificationPath: verPath, fileCount: files.length }) + '\n');
      process.exit(0);
    }

    if (mode === 'verify-staged') {
      const stagedReleaseDir = readArg('--staged-dir');
      const releaseId = readArg('--release-id');
      const result = verifyStagedReleaseIntegrity({
        stagedReleaseDir,
        policyStatus,
        approvedReleaseId: releaseId,
      });
      process.stdout.write(
        JSON.stringify({
          ok: true,
          approvedReleaseId: result.approvedEntry.id,
          commitSha: result.verification.commitSha,
          artifactSha256: result.verification.artifactSha256,
          version: result.verification.version,
          stagedAppDir: result.stagedAppDir,
          fileCount: result.verification.fileCount,
        }) + '\n'
      );
      process.exit(0);
    }

    throw Object.assign(new Error(`UNKNOWN_CLI_MODE: '${mode}'`), { code: 'UNKNOWN_CLI_MODE' });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || 'STAGE_CLI_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(JSON.stringify({ ok: false, errorCode: code, message }) + '\n');
    process.exit(1);
  }
}

main();
