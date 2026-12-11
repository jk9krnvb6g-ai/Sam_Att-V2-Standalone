/**
 * ============================================================================
 * REST & Real-Time SSE API Routes — Central Automation Engine
 * File: backend/src/modules/automation/routes.ts
 * ============================================================================
 * Master Hotfix #03 (Phases 3 & 4):
 * - Real SSE workflow event stream (`GET /automation/events/stream`) with auth,
 *   RBAC, `sinceSequence` / `Last-Event-ID` catch-up, live push, 15s heartbeat,
 *   and safe cleanup on disconnect.
 * - Event history (`GET /automation/events`) for controlled fallback polling.
 * - Full 12-task registry (`GET /automation/registry` + `taskRegistry` in `/rules`).
 * - ADMIN-only Pause, Resume, and Emergency Stop controls.
 *
 * RBAC Policy:
 * - ADMIN: Full read, manual execution, retry, cancel, termination acknowledge,
 *          pause/resume/emergency-stop, and strict rule configuration
 * - RESPONSIBLE_STAFF: Read summary/jobs/rules/registry/events/stream +
 *                      trigger/retry approved operational tasks only
 * - GENERAL_USER: Strictly denied (403 FORBIDDEN)
 */
import { Router } from 'express';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { nowBkkString } from '../../utils/crypto.ts';
import {
  acknowledgeAutomationJobTermination,
  activateAutomationEmergencyStop,
  cancelAutomationJob,
  enqueueAndRunAutomationJob,
  getAutomationControlState,
  getAutomationJobById,
  getAutomationSummary,
  listAutomationJobs,
  listAutomationRules,
  listAutonomousTaskRegistry,
  pauseAutomationScheduler,
  resumeAutomationScheduler,
  retryAutomationJob,
  updateAutomationRule,
} from './engine.ts';
import {
  CANONICAL_PIPELINE_STAGES,
  getLatestWorkflowEventSequence,
  listWorkflowEvents,
  subscribeWorkflowEvents,
} from './events.ts';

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
      taskRegistry: listAutonomousTaskRegistry(),
      controlState: getAutomationControlState(),
      canonicalStages: CANONICAL_PIPELINE_STAGES,
      summary: getAutomationSummary(),
    });
  }
);

automationRouter.get(
  '/automation/registry',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (_req, res) => {
    res.json({
      tasks: listAutonomousTaskRegistry(),
      controlState: getAutomationControlState(),
      canonicalStages: CANONICAL_PIPELINE_STAGES,
      summary: getAutomationSummary(),
    });
  }
);

automationRouter.get(
  '/automation/events',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (req, res) => {
    const sinceSequence =
      req.query.sinceSequence !== undefined ? Number(req.query.sinceSequence) : undefined;
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 80;
    res.json({
      items: listWorkflowEvents({
        sinceSequence: Number.isFinite(sinceSequence) ? sinceSequence : undefined,
        jobId,
        limit,
      }),
      latestSequence: getLatestWorkflowEventSequence(),
      serverTime: nowBkkString(),
    });
  }
);

automationRouter.get(
  '/automation/events/stream',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  (req, res) => {
    const rawHeaderLastId = req.header('last-event-id');
    const rawQuerySince = req.query.sinceSequence;
    const parsedSince = Number(
      rawQuerySince !== undefined ? rawQuerySince : rawHeaderLastId ?? 0
    );
    const sinceSequence = Number.isFinite(parsedSince) && parsedSince > 0 ? parsedSince : 0;

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const writeSseFrame = (eventName: string, data: unknown, id?: number) => {
      if (res.writableEnded || res.destroyed) return;
      if (id !== undefined) {
        res.write(`id: ${id}\n`);
      }
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const backlog = listWorkflowEvents({
      sinceSequence: sinceSequence > 0 ? sinceSequence : undefined,
      limit: 40,
    });

    writeSseFrame(
      'connected',
      {
        timestamp: nowBkkString(),
        latestSequence: getLatestWorkflowEventSequence(),
        recentEvents: backlog,
      },
      getLatestWorkflowEventSequence()
    );

    const unsubscribe = subscribeWorkflowEvents((event) => {
      writeSseFrame('workflow', event, event.sequence);
    });

    const heartbeatTimer = setInterval(() => {
      writeSseFrame('heartbeat', {
        timestamp: nowBkkString(),
        latestSequence: getLatestWorkflowEventSequence(),
      });
    }, 15_000);
    if (typeof heartbeatTimer.unref === 'function') {
      heartbeatTimer.unref();
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeatTimer);
      unsubscribe();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }
);

automationRouter.post(
  '/automation/control/pause',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const reason =
        req.body && typeof req.body.reason === 'string' ? req.body.reason : undefined;
      const result = await pauseAutomationScheduler({
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        reason,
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
        status: 'PAUSED',
        controlState: result.controlState,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.post(
  '/automation/control/resume',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const clearEmergencyStop =
        req.body && typeof req.body.clearEmergencyStop === 'boolean'
          ? req.body.clearEmergencyStop
          : true;
      const result = await resumeAutomationScheduler({
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        clearEmergencyStop,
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
        status: 'ACTIVE',
        controlState: result.controlState,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

automationRouter.post(
  '/automation/control/emergency-stop',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const reason =
        req.body && typeof req.body.reason === 'string' ? req.body.reason : undefined;
      const result = await activateAutomationEmergencyStop({
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        reason,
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
        status: 'EMERGENCY_STOP_ACTIVE',
        controlState: result.controlState,
        inFlightJobsCount: result.inFlightJobsCount,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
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
        triggerOnParentSuccess: rawBody.triggerOnParentSuccess,
        notifyOnFailure: rawBody.notifyOnFailure,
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
      if (
        req.body.payload !== undefined &&
        (req.body.payload === null ||
          typeof req.body.payload !== 'object' ||
          Array.isArray(req.body.payload))
      ) {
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
