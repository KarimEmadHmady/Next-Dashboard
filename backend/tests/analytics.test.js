/** Operation Manager analytics: access, accuracy against hand-computed records, and speed. */
import { setupTestDb } from './helpers/testDb.js';
import assert from 'node:assert';
import express from 'express';

const { actors, storeA, storeB } = await setupTestDb();
const { externalApi } = await import('../src/services/externalApi.service.js');
const { utcQuery, toSqlUtc } = await import('../src/utils/utc.util.js');
const { localDay } = await import('../src/utils/businessTime.util.js');
const { OrderSyncService: Sync } = await import('../src/modules/orders/orderSync.service.js');
const { OrderWorkflowService: Flow } = await import('../src/modules/orders/orderWorkflow.service.js');
const { AnalyticsService: A } = await import('../src/modules/analytics/analytics.service.js');
const { default: analyticsRoutes } = await import('../src/modules/analytics/analytics.routes.js');
const { default: ordersRoutes } = await import('../src/modules/orders/orders.routes.js');
const { errorMiddleware } = await import('../src/middlewares/error.middleware.js');
const { generateAccessToken } = await import('../src/utils/token.util.js');

console.log = ((log) => (msg, ...rest) => String(msg).startsWith('[INFO]') || log(msg, ...rest))(console.log);
console.warn = () => {};
console.error = () => {};
let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✅ PASS: ${name}`); }
  catch (e) { failed++; console.log(`  ❌ FAIL: ${name}\n     ${String(e.stack).split('\n').slice(0, 14).join('\n     ')}`); }
};

// ---- Orders come from a stubbed feed; workflow rows are written with exact times ----
let feed = [];
externalApi.usesDashboardApi = async () => false;
externalApi.getAllOrders = async () => ({ orders: feed, complete: true });
externalApi.getOrder = async (id) => feed.find((o) => String(o.order_id) === String(id)) || null;

const MIN = 60_000;
const now = Date.now();
const ago = (minutes) => new Date(now - minutes * MIN);
let nextId = 1;
/** times are minutes ago */
const seed = async ({ branch = 301, status = 'processing', type = 'delivery', total = 100, created = 100, tracked = true,
  received = created - 1, stage = 'received', assigned = [], prep, prepBy, prepEnd, out, courier, done, payment = 'Cash' }) => {
  const id = nextId++;
  feed.push({ order_id: id, order_number: String(id), status, total: String(total), currency: 'EGP', payment_method_title: payment,
    is_paid: status === 'completed', fulfillment_type: type, customer: { name: 'C' }, branch: branch && { id: branch, name: `B${branch}` },
    created_at: ago(created).toISOString(), updated_at: ago(created).toISOString() });
  const t = (m) => (m === undefined ? null : toSqlUtc(ago(m)));
  const last = assigned.at(-1);
  const { insertId } = await utcQuery(
    `INSERT INTO order_details (external_order_id, received_at, discovery_source, external_created_at, external_updated_at, external_status,
      external_status_as_of, external_branch_id, assigned_employee_id, assigned_at, preparation_employee_id, preparation_started_at,
      preparation_completed_at, delivery_employee_id, delivery_started_at, delivered_at, local_workflow_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, t(received), tracked ? 'events_feed' : 'backfill', t(created), t(created), status, t(created), branch, last?.[0] ?? null,
      last ? t(last[1]) : null, prepBy ?? null, t(prep), t(prepEnd), courier ?? null, t(out), t(done), stage]);
  for (const [employee, at] of assigned) {
    await utcQuery('INSERT INTO order_assignments (order_id, employee_id, assigned_by_user_id, assigned_at) VALUES (?, ?, ?, ?)',
      [insertId, employee, actors.managerA.id, t(at)]);
  }
  return id;
};
const fresh = () => { Sync.invalidate(); A.invalidate(); };
const { userA, userA2, userB, op } = actors;

// 1: full delivery. receive 1m, assign 4m, start 10m, prepare 25m, handoff 5m, deliver 40m, total 84m
await seed({ created: 100, received: 99, assigned: [[userA.id, 95]], prep: 85, prepBy: userA.id, prepEnd: 60, out: 55, courier: userA2.id, done: 15,
  stage: 'delivered', status: 'completed', total: 200 });
