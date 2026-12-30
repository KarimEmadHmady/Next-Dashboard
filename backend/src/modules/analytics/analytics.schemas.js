import Joi from 'joi';
import { WaitBuckets, WaitStages } from '../../config/analytics.js';
import { dateRange, day, statusSlug } from '../orders/orders.schemas.js';

const filters = {
  dateFrom: day.optional(),
  dateTo: day.optional(),
  // "none" = orders WordPress gave no known branch
  storeId: Joi.alternatives(Joi.string().uuid(), Joi.valid('none')).optional(),
  employeeId: Joi.string().uuid().optional(),
  status: statusSlug.optional(),
  type: Joi.string().pattern(/^[a-z_-]{1,30}$/).optional(),
  source: Joi.string().valid('tracked', 'historical').optional(),
};

export const reportSchema = { query: Joi.object(filters).custom(dateRange) };

const stage = Joi.string().valid(...WaitStages);

/** The same filters, plus which part of a report the orders should come from. */
export const analyticsOrdersSchema = {
  query: Joi.object({
    ...filters,
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    segment: Joi.string().valid('all', 'today', 'queue', 'delayed', 'delayed_now', 'critical_now', 'measured').default('all'),
    queue: Joi.string().valid(...WaitStages, 'ready', 'blocked', 'historical', 'active')
      .when('segment', { is: 'queue', then: Joi.required(), otherwise: Joi.forbidden() }),
    stage: stage.when('segment', { is: 'measured', then: Joi.required() }),
    bucket: Joi.number().integer().min(0).max(WaitBuckets.length - 1)
      .when('segment', { is: 'measured', otherwise: Joi.forbidden() }),
    role: Joi.string().valid('assigned', 'prepared', 'delivered', 'completed', 'cancelled', 'delayed', 'active'),
    day: day.optional(),
    week: day.optional(),
    month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    hour: Joi.number().integer().min(0).max(23).optional(),
    weekday: Joi.number().integer().min(0).max(6).optional(),
    paymentMethod: Joi.string().max(200).optional(),
  }).with('role', 'employeeId').custom(dateRange),
};

const minutes = Joi.number().integer().min(1).max(1440).required();
export const thresholdsSchema = {
  body: Joi.object({
    thresholds: Joi.array().length(WaitStages.length).unique('stage').required().items(
      Joi.object({
        stage: stage.required(),
        warning_minutes: minutes,
        critical_minutes: minutes.greater(Joi.ref('warning_minutes')),
      })
    ),
  }),
};
