import { setupTestDb } from './helpers/testDb.js';
import assert from 'node:assert';
import http from 'node:http';
import express from 'express';

const { actors, storeA } = await setupTestDb();
const { externalApi } = await import('../src/services/externalApi.service.js');
const { query } = await import('../src/config/db.js');
const { utcQuery } = await import('../src/utils/utc.util.js');
const { OrdersService } = await import('../src/modules/orders/orders.service.js');
const { OrderSyncService: Sync } = await import('../src/modules/orders/orderSync.service.js');
const { OrderWorkflowService: Flow } = await import('../src/modules/orders/orderWorkflow.service.js');
const { OrderAnalyticsService, computeStatusDurations } = await import('../src/modules/orders/orderAnalytics.service.js');
const { parseExternalEvent, signWebhook } = await import('../src/modules/webhooks/webhooks.service.js');
const { default: webhookRoutes } = await import('../src/modules/webhooks/webhooks.routes.js');
const { default: ordersRoutes } = await import('../src/modules/orders/orders.routes.js');
const { errorMiddleware } = await import('../src/middlewares/error.middleware.js');
const { generateAccessToken } = await import('../src/utils/token.util.js');

console.log = ((log) => (msg, ...rest) => String(msg).startsWith('[INFO]') || log(msg, ...rest))(console.log);
console.warn = () => {};
console.error = ((log) => (msg, ...rest) => String(msg).startsWith('[ERROR]') || log(msg, ...rest))(console.error);

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ✅ PASS: ${name}`);
  } catch (error) {
    console.error(`  ❌ FAIL: ${name}\n`, error);
    process.exit(1);
  }
};
const rejects = (promise, code) => assert.rejects(promise, (e) => {
  assert.strictEqual(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
  return true;
});

// ---- Fake WordPress with only the older order routes, including their 50-per-page cap ----
// The dashboard routes are covered by dashboard-api.test.js
let wpOrders = [];
let wpFault = null; // (req, res) => true when it handled the request
const wpCalls = [];
const makeOrder = (id, extra = {}) => ({
  order_id: id, order_number: String(id), status: 'processing', total: 100, currency: 'EGP', branch_id: 301,
  billing_address: { first_name: 'Cust', last_name: String(id), phone: '01000000001', email: 'c@x.com', address_1: 'St 1' },
  created_at: '2026-12-01 23:30:00', updated_at: '2026-12-01 23:30:00', items_count: 2, fulfillment_type: 'delivery', ...extra,
});
const wp = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const call = { method: req.method, path: url.pathname, query: url.searchParams, body, headers: req.headers };
    wpCalls.push(call);
    if (wpFault && wpFault(call, res)) return;
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (url.pathname.includes('/dashboard/')) return send(404, { code: 'rest_no_route' });
    if (url.pathname.endsWith('/admin/orders')) {
      const search = url.searchParams.get('search');
      const list = search ? wpOrders.filter((o) => String(o.order_id).includes(search)) : wpOrders;
      const size = Math.min(50, Number(url.searchParams.get('limit') || 20));
      const page = Number(url.searchParams.get('page') || 1);
      return send(200, { success: true, data: {
        results: list.slice((page - 1) * size, page * size),
        pagination: { page, per_page: size, total: list.length, total_pages: Math.ceil(list.length / size) } } });
    }
    const put = url.pathname.match(/\/admin\/orders\/(\d+)\/status$/);
    if (put && req.method === 'PUT') {
      const order = wpOrders.find((o) => String(o.order_id) === put[1]);
      if (!order) return send(404, { code: 'not_found' });
      order.status = JSON.parse(body).status;
      return send(200, { success: true, data: { status: order.status } });
    }
    if (url.pathname.endsWith('/orders/statuses')) {
      return send(200, { success: true, data: { 'wc-processing': 'Processing', 'wc-in-kitchen': 'In kitchen' } });
    }
    return send(404, { code: 'rest_no_route' });
  });
});
await new Promise((r) => wp.listen(0, '127.0.0.1', r));
process.env.EXTERNAL_API_TOKEN = 'test-token';
externalApi.baseUrl = `http://127.0.0.1:${wp.address().port}`;
externalApi.timeoutMs = 400;
const faultJson = (status, data, match = () => true) => (call, res) => {
  if (!match(call)) return false;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
  return true;
};
const isPut = (c) => c.method === 'PUT';
const reset = (orders) => { wpOrders = orders; wpFault = null; Sync.invalidate(); };
const details = async (id) => (await utcQuery('SELECT * FROM order_details WHERE external_order_id = ?', [id]))[0];
const events = async (id, type) => (await utcQuery(
  `SELECT e.* FROM order_events e JOIN order_details d ON d.id = e.order_id
   WHERE d.external_order_id = ? AND (? IS NULL OR e.event_type = ?) ORDER BY e.occurred_at, e.id`, [id, type ?? null, type ?? null]));

