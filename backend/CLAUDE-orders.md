# CLAUDE-orders.md: How Orders Work in This System

> **Superseded on 2026-12-30.** This describes the order code before the local operations update. See `ORDER-OPERATIONS.md` for the current behaviour.

> Describes the order code as it exists on 2026-12-29, then explains how to add editing and new fields.
> Sections 1 to 7 are **what exists now**. Sections 8 to 10 are **proposals: none of that code exists yet**.
> Related: `CLAUDE-integration.md` (original design of the external integration).

---

## 1. Short answers

| Question | Answer |
|----------|--------|
| Where are orders stored? | In the external WordPress/WooCommerce site. **Our MySQL has no `orders` table.** |
| Can the dashboard read orders? | Yes: list, single order, timeline, statuses. |
| Can the dashboard update an order? | **No.** There is no POST/PUT/PATCH/DELETE order route, no service method and no edit button. |
| Can we add editing? | Yes, but the custom external API (`/wp-json/api/v1`) has no update route. We need WooCommerce's own `wc/v3` API or a new WordPress endpoint. See section 8. |
| Can we add a new field? | Yes. How depends on where the value lives. See section 9. |
| What must be fixed first? | Orders without a branch are given a **made-up branch**. See section 7.1. |

---

## 2. Files

### Backend (`backend/`)

| File | Job |
|------|-----|
| `server.js` | Mounts the routes at `/api/v1/orders` |
| `src/modules/orders/orders.routes.js` | The 4 GET routes and their middleware |
| `src/modules/orders/orders.schemas.js` | Joi validation of query and params (not a database schema) |
| `src/modules/orders/orders.controller.js` | Reads the request, calls the service, sends the response |
| `src/modules/orders/orders.service.js` | Role scoping, filters, pagination, cache |
| `src/modules/orders/orders.mapper.js` | Converts a raw external order into our order shape (DTO), masks customer data |
| `src/services/externalApi.service.js` | The only file that calls WordPress: token, timeout, retries |
| `src/services/sync.service.js` | Copies areas and stores (not orders) into MySQL |
| `src/config/permissions.js` | Declares `ORDER_READ` and `ORDER_UPDATE_STATUS` |
| `src/db/initDb.js` | Creates tables: `areas`, `stores`, `users`, `refresh_tokens`, `audit_logs` |
| `tests/orders-scoping.test.js` | Order tests with a mocked external API |

### Frontend (`frontend/src/`)

| File | Job |
|------|-----|
| `types/order.ts` | TypeScript types: `OrderItem`, `OrderFilters`, `OrderStatus` |
| `services/orderService.ts` | Calls our backend |
| `lib/api.ts` | `apiClient`: adds the token, refreshes it on 401 |
| `app/[locale]/dashboard/orders/page.tsx` | Orders page: filters, cards, pagination, details modal |
| `app/[locale]/dashboard/manager/page.tsx` | Latest 5 orders and the total order count |

---

## 3. Flow: "get all orders"

```
orders/page.tsx  fetchOrders()
  -> orderService.listOrders({ page, limit: 20, status, search, areaId, storeId })
  -> apiClient  GET /api/v1/orders?...
------------------------------- backend -------------------------------
  -> globalRateLimiter   100 requests/minute per IP
  -> authenticate        reads the JWT, loads the user -> req.user {role, areaId, storeId}
  -> authorize           all 4 roles are allowed
  -> validate            listOrdersSchema; unknown query params return 400
  -> OrdersController.list
  -> OrdersService.listOrders
       1. return the cached result if there is one (default 30 seconds)
       2. getActiveStoreMap()    active stores from MySQL: external_id -> store
       3. resolveActorScope()    which external branch IDs this user may see
       4. externalApi.getAdminOrders()
            -> GET {EXTERNAL_API_BASE_URL}/wp-json/api/v1/admin/orders
       5. mapOrderToDTO()        for each raw order
       6. keep only orders whose branch is allowed
       7. apply the status filter, then the search filter, again locally
       8. paginate, cache, return { data, meta }
------------------------------- frontend ------------------------------
  -> cards; clicking a card opens OrderModal with the order already in memory
```

### Two pagination modes

| Case | What happens |
|------|--------------|
| Operation Manager, no area/store/search filter | The external API paginates. Totals are correct when it returns its `pagination` object. |
| Everyone else, or any area/store/search filter | Fetches **only the first 100 external orders**, then filters and paginates those locally. See 7.2. |