// 2: reassigned before the start: the start wait belongs to userA2 and counts from the second assignment
await seed({ created: 80, received: 79, assigned: [[userA.id, 77], [userA2.id, 70]], prep: 68, prepBy: userA2.id, prepEnd: 58, stage: 'prepared' });
// 3: waiting for assignment for 29 minutes (critical)
await seed({ created: 30, received: 29 });
// 4: old order imported at the first sync: no receipt time, must never look late
await seed({ created: 60 * 24 * 40, received: 200, tracked: false });
// 5: old order that was prepared here afterwards: 10m of real preparation
await seed({ created: 60 * 24 * 40, received: 200, tracked: false, assigned: [[userB.id, 50]], prep: 45, prepBy: userB.id, prepEnd: 35, stage: 'prepared', branch: 302 });
// 6: cancelled while waiting: when the wait ended is unknown
await seed({ created: 90, received: 89, status: 'cancelled', total: 50, assigned: [[userA.id, 85]], stage: 'assigned' });
// 7: pickup finished at the end of preparation; no delivery stages
await seed({ created: 60, received: 60, type: 'pickup', assigned: [[userB.id, 58]], prep: 57, prepBy: userB.id, prepEnd: 50, stage: 'prepared', branch: 302, payment: 'Card' });
// 8: no branch; 9: not paid yet, so nobody is waiting for the kitchen
await seed({ created: 3, received: 3, branch: null });
await seed({ created: 40, received: 40, status: 'pending', branch: 302 });
fresh();
const report = (name, filters = {}) => A[name]({ actor: op, filters });
const drill = async (filters) => (await A.getOrders({ actor: op, filters: { limit: 100, ...filters } }));
const ids = async (filters) => (await drill(filters)).data.map((o) => Number(o.id)).sort((a, b) => a - b);