console.log('--- External integration ---');
const many = Array.from({ length: 130 }, (_, i) => makeOrder(1130 - i, { branch_id: i % 2 ? 301 : 302, total: i }));
reset(many);
await test('All pages are read: 130 orders, correct totals', async () => {
  const r = await OrdersService.listOrders({ actor: actors.op, filters: { page: 7, limit: 20 } });
  assert.deepStrictEqual([r.meta.total, r.meta.totalPages, r.data.length, r.meta.complete], [130, 7, 10, true]);
});
await test('Scoped total counts the whole feed, not the first page', async () => {
  assert.strictEqual((await OrdersService.listOrders({ actor: actors.managerA })).meta.total, 65);
});
await test('Sorting by total works although WordPress ignores orderby', async () => {
  const r = await OrdersService.listOrders({ actor: actors.op, filters: { orderby: 'total', order: 'ASC', limit: 3 } });
  assert.deepStrictEqual(r.data.map((o) => o.total), [0, 1, 2]);
});
await test('Date filter uses the business day (23:30 UTC is the next day in Cairo)', async () => {
  const total = async (d) => (await OrdersService.listOrders({ actor: actors.op, filters: { dateFrom: d, dateTo: d } })).meta.total;
  assert.deepStrictEqual([await total('2026-12-01'), await total('2026-12-02')], [0, 130]);
});
for (const [status, code] of [[401, 'EXTERNAL_UNAUTHORIZED'], [403, 'EXTERNAL_FORBIDDEN'], [422, 'EXTERNAL_VALIDATION_ERROR'],
  [429, 'EXTERNAL_RATE_LIMITED'], [500, 'EXTERNAL_SERVICE_ERROR']]) {
  await test(`WordPress ${status} is an error, never an empty list`, async () => {
    Sync.invalidate(); wpFault = faultJson(status, { code: 'x' });
    await rejects(OrdersService.listOrders({ actor: actors.op }), code);
  });
}
await test('Invalid JSON, success:false, timeout and network failure are errors', async () => {
  wpFault = faultJson(200, '<html>oops</html>');
  await rejects(OrdersService.listOrders({ actor: actors.op }), 'EXTERNAL_INVALID_RESPONSE');
  wpFault = faultJson(200, { success: false, message: 'no' });
  await rejects(OrdersService.listOrders({ actor: actors.op }), 'EXTERNAL_REPORTED_FAILURE');
  wpFault = () => true;
  await rejects(OrdersService.listOrders({ actor: actors.op }), 'EXTERNAL_SERVICE_TIMEOUT');
  wpFault = (c, res) => { res.destroy(); return true; };
  await rejects(OrdersService.listOrders({ actor: actors.op }), 'EXTERNAL_SERVICE_ERROR');
});
await test('Statuses come from the live object map; a failure is labelled as fallback', async () => {
  wpFault = null;
  const live = await OrdersService.getOrderStatuses();
  assert.deepStrictEqual([live.meta.source, live.data[1]], ['live', { slug: 'in-kitchen', name: 'In kitchen' }]);
  wpFault = faultJson(403, {});
  assert.strictEqual((await OrdersService.getOrderStatuses()).meta.source, 'fallback');
});

