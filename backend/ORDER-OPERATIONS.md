# Local Order Operations

Implements `new update/local_order_management_implementation.md`. Written 2026-12-30.
WordPress owns the order; this system owns receipt time, assignment, preparation, delivery, notes and history.

## 1. WordPress contract

Orders use the **Orders Dashboard API** (`Cinnabon-Dashboard-API-EN.pdf`), all under `/wp-json/api/v1/dashboard`:

| Endpoint | Used for |
|---|---|
| `GET /orders` | Whole feed, 100 per page |
| `GET /orders/{id}` | Details screen: items, amounts, coupons, reservation, `allowed_transitions` |
| `GET /orders/statuses` | Status filter, and to detect whether these routes exist |
| `PATCH /orders/{id}/status` | Status change with `expected_status`, `reason`, `actor`, `request_id` |
| `GET /orders/events` | New orders and changes, read every 15 seconds |
| `GET /orders/{id}/status`, `/timeline`, `/webhooks`, retry | Not used: the events feed already brings the same data |

**Not on the live site on 2026-12-30** (`rest_no_route`). Until it is, the backend uses the older
`/admin/orders` routes: no items, no events, and `branch_id` missing on many orders. It checks again every
5 minutes and switches by itself, without a restart.

Authentication: `EXTERNAL_DASHBOARD_API_KEY` is sent as `X-Dashboard-Key`, only to these routes. When it is empty the
WordPress user login is used; WordPress then records that user, not the employee, as the author of a status change.

## 2. Files

| File (`src/`) | Job |
|---|---|
| `config/orderWorkflow.js` | Stages, allowed WooCommerce transitions, event titles |
| `policies/order.policy.js` | Who may do which action, at which stage |
| `modules/orders/orderSync.service.js` | Full feed snapshot, first receipt, reconciliation, event ingestion, cursor recovery |
| `modules/orders/orderWorkflow.service.js` | Assign, prepare, deliver, notes, status change |
| `modules/orders/orderEvents.repository.js` | Append-only ledger and timeline |
| `modules/orders/orderAnalytics.service.js` | Metrics from stored timestamps |
| `modules/webhooks/` | Signed webhook receiver |
| `modules/analytics/`, `config/analytics.js` | Operation Manager analytics (section 11) |

Tables (created on startup by `db/initDb.js`, nothing existing is altered): `order_details`, `order_events`,
`order_assignments`, `order_notes`, `order_sync_logs`, `order_sync_state`, `analytics_thresholds`. Their `DATETIME` columns are UTC.

## 3. Endpoints (`/api/v1`)

| Route | Body |
|---|---|
| `GET /orders` | adds `stage`, `dateFrom`, `dateTo`; `meta.complete` is false if the page cap was hit |
| `GET /orders/:id` | adds `local`, `assignments`, `notes`, `actions` |
| `GET /orders/:id/timeline` | `cursor`, `limit` query |
| `GET /orders/:id/eligible-employees` | |
| `GET /orders/analytics` | `dateFrom`, `dateTo`, `storeId`, `areaId` query. Operation Manager only |
| `/analytics/*` | section 11. Operation Manager only |
| `POST /orders/:id/assign` | `{ employee_id, note? }` |
| `POST /orders/:id/preparation/start`, `/complete` | `{ note? }` |
| `POST /orders/:id/delivery/start` | `{ delivery_employee_id, note? }` |
| `POST /orders/:id/delivery/complete` | `{ delivery_status: "delivered", note? }` |
| `POST /orders/:id/notes` | `{ note, visibility: "internal" }`, optional `Idempotency-Key` header |
| `PATCH /orders/:id/status` | `{ status, reason? }` |
| `POST /sync/orders` | `{ order_id? }` |
| `POST /webhooks/woocommerce/orders` | section 5 |

Responses follow section 7 of the requirements, except that employee ids are this system's UUIDs, for example:

```json
{ "success": true, "data": { "order_id": 692, "preparation_started_at": "2026-12-29T13:25:00.000Z", "employee_id": "3f0c..." } }
```

Every sync reads the whole feed, so `/sync/orders` has no date range.

## 4. Permissions

| Action | Operation Manager | Area Manager | Store Manager | Store User |
|---|---|---|---|---|
| View orders | all | own area | own store | own store, customer data masked |
| Assign, hand over | yes | own area | own store | no |
| Prepare | yes | own area | own store | only if assigned to them |
| Confirm delivery | yes | own area | own store | only if they are the courier |
| Read / add notes | yes | own area | own store | own store |
| Change WooCommerce status | yes | no | no | no |
| Analytics | all | own area | own store | no |
| Manual sync | yes | no | no | no |

