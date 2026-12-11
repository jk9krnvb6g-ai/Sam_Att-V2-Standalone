/**
 * ============================================================================
 * REST API Routes — Central Automation Engine (Phase 3)
 * File: backend/src/modules/automation/routes.ts
 * ============================================================================
 * RBAC Policy:
 * - ADMIN: Full read, manual execution, retry, cancel, and rule configuration
 * - RESPONSIBLE_STAFF: Read summary/jobs/rules + trigger approved operational tasks
 * - GENERAL_USER: Strictly denied (403 FORBIDDEN)
 */
import { Router } from 'express';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import {
  cancelAutomationJob,
  enqueueAndRunAutomationJob,
  getAutomationJobById,
  getAutomationSummary,
  listAutomationJobs,
  listAutomationRules,
  updateAutomationRule,
} from './engine.ts';

export const automationRouter = Router();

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
      const result = await updateAutomationRule({
        ruleKey: String(req.params.ruleKey || ''),
        enabled: req.body?.enabled,
        intervalMinutes: req.body?.intervalMinutes,
        maxRetries: req.body?.maxRetries,
        timeoutMs: req.body?.timeoutMs,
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
      const ruleKey = String(req.body?.ruleKey || '').trim().toUpperCase();
      const rules = listAutomationRules();
      const matchingRule = rules.find((r) => r.ruleKey === ruleKey);

      if (
        matchingRule &&
        req.user!.role !== 'ADMIN' &&
        !matchingRule.allowedRolesToRun.includes(req.user!.role as 'ADMIN' | 'RESPONSIBLE_STAFF')
      ) {
        res.status(403).json({
          error: 'FORBIDDEN_ROLE',
          message: `งาน "${matchingRule.labelThai}" สงวนสิทธิ์การสั่งทำงานเฉพาะผู้ดูแลระบบ (ADMIN)`,
          requestId: req.requestId,
        });
        return;
      }

      const result = await enqueueAndRunAutomationJob({
        ruleKey,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        triggerMode: 'MANUAL',
        idempotencyKey:
          typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : null,
        payload:
          req.body?.payload && typeof req.body.payload === 'object'
            ? (req.body.payload as Record<string, unknown>)
            : undefined,
        awaitCompletion: req.body?.async === true ? false : true,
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
      const prev = getAutomationJobById(String(req.params.jobId || ''));
      if (!prev) {
        res.status(404).json({
          error: 'JOB_NOT_FOUND',
          message: 'ไม่พบรหัสงานเดิมที่ต้องการรันซ้ำ',
          requestId: req.requestId,
        });
        return;
      }
      if (prev.status === 'RUNNING' || prev.status === 'QUEUED') {
        res.status(409).json({
          error: 'JOB_STILL_ACTIVE',
          message: 'งานนี้กำลังดำเนินการอยู่ ไม่สามารถรันซ้ำพร้อมกันได้',
          requestId: req.requestId,
        });
        return;
      }

      const result = await enqueueAndRunAutomationJob({
        ruleKey: prev.ruleKey,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        triggerMode: 'RETRY',
        awaitCompletion: true,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({
          error: result.errorCode,
          message: result.message,
          requestId: req.requestId,
        });
        return;
      }
      res.status(201).json({
        status: result.job.status,
        retriedFromJobId: prev.jobId,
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
        status: 'CANCELLED',
        job: result.job,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
