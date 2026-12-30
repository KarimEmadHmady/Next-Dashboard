import Joi from 'joi';
import { Stages } from '../../config/orderWorkflow.js';

// WordPress can register custom statuses, so the format is checked instead of a fixed list
export const statusSlug = Joi.string()
  .trim()
  .lowercase()
  .replace(/^wc-/, '')
  .pattern(/^[a-z0-9_-]{1,50}$/);

export const day = Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const orderId = Joi.string().trim().pattern(/^[1-9]\d{0,14}$/);
const params = Joi.object({ id: orderId.required() });
const note = Joi.string().trim().max(1000).allow('', null).optional();

export const dateRange = (value, helpers) =>
  value.dateFrom && value.dateTo && value.dateFrom > value.dateTo
    ? helpers.message('dateFrom must not be after dateTo')
    : value;

const reportFilters = {
  storeId: Joi.string().uuid().optional(),
  areaId: Joi.string().uuid().optional(),
  dateFrom: day.optional(),
  dateTo: day.optional(),
};

export const listOrdersSchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    status: statusSlug.optional(),
    stage: Joi.string().valid(...Object.values(Stages)).optional(),
    search: Joi.string().trim().max(100).optional(),
    orderby: Joi.string().valid('date', 'total', 'id').default('date'),
    order: Joi.string().valid('ASC', 'DESC', 'asc', 'desc').default('DESC'),
    ...reportFilters,
  }).custom(dateRange),
};

export const analyticsSchema = { query: Joi.object(reportFilters).custom(dateRange) };

export const orderIdParamSchema = { params };

export const timelineSchema = {
  params,
  query: Joi.object({
    cursor: Joi.string().max(200).optional(),
    limit: Joi.number().integer().min(1).max(200).default(100),
  }),
};

export const assignOrderSchema = {
  params,
  body: Joi.object({ employee_id: Joi.string().uuid().required(), note }),
};

export const workflowNoteSchema = { params, body: Joi.object({ note }) };

export const startDeliverySchema = {
  params,
  body: Joi.object({ delivery_employee_id: Joi.string().uuid().required(), note }),
};

export const completeDeliverySchema = {
  params,
  body: Joi.object({ delivery_status: Joi.string().valid('delivered').default('delivered'), note }),
};

export const addNoteSchema = {
  params,
  body: Joi.object({
    note: Joi.string().trim().min(1).max(2000).required(),
    visibility: Joi.string().valid('internal').default('internal'),
  }),
};

export const updateOrderStatusSchema = {
  params,
  body: Joi.object({
    status: statusSlug.required(),
    reason: Joi.string().trim().max(500).allow('', null).optional(),
  }),
};

export const syncOrdersSchema = { body: Joi.object({ order_id: orderId.optional() }) };

/**
 * What an event must have to be stored. The rest is optional on purpose: one unexpected value must not
 * block every later event of the feed.
 */
export const externalEventSchema = Joi.object({
  event_id: Joi.alternatives(Joi.string().trim().min(1).max(191), Joi.number()).required(),
  event_type: Joi.string().trim().pattern(/^[a-z0-9_.-]{1,60}$/).required(),
  order_id: Joi.alternatives(orderId, Joi.number().integer().positive()).required(),
  occurred_at: Joi.string().isoDate().pattern(/(Z|[+-]\d{2}:?\d{2})$/).required(),
}).unknown(true);
