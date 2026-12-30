import { externalApi } from '../../services/externalApi.service.js';
import { extractBranchAndArea, normalizeStatus } from './orders.mapper.js';
import { appendEvents } from './orderEvents.repository.js';
import { parseExternalDate, toSqlUtc, utcQuery, withTransaction } from '../../utils/utc.util.js';
import { ConflictError, NotFoundError } from '../../utils/errors.util.js';
import { logger } from '../../utils/logger.util.js';

const SYSTEM_ACTOR = { id: null, name: 'System', role: 'system' };
const EVENTS_CURSOR = 'wordpress_order_events';

/** A status request still "pending" after this long was interrupted (e.g. server restart). */
export const PENDING_TIMEOUT_MS = 2 * 60 * 1000;
/** Two reports of the same status change closer than this describe one change. */
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

export const rawOrderId = (raw) => String(raw.order_id ?? raw.id);

// ---- Shared snapshot of the whole WordPress order feed (raw, unscoped, never sent as is) ----
let snapshot = null;
let inFlight = null;
let generation = 0;
let lastSnapshotAt = null;
let isReconciling = false;
let eventsRun = null;
let ingestQueue = Promise.resolve();

const ttlMs = () => parseInt(process.env.ORDERS_CACHE_TTL_SECONDS || '30', 10) * 1000;

const rawFields = (raw) => {
  const { externalBranchId, externalAreaId } = extractBranchAndArea(raw);
  const status = raw.status || raw.order_status || raw.post_status;
  return {
    status: status ? normalizeStatus(status) : null,
    branchId: externalBranchId,
    areaId: externalAreaId,
    createdAt: parseExternalDate(raw.date_created || raw.created_at || raw.date),
    updatedAt: parseExternalDate(raw.date_modified || raw.updated_at),
  };
};

export class OrderSyncService {
  static invalidate() {
    generation++;
    snapshot = null;
    inFlight = null;
  }

  /** All external orders. Every fresh fetch also registers new orders and status changes locally. */
  static async getSnapshot({ force = false } = {}) {
    if (force) this.invalidate();
    if (snapshot && Date.now() < snapshot.expiresAt) return snapshot;
    if (inFlight) return inFlight;

    const startedGeneration = generation;
    const load = (async () => {
      const asOf = new Date();
      const { orders, complete } = await externalApi.getAllOrders();
      await this.ingest(orders, { asOf });
      const result = { orders, complete, fetchedAt: asOf, expiresAt: Date.now() + ttlMs() };
      if (startedGeneration === generation) snapshot = result;
      if (!lastSnapshotAt || asOf > lastSnapshotAt) lastSnapshotAt = asOf;
      return result;
    })();

    inFlight = load;
    try {
      return await load;
    } finally {
      if (inFlight === load) inFlight = null;
    }
  }

  /** One order straight from WordPress, bypassing the snapshot. Null when it does not exist. */
  static fetchFresh(orderId) {
    return externalApi.getOrder(orderId);
  }

  static async getEventsCursor() {
    const [state] = await utcQuery('SELECT cursor_value FROM order_sync_state WHERE name = ?', [EVENTS_CURSOR]);
    return state?.cursor_value || null;
  }

  /**
   * Registers unseen orders and reconciles the cached external fields of known ones.
   * @param asOf when the data was requested; older data never overrides newer knowledge
   */
  static ingest(rawOrders, { asOf = new Date(), source = null } = {}) {
    // Serialized so overlapping fetches cannot record the same change twice
    const run = ingestQueue.then(() => this.runIngest(rawOrders, { asOf, source }));
    ingestQueue = run.catch(() => {});
    return run;
  }