### Query parameters

| Param | Allowed values | Default |
|-------|----------------|---------|
| `page` | integer >= 1 | 1 |
| `limit` | 1 to 100 | 20 |
| `status` | `pending`, `processing`, `on-hold`, `completed`, `cancelled`, `refunded`, `failed` | none |
| `search` | up to 100 characters | none |
| `orderby` | `date`, `total`, `id` | `date` |
| `order` | `ASC`, `DESC` | `DESC` |
| `storeId`, `areaId` | our local UUIDs, not WordPress IDs | none |

---

## 4. The other read routes

| Route | Behaviour | Used by the frontend? |
|-------|-----------|-----------------------|
| `GET /orders/:id` | Calls external `/order/{id}`; if that fails, searches the admin list. Out of scope returns 404. | No |
| `GET /orders/:id/timeline` | Checks access through `getOrderById`, then calls external `/orders/{id}/timeline`. Returns `[]` on error. | No |
| `GET /orders/statuses` | External statuses with `wc-` removed, or a fixed list of 7. | No (the page hardcodes them) |

`orderService.ts` has methods for all three, but no page calls them.

---

## 5. Roles

| Role | Sees | Customer data |
|------|------|---------------|
| `OPERATION_MANAGER` | All orders | Full |
| `AREA_MANAGER` | Orders of active stores in their area | Full |
| `STORE_MANAGER` | Orders of their store | Full |
| `STORE_USER` | Orders of their store | Email, phone and address masked; name visible |

- An out-of-scope order returns **404**, not 403, so its existence is not revealed.
- `ORDER_UPDATE_STATUS` is declared for `OPERATION_MANAGER` only. It is sent to the frontend by the auth module but **no order route checks it**.
- `authorize()` checks role names, not permissions.

---

## 6. The order shape

There is no database schema. The "order schema" is the object returned by `mapOrderToDTO()`, mirrored by hand in `frontend/src/types/order.ts`.

| Field | Source in the raw external order |
|-------|----------------------------------|
| `id` | `id`, else `order_id` |
| `orderNumber` | `number`, else `order_number`, else the id |
| `status` | `status` / `order_status` / `post_status`, without `wc-`; missing becomes `pending` |
| `date` | `date_created` / `created_at` / `date` |
| `total` | `total` as a number |
| `currency` | `currency`, else `EGP` |
| `externalBranchId` | the field named by `ORDER_BRANCH_FIELD` (default `branch_id`), including `meta_data`; otherwise made up, see 7.1 |
| `externalAreaId` | the field named by `ORDER_AREA_FIELD` (default `area_id`), else the store's area. Missing from the TypeScript type. |
| `storeId`, `storeName`, `areaId`, `areaName` | looked up in MySQL from `externalBranchId` |
| `customer.{name,email,phone,address}` | `billing`, then other fallbacks |
| `items[].{id,name,quantity,price,total}` | `line_items` or `items` |

Any other external field is **dropped**, because the mapper lists every field explicitly.

---

## 7. Problems found in the current code

### 7.1 CRITICAL: orders are given a made-up branch

`orders.mapper.js`, in `extractBranchAndArea()`: if an order has no branch, the code picks one with

```js
externalBranchId = branchIds[orderIdNum % branchIds.length];
```

`CLAUDE-integration.md` section 10.4 records that external orders contain **no** branch field. If that is still true, then for every order:

- the store and area shown are not real;
- Area Managers, Store Managers and Store Users see customer data from orders that may not be theirs;
- an order can move to another store when the number of active stores changes.

This contradicts the fail-closed rule in `CLAUDE-integration.md` (no branch means scoped roles see nothing).

**Test evidence:** `npm run test:orders` stops at `FAIL: Unmapped order has externalBranchId: null`. The later scoping checks never run.

**Fix:** delete the fallback block and have the WordPress developer add a real `branch_id`. Until that field exists, scoped roles will see an empty list. **Do this before adding any editing**, otherwise a manager could change another branch's order.

### 7.2 Only the first 100 orders are considered

For scoped roles and filtered views, older orders never appear and `total` is too low. Fix by having `admin/orders` accept `branch_id`, or by fetching all pages.

### 7.3 External 4xx errors look like "no orders"

