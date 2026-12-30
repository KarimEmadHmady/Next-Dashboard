/**
 * The WordPress "Orders Dashboard API" (Cinnabon-Dashboard-API-EN.pdf), run against a fake server
 * that follows that document: key auth, 100 per page, events feed, PATCH status, signed webhooks.
 */
import { setupTestDb } from './helpers/testDb.js';
import assert from 'node:assert';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

const KEY = 'k'.repeat(32);
const { actors } = await setupTestDb();
process.env.EXTERNAL_DASHBOARD_API_KEY = KEY;
process.env.EXTERNAL_API_TOKEN = 'user-token';

const { externalApi } = await import('../src/services/externalApi.service.js');
const { utcQuery } = await import('../src/utils/utc.util.js');
const { OrdersService } = await import('../src/modules/orders/orders.service.js');
const { OrderSyncService: Sync } = await import('../src/modules/orders/orderSync.service.js');
const { OrderWorkflowService: Flow } = await import('../src/modules/orders/orderWorkflow.service.js');
const { parseExternalEvent } = await import('../src/modules/webhooks/webhooks.service.js');
const { default: webhookRoutes } = await import('../src/modules/webhooks/webhooks.routes.js');
const { errorMiddleware } = await import('../src/middlewares/error.middleware.js');

console.log = ((log) => (msg, ...rest) => String(msg).startsWith('[INFO]') || log(msg, ...rest))(console.log);
console.warn = () => {};
console.error = ((log) => (msg, ...rest) => String(msg).startsWith('[ERROR]') || log(msg, ...rest))(console.error);

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ✅ PASS: ${name}`);
  } catch (error) {
    failed++;
    console.log(`  ❌ FAIL: ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`);
  }
};
const rejects = (promise, code) => assert.rejects(promise, (e) => {
  assert.strictEqual(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
  return true;
});

// ---- Fake WordPress ----
const D = '/wp-json/api/v1/dashboard';
const iso = (ms = Date.now()) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const TRANSITIONS = {
  pending: ['processing', 'on-hold', 'completed', 'cancelled', 'failed'],
  processing: ['on-hold', 'completed', 'cancelled', 'refunded'],
  completed: ['refunded'],
};
const makeOrder = (id, extra = {}) => ({
  order_id: id, order_number: String(id), status: 'processing', status_label: 'قيد التنفيذ', total: '200.00',
  currency: 'EGP', payment_method: 'cod', payment_method_title: 'Cash', is_paid: false, fulfillment_type: 'delivery',
  customer: { id: 125, name: 'Karim Emad', email: null, phone: '01000000000' },
  branch: { id: 301, name: 'Arabella' }, area: { id: 77, name: 'New Cairo' }, items_count: 1,
  created_at: '2026-12-29T12:46:28Z', updated_at: '2026-12-29T12:46:28Z', ...extra,
});
const asDetail = ({ items_count, created_at, updated_at, ...o }) => ({
  ...o, allowed_transitions: TRANSITIONS[o.status] || [], subtotal: '220.00', discount_total: '30.00',
  loyalty_discount: '10.00', shipping_total: '20.00', tax_total: '24.56', taxes: [], prices_include_tax: true,
  transaction_id: null, billing: { first_name: 'Karim', last_name: 'Emad', phone: '01000000000', address_1: 'St 9' },
  shipping: { address_1: 'St 9', city: 'Cairo' }, shipping_lines: [{ method_title: 'Home delivery', total: '20.00' }],
  coupons: [{ code: 'WELCOME', discount: '30.00' }], customer_note: 'Ring', reservation_date: null, reservation_time: null,
  timestamps: { created_at, updated_at, paid_at: null, completed_at: null, cancelled_at: null },
  items: [{ item_id: 1640, product_id: 1073, variation_id: 1079, sku: 'Late', name: 'Latte', quantity: 2, subtotal: '220.00',
    total: '190.00', tax: '24.56', price: '110.00', image: 'https://example.com/latte.png',
    attributes: [{ key: 'size', label: 'Size', value: 'Large' }] }],
});
const wp = { orders: [], events: [], calls: [], fault: null, installed: true };
const addEvent = (order_id, event_type, extra = {}) => {
  const event = {
    event_id: `evt_${wp.events.length + 1}`, event_type, order_id, title: 'T', description: null, old_status: null,
    new_status: null, actor: { id: null, name: 'System', role: 'system' }, source: 'woocommerce', metadata: {},
    occurred_at: iso(), ...extra };
  wp.events.push(event);
  return event;
};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const call = { method: req.method, path: url.pathname, q: url.searchParams, headers: req.headers,
      body: body ? JSON.parse(body) : null };
    wp.calls.push(call);
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const ok = (data) => send(200, { success: true, message: 'ok', data });
    const fail = (status, code, details) => send(status, { success: false, message: code, code, details });
    if (wp.fault && wp.fault(call, { send, fail, ok })) return;

    if (!wp.installed || !call.path.startsWith(D)) {
      if (call.path.endsWith('/admin/orders')) {
        return ok({ results: wp.orders.map((o) => ({ ...o, branch: undefined, branch_id: null })),
          pagination: { page: 1, total: wp.orders.length, total_pages: 1 } });
      }
      return send(404, { code: 'rest_no_route', message: 'x', data: { status: 404 } });
    }
    if (call.headers['x-dashboard-key'] !== KEY) return fail(401, 'unauthorized');
    const path = call.path.slice(D.length);
    if (path === '/orders/statuses') {
      return ok(Object.entries(TRANSITIONS).map(([status, allowed]) => ({ status, label: `L-${status}`, allowed_transitions: allowed })));
    }
    if (path === '/orders/events') {
      const after = call.q.get('after');
      const start = after ? wp.events.findIndex((e) => e.event_id === after) + 1 : 0;
      const limit = Math.min(100, Number(call.q.get('limit') || 50));
      const events = wp.events.slice(start, start + limit);
      return ok({ events, next_cursor: events.at(-1)?.event_id ?? after, has_more: start + limit < wp.events.length });
    }
    if (path === '/orders') {
      const limit = Math.min(100, Number(call.q.get('limit') || 20));
      const page = Number(call.q.get('page') || 1);
      return ok({ results: wp.orders.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: wp.orders.length, pages: Math.ceil(wp.orders.length / limit) } });
    }
    const [, id, sub] = path.match(/^\/orders\/(\d+)(\/status)?$/) || [];
    const order = wp.orders.find((o) => String(o.order_id) === id);
    if (!order) return fail(404, 'not_found');
    if (!sub) return ok(asDetail(order));
    if (call.method === 'PATCH') {
      const { status, expected_status, actor, reason } = call.body;
      if (expected_status && expected_status !== order.status) return fail(409, 'status_conflict');
      if (!(TRANSITIONS[order.status] || []).includes(status)) return fail(409, 'invalid_status_transition');
      const old = order.status;
      order.status = status;
      const e = addEvent(order.order_id, 'order_status_changed',
        { old_status: old, new_status: status, actor, source: 'local_dashboard', metadata: { reason } });
      return ok({ order_id: order.order_id, old_status: old, new_status: status, changed_at: e.occurred_at, actor,
        source: 'local_dashboard', event_id: e.event_id, repeated: false, order: { order_id: order.order_id, status } });
    }
    return fail(400, 'invalid_input');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
externalApi.baseUrl = `http://127.0.0.1:${server.address().port}`;
externalApi.timeoutMs = 400;
const patches = () => wp.calls.filter((c) => c.method === 'PATCH');
const details = async (id) => (await utcQuery('SELECT * FROM order_details WHERE external_order_id = ?', [id]))[0];
const events = async (id, type) => utcQuery(
  `SELECT e.* FROM order_events e JOIN order_details d ON d.id = e.order_id
   WHERE d.external_order_id = ? AND e.event_type = ? ORDER BY e.occurred_at, e.id`, [id, type]);