console.log('--- Receipt and reconciliation ---');
await test('received_at is set once and survives refetches', async () => {
  reset(many);
  await Sync.getSnapshot({ force: true });
  const before = await details(1130);
  await Sync.getSnapshot({ force: true });
  assert.deepStrictEqual((await details(1130)).received_at, before.received_at);
  assert.strictEqual(before.discovery_source, 'backfill');
  assert.ok(Math.abs(Date.now() - before.received_at) < 60000, 'stored in UTC as the discovery time');
  assert.strictEqual(before.external_created_at.toISOString(), '2026-12-01T23:30:00.000Z');
  assert.strictEqual((await events(1130, 'order_received')).length, 1);
});
await test('Unmapped order keeps a null branch and stays hidden from scoped roles', async () => {
  reset([makeOrder(2000, { branch_id: null }), ...many]);
  assert.strictEqual((await OrdersService.getOrderById({ actor: actors.op, id: '2000' })).storeId, null);
  await rejects(OrdersService.getOrderById({ actor: actors.areaA, id: '2000' }), 'NOT_FOUND');
  await rejects(Flow.assign({ actor: actors.op, id: '2000', employeeId: actors.userA.id }), 'ORDER_UNMAPPED');
  assert.strictEqual((await details(2000)).discovery_source, 'poll');
});
await test('A status change made in WordPress is recorded once', async () => {
  reset([makeOrder(2001)]);
  await Sync.getSnapshot({ force: true });
  wpOrders = [makeOrder(2001, { status: 'on-hold' })];
  await Sync.getSnapshot({ force: true });
  await Sync.getSnapshot({ force: true });
  const list = await events(2001, 'status_changed');
  assert.deepStrictEqual(list.map((e) => [e.old_value, e.new_value, e.source]), [['processing', 'on-hold', 'woocommerce']]);
});
await test('Data fetched earlier never overrides newer knowledge', async () => {
  await Sync.ingest([makeOrder(2001, { status: 'pending' })], { asOf: new Date(Date.now() - 60000) });
  assert.strictEqual((await details(2001)).external_status, 'on-hold');
});

console.log('--- Local workflow ---');
reset([makeOrder(3003), makeOrder(3002, { branch_id: 302 }), makeOrder(3001)]);
const id = '3001';
await test('Assignment validates role, scope and employee store', async () => {
  await rejects(Flow.assign({ actor: actors.userA, id, employeeId: actors.userA.id }), 'FORBIDDEN');
  await rejects(Flow.assign({ actor: actors.managerB, id, employeeId: actors.userB.id }), 'NOT_FOUND');
  await rejects(Flow.assign({ actor: actors.managerA, id, employeeId: actors.userB.id }), 'VALIDATION_ERROR');
});
await test('Reassignment preserves history', async () => {
  const r = await Flow.assign({ actor: actors.managerA, id, employeeId: actors.userA.id, note: 'first' });
  assert.deepStrictEqual([r.order_id, r.assigned_to.name, r.assigned_by.name], [3001, 'userA', 'managerA']);
  await rejects(Flow.assign({ actor: actors.managerA, id, employeeId: actors.userA.id }), 'ALREADY_ASSIGNED');
  await Flow.assign({ actor: actors.managerA, id, employeeId: actors.userA2.id });
  const order = await OrdersService.getOrderById({ actor: actors.managerA, id });
  assert.deepStrictEqual(order.assignments.map((a) => [a.employee.name, Boolean(a.unassignedAt)]), [['userA2', false], ['userA', true]]);
  assert.deepStrictEqual((await events(3001)).slice(-3).map((e) => e.event_type), ['assigned', 'unassigned', 'assigned']);
});
await test('Only the assignee (or a manager) can prepare; stages are enforced', async () => {
  await rejects(Flow.startPreparation({ actor: actors.userA, id }), 'FORBIDDEN');
  await rejects(Flow.completePreparation({ actor: actors.userA2, id }), 'INVALID_ORDER_STAGE');
  const r = await Flow.startPreparation({ actor: actors.userA2, id });
  assert.strictEqual(r.employee_id, actors.userA2.id);
});
await test('Simultaneous completion succeeds exactly once, with duration from stored times', async () => {
  await query('UPDATE order_details SET preparation_started_at = preparation_started_at - INTERVAL 900 SECOND WHERE external_order_id = 3001');
  const all = await Promise.allSettled([1, 2, 3].map(() => Flow.completePreparation({ actor: actors.userA2, id })));
  const ok = all.filter((r) => r.status === 'fulfilled');
  assert.strictEqual(ok.length, 1);
  assert.ok(Math.abs(ok[0].value.duration_seconds - 900) <= 2);
  assert.strictEqual((await events(3001, 'preparation_completed')).length, 1);
});
await test('Handoff records both people; only the courier or a manager confirms', async () => {
  const r = await Flow.startDelivery({ actor: actors.managerA, id, deliveryEmployeeId: actors.userA.id });
  assert.deepStrictEqual([r.delivery_employee.name, r.delivery_started_by.name], ['userA', 'managerA']);
  await rejects(Flow.completeDelivery({ actor: actors.userA2, id }), 'FORBIDDEN');
  const done = await Flow.completeDelivery({ actor: actors.userA, id });
  assert.deepStrictEqual([done.confirmed_by.name, done.external_status_update.attempted], ['userA', false]);
  await rejects(Flow.completeDelivery({ actor: actors.userA, id }), 'INVALID_ORDER_STAGE');
  assert.strictEqual((await details(3001)).external_status, 'processing', 'WooCommerce status untouched');
});
await test('Notes are internal, idempotent and never sent to WordPress', async () => {
  const calls = wpCalls.filter((c) => c.method !== 'GET').length;
  const a = await Flow.addNote({ actor: actors.userA, id, note: 'No onions', idempotencyKey: 'k1' });
  const b = await Flow.addNote({ actor: actors.userA, id, note: 'No onions', idempotencyKey: 'k1' });
  assert.strictEqual(a.note_id, b.note_id);
  assert.strictEqual((await events(3001, 'note_added')).length, 1);
  assert.strictEqual(wpCalls.filter((c) => c.method !== 'GET').length, calls);
  await rejects(Flow.addNote({ actor: actors.userB, id, note: 'x' }), 'NOT_FOUND');
});
await test('Store user still sees masked customer data', async () => {
  const order = await OrdersService.getOrderById({ actor: actors.userA, id });
  assert.deepStrictEqual([order.customer.phone, order.customer.email, order.customer.address], ['***', '***@***.***', '***']);
  assert.deepStrictEqual([order.itemsAvailable, order.itemsCount], [false, 2]);
});
await test('Timeline is ordered, paginated and does not call WordPress', async () => {
  const calls = wpCalls.length;
  const full = await OrdersService.getOrderTimeline({ actor: actors.managerA, id });
  assert.strictEqual(full.timeline[0].event_type, 'order_created');
  const times = full.timeline.map((e) => e.occurred_at);
  assert.deepStrictEqual(times, [...times].sort());
  const collected = [];
  let cursor = null;
  do {
    const page = await OrdersService.getOrderTimeline({ actor: actors.managerA, id, cursor, limit: 2 });
    collected.push(...page.timeline.map((e) => e.event_id));
    cursor = page.pagination.next_cursor;
  } while (cursor);
  assert.deepStrictEqual(collected, full.timeline.map((e) => e.event_id));
  assert.strictEqual(wpCalls.length, calls);
});

