import { query } from '../../config/db.js';
import { Roles } from '../../config/roles.js';
import { externalApi, unwrapEnvelope } from '../../services/externalApi.service.js';
import { mapOrderToDTO, normalizeStatus } from './orders.mapper.js';
import { listEvents, decodeCursor } from './orderEvents.repository.js';
import { OrderSyncService, rawOrderId } from './orderSync.service.js';
import { getOrderCapabilities } from '../../policies/order.policy.js';
import { NotFoundError, ValidationError } from '../../utils/errors.util.js';
import { logger } from '../../utils/logger.util.js';
import { toIso, utcQuery } from '../../utils/utc.util.js';
import { localDay } from '../../utils/businessTime.util.js';

const DETAILS_SQL = `
  SELECT d.*, a.name AS assigned_name, p.name AS preparation_name, c.name AS delivery_name,
         h.name AS delivery_started_by_name, f.name AS delivery_confirmed_by_name
  FROM order_details d
  LEFT JOIN users a ON a.id = d.assigned_employee_id
  LEFT JOIN users p ON p.id = d.preparation_employee_id
  LEFT JOIN users c ON c.id = d.delivery_employee_id
  LEFT JOIN users h ON h.id = d.delivery_started_by_id
  LEFT JOIN users f ON f.id = d.delivery_confirmed_by_id`;

const person = (id, name) => (id ? { id, name } : null);

/** Local operational block of an order. Null timestamps mean "has not happened". */
const mapLocalDetails = (row) =>
  row && {
    stage: row.local_workflow_status,
    receivedAt: toIso(row.received_at),
    discoverySource: row.discovery_source,
    assignedEmployee: person(row.assigned_employee_id, row.assigned_name),
    assignedAt: toIso(row.assigned_at),
    preparationEmployee: person(row.preparation_employee_id, row.preparation_name),
    preparationStartedAt: toIso(row.preparation_started_at),
    preparationCompletedAt: toIso(row.preparation_completed_at),
    deliveryEmployee: person(row.delivery_employee_id, row.delivery_name),
    deliveryStartedBy: person(row.delivery_started_by_id, row.delivery_started_by_name),
    deliveryStartedAt: toIso(row.delivery_started_at),
    deliveryConfirmedBy: person(row.delivery_confirmed_by_id, row.delivery_confirmed_by_name),
    deliveredAt: toIso(row.delivered_at),
  };

const SORT_KEYS = {
  date: (o) => (o.date ? Date.parse(o.date) : 0),
  total: (o) => o.total,
  id: (o) => Number(o.id),
};

export class OrdersService {
  /**
   * Helper to fetch active store mirror map: externalId -> store object
   */
  static async getActiveStoreMap() {
    const stores = await query(`
      SELECT s.id, s.name, s.external_id, s.area_id, 
             a.name as area_name, a.external_id as area_external_id
      FROM stores s
      JOIN areas a ON s.area_id = a.id
      WHERE s.is_active = 1 AND a.is_active = 1
    `);

    const map = new Map();
    for (const s of stores) {
      if (s.external_id !== null && s.external_id !== undefined) {
        map.set(Number(s.external_id), {
          id: s.id,
          name: s.name,
          externalId: Number(s.external_id),
          areaId: s.area_id,
          areaName: s.area_name,
          areaExternalId: s.area_external_id !== null ? Number(s.area_external_id) : null,
        });
      }
    }
    return map;
  }

  /**
   * Resolve actor's allowed external branch IDs.
   * Returns Set<number> or null (for OPERATION_MANAGER meaning all allowed).
   */
  static async resolveActorScope(actor, storeMap, queryFilters = {}) {
    const { areaId, storeId } = queryFilters;

    if (actor.role === Roles.OPERATION_MANAGER) {
      let allowed = null;
      if (storeId) {
        // Find store by local id
        const targetStore = Array.from(storeMap.values()).find((s) => s.id === storeId);
        allowed = targetStore ? new Set([targetStore.externalId]) : new Set();
      } else if (areaId) {
        const areaStores = Array.from(storeMap.values())
          .filter((s) => s.areaId === areaId)
          .map((s) => s.externalId);
        allowed = new Set(areaStores);
      }
      return allowed;
    }

    if (actor.role === Roles.AREA_MANAGER) {
      // Find all stores in actor's area
      const areaStores = Array.from(storeMap.values())
        .filter((s) => s.areaId === actor.areaId);

      if (storeId) {
        const specificStore = areaStores.find((s) => s.id === storeId);
        if (!specificStore) {
          throw new NotFoundError('Store not found');
        }
        return new Set([specificStore.externalId]);
      }

      return new Set(areaStores.map((s) => s.externalId));
    }

    if (actor.role === Roles.STORE_MANAGER || actor.role === Roles.STORE_USER) {
      if (storeId && storeId !== actor.storeId) {
        throw new NotFoundError('Store not found');
      }

      const userStore = Array.from(storeMap.values()).find((s) => s.id === actor.storeId);
      return userStore ? new Set([userStore.externalId]) : new Set();
    }

    return new Set();
  }