const poll = () => Sync.recoverEvents({ validateEvent: parseExternalEvent });
const get = (id, actor = actors.op) => OrdersService.getOrderById({ actor, id: String(id) });
const setStatus = (id, status, extra = {}) => Flow.updateExternalStatus({ actor: actors.op, id: String(id), status, ...extra });

console.log('--- Switching from the old routes ---');
await test('While WordPress has no dashboard routes, the old feed is used and there is no events feed', async () => {
  wp.installed = false;
  wp.orders = [makeOrder(1)];
  assert.strictEqual((await OrdersService.listOrders({ actor: actors.op })).meta.total, 1);
  assert.deepStrictEqual(await poll(), { available: false, processed: 0, duplicates: 0 });
});
await test('The key is never sent to other routes', async () => {
  assert.ok(wp.calls.some((c) => c.path.endsWith('/admin/orders')), 'old route was called');
  assert.ok(wp.calls.filter((c) => !c.path.startsWith(D)).every((c) => !c.headers['x-dashboard-key']));
});
await test('After deployment the new routes are used, and the first known branch is not a "branch change"', async () => {
  wp.installed = true;
  externalApi.legacyUntil = 0; // the re-check is due
  Sync.invalidate();
  wp.calls = [];
  const [order] = (await OrdersService.listOrders({ actor: actors.managerA })).data;
  assert.deepStrictEqual([order.storeName, order.externalBranchId], ['Store A', 301]);
  assert.ok(wp.calls.some((c) => c.path === `${D}/orders`));
  assert.ok(wp.calls.every((c) => c.path.startsWith(D) && c.headers['x-dashboard-key'] === KEY && !c.headers.authorization));
  assert.strictEqual((await events(1, 'branch_changed')).length, 0);
});