`listOrders()` does not check `res.ok`. If WordPress answers 401 or 403, the user gets an empty list with status 200, cached for 30 seconds. Fix: throw `ExternalServiceError` when `!res.ok`.

### 7.4 Smaller issues

- `orderIdParamSchema` accepts any string and the id goes straight into the external URL. Restrict it to digits.
- The cache only removes an expired entry when the same key is read again, so it grows over time. It is also per process.
- The page sends a request on every keystroke in the search box (no debounce), against a 100/minute limit.
- The orders page only logs load errors to the console; the user sees "No orders found".
- `getOrderStatuses()` in the frontend is typed `string[]`, but the backend returns `{ slug, name }[]`.
- `STORE_USER` cannot search by phone or email, because the local search runs after masking.

### 7.5 Numbers that are not real

- Manager page: the monthly and weekly charts are static arrays; map order counts are `storeCount * 20`. The latest orders and total count are real.
- Out of Coverage page: all order numbers are static.

---

## 8. PROPOSAL: how to edit an order

### 8.1 What WordPress offers

Checked against the site's public route index on 2026-12-29 (no order was read or changed):

| API | Update support |
|-----|----------------|
| `/wp-json/api/v1/...` (used today) | None. Every order route is GET only. |
| `/wp-json/wc/v3/orders/{id}` (WooCommerce built-in) | Yes: `PUT`. Accepts `status`, `billing`, `shipping`, `customer_note`, `meta_data`, `line_items` and more. |

`wc/v3` normally needs a WooCommerce REST key with Read/Write access (WooCommerce > Settings > Advanced > REST API). Whether the current service token also works there is **not tested**.

### 8.2 Decide first

1. Who may change a status? Today's config says Operation Manager only; the open question in `CLAUDE-integration.md` section 9 is unanswered.
2. Which fields? Recommendation: **status only** at first. Changing items or totals affects payment, tax and stock.
3. Which transitions? For example, should `completed -> pending` be blocked?

A real status change can also trigger WooCommerce emails, stock changes and plugins. Test on a staging site first.

### 8.3 Steps for a status update

**1. `.env` and `.env.example`**

```
EXTERNAL_WC_CONSUMER_KEY=
EXTERNAL_WC_CONSUMER_SECRET=
```

**2. `externalApi.service.js`**