console.log('--- WooCommerce status ---');
await test('Only permitted roles and transitions', async () => {
  await rejects(Flow.updateExternalStatus({ actor: actors.managerA, id: '3003', status: 'on-hold' }), 'FORBIDDEN');
  await rejects(Flow.updateExternalStatus({ actor: actors.op, id: '3003', status: 'refunded' }), 'INVALID_STATUS_TRANSITION');
});
await test('Rejected update: cached status unchanged, failure logged', async () => {
  wpFault = faultJson(422, { code: 'bad' }, isPut);
  await rejects(Flow.updateExternalStatus({ actor: actors.op, id: '3003', status: 'on-hold' }), 'EXTERNAL_VALIDATION_ERROR');
  assert.strictEqual((await details(3003)).external_status, 'processing');
  const [log] = await query(`SELECT * FROM order_sync_logs WHERE operation = 'status_update' ORDER BY id DESC LIMIT 1`);
  assert.deepStrictEqual([log.status, log.http_status], ['failed', 422]);
});
await test('A failed write is sent once, stays uncertain, and is not repeated blindly', async () => {
  const before = wpCalls.filter(isPut).length;
  wpFault = faultJson(500, {}, isPut);
  await rejects(Flow.updateExternalStatus({ actor: actors.op, id: '3003', status: 'on-hold' }), 'EXTERNAL_STATUS_UNCERTAIN');
  assert.strictEqual(wpCalls.filter(isPut).length - before, 1);
  assert.strictEqual((await details(3003)).external_status, 'processing');
});
await test('Lost response: reconciliation credits the change to the user who asked for it', async () => {
  wpFault = null;
  wpOrders.find((o) => o.order_id === 3003).status = 'on-hold';
  await Sync.getSnapshot({ force: true });
  const [event] = await events(3003, 'status_changed');
  assert.deepStrictEqual([event.new_value, event.actor_name_snapshot, event.source], ['on-hold', 'op', 'local_dashboard']);
  const open = await query(`SELECT COUNT(*) n FROM order_sync_logs WHERE status IN ('pending','uncertain')`);
  assert.strictEqual(open[0].n, 0);
});
await test('Confirmed update, then its webhook: one event', async () => {
  const r = await Flow.updateExternalStatus({ actor: actors.op, id: '3003', status: 'processing' });
  assert.deepStrictEqual([r.status, r.changed], ['processing', true]);
  const hook = await Sync.ingestEvent(parseExternalEvent({
    event_id: 'evt_s1', event_type: 'order_status_changed', order_id: 3003, occurred_at: new Date().toISOString(),
    old_status: 'wc-on-hold', new_status: 'wc-processing',
  }), { direction: 'inbound_webhook' });
  assert.strictEqual(hook.merged, true);
  assert.strictEqual((await events(3003, 'status_changed')).length, 2);
});
await test('Optional completion on delivery keeps the local delivery when WordPress fails', async () => {
  reset([makeOrder(3010)]);
  const o = { actor: actors.op, id: '3010' };
  await Flow.startPreparation(o);
  await Flow.completePreparation(o);
  await Flow.startDelivery({ ...o, deliveryEmployeeId: actors.userA.id });
  process.env.ORDER_COMPLETE_ON_DELIVERY = 'true';
  wpFault = faultJson(500, {}, isPut);
  const r = await Flow.completeDelivery({ ...o, actor: actors.userA });
  process.env.ORDER_COMPLETE_ON_DELIVERY = 'false';
  assert.deepStrictEqual(r.external_status_update, { attempted: true, success: false, error: 'EXTERNAL_STATUS_UNCERTAIN' });
  const row = await details(3010);
  assert.deepStrictEqual([row.local_workflow_status, row.external_status], ['delivered', 'processing']);
});

