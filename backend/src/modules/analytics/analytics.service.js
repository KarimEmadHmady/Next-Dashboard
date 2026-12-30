import { DefaultThresholds, HIGH_WORKLOAD_FACTOR, MIN_SAMPLE, SLOW_FACTOR, WaitBuckets, WaitStages } from '../../config/analytics.js';
import { Roles } from '../../config/roles.js';
import { logAudit } from '../../utils/auditLogger.util.js';
import { businessTimezone, localDay, localHour } from '../../utils/businessTime.util.js';
import { toIso, utcQuery, withTransaction } from '../../utils/utc.util.js';
import { OrdersService } from '../orders/orders.service.js';
import {
  addDays, bucketOf, countStatus, currentQueue, daysBetween, groupBy, isLate, levelOf, measure, measureAll, Measures,
  money, onTime, percent, stageIntervals, statistics, weekdayOf, weekOf,
} from './analytics.calc.js';

/** Reports requested together, or by several screens, share one read of the data. */
const DATASET_TTL_MS = 10_000;
let dataset = null; // { promise, expiresAt }

const UNKNOWN = 'unknown'; // a value WordPress did not send
const ACTIVE_QUEUES = new Set(WaitStages);
const STAFF_ROLES = [Roles.STORE_USER, Roles.STORE_MANAGER];

const toRecord = (order, row, assignments, { now, limits }) => {
  const createdAt = order.date ? new Date(order.date) : null;
  const day = createdAt && localDay(createdAt);
  const record = {
    id: String(order.id),
    orderNumber: order.orderNumber,
    status: row?.external_status || order.status,
    type: order.fulfillmentType,
    total: order.total,
    currency: order.currency,
    paymentMethod: order.paymentMethod,
    storeId: order.storeId,
    branchName: order.storeName || order.externalBranchName,
    createdAt,
    day,
    hour: createdAt && localHour(createdAt),
    // "backfill" orders existed before this system: their receipt time says nothing about speed
    isTracked: Boolean(row) && row.discovery_source !== 'backfill',
    stage: row?.local_workflow_status || 'received',
    receivedAt: row?.received_at || null,
    assignments,
    preparationEmployeeId: row?.preparation_employee_id || null,
    preparationStartedAt: row?.preparation_started_at || null,
    preparationCompletedAt: row?.preparation_completed_at || null,
    deliveryEmployeeId: row?.delivery_employee_id || null,
    deliveryStartedAt: row?.delivery_started_at || null,
    deliveredAt: row?.delivered_at || null,
  };
  record.queue = currentQueue(record);
  record.steps = stageIntervals(record, now).map((s) => ({ ...s, level: levelOf(s.seconds, limits[s.stage]) }));
  record.openStep = record.steps.find((s) => s.open) || null;
  record.people = new Set(
    [...assignments.map((a) => a.employeeId), record.preparationEmployeeId, record.deliveryEmployeeId].filter(Boolean));
  return record;
};

const loadDataset = async (actor) => {
  // The feed comes first: reading it also registers new orders in order_details
  const { orders, complete, fetchedAt } = await OrdersService.getScopedOrders({ actor });
  const [rows, assignments, users, stores, thresholds] = await Promise.all([
    utcQuery(`SELECT id, external_order_id, received_at, discovery_source, external_status, local_workflow_status,
                preparation_employee_id, preparation_started_at, preparation_completed_at,
                delivery_employee_id, delivery_started_at, delivered_at FROM order_details`),
    utcQuery('SELECT order_id, employee_id, assigned_at FROM order_assignments ORDER BY assigned_at, id'),
    utcQuery('SELECT id, name, role, store_id, is_active, deleted_at FROM users'),
    OrdersService.getActiveStoreMap(),
    AnalyticsService.getThresholds(),
  ]);
  const now = new Date();
  const limits = Object.fromEntries(thresholds.map((t) => [t.stage, t]));
  const byOrder = new Map(rows.map((r) => [String(r.external_order_id), r]));
  const assignmentsOf = groupBy(assignments, (a) => a.order_id);
  const records = orders.map((order) => {
    const row = byOrder.get(String(order.id));
    const list = (assignmentsOf.get(row?.id) || []).map((a) => ({ employeeId: a.employee_id, at: a.assigned_at }));
    return toRecord(order, row, list, { now, limits });
  });
  const sent = new Set(records.map((r) => r.id));
  return {
    records,
    // Known here, but no longer in the WordPress feed
    missingOrders: count(rows, (r) => !sent.has(String(r.external_order_id))),
    stores: [...stores.values()],
    users: new Map(users.map((u) => [u.id, { ...u, isActive: Boolean(u.is_active) && !u.deleted_at }])),
    thresholds,
    now,
    today: localDay(now),
    trackingStartedAt: rows.reduce((min, r) => (!min || r.received_at < min ? r.received_at : min), null),
    complete,
    fetchedAt,
  };
};