console.log('--- Reading orders ---');
await test('All pages are read, 100 at a time', async () => {
  wp.orders = Array.from({ length: 230 }, (_, i) => makeOrder(1230 - i));
  wp.calls = [];
  Sync.invalidate();
  assert.strictEqual((await OrdersService.listOrders({ actor: actors.op })).meta.total, 230);
  assert.deepStrictEqual(wp.calls.filter((c) => c.path === `${D}/orders`).map((c) => c.q.get('page')), ['1', '2', '3']);
});
await test('List fields are mapped: money strings, customer, payment and UTC time', async () => {
  const o = (await OrdersService.listOrders({ actor: actors.op, filters: { limit: 1 } })).data[0];
  assert.deepStrictEqual([o.total, o.customer.name, o.customer.phone, o.isPaid, o.date, o.itemsAvailable, o.itemsCount],
    [200, 'Karim Emad', '01000000000', false, '2026-12-29T12:46:28.000Z', false, 1]);
});
await test('A branch missing from our stores shows its WordPress name but stays unmapped', async () => {
  wp.orders = [makeOrder(1300, { branch: { id: 999, name: 'New Branch' } }), makeOrder(1301, { branch: null, area: null })];
  Sync.invalidate();
  const o = await get(1300);
  assert.deepStrictEqual([o.storeId, o.storeName, o.externalBranchName, o.externalBranchId], [null, null, 'New Branch', 999]);
  assert.strictEqual((await get(1301)).externalBranchId, null);
  await rejects(get(1300, actors.managerA), 'NOT_FOUND');
});
await test('Details carry items, all amounts, coupons and payment times', async () => {
  const o = await get(1300);
  assert.deepStrictEqual([o.itemsAvailable, o.itemsCount, o.items.length], [true, 1, 1]);
  assert.deepStrictEqual(o.items[0], { id: 1640, name: 'Latte', quantity: 2, price: 110, total: 190,
    image: 'https://example.com/latte.png', attributes: [{ label: 'Size', value: 'Large' }] });
  assert.deepStrictEqual([o.subtotal, o.discount, o.loyaltyDiscount, o.deliveryFee, o.tax, o.shippingMethod],
    [220, 30, 10, 20, 24.56, 'Home delivery']);
  assert.deepStrictEqual([o.coupons, o.date, o.customer.address], [['WELCOME'], '2026-12-29T12:46:28.000Z', 'St 9']);
});
await test('Store users get masked customer data in the details too', async () => {
  wp.orders = [makeOrder(1302)];
  Sync.invalidate();
  const o = await get(1302, actors.userA);
  assert.deepStrictEqual([o.customer.phone, o.customer.address, o.shippingAddress, o.itemsAvailable], ['***', '***', '***', true]);
});
await test('If details fail the order still opens, without items', async () => {
  wp.fault = (c, r) => c.path === `${D}/orders/1302` && (r.fail(403, 'forbidden'), true);
  assert.strictEqual((await get(1302)).itemsAvailable, false);
  wp.fault = null;
});
await test('Statuses come from the dashboard endpoint', async () => {
  const r = await OrdersService.getOrderStatuses();
  assert.deepStrictEqual([r.meta.source, r.data[0]], ['live', { slug: 'pending', name: 'L-pending' }]);
});
await test('A wrong key is an error, not an empty list, and is not retried as a user login', async () => {
  process.env.EXTERNAL_DASHBOARD_API_KEY = 'wrong';
  Sync.invalidate();
  wp.calls = [];
  await rejects(OrdersService.listOrders({ actor: actors.op }), 'EXTERNAL_UNAUTHORIZED');
  assert.strictEqual(wp.calls.length, 1);
  process.env.EXTERNAL_DASHBOARD_API_KEY = KEY;
});

