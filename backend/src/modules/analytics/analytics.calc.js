import { CLOSED_EXTERNAL_STATUSES, Stages } from '../../config/orderWorkflow.js';
import { NO_DELIVERY_TYPES, WaitBuckets } from '../../config/analytics.js';

/**
 * Pure calculations on order records. Only recorded timestamps are used: a missing one gives null,
 * and the order is counted as excluded instead of as zero.
 */

/** Seconds between two recorded times. A negative result is a clock mismatch: unknown, not zero. */
const elapsed = (from, to) => {
  if (!from || !to) return null;
  const seconds = (to.getTime() - from.getTime()) / 1000;
  return seconds >= 0 ? seconds : null;
};

const needsDelivery = (r) => !NO_DELIVERY_TYPES.includes(r.type);

export const isOpen = (r) =>
  r.stage !== Stages.DELIVERED && r.status !== 'completed' && r.status !== 'checkout-draft' &&
  !CLOSED_EXTERNAL_STATUSES.includes(r.status);

/**
 * Where an open order is right now, or null when it is finished.
 *  - historical: existed before tracking started and nobody has worked on it here
 *  - blocked: not paid yet or on hold, so the branch is not expected to start
 *  - ready: prepared and waiting for the customer (pickup, dine-in)
 */
export const currentQueue = (r) => {
  if (!isOpen(r)) return null;
  switch (r.stage) {
    case Stages.RECEIVED:
      if (!r.isTracked) return 'historical';
      return ['pending', 'on-hold'].includes(r.status) ? 'blocked' : 'assignment';
    case Stages.ASSIGNED: return 'start';
    case Stages.PREPARING: return 'preparation';
    case Stages.PREPARED: return needsDelivery(r) ? 'handoff' : 'ready';
    default: return needsDelivery(r) ? 'delivery' : 'ready';
  }
};

/**
 * Every measurable step of an order: { stage, from, seconds, open, employeeId }.
 * `open` steps are still running at `now`. employeeId is who the step was waiting for, when one person was.
 */
export const stageIntervals = (r, now) => {
  const queue = currentQueue(r);
  const steps = [];
  const add = (stage, from, to, employeeId = null) => {
    const open = !to && queue === stage;
    if (!to && !open) return;
    const seconds = elapsed(from, to || now);
    if (seconds !== null) steps.push({ stage, from, seconds, open, employeeId });
  };

  // For historical orders received_at is only the moment they were imported
  if (r.isTracked) add('assignment', r.receivedAt, r.assignments[0]?.at);
  // The step belongs to whoever held the order when preparation began, not to earlier assignees
  const holder = r.preparationStartedAt
    ? r.assignments.filter((a) => a.at <= r.preparationStartedAt).at(-1)
    : r.assignments.at(-1);
  if (holder) add('start', holder.at, r.preparationStartedAt, holder.employeeId);
  add('preparation', r.preparationStartedAt, r.preparationCompletedAt, r.preparationEmployeeId);
  if (needsDelivery(r)) {
    add('handoff', r.preparationCompletedAt, r.deliveryStartedAt);
    add('delivery', r.deliveryStartedAt, r.deliveredAt, r.deliveryEmployeeId);
  }
  return steps;
};

const completedStep = (stage) => (r) => r.steps.find((s) => s.stage === stage && !s.open)?.seconds ?? null;

/** Seconds of one measurement for one order, or null. */
export const Measures = Object.freeze({
  receipt: (r) => (r.isTracked ? elapsed(r.createdAt, r.receivedAt) : null),
  assignment: completedStep('assignment'),
  start: completedStep('start'),
  preparation: completedStep('preparation'),
  handoff: completedStep('handoff'),
  delivery: completedStep('delivery'),
  total: (r) =>
    r.isTracked
      ? elapsed(r.receivedAt, r.deliveredAt || (needsDelivery(r) ? null : r.preparationCompletedAt))
      : null,
});

export const statistics = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    average_seconds: n ? Math.round(sorted.reduce((a, b) => a + b, 0) / n) : null,
    median_seconds: n ? Math.round((sorted[Math.floor((n - 1) / 2)] + sorted[Math.ceil((n - 1) / 2)]) / 2) : null,
    max_seconds: n ? Math.round(sorted[n - 1]) : null,
    sample_size: n,
  };
};

/** Statistics of one measurement, with the orders left out and why. */
export const measure = (records, name) => {
  const values = [];
  const excluded = { historical: 0, incomplete: 0, not_applicable: 0 };
  for (const r of records) {
    const value = Measures[name](r);
    if (value !== null) values.push(value);
    else if (['handoff', 'delivery'].includes(name) && !needsDelivery(r)) excluded.not_applicable++;
    else if (!r.isTracked) excluded.historical++;
    else excluded.incomplete++;
  }
  return { ...statistics(values), excluded };
};

export const measureAll = (records) =>
  Object.fromEntries(Object.keys(Measures).map((name) => [name, measure(records, name)]));

/** normal | warning | critical */
export const levelOf = (seconds, { warning_minutes: warning, critical_minutes: critical }) =>
  seconds >= critical * 60 ? 'critical' : seconds >= warning * 60 ? 'warning' : 'normal';

export const isLate = (step) => step.level !== 'normal';

export const bucketOf = (seconds) => WaitBuckets.findLastIndex((from) => seconds >= from * 60);

export const percent = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/**
 * Share of steps done within their limit. A running step counts only once it is late:
 * before that its result is not known.
 */
export const onTime = (steps) => {
  const known = steps.filter((s) => !s.open || isLate(s));
  return { on_time_percent: percent(known.filter((s) => !isLate(s)).length, known.length), measured_steps: known.length };
};

export const groupBy = (list, key) => {
  const groups = new Map();
  for (const item of list) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
};

const isSale = (r) => !CLOSED_EXTERNAL_STATUSES.includes(r.status);

/** Order value without cancelled, refunded and failed orders. */
export const money = (records) => {
  const sales = records.filter(isSale);
  const revenue = Math.round(sales.reduce((sum, r) => sum + r.total, 0) * 100) / 100;
  return { revenue, average_order_value: sales.length ? Math.round((revenue / sales.length) * 100) / 100 : null };
};

export const countStatus = (records, status) => records.reduce((n, r) => n + (r.status === status ? 1 : 0), 0);

// ---- Calendar days are 'YYYY-MM-DD' strings in the business timezone ----
export const addDays = (day, n) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
};
/** 0 = Sunday */
export const weekdayOf = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** First day of the week. Weeks start on Saturday, as in Egypt. */
export const weekOf = (day) => addDays(day, -((weekdayOf(day) + 1) % 7));
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