Out of scope is always 404. There is no "delivery" role, so assignees and couriers are active Store Users or
Store Managers of the order's own store.

Allowed WooCommerce changes are the ones WordPress sends in `allowed_transitions`, except `refunded`: it is final and
only records a refund, without returning money. Refund from the WordPress admin.

## 5. Webhook (optional)

Section 9 of the PDF: `X-UWD-Timestamp`, `X-UWD-Signature: sha256=<hex HMAC-SHA256 of "{timestamp}.{raw body}">`.
Set the same secret in `WOOCOMMERCE_WEBHOOK_SECRET` here and `UWD_DASHBOARD_WEBHOOK_SECRET` in WordPress; the receiver
answers 503 until then. It needs a public https address. Without it nothing is missed, because the feed is read anyway.

## 6. Events

- Recorded locally: `order_received`, `assigned`, `unassigned`, `preparation_started`, `preparation_completed`,
  `delivery_started`, `delivered`, `note_added`, and `status_changed` made from the dashboard.
- From the WordPress feed or webhook, with their real time and user: `order_created`, `order_updated`, and
  `order_status_changed`, `order_payment_changed`, `order_branch_changed`, `order_area_changed` (stored without `order_`).
- An event is stored once, whichever way it arrives. A page of events and its cursor are saved together, so after a stop
  reading continues from the same place.
- On the older routes there is no feed: status and branch changes are noticed by the periodic sync and carry the time they
  were **noticed** (`metadata.time_precision = "observed"`).

## 7. Time rules

- `received_at` is when this system first saw the order and never changes. Orders found on the very first sync are
  marked `backfill` and left out of the "creation to receipt" average.
- Timers and durations are differences between stored timestamps. A missing timestamp gives `null`, never 0.
- Status durations use recorded transitions only; each visit is a separate interval.
- Days and hours follow `BUSINESS_TIMEZONE` (default `Africa/Cairo`).

## 8. Status change safety

The write is sent once and never repeated automatically. `expected_status` makes WordPress refuse it (409) when somebody
changed the order first. If the answer is lost the order is read back; if that is unclear too, the request is stored as
`uncertain` and settled by the next sync.

`ORDER_COMPLETE_ON_DELIVERY=true` also sets WooCommerce to `completed` on delivery. It is off by default.

## 9. Tests

`npm run test:orders`, `npm run test:operations` (older routes), `npm run test:dashboard-api` (the PDF contract), `npm run test:analytics`. They use a separate `<DB_NAME>_test` database, recreated each run.

## 10. Limits

- Every sync reads the whole feed (4 requests for 380 orders). Past `EXTERNAL_ORDERS_MAX_PAGES` (200 pages, 20,000
  orders) older orders are left out and the page says so.
- The snapshot and sync lock live in one process. Several backend instances would each run their own sync.
- Out of Coverage has no data source, so the page shows "no data" instead of the earlier sample numbers.

## 11. Order analytics

Page `/dashboard/analytics`. The router checks the role once for every route in it, using the role stored in the database,
so a new route is protected too.

| Route (`/api/v1/analytics`) | Content |
|---|---|
| `GET /overview` | totals, value, average times, comparison with the previous period |
| `GET /branches`, `/employees` | comparison and ranking |
| `GET /bottlenecks` | every step: average, median, maximum, ranges, current queues |
| `GET /trends` | day, week, month, hour, weekday, type, payment, status |
| `GET /live` | what is happening now |
| `GET /orders` | the orders behind any number |
| `GET /thresholds`, `PUT /thresholds` | delay limits per step |

Reports accept `dateFrom`, `dateTo`, `storeId` (or `none`), `employeeId`, `status`, `type`, `source` (`tracked` or `historical`).

- Totals and money come from the WordPress feed, times only from local timestamps. All reports share one read, kept 10 seconds.
- Date, status and source do not apply to current queues.
- `backfill` orders count in totals. Their receipt, assignment and total times are never calculated, because they were
  imported and not received. Work done on them here afterwards is measured.
- Pickup and dine-in orders end when preparation ends, so they have no hand-over or delivery time.
- A step belongs to one employee: the start wait to whoever held the order when preparation began, preparation to who
  prepared it, delivery to the courier. Waiting for assignment or hand-over belongs to nobody.
- Rankings use the share of steps within the delay limits and need `MIN_SAMPLE` (5) measured steps.
- The limits in `config/analytics.js` are only starting values. Saved ones also apply to past orders.