console.log('--- Webhooks ---');
const app = express();
app.use('/hooks', webhookRoutes);
app.use(express.json());
app.use('/orders', ordersRoutes);
app.use(errorMiddleware);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const deliver = async (payload, { at = Date.now(), secret = 'test-secret' } = {}) => {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(at / 1000));
  const res = await fetch(`${base}/hooks/woocommerce/orders`, {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'X-UWD-Timestamp': ts, 'X-UWD-Signature': signWebhook(secret, ts, body) },
  });
  return { status: res.status, body: await res.json() };
};
const evt = (event_id, { actor, occurred_at = '2026-12-29T12:00:00Z', ...data } = {}) => ({
  event_id, event_type: 'order_status_changed', order_id: 4001, occurred_at, actor, data: { new_status: 'processing', ...data } });
await test('Bad signature, stale timestamp and bad payload are rejected', async () => {
  assert.strictEqual((await deliver(evt('e0'), { secret: 'wrong' })).body.error.code, 'INVALID_SIGNATURE');
  assert.strictEqual((await deliver(evt('e0'), { at: Date.now() - 3600e3 })).body.error.code, 'STALE_SIGNATURE');
  assert.strictEqual((await deliver({ event_id: 'e0' })).status, 400);
  assert.strictEqual(await details(4001), undefined);
});
await test('Concurrent duplicates are stored once, with separate occurrence and receipt times', async () => {
  reset([]);
  const e = evt('e1', { actor: { id: 7, name: 'WP Admin', role: 'administrator' } });
  const all = await Promise.all([deliver(e), deliver(e), deliver(e)]);
  // a loser of the race may get a 5xx deadlock error, which WordPress simply retries
  assert.ok(all.some((r) => r.status === 200));
  assert.deepStrictEqual((await deliver(e)).body.data, { event_id: 'e1', duplicate: true });
  const list = await events(4001, 'status_changed');
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].occurred_at.toISOString(), '2026-12-29T12:00:00.000Z');
  assert.ok(list[0].received_at > list[0].occurred_at);
  assert.strictEqual(list[0].actor_user_id, null);
  assert.strictEqual((await events(4001, 'order_received')).length, 1);
});
await test('An out-of-order event joins history without rolling the status back', async () => {
  const now = Date.now();
  await deliver(evt('e3', { occurred_at: new Date(now + 1000).toISOString(), old_status: 'processing', new_status: 'completed' }));
  await deliver(evt('e2', { occurred_at: new Date(now - 7200e3).toISOString(), old_status: 'pending', new_status: 'on-hold' }));
  assert.strictEqual((await details(4001)).external_status, 'completed');
  assert.deepStrictEqual((await events(4001, 'status_changed')).map((e) => e.external_event_id), ['e1', 'e2', 'e3']);
});