const matches = (r, { storeId, employeeId, type }) =>
  (!storeId || r.storeId === (storeId === 'none' ? null : storeId)) &&
  (!employeeId || r.people.has(employeeId)) &&
  (!type || (r.type || UNKNOWN) === type);

const inPeriod = (r, { dateFrom, dateTo }) =>
  (!dateFrom || (r.day && r.day >= dateFrom)) && (!dateTo || (r.day && r.day <= dateTo));

/**
 * `period`: orders created in the chosen dates, for results.
 * `current`: what is happening now. Date, status and source do not apply to it.
 */
const select = (data, filters) => {
  const current = data.records.filter((r) => matches(r, filters));
  const { status, source } = filters;
  const inScope = current.filter((r) =>
    (!status || r.status === status) && (!source || r.isTracked === (source === 'tracked')));
  return { current, inScope, period: inScope.filter((r) => inPeriod(r, filters)) };
};

/** An order found through one employee can also name colleagues, who are not part of the answer */
const isPerson = (id, { employeeId }) => Boolean(id) && (!employeeId || id === employeeId);

const isActiveNow = (r) => ACTIVE_QUEUES.has(r.queue);
const isLateNow = (r) => Boolean(r.openStep) && isLate(r.openStep);
const isCriticalNow = (r) => r.openStep?.level === 'critical';
const isDelayed = (r) => r.steps.some(isLate);
const count = (list, test) => list.reduce((n, item) => n + (test(item) ? 1 : 0), 0);

const countQueues = (records) => {
  const queues = Object.fromEntries([...WaitStages, 'ready', 'blocked', 'historical'].map((q) => [q, 0]));
  for (const r of records) if (r.queue) queues[r.queue]++;
  return { ...queues, active: count(records, isActiveNow) };
};

const summarize = (records) => ({
  total: records.length,
  completed: countStatus(records, 'completed'),
  cancelled: countStatus(records, 'cancelled'),
  processing: countStatus(records, 'processing'),
  pending: countStatus(records, 'pending'),
  delayed: count(records, isDelayed),
  // Orders with at least one measured step: the only ones that could be found late
  measured: count(records, (r) => r.steps.length > 0),
  ...money(records),
});

/** Average only, for tables */
const shortMeasures = (records, names) =>
  Object.fromEntries(names.map((name) => {
    const { average_seconds, max_seconds, sample_size } = measure(records, name);
    return [name, { average_seconds, max_seconds, sample_size }];
  }));

/** What one employee did. The same tests answer the drill-down, so table and list always agree. */
const EmployeeRoles = {
  assigned: (r, id) => r.assignments.some((a) => a.employeeId === id),
  prepared: (r, id) => r.preparationEmployeeId === id && Boolean(r.preparationCompletedAt),
  delivered: (r, id) => r.deliveryEmployeeId === id && Boolean(r.deliveredAt),
  completed: (r, id) => EmployeeRoles.prepared(r, id) || EmployeeRoles.delivered(r, id),
  cancelled: (r, id) => r.status === 'cancelled' && r.people.has(id),
  delayed: (r, id) => r.steps.some((s) => s.employeeId === id && isLate(s)),
  active: (r, id) => r.openStep?.employeeId === id,
};