console.log('--- Events feed ---');
const base = Date.now() - 3600e3;
await test('First start: existing orders are a backfill and their imported history is not duplicated', async () => {
  await utcQuery('DELETE FROM order_sync_logs');
  await utcQuery('DELETE FROM order_events');
  await utcQuery('DELETE FROM order_details');
  wp.orders = [makeOrder(2001), makeOrder(2000)];
  addEvent(2000, 'order_created', { occurred_at: '2026-12-29T12:46:28Z', metadata: { imported: true } });
  addEvent(2001, 'order_created', { occurred_at: '2026-12-29T12:46:28Z', metadata: { imported: true } });
  Sync.invalidate();
  const r = await poll();
  assert.deepStrictEqual([r.available, r.processed], [true, 2]);
  assert.strictEqual((await details(2000)).discovery_source, 'backfill');
  assert.strictEqual((await events(2000, 'order_created')).length, 1);
});
await test('A new order arrives through the feed with its branch', async () => {
  wp.orders.unshift(makeOrder(2002, { created_at: iso(), updated_at: iso() }));
  addEvent(2002, 'order_created', { new_status: 'pending' });
  await poll();
  const row = await details(2002);
  assert.deepStrictEqual([row.discovery_source, row.external_branch_id, row.external_status], ['events_feed', 301, 'processing']);
});
await test('Status events keep the real time and WordPress user, even if the order list was read first', async () => {
  const order = wp.orders.find((o) => o.order_id === 2001);
  order.status = 'on-hold';
  await Sync.getSnapshot({ force: true });
  assert.strictEqual((await details(2001)).external_status, 'on-hold');
  addEvent(2001, 'order_status_changed', { old_status: 'processing', new_status: 'on-hold', source: 'wordpress_admin',
    actor: { id: 9, name: 'Mona', role: 'administrator' }, occurred_at: iso(base), metadata: { reason: 'Call first' } });
  await poll();
  const list = await events(2001, 'status_changed');
  assert.deepStrictEqual(list.map((e) => [e.old_value, e.new_value, e.actor_name_snapshot, e.actor_user_id, e.source, e.occurred_at.toISOString()]),
    [['processing', 'on-hold', 'Mona', null, 'wordpress_admin', iso(base).replace('Z', '.000Z')]]);
});
await test('Other event types are stored under our names, with object values kept in metadata', async () => {
  addEvent(2001, 'order_payment_changed', { metadata: { old: { is_paid: false }, new: { is_paid: true } } });
  addEvent(2001, 'order_branch_changed', { metadata: { old: 301, new: 302 } });
  addEvent(2001, 'order_updated');
  await poll();
  const [payment] = await events(2001, 'payment_changed');
  assert.deepStrictEqual([payment.new_value, payment.metadata.new], [null, { is_paid: true }]);
  const [branch] = await events(2001, 'branch_changed');
  assert.deepStrictEqual([branch.old_value, branch.new_value], ['301', '302']);
  assert.strictEqual((await events(2001, 'order_updated')).length, 1);
});
await test('More than one page of events is followed, and the next poll continues from the cursor', async () => {
  for (let i = 0; i < 150; i++) addEvent(2000, 'order_updated');
  assert.strictEqual((await poll()).processed, 150);
  assert.deepStrictEqual(await poll(), { available: true, processed: 0, duplicates: 0 });
});
await test('A feed that fails halfway keeps its place; an odd event does not block the rest', async () => {
  for (let i = 0; i < 100; i++) addEvent(2000, 'order_updated');
  addEvent(2000, 'order_something_new', { metadata: [], actor: null, title: 'x'.repeat(400), source: null });
  let calls = 0;
  wp.fault = (c, r) => c.path.endsWith('/orders/events') && ++calls === 2 && (r.fail(403, 'forbidden'), true);
  await rejects(poll(), 'EXTERNAL_FORBIDDEN');
  wp.fault = null;
  assert.strictEqual((await poll()).processed, 1);
  assert.strictEqual((await events(2000, 'order_something_new')).length, 1);
});
await test('Overlapping polls share one run', async () => {
  addEvent(2000, 'order_updated');
  wp.calls = [];
  const [a, b] = await Promise.all([poll(), poll()]);
  assert.deepStrictEqual([a.processed, b.processed], [1, 1]);
  assert.strictEqual(wp.calls.filter((c) => c.path.endsWith('/events')).length, 1);
});