  static async runIngest(rawOrders, { asOf, source }) {
    const byId = new Map(
      rawOrders.filter((o) => /^\d+$/.test(rawOrderId(o))).map((o) => [rawOrderId(o), o])
    );
    if (byId.size === 0) return { registered: 0, updated: 0 };

    const [{ total }] = await utcQuery('SELECT COUNT(*) AS total FROM order_details');
    const rows = await utcQuery('SELECT * FROM order_details WHERE external_order_id IN (?)', [
      [...byId.keys()],
    ]);
    const known = new Map(rows.map((r) => [String(r.external_order_id), r]));

    const unseen = [...byId.values()].filter((o) => !known.has(rawOrderId(o)));
    // Orders that existed before this system started tracking are labelled as a backfill
    const discoverySource = source || (Number(total) === 0 ? 'backfill' : 'poll');
    let registered = 0;
    if (unseen.length > 0) {
      registered = await withTransaction(async (conn) => {
        let count = 0;
        const events = [];
        for (const raw of unseen) {
          const created = await this.register(conn, { raw, asOf, discoverySource });
          if (created) {
            events.push(...created.events);
            count++;
          }
        }
        await appendEvents(conn, events);
        return count;
      });
    }

    const openRequests = await utcQuery(
      `SELECT order_id FROM order_sync_logs
       WHERE operation = 'status_update' AND status IN ('pending', 'uncertain')`
    );
    const withOpenRequest = new Set(openRequests.map((r) => String(r.order_id)));

    // The feed reports status changes with their real time and user, so they are not guessed here
    const feedActive = externalApi.dashboardReady && Boolean(await this.getEventsCursor());

    let updated = 0;
    for (const row of rows) {
      const next = rawFields(byId.get(String(row.external_order_id)));
      const changed =
        next.status !== row.external_status ||
        next.branchId !== row.external_branch_id ||
        next.areaId !== row.external_area_id ||
        next.updatedAt?.getTime() !== row.external_updated_at?.getTime();
      if (changed || withOpenRequest.has(String(row.id))) {
        if (await this.reconcileRow(row.id, next, asOf, { feedActive })) updated++;
      }
    }

    if (registered || updated) {
      logger.info(`[OrderSync] Registered ${registered} orders, updated ${updated}`);
    }
    return { registered, updated };
  }