```js
async updateOrder(orderId, payload) {
  const key = process.env.EXTERNAL_WC_CONSUMER_KEY;
  const secret = process.env.EXTERNAL_WC_CONSUMER_SECRET;
  if (!key || !secret) {
    throw new ExternalServiceError('WooCommerce credentials not configured');
  }
  return this.request(`/wp-json/wc/v3/orders/${orderId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`,
    },
    body: JSON.stringify(payload),
  });
}
```

`request()` retries on network errors and 5xx. That is safe for setting a status, but not for creating things such as refunds or notes.

**3. `orders.schemas.js`**

```js
export const updateOrderStatusSchema = {
  params: Joi.object({ id: Joi.string().pattern(/^\d+$/).required() }),
  body: Joi.object({ status: Joi.string().valid(...validStatuses).required() }),
};
```

**4. `orders.service.js`** (also import `ExternalServiceError` and `logAudit`)

```js
static async updateOrderStatus({ actor, id, status, req }) {
  const before = await this.getOrderById({ actor, id }); // 404 if out of scope

  const res = await externalApi.updateOrder(id, { status });
  if (res.status === 404) throw new NotFoundError('Order not found');
  if (!res.ok) throw new ExternalServiceError('Failed to update the order');

  cache.clear(); // every role may hold an old copy

  await logAudit({
    userId: actor.id,
    action: 'ORDER_STATUS_UPDATE',
    targetType: 'ORDER',
    targetId: String(id),
    details: { from: before.status, to: status },
    req,
  });

  return this.getOrderById({ actor, id });
}
```

**5. `orders.controller.js`**

```js
static async updateStatus(req, res, next) {
  try {
    const order = await OrdersService.updateOrderStatus({
      actor: req.user, id: req.params.id, status: req.body.status, req,
    });
    return sendSuccess(res, 200, order);
  } catch (error) {
    next(error);
  }
}
```

**6. `orders.routes.js`**

```js
router.patch('/:id/status', authorize(Roles.OPERATION_MANAGER),
  validate(updateOrderStatusSchema), OrdersController.updateStatus);
```

**7. `orderService.ts`**

```ts
async updateOrderStatus(id: string | number, status: OrderStatus): Promise<OrderItem> {
  const res = await apiClient<OrderItem>(`/orders/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
  return res.data;
},
```

**8. `orders/page.tsx`**: in `OrderModal`, add a status select and Save button for allowed roles, then call `fetchOrders()` on success and show the error on failure.

**9. Tests**: allowed role succeeds, other roles get 403, out-of-scope gets 404, invalid status gets 400, cache is cleared, external failure gets 502.

---

## 9. PROPOSAL: how to add a new field

### Which case is it?

| Case | Example | Where it is stored | Work |
|------|---------|--------------------|------|
| A. WordPress already returns it | payment method, customer note | WordPress | Small |
| B. Only the dashboard needs it | internal note, driver name | New MySQL table | Medium |
| C. WordPress must know it too | real `branch_id` | WooCommerce `meta_data` | Needs `wc/v3` or the WordPress developer |

### Case A: show an existing external field

Example `paymentMethod`. First confirm the field is really in the `admin/orders` response.

1. `orders.mapper.js`, in the returned object:
   `paymentMethod: rawOrder.payment_method_title || rawOrder.payment_method || null,`
2. `types/order.ts`, in `OrderItem`: `paymentMethod: string | null;`
3. Show it in `orders/page.tsx` with Arabic and English labels.
4. If it is personal data, mask it for `STORE_USER`.

No database change is needed.

### Case B: a field owned by the dashboard

Example `internalNote`. Do not copy whole orders into MySQL; store only the extra data, linked by the external order id.

1. `initDb.js`, after the `users` table:

```sql
CREATE TABLE IF NOT EXISTS order_details (
  external_order_id BIGINT PRIMARY KEY,
  internal_note TEXT DEFAULT NULL,
  updated_by_id VARCHAR(36) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_order_details_user FOREIGN KEY (updated_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

   For later columns, use the existing `columnExists()` + `ALTER TABLE` pattern: `CREATE TABLE IF NOT EXISTS` does not change an existing table.

2. `orders.service.js`: merge the data in. Call it on `paginatedItems` in `listOrders()` and on `[orderDto]` in `getOrderById()`, both **before** `setCache`.

```js
static async attachDetails(orders) {
  if (orders.length === 0) return orders;
  const marks = orders.map(() => '?').join(',');
  const rows = await query(
    `SELECT external_order_id, internal_note FROM order_details WHERE external_order_id IN (${marks})`,
    orders.map((o) => Number(o.id))
  );
  const byId = new Map(rows.map((r) => [Number(r.external_order_id), r]));
  return orders.map((o) => ({ ...o, internalNote: byId.get(Number(o.id))?.internal_note ?? null }));
}
```

3. To save it, add `PATCH /orders/:id/details` following section 8.3, but replace the external call with:

```sql
INSERT INTO order_details (external_order_id, internal_note, updated_by_id)
VALUES (?, ?, ?)
ON DUPLICATE KEY UPDATE internal_note = VALUES(internal_note), updated_by_id = VALUES(updated_by_id);
```

   Keep the `getOrderById` access check, `cache.clear()` and the audit log.

4. Add the field to `types/order.ts`, `orderService.ts` and the modal.

Limit: you cannot filter or sort the full list by this field, because WordPress does the listing.

### Case C: a field stored in WooCommerce

Write it with `updateOrder(id, { meta_data: [{ key: 'my_field', value: '...' }] })`. To read it back, `/api/v1/admin/orders` must return `meta_data` or the field itself; the recorded sample had no `meta_data`, so the WordPress developer probably has to expose it.

---

## 10. Recommended order of work

1. Remove the made-up branch fallback (7.1) and get a real `branch_id` from WordPress.
2. Make `npm run test:orders` pass.
3. Handle external 4xx errors (7.3) and restrict the id to digits (7.4).
4. Fix the 100-order limit (7.2).
5. Decide who can edit and which statuses (8.2).
6. Add the status update (8.3), tested on staging.
7. Add new fields (section 9).

---

## 11. Not verified

- No live order payload was inspected. The "no branch field" finding comes from `CLAUDE-integration.md`, not from a new check.
- The code in sections 8 and 9 has not been run.
- Whether the current WordPress token can use `wc/v3` is unknown.