const toRow = (r, step = r.openStep) => ({
  id: r.id,
  order_number: r.orderNumber,
  status: r.status,
  stage: r.stage,
  store_id: r.storeId,
  branch_name: r.branchName,
  type: r.type,
  total: r.total,
  currency: r.currency,
  created_at: toIso(r.createdAt),
  is_tracked: r.isTracked,
  step: step && { stage: step.stage, seconds: Math.round(step.seconds), level: step.level, open: step.open },
});

/** Adds rank 1..n to rows with enough measurements: most on time first, then the shorter average. */
const rank = (rows, tieBreaker) => {
  const list = rows.filter((r) => r.measured_steps >= MIN_SAMPLE)
    .sort((a, b) => b.on_time_percent - a.on_time_percent || (tieBreaker(a) ?? Infinity) - (tieBreaker(b) ?? Infinity) || 0);
  const ranks = new Map(list.map((r, i) => [r, i + 1]));
  for (const r of rows) r.rank = ranks.get(r) ?? null;
};

const top = (rows, value) =>
  rows.reduce((best, r) => (value(r) > 0 && (!best || value(r) > value(best)) ? r : best), null)?.id ?? null;

const medianOf = (values) => statistics(values).median_seconds;

const busyBranches = (data, records) => {
  const active = groupBy(records.filter((r) => r.storeId && isActiveNow(r)), (r) => r.storeId);
  const usual = active.size ? [...active.values()].reduce((n, l) => n + l.length, 0) / active.size : 0;
  return new Set([...active].filter(([, list]) =>
    active.size > 1 && list.length >= MIN_SAMPLE && list.length >= usual * HIGH_WORKLOAD_FACTOR).map(([id]) => id));
};

const lateNow = (records, limit = 10) =>
  records.filter(isLateNow)
    .sort((a, b) => (b.openStep.level === 'critical') - (a.openStep.level === 'critical') || b.openStep.seconds - a.openStep.seconds)
    .slice(0, limit).map((r) => toRow(r));

export class AnalyticsService {
  static invalidate() {
    dataset = null;
  }

  static getDataset(actor) {
    if (!dataset || Date.now() > dataset.expiresAt) {
      const entry = { promise: loadDataset(actor), expiresAt: Infinity };
      entry.promise.then(
        () => { entry.expiresAt = Date.now() + DATASET_TTL_MS; },
        () => { if (dataset === entry) dataset = null; }
      );
      dataset = entry;
    }
    return dataset.promise;
  }

  static coverage(data, records) {
    return {
      // Nothing before this moment has a receipt, assignment, preparation or delivery time
      tracking_started_at: toIso(data.trackingStartedAt),
      timezone: businessTimezone(),
      tracked_orders: count(records, (r) => r.isTracked),
      historical_orders: count(records, (r) => !r.isTracked),
      unmapped_orders: count(records, (r) => !r.storeId),
      missing_orders: data.missingOrders,
      orders_complete: data.complete,
      orders_synced_at: toIso(data.fetchedAt),
      generated_at: toIso(data.now),
      minimum_sample: MIN_SAMPLE,
    };
  }

