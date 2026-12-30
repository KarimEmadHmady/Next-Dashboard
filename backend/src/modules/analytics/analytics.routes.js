import { Router } from 'express';
import { AnalyticsController } from './analytics.controller.js';
import { analyticsOrdersSchema, reportSchema, thresholdsSchema } from './analytics.schemas.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { authorize } from '../../middlewares/authorize.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { Roles } from '../../config/roles.js';

const router = Router();

// Applies to every route below, including ones added later: OPERATION_MANAGER only
router.use(authenticate, authorize(Roles.OPERATION_MANAGER));

router.get('/overview', validate(reportSchema), AnalyticsController.overview);
router.get('/branches', validate(reportSchema), AnalyticsController.branches);
router.get('/employees', validate(reportSchema), AnalyticsController.employees);
router.get('/bottlenecks', validate(reportSchema), AnalyticsController.bottlenecks);
router.get('/trends', validate(reportSchema), AnalyticsController.trends);
router.get('/live', validate(reportSchema), AnalyticsController.live);
router.get('/orders', validate(analyticsOrdersSchema), AnalyticsController.orders);
router.get('/thresholds', AnalyticsController.thresholds);
router.put('/thresholds', validate(thresholdsSchema), AnalyticsController.updateThresholds);

export default router;