console.log('--- Accuracy ---');
await test('Counts by status, money, and orders without a branch', async () => {
  const { kpis, coverage } = await report('getOverview');
  assert.deepStrictEqual([kpis.total, kpis.completed, kpis.cancelled, kpis.processing, kpis.pending], [9, 1, 1, 6, 1]);
  assert.deepStrictEqual([kpis.revenue, kpis.average_order_value], [900, 112.5]);
  assert.deepStrictEqual([coverage.tracked_orders, coverage.historical_orders, coverage.unmapped_orders], [7, 2, 1]);
});
await test('Queues: history, unpaid and finished pickup orders are not "waiting"', async () => {
  const { queues } = await report('getLive');
  assert.deepStrictEqual(queues, { assignment: 2, start: 0, preparation: 0, handoff: 2, delivery: 0, ready: 1, blocked: 1, historical: 1, active: 4 });
});
await test('Durations match the recorded times', async () => {
  const { durations: d } = await report('getOverview');
  const avg = (k) => [d[k].average_seconds / 60, d[k].sample_size];
  assert.deepStrictEqual(avg('receipt'), [4 / 7, 7].map((v, i) => (i ? v : Math.round((4 / 7) * 60) / 60)));
  assert.deepStrictEqual(avg('assignment'), [3, 4]); // 4, 2, 4, 2
  assert.deepStrictEqual(avg('start'), [4.5, 4]); // 10, 2, 5, 1
  assert.deepStrictEqual(avg('preparation'), [13, 4]); // 25, 10, 10, 7
  assert.deepStrictEqual(avg('handoff'), [5, 1]);
  assert.deepStrictEqual(avg('delivery'), [40, 1]);
  assert.deepStrictEqual(avg('total'), [47, 2]); // 84 delivered, 10 pickup
});
await test('Excluded orders are counted by reason, and no data is null, not zero', async () => {
  const { durations: d } = await report('getOverview');
  assert.deepStrictEqual(d.assignment.excluded, { historical: 2, incomplete: 3, not_applicable: 0 });
  assert.deepStrictEqual(d.delivery.excluded, { historical: 2, incomplete: 5, not_applicable: 1 });
  const none = await report('getOverview', { dateFrom: '2020-01-01', dateTo: '2020-01-02' });
  assert.deepStrictEqual([none.kpis.total, none.durations.preparation.average_seconds, none.kpis.average_order_value], [0, null, null]);
});
await test('Bottlenecks: average, maximum, distribution and current queues', async () => {
  const r = await report('getBottlenecks');
  const prep = r.stages.find((s) => s.stage === 'preparation');
  assert.deepStrictEqual([prep.completed.max_seconds, prep.completed.median_seconds], [25 * 60, 600]);
  assert.deepStrictEqual(prep.distribution.map((b) => b.orders), [0, 1, 2, 1, 0, 0]);
  const wait = r.stages.find((s) => s.stage === 'assignment').open;
  assert.strictEqual(wait.orders, 2);
  assert.ok(Math.abs(wait.max_seconds - 29 * 60) < 15);
  assert.deepStrictEqual([wait.delayed, wait.critical], [1, 1]);
  const q = r.branch_queues.find((b) => b.store_id === storeA);
  assert.deepStrictEqual([q.assignment, q.handoff, q.orders], [1, 1, 2]);
});
await test('Branch table: own numbers, staffing, and a separate row for orders without a branch', async () => {
  const r = await report('getBranches');
  const a = r.branches.find((b) => b.id === storeA), b = r.branches.find((x) => x.id === storeB);
  assert.deepStrictEqual([a.orders, a.completed, a.cancelled, a.staff, b.orders, b.pending], [5, 1, 1, 3, 3, 1]);
  assert.strictEqual(a.cancellation_rate_percent, 20);
  assert.strictEqual(b.durations.preparation.average_seconds, 8.5 * 60);
  assert.strictEqual(r.unmapped.orders, 1);
  // A: 7 of 11 steps on time. B: 4 of 6 (a start after exactly 5 minutes is late, and order 5 still waits for hand-off)
  assert.deepStrictEqual([a.on_time_percent, a.measured_steps, b.on_time_percent, b.measured_steps], [63.6, 11, 66.7, 6]);
  assert.deepStrictEqual([a.rank, b.rank], [2, 1]);
});
await test('Employees: assigned, prepared and delivered are different people', async () => {
  const { employees } = await report('getEmployees');
  const pick = (u) => { const e = employees.find((x) => x.id === u.id); return [e.assigned, e.prepared, e.delivered, e.cancelled]; };
  assert.deepStrictEqual([pick(userA), pick(userA2), pick(userB)], [[3, 1, 0, 1], [1, 1, 1, 0], [2, 2, 0, 0]]);
  const a2 = employees.find((x) => x.id === userA2.id);
  assert.deepStrictEqual([a2.durations.start.average_seconds, a2.durations.task.average_seconds, a2.durations.delivery.average_seconds], [120, 720, 2400]);
  assert.ok(employees.find((x) => x.id === actors.managerB.id).durations.preparation.average_seconds === null, 'idle employee listed without data');
});
await test('Every number opens exactly the orders behind it', async () => {
  const [o, live, bn] = [await report('getOverview'), await report('getLive'), await report('getBottlenecks')];
  assert.strictEqual((await drill({ status: 'cancelled' })).meta.total, o.kpis.cancelled);
  assert.strictEqual((await drill({ segment: 'delayed' })).meta.total, o.kpis.delayed);
  for (const [queue, n] of Object.entries(live.queues)) assert.strictEqual((await drill({ segment: 'queue', queue })).meta.total, n, queue);
  for (const s of bn.stages) {
    assert.strictEqual((await drill({ segment: 'delayed_now', stage: s.stage })).meta.total, s.open.delayed);
    for (const [bucket, b] of s.distribution.entries()) {
      assert.strictEqual((await drill({ segment: 'measured', stage: s.stage, bucket })).meta.total, b.orders);
    }
  }
  assert.deepStrictEqual(await ids({ segment: 'measured', stage: 'preparation', bucket: 3 }), [1]);
  const { employees } = await report('getEmployees');
  for (const e of employees) {
    for (const role of ['assigned', 'prepared', 'delivered', 'completed', 'cancelled', 'delayed', 'active']) {
      assert.strictEqual((await drill({ employeeId: e.id, role })).meta.total, e[role], `${e.name} ${role}`);
    }
  }
  const t = await report('getTrends');
  for (const h of t.by_hour.filter((x) => x.total)) assert.strictEqual((await drill({ hour: h.key })).meta.total, h.total);
  for (const p of t.by_payment) assert.strictEqual((await drill({ paymentMethod: p.key })).meta.total, p.total);
});
await test('With an employee filter, delay and live lists show only that employee', async () => {
  const { employee_delays: list } = await report('getBottlenecks', { employeeId: userA.id });
  assert.deepStrictEqual(list.map((e) => [e.id, e.delayed]), [[userA.id, 1]]);
  // userA2 was never late, but delivered the order userA was late on
  assert.deepStrictEqual((await report('getBottlenecks', { employeeId: userA2.id })).employee_delays, []);
  for (const e of (await report('getBottlenecks')).employee_delays) {
    assert.strictEqual((await drill({ employeeId: e.id, role: 'delayed' })).meta.total, e.delayed);
  }
});
await test('Filters: branch, no branch, employee, status, type, source and combined', async () => {
  assert.deepStrictEqual(await ids({ storeId: storeB }), [5, 7, 9]);
  assert.deepStrictEqual(await ids({ storeId: 'none' }), [8]);
  assert.deepStrictEqual(await ids({ employeeId: userA2.id }), [1, 2]);
  assert.deepStrictEqual(await ids({ type: 'pickup' }), [7]);
  assert.deepStrictEqual(await ids({ source: 'historical' }), [4, 5]);
  assert.deepStrictEqual(await ids({ storeId: storeB, source: 'tracked', status: 'processing' }), [7]);
  assert.strictEqual((await report('getOverview', { storeId: storeB })).kpis.total, 3);
});
await test('Date range uses the Cairo day, and compares with the period before it', async () => {
  const day = localDay(ago(60 * 24 * 40));
  assert.deepStrictEqual(await ids({ dateFrom: day, dateTo: day }), [4, 5]);
  const after = localDay(ago(60 * 24 * 39));
  const { previous, kpis } = await report('getOverview', { dateFrom: after, dateTo: after });
  assert.deepStrictEqual([kpis.total, previous.date_from, previous.date_to, previous.kpis.total], [0, day, day, 2]);
  assert.strictEqual((await report('getOverview')).previous, null);
});
await test('Current queues ignore the date filter', async () => {
  assert.strictEqual((await report('getOverview', { dateFrom: '2020-01-01', dateTo: '2020-01-02' })).queues.active, 4);
});
await test('Trends: totals agree, empty days are real zeros', async () => {
  const t = await report('getTrends');
  for (const key of ['by_day', 'by_week', 'by_month', 'by_hour', 'by_weekday', 'by_type', 'by_payment', 'by_status']) {
    assert.strictEqual(t[key].reduce((n, r) => n + r.total, 0), 9, key);
  }
  assert.ok(t.by_day.length >= 40 && t.by_day.some((d) => d.total === 0));
  assert.deepStrictEqual([t.by_hour.length, t.by_weekday.length], [24, 7]);
});