await test('A full sync still updates orders while the feed is failing', async () => {
  wp.fault = (c, r) => c.path.endsWith('/orders/events') && (r.fail(403, 'forbidden'), true);
  const r = await Sync.reconcile({ validateEvent: parseExternalEvent });
  wp.fault = null;
  assert.deepStrictEqual([r.checked, r.events.error], [wp.orders.length, 'EXTERNAL_FORBIDDEN']);
});

console.log('--- Changing the status ---');
await test('PATCH sends expected status, reason, employee and request id; its feed event is not repeated', async () => {
  const r = await setStatus(2002, 'on-hold', { reason: 'Waiting for the customer' });
  assert.deepStrictEqual([r.status, r.previous_status, r.changed], ['on-hold', 'processing', true]);
  const sent = patches().at(-1).body;
  assert.deepStrictEqual([sent.status, sent.expected_status, sent.reason, sent.actor],
    ['on-hold', 'processing', 'Waiting for the customer', { id: actors.op.id, name: 'op', role: 'operation_manager' }]);
  assert.match(sent.request_id, /^[0-9a-f-]{36}$/);
  await poll();
  const list = await events(2002, 'status_changed');
  assert.deepStrictEqual(list.map((e) => [e.new_value, e.actor_user_id, e.description]), [['on-hold', actors.op.id, 'Waiting for the customer']]);
});
await test('Transitions offered come from WordPress, without refunds', async () => {
  wp.orders.push(makeOrder(2003, { status: 'pending' }));
  Sync.invalidate();
  assert.deepStrictEqual((await get(2003)).actions.statusTransitions, ['processing', 'on-hold', 'completed', 'cancelled', 'failed']);
  assert.deepStrictEqual((await get(2000)).actions.statusTransitions, ['on-hold', 'completed', 'cancelled']);
  const before = patches().length;
  await rejects(setStatus(2000, 'refunded'), 'INVALID_STATUS_TRANSITION');
  assert.strictEqual(patches().length, before);
});
await test('A conflict reported by WordPress is a clear 409 and changes nothing here', async () => {
  for (const [code, ours] of [['status_conflict', 'STATUS_CONFLICT'], ['order_in_progress', 'STATUS_UPDATE_IN_PROGRESS'],
    ['invalid_status_transition', 'INVALID_STATUS_TRANSITION']]) {
    wp.fault = (c, r) => c.method === 'PATCH' && (r.fail(409, code), true);
    await assert.rejects(setStatus(2000, 'on-hold'), (e) => e.code === ours && e.statusCode === 409);
  }
  wp.fault = null;
  assert.strictEqual((await details(2000)).external_status, 'processing');
  const open = await utcQuery(`SELECT id FROM order_sync_logs WHERE operation = 'status_update' AND status IN ('pending','uncertain')`);
  assert.strictEqual(open.length, 0);
});
await test('Lost answer: the change is confirmed by reading back, and recorded once for the right employee', async () => {
  wp.fault = (c) => {
    if (c.method !== 'PATCH') return false;
    const order = wp.orders.find((o) => o.order_id === 2000);
    order.status = 'on-hold';
    addEvent(2000, 'order_status_changed', { old_status: 'processing', new_status: 'on-hold', actor: c.body.actor, source: 'local_dashboard' });
    return true; // never answers
  };
  assert.strictEqual((await setStatus(2000, 'on-hold')).changed, true);
  wp.fault = null;
  await poll();
  assert.deepStrictEqual((await events(2000, 'status_changed')).map((e) => [e.new_value, e.actor_user_id]), [['on-hold', actors.op.id]]);
});