  /** FAIL-CLOSED: only OPERATION_MANAGER (allowed = null) sees orders without a mapped branch. */
  static isInScope(order, allowedBranchIds) {
    if (allowedBranchIds === null) return true;
    if (order.externalBranchId === null || order.externalBranchId === undefined) return false;
    return allowedBranchIds.has(order.externalBranchId);
  }

  /**
   * Every order this actor may see, as DTOs, from the complete external feed.
   * WordPress ignores branch, area and date filters, so scoping and filtering happen here.
   */
  static async getScopedOrders({ actor, storeId, areaId }) {
    const storeMap = await this.getActiveStoreMap();
    const allowedBranchIds = await this.resolveActorScope(actor, storeMap, { storeId, areaId });
    const { orders, complete, fetchedAt } = await OrderSyncService.getSnapshot();
    const maskPII = actor.role === Roles.STORE_USER;
    return {
      orders: orders
        .map((raw) => mapOrderToDTO(raw, { storeMap, maskPII }))
        .filter((order) => this.isInScope(order, allowedBranchIds)),
      complete,
      fetchedAt,
    };
  }

  /** Map of external order id -> order_details row (with employee names). */
  static async getDetailsMap(orderIds) {
    if (orderIds.length === 0) return new Map();
    const rows = await utcQuery(`${DETAILS_SQL} WHERE d.external_order_id IN (?)`, [orderIds]);
    return new Map(rows.map((r) => [String(r.external_order_id), r]));
  }