console.log('--- Limits and freshness ---');
await test('Changing a limit changes what counts as delayed; invalid limits are refused', async () => {
  const before = (await report('getLive')).delayed;
  const limits = (await A.getThresholds()).map(({ stage, warning_minutes, critical_minutes }) => ({ stage, warning_minutes, critical_minutes }));
  await A.updateThresholds({ actor: op, thresholds: limits.map((l) => (l.stage === 'assignment' ? { ...l, warning_minutes: 60, critical_minutes: 90 } : l)) });
  assert.strictEqual((await report('getLive')).delayed, before - 1);
  assert.deepStrictEqual((await A.getThresholds()).map((l) => l.is_default), [false, false, false, false, false]);
  await A.updateThresholds({ actor: op, thresholds: limits });
});
await test('A new order and each workflow step show up', async () => {
  const start = (await report('getLive')).queues;
  feed.push({ ...feed[0], order_id: 900, order_number: '900', status: 'processing', created_at: new Date().toISOString() });
  Sync.invalidate();
  await Sync.getSnapshot({ force: true });
  A.invalidate();
  assert.strictEqual((await report('getLive')).queues.assignment, start.assignment + 1);
  await Flow.assign({ actor: actors.managerA, id: '900', employeeId: userA.id });
  A.invalidate();
  assert.strictEqual((await report('getLive')).queues.start, start.start + 1);
  await Flow.startPreparation({ actor: userA, id: '900' });
  A.invalidate();
  const live = await report('getLive');
  assert.strictEqual(live.queues.preparation, start.preparation + 1);
  assert.deepStrictEqual(live.employees.map((e) => [e.id, e.orders]), [[userA.id, 1]]);
});
await test('Orders WordPress stopped sending are reported, not silently dropped', async () => {
  assert.strictEqual((await report('getOverview')).coverage.missing_orders, 0);
  const removed = feed.splice(0, 2);
  Sync.invalidate();
  await Sync.getSnapshot({ force: true });
  A.invalidate();
  assert.strictEqual((await report('getOverview')).coverage.missing_orders, 2);
  feed.unshift(...removed);
  fresh();
});
await test('Reports requested together read the data once', async () => {
  let reads = 0;
  const original = externalApi.getAllOrders;
  externalApi.getAllOrders = async () => { reads++; return original(); };
  fresh();
  await Promise.all(['getOverview', 'getBranches', 'getEmployees', 'getBottlenecks', 'getTrends', 'getLive'].map((n) => report(n)));
  assert.strictEqual(reads, 1);
  externalApi.getAllOrders = original;
});