  static async getOverview({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { current, inScope, period } = select(data, filters);
    const { dateFrom, dateTo } = filters;

    let previous = null;
    if (dateFrom && dateTo) {
      const range = { dateFrom: addDays(dateFrom, -daysBetween(dateFrom, dateTo) - 1), dateTo: addDays(dateFrom, -1) };
      const before = inScope.filter((r) => inPeriod(r, range));
      previous = { date_from: range.dateFrom, date_to: range.dateTo, kpis: summarize(before), durations: measureAll(before) };
    }
    return {
      coverage: this.coverage(data, period),
      kpis: { ...summarize(period), new_today: count(current, (r) => r.day === data.today) },
      currency: period[0]?.currency ?? null,
      queues: countQueues(current),
      delayed_now: count(current, isLateNow),
      critical_now: count(current, isCriticalNow),
      durations: measureAll(period),
      previous,
    };
  }

  static async getBranches({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { current, period } = select(data, filters);
    const [byStore, nowByStore] = [groupBy(period, (r) => r.storeId), groupBy(current, (r) => r.storeId)];
    const busy = busyBranches(data, current);
    const staff = groupBy(
      [...data.users.values()].filter((u) => u.isActive && STAFF_ROLES.includes(u.role)), (u) => u.store_id);

    const build = (id) => {
      const list = byStore.get(id) || [];
      const now = nowByStore.get(id) || [];
      const steps = list.flatMap((r) => r.steps);
      const { total: orders, ...counts } = summarize(list);
      return {
        orders,
        ...counts,
        cancellation_rate_percent: percent(counts.cancelled, orders),
        share_percent: percent(orders, period.length),
        durations: shortMeasures(list, ['assignment', 'start', 'preparation', 'handoff', 'delivery', 'total']),
        waiting: statistics(
          steps.filter((s) => !s.open && ['assignment', 'start', 'handoff'].includes(s.stage)).map((s) => s.seconds)),
        ...onTime(steps),
        active_now: count(now, isActiveNow),
        delayed_now: count(now, isLateNow),
      };
    };

    const branches = data.stores
      .filter((s) => !filters.storeId || s.id === filters.storeId)
      .map((s) => ({
        id: s.id, name: s.name, area_name: s.areaName, ...build(s.id),
        staff: staff.get(s.id)?.length || 0,
        high_workload: busy.has(s.id),
      }));
    rank(branches, (b) => b.durations.total.average_seconds);
    branches.sort((a, b) => b.orders - a.orders);

    const enough = branches.filter((b) => b.orders >= MIN_SAMPLE);
    return {
      coverage: this.coverage(data, period),
      branches,
      unmapped: !filters.storeId || filters.storeId === 'none' ? build(null) : null,
      highlights: {
        most_orders: top(branches, (b) => b.orders),
        longest_waiting: top(branches.filter((b) => b.waiting.sample_size >= MIN_SAMPLE), (b) => b.waiting.average_seconds),
        most_delayed: top(branches, (b) => b.delayed),
        highest_cancellation: top(enough, (b) => b.cancellation_rate_percent),
      },
    };
  }

  static async getEmployees({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { current, period } = select(data, filters);
    const collect = (records) => {
      const map = new Map();
      for (const r of records) {
        for (const id of r.people) {
          if (!map.has(id)) map.set(id, []);
          map.get(id).push(r);
        }
      }
      return map;
    };
    const [work, nowWork] = [collect(period), collect(current)];
    const storeNames = new Map(data.stores.map((s) => [s.id, s.name]));

    const employees = [...data.users.values()]
      .filter((u) => {
        if (filters.employeeId) return u.id === filters.employeeId;
        if (work.has(u.id) || nowWork.get(u.id)?.some((r) => EmployeeRoles.active(r, u.id))) return true;
        // Listed without work too, so an idle employee is visible
        return u.isActive && STAFF_ROLES.includes(u.role) && (!filters.storeId || u.store_id === filters.storeId);
      })
      .map((u) => {
        const list = work.get(u.id) || [];
        const steps = list.flatMap((r) => r.steps).filter((s) => s.employeeId === u.id);
        const seconds = (stage) => statistics(steps.filter((s) => s.stage === stage && !s.open).map((s) => s.seconds));
        // From receiving the assignment to finishing the preparation of the same order
        const tasks = list.filter((r) => EmployeeRoles.prepared(r, u.id)).map((r) => {
          const start = r.steps.find((s) => s.stage === 'start' && !s.open && s.employeeId === u.id);
          const preparation = Measures.preparation(r);
          return start && preparation !== null ? start.seconds + preparation : null;
        }).filter((v) => v !== null);
        const counts = Object.fromEntries(Object.entries(EmployeeRoles).map(([role, test]) =>
          [role, count(role === 'active' ? nowWork.get(u.id) || [] : list, (r) => test(r, u.id))]));
        return {
          id: u.id, name: u.name, role: u.role, is_active: u.isActive,
          store_id: u.store_id, store_name: storeNames.get(u.store_id) ?? null,
          ...counts,
          durations: {
            start: seconds('start'), preparation: seconds('preparation'), delivery: seconds('delivery'), task: statistics(tasks),
          },
          ...onTime(steps),
        };
      });
    rank(employees, (e) => e.durations.task.average_seconds);

    // Slow means slow compared with colleagues, so it needs somebody to compare with
    for (const stage of ['start', 'preparation', 'delivery']) {
      const measured = employees.filter((e) => e.durations[stage].sample_size >= MIN_SAMPLE);
      for (const e of employees) {
        e.slow_stages ??= [];
        const others = measured.filter((x) => x !== e).map((x) => x.durations[stage].average_seconds);
        if (measured.includes(e) && others.length && e.durations[stage].average_seconds > medianOf(others) * SLOW_FACTOR) {
          e.slow_stages.push(stage);
        }
      }
    }
    employees.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || b.assigned - a.assigned || a.name.localeCompare(b.name));

    const fastest = Object.fromEntries(['start', 'preparation', 'delivery'].map((stage) => [stage,
      employees.filter((e) => e.durations[stage].sample_size >= MIN_SAMPLE)
        .sort((a, b) => a.durations[stage].average_seconds - b.durations[stage].average_seconds)
        .slice(0, 3)
        .map((e) => ({ id: e.id, name: e.name, store_name: e.store_name, ...e.durations[stage] }))]));
    return { coverage: this.coverage(data, period), employees, fastest };
  }

  static async getBottlenecks({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { current, period } = select(data, filters);

    const stages = WaitStages.map((stage) => {
      const { excluded, ...completed } = measure(period, stage);
      const done = period.flatMap((r) => r.steps.filter((s) => s.stage === stage && !s.open));
      const waiting = current.filter((r) => r.queue === stage && r.openStep);
      const { average_seconds, max_seconds } = statistics(waiting.map((r) => r.openStep.seconds));
      const distribution = WaitBuckets.map((from, i) => ({ from_minutes: from, to_minutes: WaitBuckets[i + 1] ?? null, orders: 0 }));
      for (const s of done) distribution[bucketOf(s.seconds)].orders++;
      return {
        stage,
        completed: { ...completed, delayed: count(done, isLate) },
        excluded,
        distribution,
        open: {
          orders: waiting.length, average_seconds, max_seconds,
          delayed: count(waiting, isLateNow), critical: count(waiting, isCriticalNow),
        },
      };
    });
    const main = stages.filter((s) => s.completed.sample_size >= MIN_SAMPLE)
      .sort((a, b) => b.completed.average_seconds - a.completed.average_seconds)[0];

    const branchQueues = [...groupBy(current.filter(isActiveNow), (r) => r.storeId)].map(([storeId, list]) => ({
      store_id: storeId,
      name: list[0].storeId ? list[0].branchName : null,
      ...Object.fromEntries(WaitStages.map((s) => [s, count(list, (r) => r.queue === s)])),
      orders: list.length,
      delayed: count(list, isLateNow),
      longest_seconds: Math.round(Math.max(0, ...list.map((r) => r.openStep?.seconds ?? 0))),
    })).sort((a, b) => b.orders - a.orders || b.longest_seconds - a.longest_seconds);

    const late = new Map();
    for (const r of period) {
      for (const s of r.steps) {
        if (!isPerson(s.employeeId, filters) || !isLate(s)) continue;
        const e = late.get(s.employeeId) || { orders: new Set(), longest: 0 };
        e.orders.add(r.id);
        e.longest = Math.max(e.longest, s.seconds);
        late.set(s.employeeId, e);
      }
    }
    const employeeDelays = [...late].map(([id, e]) => ({
      id, name: data.users.get(id)?.name ?? null, delayed: e.orders.size, longest_seconds: Math.round(e.longest),
    })).sort((a, b) => b.delayed - a.delayed || b.longest_seconds - a.longest_seconds).slice(0, 10);

    return {
      coverage: this.coverage(data, period),
      stages,
      main_bottleneck: main?.stage ?? null,
      queues: countQueues(current),
      branch_queues: branchQueues,
      employee_delays: employeeDelays,
      late_now: lateNow(current),
      thresholds: data.thresholds,
    };
  }

  static async getTrends({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { period } = select(data, filters);
    const dated = period.filter((r) => r.day);
    const point = (key, list = []) => ({
      key, total: list.length, completed: countStatus(list, 'completed'), cancelled: countStatus(list, 'cancelled'),
      revenue: money(list).revenue,
    });
    // The feed is complete, so a day without orders is a real zero
    const series = (key, keys) => {
      const groups = groupBy(dated, key);
      return keys.map((k) => point(k, groups.get(k)));
    };
    const split = (value) =>
      [...groupBy(period, (r) => value(r) || UNKNOWN)].map(([k, list]) => point(k, list)).sort((a, b) => b.total - a.total);

    const first = filters.dateFrom || dated.reduce((min, r) => (!min || r.day < min ? r.day : min), null);
    const last = filters.dateTo && filters.dateTo < data.today ? filters.dateTo : data.today;
    const days = [];
    // At most ten years, so a mistyped year cannot build an endless series
    for (let d = first; d && d <= last && days.length < 3660; d = addDays(d, 1)) days.push(d);
    const unique = (list) => [...new Set(list)];

    const byHour = series((r) => r.hour, Array.from({ length: 24 }, (_, i) => i));
    const byWeekday = series((r) => weekdayOf(r.day), [6, 0, 1, 2, 3, 4, 5]);
    const highest = (rows) => rows.reduce((best, r) => (r.total > (best?.total ?? 0) ? r : best), null)?.key ?? null;
    return {
      coverage: this.coverage(data, period),
      currency: period[0]?.currency ?? null,
      by_day: series((r) => r.day, days),
      by_week: series((r) => weekOf(r.day), unique(days.map(weekOf))),
      by_month: series((r) => r.day.slice(0, 7), unique(days.map((d) => d.slice(0, 7)))),
      by_hour: byHour,
      by_weekday: byWeekday,
      by_type: split((r) => r.type),
      by_payment: split((r) => r.paymentMethod),
      by_status: split((r) => r.status),
      peak_hour: highest(byHour),
      busiest_weekday: highest(byWeekday),
    };
  }

  static async getLive({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { current } = select(data, filters);
    const busy = busyBranches(data, current);
    const active = groupBy(current.filter(isActiveNow), (r) => r.storeId);
    const working = groupBy(current.filter((r) => isPerson(r.openStep?.employeeId, filters)), (r) => r.openStep.employeeId);
    return {
      generated_at: toIso(data.now),
      orders_synced_at: toIso(data.fetchedAt),
      queues: countQueues(current),
      delayed: count(current, isLateNow),
      critical: count(current, isCriticalNow),
      late_now: lateNow(current),
      busy_branches: data.stores.filter((s) => busy.has(s.id))
        .map((s) => ({ id: s.id, name: s.name, orders: active.get(s.id).length })),
      employees: [...working].map(([id, list]) => ({
        id, name: data.users.get(id)?.name ?? null, orders: list.length, delayed: count(list, isLateNow),
      })).sort((a, b) => b.orders - a.orders),
    };
  }

  /** The orders behind any number of the reports. */
  static async getOrders({ actor, filters = {} }) {
    const data = await this.getDataset(actor);
    const { page = 1, limit = 20, segment = 'all', queue, stage, bucket, role, employeeId } = filters;
    const { current, period } = select(data, filters);
    const ofStage = (s) => Boolean(s) && (!stage || s.stage === stage);
    const longest = (steps) => steps.reduce((best, s) => (!best || s.seconds > best.seconds ? s : best), null);

    let list;
    let stepOf = (r) => r.openStep;
    if (role) {
      list = (role === 'active' ? current : period).filter((r) => EmployeeRoles[role](r, employeeId));
      if (role === 'delayed') stepOf = (r) => longest(r.steps.filter((s) => s.employeeId === employeeId && isLate(s)));
    } else if (segment === 'today') {
      list = current.filter((r) => r.day === data.today);
    } else if (segment === 'queue') {
      list = current.filter((r) => (queue === 'active' ? isActiveNow(r) : r.queue === queue));
    } else if (segment === 'delayed_now' || segment === 'critical_now') {
      const test = segment === 'critical_now' ? isCriticalNow : isLateNow;
      list = current.filter((r) => test(r) && ofStage(r.openStep));
    } else if (segment === 'delayed') {
      stepOf = (r) => longest(r.steps.filter((s) => ofStage(s) && isLate(s)));
      list = period.filter((r) => stepOf(r));
    } else if (segment === 'measured') {
      stepOf = (r) => r.steps.find((s) => ofStage(s) && !s.open && (bucket === undefined || bucketOf(s.seconds) === bucket));
      list = period.filter((r) => stepOf(r));
    } else {
      list = period;
    }

    const { day, week, month, hour, weekday, paymentMethod } = filters;
    list = list.filter((r) =>
      (!day || r.day === day) &&
      (!week || (r.day && weekOf(r.day) === week)) &&
      (!month || r.day?.startsWith(month)) &&
      (hour === undefined || r.hour === hour) &&
      (weekday === undefined || (r.day && weekdayOf(r.day) === weekday)) &&
      (!paymentMethod || (r.paymentMethod || UNKNOWN) === paymentMethod));

    const rows = list.map((r) => ({ r, step: stepOf(r) || null }));
    // Longest wait first when the list is about waiting; otherwise newest first
    const aboutTime = segment === 'measured' || segment === 'queue' || segment.includes('_now') || segment === 'delayed' || role === 'delayed';
    rows.sort((a, b) =>
      (aboutTime ? (b.step?.seconds ?? -1) - (a.step?.seconds ?? -1) : 0) || (b.r.createdAt ?? 0) - (a.r.createdAt ?? 0));
    return {
      data: rows.slice((page - 1) * limit, page * limit).map(({ r, step }) => toRow(r, step)),
      meta: { page, limit, total: rows.length, totalPages: Math.ceil(rows.length / limit) || 1 },
    };
  }

  static async getThresholds() {
    const saved = new Map((await utcQuery('SELECT * FROM analytics_thresholds')).map((r) => [r.stage, r]));
    return WaitStages.map((stage) => {
      const { warning_minutes, critical_minutes } = saved.get(stage) || DefaultThresholds[stage];
      return { stage, warning_minutes, critical_minutes, is_default: !saved.has(stage) };
    });
  }

  static async updateThresholds({ actor, thresholds, req }) {
    await withTransaction((conn) => conn.query(
      `INSERT INTO analytics_thresholds (stage, warning_minutes, critical_minutes, updated_by) VALUES ?
       ON DUPLICATE KEY UPDATE warning_minutes = VALUES(warning_minutes),
         critical_minutes = VALUES(critical_minutes), updated_by = VALUES(updated_by)`,
      [thresholds.map((t) => [t.stage, t.warning_minutes, t.critical_minutes, actor.id])]));
    this.invalidate();
    await logAudit({
      userId: actor.id, action: 'ANALYTICS_THRESHOLDS_UPDATE', targetType: 'SYSTEM', targetId: null, details: { thresholds }, req,
    });
    return this.getThresholds();
  }
}