  /**
   * List orders with automatic scoping and fail-closed security
   */
  static async listOrders({ actor, filters = {} }) {
    const {
      page = 1, limit = 20, status, search, orderby = 'date', order = 'DESC',
      storeId, areaId, dateFrom, dateTo, stage,
    } = filters;

    const { orders, complete, fetchedAt } = await this.getScopedOrders({ actor, storeId, areaId });
    let list = orders;

    if (status) {
      const wanted = normalizeStatus(status);
      list = list.filter((o) => o.status === wanted);
    }
    if (dateFrom || dateTo) {
      list = list.filter((o) => {
        const day = o.date && localDay(o.date);
        return day && (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
      });
    }
    if (search) {
      // Runs on the DTO, so STORE_USER cannot probe masked phone numbers or emails
      const q = String(search).toLowerCase().trim();
      list = list.filter((o) =>
        [o.orderNumber, o.id, o.customer?.name, o.customer?.phone, o.customer?.email].some((value) =>
          String(value ?? '').toLowerCase().includes(q)
        )
      );
    }

    let details = null;
    if (stage) {
      details = await this.getDetailsMap(list.map((o) => String(o.id)));
      list = list.filter((o) => details.get(String(o.id))?.local_workflow_status === stage);
    }

    // The feed already arrives newest first
    const direction = String(order).toUpperCase() === 'ASC' ? 1 : -1;
    if (orderby !== 'date' || direction === 1) {
      const key = SORT_KEYS[orderby] || SORT_KEYS.date;
      list = [...list].sort((a, b) => direction * (key(a) - key(b)));
    }

    const total = list.length;
    const start = (page - 1) * limit;
    const pageItems = list.slice(start, start + limit);
    details = details || (await this.getDetailsMap(pageItems.map((o) => String(o.id))));

    return {
      data: pageItems.map((o) => ({ ...o, local: mapLocalDetails(details.get(String(o.id))) || null })),
      meta: {
        page: Number(page),
        limit: Number(limit),
        total,
        totalPages: Math.ceil(total / limit) || 1,
        complete,
        syncedAt: toIso(fetchedAt),
      },
    };
  }

  /**
   * One order, or 404 when it does not exist or is outside the actor's scope.
   * Always registered locally by the time this returns.
   */
  static async loadScopedOrder({ actor, id, withItems = false }) {
    const storeMap = await this.getActiveStoreMap();
    const allowedBranchIds = await this.resolveActorScope(actor, storeMap);
    const fetchFresh = async () => {
      const asOf = new Date();
      const order = await OrderSyncService.fetchFresh(id);
      if (order) await OrderSyncService.ingest([order], { asOf });
      return order;
    };

    let raw = null;
    if (withItems) {
      try {
        // Only the dashboard details route has line items
        if (await externalApi.usesDashboardApi()) raw = await fetchFresh();
      } catch (error) {
        logger.warn(`[Orders] Details unavailable for order ${id}: ${error.code || error.message}`);
      }
    }
    if (!raw) {
      const { orders } = await OrderSyncService.getSnapshot();
      raw = orders.find((o) => rawOrderId(o) === String(id)) || (await fetchFresh());
    }
    if (!raw) throw new NotFoundError('Order not found');

    const order = mapOrderToDTO(raw, { storeMap, maskPII: actor.role === Roles.STORE_USER });
    if (!this.isInScope(order, allowedBranchIds)) throw new NotFoundError('Order not found');
    return withItems ? { order, allowedTransitions: raw.allowed_transitions || null } : order;
  }

  /**
   * Order details: external data, local workflow, assignment history, notes and allowed actions
   */
  static async getOrderById({ actor, id }) {
    const { order, allowedTransitions } = await this.loadScopedOrder({ actor, id, withItems: true });

    const row = (await this.getDetailsMap([String(id)])).get(String(id));
    const [assignments, notes] = await Promise.all([
      utcQuery(
        `SELECT x.*, e.name AS employee_name, b.name AS assigned_by_name FROM order_assignments x
         LEFT JOIN users e ON e.id = x.employee_id LEFT JOIN users b ON b.id = x.assigned_by_user_id
         WHERE x.order_id = ? ORDER BY x.id DESC`, [row.id]),
      utcQuery(
        `SELECT n.*, u.name AS author_name FROM order_notes n
         LEFT JOIN users u ON u.id = n.created_by_user_id WHERE n.order_id = ? ORDER BY n.id DESC`, [row.id]),
    ]);

    return {
      ...order,
      // May be newer than the shared snapshot when a webhook or status change just arrived
      status: row.external_status || order.status,
      local: mapLocalDetails(row),
      assignments: assignments.map((x) => ({
        id: x.id,
        employee: person(x.employee_id, x.employee_name),
        assignedBy: person(x.assigned_by_user_id, x.assigned_by_name),
        assignedAt: toIso(x.assigned_at),
        unassignedAt: toIso(x.unassigned_at),
        note: x.note,
      })),
      notes: notes.map((n) => ({
        id: n.id,
        note: n.note,
        visibility: n.visibility,
        createdBy: person(n.created_by_user_id, n.author_name),
        createdAt: toIso(n.noted_at),
      })),
      actions: getOrderCapabilities({
        actor,
        details: { ...row, store_id: order.storeId },
        // Only valid for the status it came with
        allowedTransitions: row.external_status === order.status ? allowedTransitions : null,
      }),
    };
  }

  /**
   * Combined timeline from the local ledger. WordPress is not called to render it.
   */
  static async getOrderTimeline({ actor, id, cursor = null, limit = 100 }) {
    const position = cursor ? decodeCursor(cursor) : null;
    if (cursor && !position) throw new ValidationError('Invalid timeline cursor');

    const order = await this.loadScopedOrder({ actor, id });
    const row = (await this.getDetailsMap([String(order.id)])).get(String(order.id));
    return { order_id: order.id, ...(await listEvents({ orderId: row.id, cursor: position, limit })) };
  }

  /**
   * Order statuses with normalized slugs. meta.source tells live data from the standard fallback list.
   */
  static async getOrderStatuses() {
    try {
      const data = unwrapEnvelope(await externalApi.getOrderStatuses());
      // The older route sends an object ({ "wc-pending": "Pending payment" })
      const label = (s) => (typeof s === 'string' ? s : s?.label || s?.status_label || s?.name || s?.title);
      const list = Array.isArray(data) ? data : data.statuses || data.results || data;
      const entries = Array.isArray(list)
        ? list.map((s) => (typeof s === 'string' ? [s, s] : [s.status || s.slug || s.key, label(s)]))
        : Object.entries(list).map(([slug, value]) => [slug, label(value)]);
      const statuses = entries
        .filter(([slug]) => slug)
        .map(([slug, name]) => ({ slug: normalizeStatus(slug), name: name || normalizeStatus(slug) }));
      if (statuses.length > 0) return { data: statuses, meta: { source: 'live' } };
    } catch (error) {
      logger.warn(`[Orders] Using fallback statuses: ${error.code || error.message}`);
    }

    return {
      data: [
        { slug: 'pending', name: 'Pending payment' },
        { slug: 'processing', name: 'Processing' },
        { slug: 'on-hold', name: 'On hold' },
        { slug: 'completed', name: 'Completed' },
        { slug: 'cancelled', name: 'Cancelled' },
        { slug: 'refunded', name: 'Refunded' },
        { slug: 'failed', name: 'Failed' },
      ],
      meta: { source: 'fallback' },
    };
  }
}