console.log('--- Access ---');
const app = express();
app.use(express.json());
app.use('/analytics', analyticsRoutes);
app.use('/orders', ordersRoutes);
app.use(errorMiddleware);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const call = async (actor, method, path, body) => {
  const headers = { 'Content-Type': 'application/json' };
  if (actor) headers.Authorization = `Bearer ${generateAccessToken({ id: actor.id, role: actor.role, token_version: 0 })}`;
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const endpoints = ['overview', 'branches', 'employees', 'bottlenecks', 'trends', 'live', 'orders', 'thresholds'].map((p) => ['GET', `/analytics/${p}`]);
await test('The Operation Manager can open every analytics endpoint', async () => {
  for (const [m, p] of endpoints) assert.strictEqual((await call(op, m, p)).status, 200, p);
});
await test('Every other role gets 403 and no data; no login gets 401', async () => {
  for (const [m, p] of [...endpoints, ['PUT', '/analytics/thresholds'], ['GET', '/orders/analytics']]) {
    for (const who of ['areaA', 'managerA', 'userA']) {
      const r = await call(actors[who], m, p, m === 'PUT' ? { thresholds: [] } : undefined);
      assert.deepStrictEqual([r.status, r.body.data], [403, undefined], `${who} ${p}`);
    }
    assert.strictEqual((await call(null, m, p)).status, 401, p);
  }
});
await test('A forged role inside the token does not help', async () => {
  assert.strictEqual((await call({ id: userA.id, role: 'OPERATION_MANAGER' }, 'GET', '/analytics/overview')).status, 403);
});
await test('Bad filters and limits are 400', async () => {
  for (const q of ['dateFrom=2026-13-01', 'dateFrom=2026-02-02&dateTo=2026-01-01', 'storeId=x', 'segment=measured', 'segment=queue', 'role=assigned']) {
    assert.strictEqual((await call(op, 'GET', `/analytics/orders?${q}`)).status, 400, q);
  }
  const limits = (await call(op, 'GET', '/analytics/thresholds')).body.data.map(({ stage, warning_minutes: w }) => ({ stage, warning_minutes: w, critical_minutes: w }));
  assert.strictEqual((await call(op, 'PUT', '/analytics/thresholds', { thresholds: limits })).status, 400);
});

console.log('--- Speed ---');
await test('10,000 orders: reports stay fast', async () => {
  const rows = [], N = 10000, base = feed[0];
  for (let i = 0; i < N; i++) {
    const id = 10000 + i, c = 60 + (i % 80000);
    feed.push({ ...base, order_id: id, order_number: String(id), created_at: ago(c + 90).toISOString(), branch: { id: 301 + (i % 2) } });
    rows.push([id, toSqlUtc(ago(c + 89)), 'poll', toSqlUtc(ago(c + 90)), toSqlUtc(ago(c + 90)), 'completed', 301 + (i % 2), userA.id,
      toSqlUtc(ago(c + 80)), toSqlUtc(ago(c + 60)), userA2.id, toSqlUtc(ago(c + 50)), toSqlUtc(ago(c)), 'delivered']);
  }
  for (let i = 0; i < N; i += 2000) await utcQuery(`INSERT INTO order_details (external_order_id, received_at, discovery_source, external_created_at,
    external_updated_at, external_status, external_branch_id, preparation_employee_id, preparation_started_at, preparation_completed_at, delivery_employee_id,
    delivery_started_at, delivered_at, local_workflow_status) VALUES ?`, [rows.slice(i, i + 2000)]);
  Sync.invalidate();
  await Sync.getSnapshot({ force: true });
  A.invalidate();
  const time = async (n) => { const t = performance.now(); await report(n); return Math.round(performance.now() - t); };
  const cold = await time('getOverview');
  const warm = {};
  for (const n of ['getOverview', 'getBranches', 'getEmployees', 'getBottlenecks', 'getTrends', 'getLive']) warm[n] = await time(n);
  console.log(`     first report ${cold} ms, then ${JSON.stringify(warm)}`);
  assert.ok(cold < 3000 && Object.values(warm).every((ms) => ms < 500));
});

console.log(`\n🏁 ${passed} passed, ${failed} failed (analytics)`);
process.exit(failed ? 1 : 0);
