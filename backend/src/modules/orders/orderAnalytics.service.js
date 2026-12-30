import { CLOSED_EXTERNAL_STATUSES } from '../../config/orderWorkflow.js';
import { toIso, utcQuery } from '../../utils/utc.util.js';
import { businessTimezone, localDay, localHour } from '../../utils/businessTime.util.js';
import { OrdersService } from './orders.service.js';

const elapsed = (from, to) => {
  if (!from || !to) return null;
  const seconds = (to.getTime() - from.getTime()) / 1000;
  return seconds >= 0 ? seconds : null; // clock mismatch between systems: excluded, not zero
};

/** Null average with sample_size 0 means "no data", which is different from 0 seconds. */
const average = (values) => {
  const valid = values.filter((v) => v !== null && v !== undefined);
  return {
    average_seconds: valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : null,
    sample_size: valid.length,
  };
};

const groupBy = (list, key) => {
  const groups = new Map();
  for (const item of list) {
    const k = key(item);
    if (k === null || k === undefined) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
};

/**
 * Time spent in each status, from recorded transitions only. Every visit is its own interval.
 * Time before an order's first recorded transition is unknown, so it is left out.
 * @param events status_changed rows sorted by order and time: { order_id, new_value, occurred_at }
 */
export const computeStatusDurations = (events, now = new Date()) => {
  const stats = new Map();
  const get = (status) => {
    if (!stats.has(status)) stats.set(status, { closed: [], active: [] });
    return stats.get(status);
  };
  for (const list of groupBy(events, (e) => String(e.order_id)).values()) {
    list.forEach((event, i) => {
      const next = list[i + 1];
      const seconds = elapsed(event.occurred_at, next ? next.occurred_at : now);
      if (seconds !== null) get(event.new_value)[next ? 'closed' : 'active'].push(seconds);
    });
  }
  return [...stats].map(([status, { closed, active }]) => ({
    status,
    ...average(closed),
    active_intervals: active.length,
    active_average_seconds: average(active).average_seconds,
  }));
};

const METRICS = {
  creation_to_receipt: (r) =>
    // For backfilled orders this is the age of the order, not a delay
    r.discovery_source === 'backfill' ? null : elapsed(r.external_created_at, r.received_at),
  waiting_for_assignment: (r) => elapsed(r.received_at, r.first_assigned_at),
  waiting_for_preparation: (r) => elapsed(r.received_at, r.preparation_started_at),
  preparation: (r) => elapsed(r.preparation_started_at, r.preparation_completed_at),
  prepared_to_handoff: (r) => elapsed(r.preparation_completed_at, r.delivery_started_at),
  delivery: (r) => elapsed(r.delivery_started_at, r.delivered_at),
  receipt_to_delivery: (r) => elapsed(r.received_at, r.delivered_at),
};

const summarize = (rows) => ({
  preparation: average(rows.map(METRICS.preparation)),
  delivery: average(rows.map(METRICS.delivery)),
  receipt_to_delivery: average(rows.map(METRICS.receipt_to_delivery)),
});

const breakdown = (rows, key, name = (k) => k) =>
  [...groupBy(rows, key)].map(([k, list]) => ({ key: k, name: name(k), ...summarize(list) }));

const countBy = (orders, key, extra = () => ({})) =>
  [...groupBy(orders, key)].map(([k, list]) => ({
    key: k,
    orders: list.length,
    revenue: sumRevenue(list),
    ...extra(list),
  }));

const isRevenue = (o) => !CLOSED_EXTERNAL_STATUSES.includes(o.status);
const sumRevenue = (list) =>
  Math.round(list.filter(isRevenue).reduce((sum, o) => sum + o.total, 0) * 100) / 100;

const ratio = (count, total) => (total ? Math.round((count / total) * 10000) / 100 : null);

const readTarget = (name) => {
  const minutes = Number(process.env[name]);
  return minutes > 0 ? minutes : null;
};

const targetResult = (rows, metric, minutes) => {
  const values = rows.map(METRICS[metric]).filter((v) => v !== null);
  return {
    target_minutes: minutes,
    sample_size: minutes ? values.length : 0,
    within_target_percent: minutes ? ratio(values.filter((v) => v <= minutes * 60).length, values.length) : null,
  };
};

export class OrderAnalyticsService {
  static async getAnalytics({ actor, filters = {} }) {
    const { dateFrom, dateTo, storeId, areaId } = filters;
    const scoped = await OrdersService.getScopedOrders({ actor, storeId, areaId });
    const orders = scoped.orders.filter((o) => {
      if (!dateFrom && !dateTo) return true;
      const day = o.date && localDay(o.date);
      return day && (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
    });
    const ids = orders.map((o) => String(o.id));
    const byId = new Map(orders.map((o) => [String(o.id), o]));

    const [rows, events, [coverage]] = await Promise.all([
      ids.length
        ? utcQuery(
          `SELECT d.*, u.name AS preparation_name, c.name AS delivery_name,
                  (SELECT MIN(assigned_at) FROM order_assignments x WHERE x.order_id = d.id) AS first_assigned_at
           FROM order_details d
           LEFT JOIN users u ON u.id = d.preparation_employee_id
           LEFT JOIN users c ON c.id = d.delivery_employee_id
           WHERE d.external_order_id IN (?)`, [ids])
        : [],
      ids.length
        ? utcQuery(
          `SELECT e.order_id, e.new_value, e.occurred_at FROM order_events e
           JOIN order_details d ON d.id = e.order_id
           WHERE e.event_type = 'status_changed' AND d.external_order_id IN (?)
           ORDER BY e.order_id, e.occurred_at, e.id`, [ids])
        : [],
      utcQuery('SELECT MIN(received_at) AS started_at FROM order_details'),
    ]);

    const order = (r) => byId.get(String(r.external_order_id));
    const names = new Map();
    for (const r of rows) {
      if (r.preparation_employee_id) names.set(r.preparation_employee_id, r.preparation_name);
      if (r.delivery_employee_id) names.set(r.delivery_employee_id, r.delivery_name);
    }
    const dated = orders.filter((o) => o.date);
    const count = (status) => orders.filter((o) => o.status === status).length;
    const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

    return {
      coverage: {
        // Workflow and status history does not exist before this moment
        tracking_started_at: toIso(coverage.started_at),
        timezone: businessTimezone(),
        orders_complete: scoped.complete,
        orders_synced_at: toIso(scoped.fetchedAt),
      },
      orders: {
        total: orders.length,
        revenue: sumRevenue(orders),
        currency: orders[0]?.currency || null,
        unmapped: orders.filter((o) => !o.storeId).length,
        cancellation_rate_percent: ratio(count('cancelled'), orders.length),
        refund_rate_percent: ratio(count('refunded'), orders.length),
        by_status: countBy(orders, (o) => o.status),
        by_day: countBy(dated, (o) => localDay(o.date)).sort(byKey),
        by_month: countBy(dated, (o) => localDay(o.date).slice(0, 7)).sort(byKey),
        by_hour: countBy(dated, (o) => localHour(o.date)).sort(byKey),
        by_branch: countBy(orders, (o) => o.storeId, ([o]) => ({ name: o.storeName })),
        by_area: countBy(orders, (o) => o.areaId, ([o]) => ({ name: o.areaName })),
        by_type: countBy(orders, (o) => o.fulfillmentType),
      },
      operations: {
        metrics: Object.fromEntries(
          Object.entries(METRICS).map(([name, metric]) => [name, average(rows.map(metric))])
        ),
        incomplete_workflows: rows.filter(
          (r) => !['received', 'delivered'].includes(r.local_workflow_status)).length,
        by_branch: breakdown(rows, (r) => order(r).storeId,
          (k) => orders.find((o) => o.storeId === k)?.storeName ?? null),
        by_area: breakdown(rows, (r) => order(r).areaId,
          (k) => orders.find((o) => o.areaId === k)?.areaName ?? null),
        by_day: breakdown(rows.filter((r) => r.preparation_started_at),
          (r) => localDay(r.preparation_started_at)).sort(byKey),
        by_hour: breakdown(rows.filter((r) => r.preparation_started_at),
          (r) => localHour(r.preparation_started_at)).sort(byKey),
        by_type: breakdown(rows, (r) => order(r).fulfillmentType),
        by_employee: [...names].map(([id, name]) => {
          const prepared = rows.filter((r) => r.preparation_employee_id === id);
          const carried = rows.filter((r) => r.delivery_employee_id === id);
          return {
            id, name,
            orders_prepared: prepared.filter((r) => r.preparation_completed_at).length,
            orders_delivered: carried.filter((r) => r.delivered_at).length,
            preparation: average(prepared.map(METRICS.preparation)),
            delivery: average(carried.map(METRICS.delivery)),
          };
        }),
        targets: {
          preparation: targetResult(rows, 'preparation', readTarget('ORDER_TARGET_PREPARATION_MINUTES')),
          receipt_to_delivery: targetResult(
            rows, 'receipt_to_delivery', readTarget('ORDER_TARGET_DELIVERY_MINUTES')),
        },
      },
      status_durations: computeStatusDurations(events),
    };
  }
}