console.log('--- Webhook ---');
const app = express();
app.use('/hooks', webhookRoutes);
app.use(errorMiddleware);
const hookServer = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const deliver = async (payload, secret = 'test-secret') => {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
  const res = await fetch(`http://127.0.0.1:${hookServer.address().port}/hooks/woocommerce/orders`, {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-UWD-Event-Id': payload.event_id,
      'X-UWD-Timestamp': ts, 'X-UWD-Signature': signature },
  });
  return { status: res.status, body: await res.json() };
};
await test('The documented webhook is accepted; the same event from the feed is then a duplicate', async () => {
  const e = addEvent(2002, 'order_status_changed', { old_status: 'on-hold', new_status: 'processing',
    actor: { id: 15, name: 'Ahmed', role: 'store_manager' }, source: 'wordpress_admin', metadata: { reason: 'Customer called' } });
  wp.orders.find((o) => o.order_id === 2002).status = 'processing';
  const hook = { event_id: e.event_id, event_type: e.event_type, order_id: 2002, occurred_at: e.occurred_at, actor: e.actor,
    source: e.source, data: { old_status: 'on-hold', new_status: 'processing', reason: 'Customer called' } };
  assert.strictEqual((await deliver(hook, 'wrong')).status, 401);
  assert.deepStrictEqual((await deliver(hook)).body.data, { event_id: e.event_id, duplicate: false });
  assert.deepStrictEqual(await poll(), { available: true, processed: 0, duplicates: 1 });
  const last = (await events(2002, 'status_changed')).filter((x) => x.new_value === 'processing');
  assert.deepStrictEqual(last.map((x) => [x.old_value, x.metadata.reason, x.actor_name_snapshot]), [['on-hold', 'Customer called', 'Ahmed']]);
});

console.log(`\n🏁 ${passed} passed, ${failed} failed (dashboard API)`);
process.exit(failed ? 1 : 0);
