import { SyncService } from '../../services/sync.service.js';
import { OrderSyncService } from '../orders/orderSync.service.js';
import { parseExternalEvent } from '../webhooks/webhooks.service.js';
import { logAudit } from '../../utils/auditLogger.util.js';
import { sendSuccess } from '../../utils/response.util.js';

export class SyncController {
  static async syncOrders(req, res, next) {
    try {
      const orderId = req.body?.order_id || null;
      const result = await OrderSyncService.reconcile({ orderId, validateEvent: parseExternalEvent });
      await logAudit({
        userId: req.user.id, action: 'ORDERS_SYNC', targetType: orderId ? 'ORDER' : 'SYSTEM',
        targetId: orderId, details: result, req,
      });
      return sendSuccess(res, 200, result);
    } catch (error) {
      next(error);
    }
  }

  static async syncAreasAndStores(req, res, next) {
    try {
      const ip = req.headers['x-forwarded-for'] || req.ip;
      const userAgent = req.headers['user-agent'];

      const result = await SyncService.syncAreasAndStores({
        actor: req.user,
        ip,
        userAgent,
      });

      return sendSuccess(res, 200, result.data);
    } catch (error) {
      next(error);
    }
  }
}
