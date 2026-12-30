import { Router } from 'express';
import { OrdersController } from './orders.controller.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { authorize, requirePermission } from '../../middlewares/authorize.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  addNoteSchema,
  analyticsSchema,
  assignOrderSchema,
  completeDeliverySchema,
  listOrdersSchema,
  orderIdParamSchema,
  startDeliverySchema,
  timelineSchema,
  updateOrderStatusSchema,
  workflowNoteSchema,
} from './orders.schemas.js';
import { Roles } from '../../config/roles.js';
import { Permissions } from '../../config/permissions.js';

const router = Router();

// Full middleware chain: rateLimit (global) -> authenticate -> authorize -> validate -> controller
router.use(authenticate);

const allRoles = [
  Roles.OPERATION_MANAGER,
  Roles.AREA_MANAGER,
  Roles.STORE_MANAGER,
  Roles.STORE_USER,
];

// GET /api/v1/orders
router.get('/', authorize(...allRoles), validate(listOrdersSchema), OrdersController.list);

// GET /api/v1/orders/statuses
router.get('/statuses', authorize(...allRoles), OrdersController.getStatuses);

// GET /api/v1/orders/analytics (summary for the overview page; analytics are OPERATION_MANAGER only)
router.get(
  '/analytics',
  authorize(Roles.OPERATION_MANAGER),
  validate(analyticsSchema),
  OrdersController.analytics
);

// GET /api/v1/orders/:id
router.get('/:id', authorize(...allRoles), validate(orderIdParamSchema), OrdersController.getById);

// GET /api/v1/orders/:id/timeline
router.get('/:id/timeline', authorize(...allRoles), validate(timelineSchema), OrdersController.getTimeline);

// ---- Local operations. The service also checks scope, ownership and stage. ----
router.get(
  '/:id/eligible-employees',
  requirePermission(Permissions.ORDER_ASSIGN, Permissions.ORDER_DELIVERY_HANDOFF),
  validate(orderIdParamSchema),
  OrdersController.eligibleEmployees
);
router.post('/:id/assign', requirePermission(Permissions.ORDER_ASSIGN),
  validate(assignOrderSchema), OrdersController.assign);
router.post('/:id/preparation/start', requirePermission(Permissions.ORDER_PREPARE),
  validate(workflowNoteSchema), OrdersController.startPreparation);
router.post('/:id/preparation/complete', requirePermission(Permissions.ORDER_PREPARE),
  validate(workflowNoteSchema), OrdersController.completePreparation);
router.post('/:id/delivery/start', requirePermission(Permissions.ORDER_DELIVERY_HANDOFF),
  validate(startDeliverySchema), OrdersController.startDelivery);
router.post('/:id/delivery/complete', requirePermission(Permissions.ORDER_DELIVERY_CONFIRM),
  validate(completeDeliverySchema), OrdersController.completeDelivery);
router.post('/:id/notes', requirePermission(Permissions.ORDER_NOTE),
  validate(addNoteSchema), OrdersController.addNote);

// PATCH /api/v1/orders/:id/status (official WooCommerce status, through WordPress)
router.patch('/:id/status', requirePermission(Permissions.ORDER_UPDATE_STATUS),
  validate(updateOrderStatusSchema), OrdersController.updateStatus);

export default router;
