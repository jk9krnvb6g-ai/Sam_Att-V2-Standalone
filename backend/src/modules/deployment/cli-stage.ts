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
  classifyAndVerifyPackageMode,
  collectDirectoryDigests,
  computeFileSha256,
  DEFAULT_EXCLUDED_STAGE_TOP_DIRS,
  verifyRollbackCandidateAgainstPolicy,
  verifyStagedReleaseIntegrity,
  type PackageDeploymentMode,
  type StagedVerificationRecord,
} from './isolatedStaging.ts';
import {
  createBoundForwardAncestryProof,
  proveCommitAncestry,
  resolveAncestryProofSecretContext,
  verifyForwardUpdateAncestryFailClosed,
  type BoundForwardAncestryProof,
} from './releaseSelection.ts';

function readArg(flag: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return String(process.argv[idx + 1] || '').trim();
  }
  return '';
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function readJsonFileOrNull(filePath: string): Record<string, unknown> | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  assertNoReparsePoint(filePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

async function main(): Promise<void> {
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

    if (mode === 'classify-package') {
      const packageDir = readArg('--package-dir');
      const releaseId = readArg('--release-id');
      const expectedCommitArg = readArg('--commit-sha');
      let expectedCommitSha = expectedCommitArg ? expectedCommitArg.toLowerCase() : undefined;
      if (releaseId) {
        const entry = verifyApprovedReleaseForUpdate(policyStatus, releaseId);
        expectedCommitSha = entry.commitSha.toLowerCase();
      }
      const classification = classifyAndVerifyPackageMode({
        packageRoot: packageDir,
        expectedCommitSha,
        requireFrontendBuildMarkers: !hasFlag('--allow-minimal-source'),
      });
      process.stdout.write(JSON.stringify({ ok: true, ...classification }) + '\n');
      process.exit(0);
    }

    if (mode === 'verify-ancestry') {
      const appDir = readArg('--app-dir');
      const releaseId = readArg('--release-id');
      let targetCommit = readArg('--target-commit').toLowerCase();
      let targetCapability: string | null = null;

      if (releaseId) {
        const entry = verifyApprovedReleaseForUpdate(policyStatus, releaseId);
        if (targetCommit && targetCommit !== entry.commitSha.toLowerCase()) {
          throw Object.assign(
            new Error(`COMMIT_MISMATCH: targetCommit '${targetCommit}' != approved '${entry.commitSha}'`),
            { code: 'COMMIT_MISMATCH' }
          );
        }
        targetCommit = entry.commitSha.toLowerCase();
        targetCapability = entry.releaseCapability || null;
      } else if (targetCommit) {
        const matched = policyStatus.policy.approvedReleases.find(
          (r) => r.commitSha.toLowerCase() === targetCommit
        );
        if (matched?.releaseCapability) {
          targetCapability = matched.releaseCapability;
        }
      }

      if (!appDir) {
        throw Object.assign(new Error('APP_DIR_REQUIRED: --app-dir is required for verify-ancestry'), {
          code: 'APP_DIR_REQUIRED',
        });
      }

      let passedProof: unknown = undefined;
      let explicitProofSupplied = false;
      const proofFile = readArg('--proof-file');
      const requestFile = readArg('--request-file');
      const stagedDir = readArg('--staged-dir');
      const envFile = readArg('--env-file') || null;
      const gitRepoDir = readArg('--git-repo-dir') || null;
      const allowGitHubCompare = !hasFlag('--no-github-compare');

      let proofFileSha256: string | null = null;
      if (proofFile) {
        explicitProofSupplied = true;
        if (!fs.existsSync(proofFile)) {
          throw Object.assign(new Error(`INVALID_ANCESTRY_PROOF: Proof file '${proofFile}' not found`), {
            code: 'INVALID_ANCESTRY_PROOF',
          });
        }
        try {
          proofFileSha256 = computeFileSha256(proofFile);
          passedProof = JSON.parse(fs.readFileSync(proofFile, 'utf8').replace(/^\uFEFF/, ''));
        } catch {
          throw Object.assign(new Error(`INVALID_ANCESTRY_PROOF: Proof file '${proofFile}' is malformed JSON`), {
            code: 'INVALID_ANCESTRY_PROOF',
          });
        }
      } else if (requestFile && fs.existsSync(requestFile)) {
        const reqObj = readJsonFileOrNull(requestFile);
        if (reqObj && 'ancestryProof' in reqObj && reqObj.ancestryProof !== undefined) {
          passedProof = reqObj.ancestryProof;
          explicitProofSupplied = true;
        }
      } else if (stagedDir) {
        const stagedVerPath = path.join(path.resolve(stagedDir), 'staged-verification.json');
        const stagedObj = readJsonFileOrNull(stagedVerPath);
        if (stagedObj && 'ancestryProof' in stagedObj && stagedObj.ancestryProof !== undefined) {
          passedProof = stagedObj.ancestryProof;
          explicitProofSupplied = true;
        }
      }

      const outcome = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        targetCommitSha: targetCommit,
        allowedRepository: policyStatus.policy.allowedRepository,
        targetReleaseCapability: targetCapability,
        gitRepoDir,
        envFilePath: envFile,
        passedProof,
        explicitProofSupplied,
        allowGitHubCompare,
      });

      const signingContext = resolveAncestryProofSecretContext(envFile);
      const safeDiagnostics = {
        signingContextSource: outcome.diagnostics?.signingContextSource ?? signingContext.source,
        explicitEnvFileSupplied: outcome.diagnostics?.explicitEnvFileSupplied ?? signingContext.explicitEnvFileSupplied,
        envOverridePresent: outcome.diagnostics?.envOverridePresent ?? signingContext.envOverridePresent,
        proofFileSha256,
        proofDigest: outcome.diagnostics?.proofDigest ?? outcome.boundProof?.proofDigest ?? null,
        canonicalPayloadDigest: outcome.diagnostics?.canonicalPayloadDigest ?? outcome.boundProof?.proofDigest ?? null,
        installedCommitSha: outcome.installedCommitSha,
        targetCommitSha: outcome.targetCommitSha,
        approvedReleaseId: releaseId || null,
      };

      if (!outcome.ok) {
        throw Object.assign(new Error(outcome.message), {
          code: outcome.errorCode || 'ORDERING_UNPROVABLE',
          diagnostics: safeDiagnostics,
        });
      }

      const outProofPath = readArg('--out-proof');
      if (outProofPath && outcome.boundProof) {
        const outDir = path.dirname(path.resolve(outProofPath));
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(outProofPath, JSON.stringify(outcome.boundProof, null, 2) + '\n', 'utf8');
      }

      process.stdout.write(JSON.stringify({ ...outcome, diagnostics: safeDiagnostics }) + '\n');
      process.exit(0);
    }

    if (mode === 'create-ancestry-proof') {
      const installedCommit = readArg('--installed-commit').toLowerCase();
      const targetCommit = readArg('--target-commit').toLowerCase();
      const gitRepoDir = readArg('--git-repo-dir') || process.cwd();
      const envFile = readArg('--env-file') || null;
      const outPath = readArg('--out');
      const allowGitHubCompare = !hasFlag('--no-github-compare');

      const proof = await proveCommitAncestry({
        baseCommit: installedCommit,
        headCommit: targetCommit,
        cwd: gitRepoDir,
        allowGitHubCompare,
      });
      if (proof.relation !== 'FORWARD_DESCENDANT') {
        const code =
          proof.relation === 'ANCESTOR_OLDER'
            ? 'DOWNGRADE_NOT_ALLOWED'
            : proof.relation === 'DIVERGED'
              ? 'HISTORY_DIVERGED'
              : proof.relation === 'IDENTICAL'
                ? 'NO_UPDATE_AVAILABLE'
                : proof.reasonCode || 'ORDERING_UNPROVABLE';
        throw Object.assign(new Error(`${code}: ${proof.detailThai}`), { code });
      }
      const methodUsed: 'GIT_MERGE_BASE' | 'GITHUB_COMPARE' =
        proof.method === 'GIT_MERGE_BASE' ? 'GIT_MERGE_BASE' : 'GITHUB_COMPARE';
      const signingContext = resolveAncestryProofSecretContext(envFile);
      const bound = createBoundForwardAncestryProof({
        repository: policyStatus.policy.allowedRepository,
        installedCommitSha: installedCommit,
        targetCommitSha: targetCommit,
        method: methodUsed,
        envFilePath: envFile,
      });
      if (!bound.hmacSignature) {
        throw Object.assign(
          new Error(
            `ORDERING_UNPROVABLE: Cannot create signed transferred ancestry proof because signing secret is unavailable (signingContextSource=${signingContext.source}).`
          ),
          {
            code: 'ORDERING_UNPROVABLE',
            diagnostics: {
              signingContextSource: signingContext.source,
              explicitEnvFileSupplied: signingContext.explicitEnvFileSupplied,
              envOverridePresent: signingContext.envOverridePresent,
              proofDigest: bound.proofDigest,
              installedCommitSha: installedCommit,
              targetCommitSha: targetCommit,
            },
          }
        );
      }
      let proofFileSha256: string | null = null;
      if (outPath) {
        const outDir = path.dirname(path.resolve(outPath));
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(outPath, JSON.stringify(bound, null, 2) + '\n', 'utf8');
        proofFileSha256 = computeFileSha256(outPath);
      }
      process.stdout.write(
        JSON.stringify({
          ok: true,
          boundProof: bound,
          diagnostics: {
            signingContextSource: signingContext.source,
            explicitEnvFileSupplied: signingContext.explicitEnvFileSupplied,
            envOverridePresent: signingContext.envOverridePresent,
            proofFileSha256,
            proofDigest: bound.proofDigest,
            installedCommitSha: installedCommit,
            targetCommitSha: targetCommit,
          },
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
      const metadataModeRaw = readArg('--metadata-mode');
      const provenanceVerifiedRaw = readArg('--provenance-verified');
      const scannerManifestVerifiedRaw = readArg('--scanner-manifest-verified');
      const packageModeRaw = readArg('--package-mode');
      const fileIntegrityVerifiedRaw = readArg('--file-integrity-verified');
      const ancestryProofFile = readArg('--ancestry-proof-file');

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

      let ancestryProof: BoundForwardAncestryProof | null = null;
      if (ancestryProofFile && fs.existsSync(ancestryProofFile)) {
        const parsedProof = readJsonFileOrNull(ancestryProofFile);
        if (parsedProof && parsedProof.relation === 'FORWARD_DESCENDANT') {
          ancestryProof = parsedProof as unknown as BoundForwardAncestryProof;
        }
      }

      const packageMode: PackageDeploymentMode | undefined =
        packageModeRaw === 'VERIFIED_SELF_CONTAINED'
          ? 'VERIFIED_SELF_CONTAINED'
          : packageModeRaw === 'VERIFIED_PREBUILT'
            ? 'VERIFIED_PREBUILT'
            : packageModeRaw === 'SOURCE_BUILD'
              ? 'SOURCE_BUILD'
              : undefined;
      const isPrebuiltMode =
        packageMode === 'VERIFIED_PREBUILT' || packageMode === 'VERIFIED_SELF_CONTAINED';

      const manifestPathInStage = path.join(stagedAppDir, 'release-manifest.json');
      if (!isPrebuiltMode || !fs.existsSync(manifestPathInStage)) {
        writeReleaseManifest(
          {
            serviceName: 'Sam_Att V2 Standalone',
            version,
            releaseId: entry.id,
            commitSha,
            buildTimestamp: new Date().toISOString(),
            provenance: `isolated-staging:${provenance}:sha256=${artifactSha}`,
          },
          manifestPathInStage
        );
      }

      const files = collectDirectoryDigests(stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS), {
        includeApprovedConfigTemplates: true,
        forbidExtraConfigFiles: true,
      });
      const metadataVerificationMode =
        metadataModeRaw === 'LEGACY_COMPATIBILITY_AUTHORIZED'
          ? 'LEGACY_COMPATIBILITY_AUTHORIZED'
          : metadataModeRaw === 'MODERN_AUTHORITATIVE'
            ? 'MODERN_AUTHORITATIVE'
            : undefined;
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
        ...(packageMode ? { packageMode } : {}),
        ...(isPrebuiltMode ? { prebuiltVerified: true, selfContained: packageMode === 'VERIFIED_SELF_CONTAINED' } : {}),
        ...(fileIntegrityVerifiedRaw ? { fileIntegrityManifestVerified: fileIntegrityVerifiedRaw === 'true' } : {}),
        ...(metadataVerificationMode ? { metadataVerificationMode } : {}),
        ...(provenanceVerifiedRaw ? { provenanceVerified: provenanceVerifiedRaw === 'true' } : {}),
        ...(scannerManifestVerifiedRaw ? { scannerManifestVerified: scannerManifestVerifiedRaw === 'true' } : {}),
        ...(ancestryProof ? { ancestryProof } : {}),
        fileCount: files.length,
        files,
      };
      const verPath = path.join(stagedReleaseDir, 'staged-verification.json');
      const verJson = JSON.stringify(verification, null, 2) + '\n';
      fs.writeFileSync(verPath, verJson, 'utf8');
      const verSha = crypto.createHash('sha256').update(verJson, 'utf8').digest('hex').toLowerCase();
      fs.writeFileSync(`${verPath}.sha256`, `${verSha}  staged-verification.json\n`, 'utf8');

      process.stdout.write(JSON.stringify({ ok: true, verificationPath: verPath, fileCount: files.length, packageMode: packageMode || 'SOURCE_BUILD' }) + '\n');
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
          packageMode: result.verification.packageMode || 'SOURCE_BUILD',
          prebuiltVerified: Boolean(result.verification.prebuiltVerified),
          selfContained: Boolean(result.verification.selfContained),
          metadataVerificationMode: result.verification.metadataVerificationMode || null,
          hasAncestryProof: Boolean(result.verification.ancestryProof),
        }) + '\n'
      );
      process.exit(0);
    }

    throw Object.assign(new Error(`UNKNOWN_CLI_MODE: '${mode}'`), { code: 'UNKNOWN_CLI_MODE' });
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || 'STAGE_CLI_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    const diagnostics = (err as { diagnostics?: Record<string, unknown> })?.diagnostics;
    process.stderr.write(
      JSON.stringify({
        ok: false,
        errorCode: code,
        message,
        ...(diagnostics ? { diagnostics } : {}),
      }) + '\n'
    );
    process.exit(1);
  }
}

void main();
