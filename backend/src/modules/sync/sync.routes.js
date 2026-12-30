import { Router } from 'express';
import { SyncController } from './sync.controller.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { authorize, requirePermission } from '../../middlewares/authorize.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { Permissions } from '../../config/permissions.js';
import { syncOrdersSchema } from '../orders/orders.schemas.js';
import { orderSyncRateLimiter, syncRateLimiter } from '../../middlewares/rateLimiter.js';
import { Roles } from '../../config/roles.js';

const router = Router();

// POST /api/v1/sync/areas-stores
// OPERATION_MANAGER only, rate limited to 5/hour
router.post(
  '/areas-stores',
  syncRateLimiter,
  authenticate,
  authorize(Roles.OPERATION_MANAGER),
  SyncController.syncAreasAndStores
);

// POST /api/v1/sync/orders   body: { order_id? }
// Reconciles all orders (or one) with WordPress and recovers missed events
router.post(
  '/orders',
  authenticate,
  orderSyncRateLimiter,
  requirePermission(Permissions.ORDER_SYNC),
  validate(syncOrdersSchema),
  SyncController.syncOrders
);

export default router;
