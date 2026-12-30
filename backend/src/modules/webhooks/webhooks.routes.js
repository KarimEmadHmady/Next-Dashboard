import express, { Router } from 'express';
import { webhookRateLimiter } from '../../middlewares/rateLimiter.js';
import { OrderSyncService } from '../orders/orderSync.service.js';
import { sendSuccess } from '../../utils/response.util.js';
import { logger } from '../../utils/logger.util.js';
import { parseWebhookBody, verifyWebhook } from './webhooks.service.js';

const router = Router();

// POST /api/v1/webhooks/woocommerce/orders
// Authenticated by HMAC signature, not by a user session. 2xx only after the event is committed.
router.post(
  '/woocommerce/orders',
  webhookRateLimiter,
  express.raw({ type: () => true, limit: '1mb' }),
  async (req, res, next) => {
    try {
      verifyWebhook({
        rawBody: req.body,
        timestamp: req.get('X-UWD-Timestamp'),
        signature: req.get('X-UWD-Signature'),
      });
      const event = parseWebhookBody(req.body);
      const result = await OrderSyncService.ingestEvent(event, { direction: 'inbound_webhook' });
      logger.info(
        `[Webhook] ${event.event_type} order=${event.order_id} event=${event.event_id} duplicate=${result.duplicate}`);
      return sendSuccess(res, 200, { event_id: String(event.event_id), duplicate: result.duplicate });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
