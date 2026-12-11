/**
 * ============================================================================
 * REST API Routes — Central Automation Engine (Master Hotfix #01 Hardened)
 * File: backend/src/modules/automation/routes.ts
 * ============================================================================
 * RBAC Policy:
 * - ADMIN: Full read, manual execution, retry, cancel, termination acknowledge,
 *          and strict rule configuration
 * - RESPONSIBLE_STAFF: Read summary/jobs/rules + trigger/retry approved
 *                      operational tasks only
 * - GENERAL_USER: Strictly denied (403 FORBIDDEN)
 */
import { Router } from 'express';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import {
  acknowledgeAutomationJobTermination,
  cancelAutomationJob,
  enqueueAndRunAutomationJob,
  getAutomationJobById,
  getAutomationSummary,
  listAutomationJobs,
  listAutomationRules,
  retryAutomationJob,
  updateAutomationRule,
} from './engine.ts';

export const automationRouter = Router();

const ALLOWED_RUN_BODY_KEYS = new Set([
  'ruleKey',
  'idempotencyKey',
  'payload',
  'async',
  'awaitCompletion',
]);

const ALLOWED_RETRY_BODY_KEYS = new Set(['idempotencyKey', 'async', 'awaitCompletion']);

automationRouter.get(
  '/automation/summary',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (_req, res) => {
    res.json(getAutomationSummary());
  }
);

automationRouter.get(
  '/automation/rules',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (_req, res) => {
    res.json({
      rules: listAutomationRules(),
      summary: getAutomationSummary(),
    });
  }
);

automationRouter.put(
  '/automation/rules/:ruleKey',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const rawBody =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : undefined;
      if (!rawBody) {
        res.status(400).json({
          error: 'INVALID_RULE_FIELDS',
          message: 'คำขออัปเดตกฎต้องเป็น JSON Object ที่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const result = await updateAutomationRule({
        ruleKey: String(req.params.ruleKey || ''),
        enabled: rawBody.enabled,
        intervalMinutes: rawBody.intervalMinutes,
        maxRetries: rawBody.maxRetries,
        timeoutMs: rawBody.timeoutMs,
        rawBody,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          requestId: req.requestId,
        });
        return;
      }
      res.json({
        status: 'UPDATED',
        rule: result.rule,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.get(
  '/automation/jobs',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const ruleKey = typeof req.query.ruleKey === 'string' ? req.query.ruleKey : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 40;
    res.json({
      items: listAutomationJobs({ status, ruleKey, limit }),
      summary: getAutomationSummary(),
    });
  }
);

automationRouter.get(
  '/automation/jobs/:jobId',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (req, res) => {
    const job = getAutomationJobById(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({
        error: 'JOB_NOT_FOUND',
        message: 'ไม่พบรหัสงานอัตโนมัติที่ระบุ',
        requestId: req.requestId,
      });
      return;
    }
    res.json({ job });
  }
);

automationRouter.post(
  '/automation/jobs/run',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        res.status(400).json({
          error: 'INVALID_PAYLOAD_FIELDS',
          message: 'คำขอสั่งรันงานอัตโนมัติต้องเป็น JSON Object ที่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const unknownKeys = Object.keys(req.body as Record<string, unknown>).filter(
        (k) => !ALLOWED_RUN_BODY_KEYS.has(k)
      );
      if (unknownKeys.length > 0) {
        res.status(400).json({
          error: 'INVALID_PAYLOAD_FIELDS',
          message: `ไม่อนุญาตฟิลด์ที่ไม่รองรับในคำขอสั่งรันงาน: ${unknownKeys.join(', ')}`,
          requestId: req.requestId,
        });
        return;
      }

      const ruleKey = String(req.body.ruleKey || '').trim().toUpperCase();
      if (req.body.payload !== undefined && (req.body.payload === null || typeof req.body.payload !== 'object' || Array.isArray(req.body.payload))) {
        res.status(400).json({
          error: 'INVALID_PAYLOAD_FIELDS',
          message: 'payload ต้องเป็น JSON Object ที่ถูกต้องเท่านั้น',
          requestId: req.requestId,
        });
        return;
      }

      const awaitCompletion =
        req.body.async === true ? false : req.body.awaitCompletion === false ? false : true;

      const result = await enqueueAndRunAutomationJob({
        ruleKey,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        triggerMode: 'MANUAL',
        idempotencyKey:
          typeof req.body.idempotencyKey === 'string' ? req.body.idempotencyKey : null,
        payload:
          req.body.payload !== undefined
            ? (req.body.payload as Record<string, unknown>)
            : undefined,
        awaitCompletion,
      });

      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          activeJobId: result.activeJobId,
          requestId: req.requestId,
        });
        return;
      }

      res.status(result.deduplicated ? 200 : 201).json({
        status: result.job.status,
        deduplicated: Boolean(result.deduplicated),
        job: result.job,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.post(
  '/automation/jobs/:jobId/retry',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      const unknownKeys = Object.keys(body).filter((k) => !ALLOWED_RETRY_BODY_KEYS.has(k));
      if (unknownKeys.length > 0) {
        res.status(400).json({
          error: 'INVALID_PAYLOAD_FIELDS',
          message: `ไม่อนุญาตฟิลด์ที่ไม่รองรับในคำขอรันซ้ำ: ${unknownKeys.join(', ')}`,
          requestId: req.requestId,
        });
        return;
      }

      const awaitCompletion =
        body.async === true ? false : body.awaitCompletion === false ? false : true;

      const result = await retryAutomationJob({
        jobId: String(req.params.jobId || ''),
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        idempotencyKey:
          typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
        awaitCompletion,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          requestId: req.requestId,
        });
        return;
      }
      res.status(result.deduplicated ? 200 : 201).json({
        status: result.job.status,
        retriedFromJobId: result.retriedFromJobId,
        deduplicated: Boolean(result.deduplicated),
        job: result.job,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.post(
  '/automation/jobs/:jobId/cancel',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const result = await cancelAutomationJob({
        jobId: String(req.params.jobId || ''),
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          requestId: req.requestId,
        });
        return;
      }
      res.json({
        status: result.job.status,
        job: result.job,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.post(
  '/automation/jobs/:jobId/acknowledge-termination',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const result = await acknowledgeAutomationJobTermination({
        jobId: String(req.params.jobId || ''),
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          requestId: req.requestId,
        });
        return;
      }
      res.json({
        status: 'ACKNOWLEDGED',
        lockReleased: result.lockReleased,
        job: result.job,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