  /** Inserts order_details once. Returns null if another writer registered the order first. */
  static async register(conn, { raw = {}, orderId = rawOrderId(raw), status, asOf, discoverySource }) {
    const fields = rawFields(raw);
    const receivedAt = new Date();
    const externalStatus = fields.status ?? status ?? null;
    let result;
    try {
      [result] = await conn.query(
      `INSERT INTO order_details
         (external_order_id, received_at, discovery_source, external_created_at, external_updated_at,
          external_status, external_status_as_of, external_branch_id, external_area_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderId, toSqlUtc(receivedAt), discoverySource, toSqlUtc(fields.createdAt),
        toSqlUtc(fields.updatedAt), externalStatus, externalStatus ? toSqlUtc(asOf) : null,
        fields.branchId, fields.areaId,
      ]
      );
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return null;
      throw error;
    }

    const events = [];
    if (fields.createdAt) {
      events.push({
        orderId: result.insertId, type: 'order_created', source: 'woocommerce',
        occurredAt: fields.createdAt, receivedAt,
      });
    }
    events.push({
      orderId: result.insertId, type: 'order_received', source: 'local_system',
      actor: SYSTEM_ACTOR, receivedAt,
      metadata: { discovery_source: discoverySource, external_status: externalStatus },
    });
    return { id: result.insertId, events };
  }

  /** Applies one order's external fields and settles its unresolved status requests. */
  static reconcileRow(id, next, asOf, { feedActive = false } = {}) {
    return withTransaction(async (conn) => {
      const [row] = await utcQuery('SELECT * FROM order_details WHERE id = ? FOR UPDATE', [id], conn);
      if (row.external_status_as_of && row.external_status_as_of > asOf) return false;

      const requests = await utcQuery(
        `SELECT l.*, u.name AS actor_name, u.role AS actor_role
         FROM order_sync_logs l LEFT JOIN users u ON u.id = l.actor_user_id
         WHERE l.order_id = ? AND l.operation = 'status_update' AND l.status IN ('pending', 'uncertain')
         ORDER BY l.id DESC`,
        [id], conn
      );
      const isInterrupted = (r) => Date.now() - r.started_at.getTime() > PENDING_TIMEOUT_MS;
      // A request is being sent right now: whoever sent it will record the outcome
      if (requests.some((r) => r.status === 'pending' && !isInterrupted(r))) return false;

      const applied = requests.find((r) => r.requested_value === next.status && r.started_at <= asOf);
      const events = [];

      if (!feedActive && next.status && row.external_status && next.status !== row.external_status) {
        events.push({
          orderId: id, type: 'status_changed',
          oldValue: row.external_status, newValue: next.status,
          source: applied ? 'local_dashboard' : 'woocommerce',
          actor: applied
            ? { id: applied.actor_user_id, name: applied.actor_name, role: applied.actor_role }
            : null,
          // WordPress does not say when the status changed, only that it has
          metadata: { detected_by: 'reconciliation', time_precision: 'observed' },
        });
      }
      // The first branch we learn is not a change: the older routes often sent none
      if (row.external_branch_id !== null && next.branchId !== row.external_branch_id) {
        events.push({
          orderId: id, type: 'branch_changed', source: 'woocommerce',
          oldValue: row.external_branch_id, newValue: next.branchId,
          metadata: { detected_by: 'reconciliation', time_precision: 'observed' },
        });
      }

      await conn.query(
        `UPDATE order_details
         SET external_status = COALESCE(?, external_status), external_status_as_of = ?,
             external_branch_id = ?, external_area_id = ?,
             external_created_at = COALESCE(external_created_at, ?), external_updated_at = ?
         WHERE id = ?`,
        [next.status, toSqlUtc(asOf), next.branchId, next.areaId,
          toSqlUtc(next.createdAt), toSqlUtc(next.updatedAt), id]
      );
      await appendEvents(conn, events);

      for (const request of requests) {
        if (request === applied) {
          await conn.query(`UPDATE order_sync_logs SET status = 'success' WHERE id = ?`, [request.id]);
        } else if (isInterrupted(request)) {
          await conn.query(
            `UPDATE order_sync_logs
             SET status = 'failed', error_code = COALESCE(error_code, 'NOT_APPLIED') WHERE id = ?`,
            [request.id]
          );
        }
      }
      return true;
    });
  }

  /**
   * Stores one WordPress event exactly once (webhook or events feed).
   * @param event result of parseExternalEvent
   * @param conn existing transaction, so an events page and its cursor commit together
   */
  static async ingestEvent(event, { direction, conn = null }) {
    if (!conn) {
      const result = await withTransaction((c) => this.ingestEvent(event, { direction, conn: c }));
      this.invalidate();
      return result;
    }

    const receivedAt = new Date();
    const occurredAt = new Date(event.occurred_at);
    const externalEventId = event.event_id;

    try {
      await conn.query(
        `INSERT INTO order_sync_logs (external_event_id, direction, operation, status, started_at)
         VALUES (?, ?, 'order_event', 'success', ?)`,
        [externalEventId, direction, toSqlUtc(receivedAt)]
      );
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return { duplicate: true };
      throw error;
    }

    const isStatusChange = event.event_type === 'status_changed';
    const { old_value: oldValue, new_value: newValue } = event;

    const created = await this.register(conn, {
      orderId: event.order_id,
      status: isStatusChange ? newValue : null,
      asOf: occurredAt,
      discoverySource: direction === 'inbound_webhook' ? 'webhook' : 'events_feed',
    });
    if (created) await appendEvents(conn, created.events);

    const [row] = await utcQuery(
      'SELECT * FROM order_details WHERE external_order_id = ? FOR UPDATE', [event.order_id], conn);
    await conn.query('UPDATE order_sync_logs SET order_id = ? WHERE external_event_id = ?', [
      row.id, externalEventId,
    ]);

    const recorded = await this.findRecorded(conn, row.id, { event, occurredAt });
    if (recorded) {
      await conn.query('UPDATE order_sync_logs SET matched_event_id = ? WHERE external_event_id = ?', [
        recorded.id, externalEventId,
      ]);
      return { duplicate: false, merged: true };
    }

    // With this source the actor id is the one we sent. Any other id is a WordPress user, not a local one.
    const [localActor] = event.source === 'local_dashboard' && event.actor.id
      ? await utcQuery('SELECT id FROM users WHERE id = ?', [event.actor.id], conn)
      : [];
    const localActorId = localActor?.id ?? null;

    await appendEvents(conn, [{
      externalEventId, orderId: row.id, type: event.event_type, title: event.title,
      description: event.description, oldValue, newValue,
      actor: { ...event.actor, id: localActorId },
      source: event.source, occurredAt, receivedAt,
      metadata: {
        ...event.metadata,
        ...(event.actor.id && !localActorId ? { external_actor_id: event.actor.id } : {}),
      },
    }]);

    // Late events join the history but must not roll the current status back
    const knownAsOf = Math.max(row.external_status_as_of?.getTime() || 0, lastSnapshotAt?.getTime() || 0);
    if (isStatusChange && newValue && occurredAt.getTime() >= knownAsOf) {
      await conn.query(
        'UPDATE order_details SET external_status = ?, external_status_as_of = ? WHERE id = ?',
        [newValue, toSqlUtc(occurredAt), row.id]
      );
    }
    return { duplicate: false, merged: false };
  }

  /**
   * Finds the ledger entry we wrote ourselves for a change WordPress is now reporting.
   * Each entry absorbs at most one external event, so repeated visits to a status are kept.
   */
  static async findRecorded(conn, orderId, { event, occurredAt }) {
    const { event_type: type, old_value: oldValue, new_value: newValue } = event;
    // Our own status change is stored with the event id WordPress answered
    const [same] = await utcQuery('SELECT id FROM order_events WHERE external_event_id = ?', [event.event_id], conn);
    if (same) return same;

    const unmatched =
      'NOT EXISTS (SELECT 1 FROM order_sync_logs l WHERE l.matched_event_id = order_events.id)';
    if (type === 'order_created') {
      const rows = await utcQuery(
        `SELECT id FROM order_events WHERE order_id = ? AND event_type = 'order_created' LIMIT 1`,
        [orderId], conn);
      return rows[0] || null;
    }
    if (type !== 'status_changed' && type !== 'branch_changed') return null;
    const rows = await utcQuery(
      `SELECT id FROM order_events
       WHERE order_id = ? AND event_type = ? AND external_event_id IS NULL
         AND new_value = ? AND (? IS NULL OR old_value = ?) AND occurred_at BETWEEN ? AND ?
         AND ${unmatched}
       ORDER BY id LIMIT 1`,
      [orderId, type, newValue, oldValue, oldValue,
        toSqlUtc(occurredAt.getTime() - DUPLICATE_WINDOW_MS),
        toSqlUtc(occurredAt.getTime() + DUPLICATE_WINDOW_MS)],
      conn
    );
    return rows[0] || null;
  }

  /** Reads new WordPress events. Calls that overlap share one run. */
  static recoverEvents({ validateEvent }) {
    eventsRun ??= this.runRecoverEvents({ validateEvent }).finally(() => {
      eventsRun = null;
    });
    return eventsRun;
  }

  /** Follows the feed from the last committed cursor; each page and its cursor commit together. */
  static async runRecoverEvents({ validateEvent }) {
    if (!(await externalApi.usesDashboardApi())) {
      return { available: false, processed: 0, duplicates: 0 };
    }
    let cursor = await this.getEventsCursor();
    // First start: orders that already exist are registered as such before their history is read
    if (!cursor) await this.getSnapshot();
    let processed = 0;
    let duplicates = 0;

    for (let page = 0; page < 100; page++) {
      const { events, nextCursor, hasMore } = await externalApi.getOrderEvents({ after: cursor });
      const valid = events.map(validateEvent);
      await withTransaction(async (conn) => {
        for (const event of valid) {
          const result = await this.ingestEvent(event, { direction: 'event_backfill', conn });
          if (result.duplicate) duplicates++;
          else processed++;
        }
        if (nextCursor) {
          await conn.query(
            `INSERT INTO order_sync_state (name, cursor_value) VALUES (?, ?)
             ON DUPLICATE KEY UPDATE cursor_value = VALUES(cursor_value)`,
            [EVENTS_CURSOR, String(nextCursor)]
          );
        }
      });
      if (!hasMore || !nextCursor || String(nextCursor) === cursor) break;
      cursor = String(nextCursor);
    }
    // Events carry no order data: read the changed orders again
    if (processed) await this.getSnapshot({ force: true });
    return { available: true, processed, duplicates };
  }

  /** Scheduled / manual reconciliation. With orderId, only that order is refreshed. */
  static async reconcile({ orderId = null, validateEvent }) {
    if (isReconciling) throw new ConflictError('An order synchronization is already running');
    isReconciling = true;
    try {
      if (orderId) {
        const asOf = new Date();
        const raw = await this.fetchFresh(orderId);
        if (!raw) throw new NotFoundError('Order not found');
        const result = await this.ingest([raw], { asOf });
        this.invalidate();
        return { checked: 1, complete: true, ...result };
      }
      // The orders are still reconciled when the feed fails; its cursor makes the next run continue
      const events = await this.recoverEvents({ validateEvent }).catch((error) => {
        logger.error('[OrderSync] Events feed failed:', error.message);
        return { available: false, processed: 0, duplicates: 0, error: error.code || 'EVENTS_FAILED' };
      });
      const { orders, complete } = await this.getSnapshot({ force: !events.processed });
      return { checked: orders.length, complete, events };
    } finally {
      isReconciling = false;
    }
  }
}