console.log('--- HTTP layer ---');
const as = (actor) => ({
  Authorization: `Bearer ${generateAccessToken({ id: actor.id, role: actor.role, token_version: 0 })}`, 'Content-Type': 'application/json' });
const call = async (actor, method, path, body) => {
  const res = await fetch(`${base}/orders${path}`, { method, headers: as(actor), body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
await test('Routes enforce permissions, validation and scope', async () => {
  reset([makeOrder(5001)]);
  assert.strictEqual((await call(actors.userA, 'POST', '/5001/assign', { employee_id: actors.userA.id })).status, 403);
  assert.strictEqual((await call(actors.managerA, 'PATCH', '/5001/status', { status: 'completed' })).status, 403);
  assert.strictEqual((await call(actors.userA, 'GET', '/analytics')).status, 403);
  assert.strictEqual((await call(actors.op, 'GET', '/50a1')).status, 400);
  assert.strictEqual((await call(actors.managerB, 'GET', '/5001')).status, 404);
  assert.strictEqual((await call(actors.op, 'GET', '/?dateFrom=2026-12-05&dateTo=2026-12-01')).status, 400);
  assert.strictEqual((await call(actors.op, 'GET', '/?status=wc-in-kitchen')).status, 200);
  assert.strictEqual((await call(actors.managerA, 'POST', '/5001/notes', { note: 'x', visibility: 'customer' })).status, 400);
});
await test('Actor ids in the body are refused; a missing body is fine', async () => {
  assert.strictEqual((await call(actors.managerA, 'POST', '/5001/preparation/start', { confirmed_by: actors.op.id })).status, 400);
  const r = await call(actors.managerA, 'POST', '/5001/preparation/start');
  assert.deepStrictEqual([r.status, r.body.data?.employee_id], [200, actors.managerA.id]);
  const detail = await call(actors.managerA, 'GET', '/5001');
  assert.deepStrictEqual([detail.body.data.actions.completePreparation, detail.body.data.actions.statusTransitions], [true, []]);
  assert.strictEqual((await call(actors.managerA, 'GET', '/5001/eligible-employees')).body.data.length, 3);
});

console.log('--- Analytics ---');
await test('Repeated visits to a status are separate intervals', () => {
  const at = (m) => new Date(Date.UTC(2026, 0, 1, 0, m));
  const r = computeStatusDurations([
    { order_id: 1, new_value: 'processing', occurred_at: at(0) }, { order_id: 1, new_value: 'on-hold', occurred_at: at(10) },
    { order_id: 1, new_value: 'processing', occurred_at: at(15) }, { order_id: 1, new_value: 'completed', occurred_at: at(35) },
  ], at(60));
  const p = r.find((s) => s.status === 'processing');
  assert.deepStrictEqual([p.sample_size, p.average_seconds], [2, 900]);
  const c = r.find((s) => s.status === 'completed');
  assert.deepStrictEqual([c.sample_size, c.average_seconds, c.active_intervals], [0, null, 1]);
});
await test('Metrics use stored timestamps; missing data is null, not zero', async () => {
  reset([makeOrder(3001), makeOrder(5001, { status: 'cancelled', total: 50 })]);
  const a = await OrderAnalyticsService.getAnalytics({ actor: actors.managerA, filters: { storeId: storeA } });
  assert.ok(Math.abs(a.operations.metrics.preparation.average_seconds - 900) <= 2);
  assert.strictEqual(a.operations.metrics.preparation.sample_size, 1);
  assert.deepStrictEqual([a.orders.total, a.orders.revenue, a.orders.cancellation_rate_percent], [2, 100, 50]);
  assert.strictEqual(a.operations.targets.preparation.target_minutes, null);
  reset([]);
  const none = await OrderAnalyticsService.getAnalytics({ actor: actors.op });
  assert.deepStrictEqual(none.operations.metrics.delivery, { average_seconds: null, sample_size: 0 });
});

console.log(`\n🏁 All ${passed} order operation tests passed`);
process.exit(0);
