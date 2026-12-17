/**
 * ============================================================================
 * REST API Routes — Intelligent Notification Center (Phase 7)
 * File: backend/src/modules/notifications/routes.ts
 * ============================================================================
 */
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.ts';
import {
  acknowledgeNotificationForUser,
  generateNotificationsForUser,
  markAllNotificationsReadForUser,
  markNotificationReadForUser,
} from './service.ts';

export const notificationsRouter = Router();

async function handleGetNotifications(
  req: Parameters<Parameters<typeof notificationsRouter.get>[1]>[0],
  res: Parameters<Parameters<typeof notificationsRouter.get>[1]>[1],
  next: Parameters<Parameters<typeof notificationsRouter.get>[1]>[2]
) {
  try {
    const result = await generateNotificationsForUser({
      username: req.user!.username,
      role: req.user!.role,
      approvedPersonId: req.user!.approvedPersonId,
    });
    res.json({
      ...result,
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
}

notificationsRouter.get('/notifications', requireAuth, handleGetNotifications);
notificationsRouter.get('/notifications/center', requireAuth, handleGetNotifications);

notificationsRouter.post('/notifications/:id/read', requireAuth, (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!id) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'ต้องระบุรหัสการแจ้งเตือน' });
    return;
  }
  markNotificationReadForUser(req.user!.username, id);
  res.json({ status: 'READ', id, requestId: req.requestId });
});

notificationsRouter.post('/notifications/:id/acknowledge', requireAuth, (req, res) => {
  const id = String(req.params.id || '').trim();
  if (!id) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'ต้องระบุรหัสการแจ้งเตือน' });
    return;
  }
  const cooldownRaw =
    req.body && typeof req.body === 'object' && typeof req.body.cooldownMinutes === 'number'
      ? req.body.cooldownMinutes
      : 60;
  const ack = acknowledgeNotificationForUser(req.user!.username, id, cooldownRaw);
  res.json({
    status: 'ACKNOWLEDGED',
    id,
    acknowledged: true,
    acknowledgedAt: ack.acknowledgedAt,
    acknowledgedBy: ack.acknowledgedBy,
    requestId: req.requestId,
  });
});

notificationsRouter.post('/notifications/read-all', requireAuth, async (req, res, next) => {
  try {
    const current = await generateNotificationsForUser({
      username: req.user!.username,
      role: req.user!.role,
      approvedPersonId: req.user!.approvedPersonId,
    });
    markAllNotificationsReadForUser(
      req.user!.username,
      current.items.map((i) => i.id)
    );
    res.json({
      status: 'ALL_READ',
      markedCount: current.items.length,
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
});
