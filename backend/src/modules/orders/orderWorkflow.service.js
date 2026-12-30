import { v4 as uuidv4 } from 'uuid';
import { externalApi } from '../../services/externalApi.service.js';
import { Roles } from '../../config/roles.js';
import { Permissions, hasPermission } from '../../config/permissions.js';
import { getStatusTargets, Stages } from '../../config/orderWorkflow.js';
import { assertOrderAction } from '../../policies/order.policy.js';
import {
  ConflictError, ExternalServiceError, ForbiddenError, ValidationError,
} from '../../utils/errors.util.js';
import { logAudit } from '../../utils/auditLogger.util.js';
import { logger } from '../../utils/logger.util.js';
import { toIso, toSqlUtc, utcQuery, withTransaction } from '../../utils/utc.util.js';
import { appendEvents } from './orderEvents.repository.js';
import { OrderSyncService, PENDING_TIMEOUT_MS } from './orderSync.service.js';
import { OrdersService } from './orders.service.js';
import { normalizeStatus } from './orders.mapper.js';

const person = (user) => (user ? { id: user.id, name: user.name } : null);

export const secondsBetween = (from, to) =>
  from && to ? Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000)) : null;

/** Locks the local row, so simultaneous employee actions on one order run one after the other. */
const lockDetails = async (conn, order) => {
  const [row] = await utcQuery(
    'SELECT * FROM order_details WHERE external_order_id = ? FOR UPDATE', [order.id], conn);
  return { ...row, store_id: order.storeId };
};

const findUser = async (conn, id) =>
  id ? (await utcQuery('SELECT id, name, role FROM users WHERE id = ?', [id], conn))[0] || null : null;

const ELIGIBLE_EMPLOYEE_SQL = `SELECT id, name, role FROM users
  WHERE store_id = ? AND role IN (?) AND is_active = 1 AND deleted_at IS NULL`;
const EMPLOYEE_ROLES = [Roles.STORE_USER, Roles.STORE_MANAGER];

/** An employee must be active and belong to the order's own store. */
const findEligibleEmployee = async (conn, employeeId, storeId) => {
  const [employee] = await utcQuery(
    `${ELIGIBLE_EMPLOYEE_SQL} AND id = ?`, [storeId, EMPLOYEE_ROLES, employeeId], conn);
  if (!employee) {
    throw new ValidationError("The selected employee is not an active member of this order's store");
  }
  return employee;
};

/** Shared shape of a local action: load in scope -> lock -> check -> change state + event -> audit. */
const runAction = async ({ action, actor, id, req, change }) => {
  const order = await OrdersService.loadScopedOrder({ actor, id }); // 404 when out of scope
  const result = await withTransaction(async (conn) => {
    const details = await lockDetails(conn, order);
    assertOrderAction(action, { actor, details });
    return change({ conn, details, order, now: new Date() });
  });
  await logAudit({
    userId: actor.id, action: `ORDER_${action.replace(/[A-Z]/g, '_$&').toUpperCase()}`,
    targetType: 'ORDER', targetId: String(order.id), req,
  });
  return { order, result };
};

export class OrderWorkflowService {
  static async listEligibleEmployees({ actor, id }) {
    const order = await OrdersService.loadScopedOrder({ actor, id });
    if (!order.storeId) return [];
    return utcQuery(`${ELIGIBLE_EMPLOYEE_SQL} ORDER BY name`, [order.storeId, EMPLOYEE_ROLES]);
  }

  static async assign({ actor, id, employeeId, note, req }) {
    const { result } = await runAction({
      action: 'assign', actor, id, req,
      change: async ({ conn, details, order, now }) => {
        if (details.assigned_employee_id === employeeId) {
          throw new ConflictError('The order is already assigned to this employee', 'ALREADY_ASSIGNED');
        }
        const employee = await findEligibleEmployee(conn, employeeId, order.storeId);
        const previous = await findUser(conn, details.assigned_employee_id);

        await conn.query(
          'UPDATE order_assignments SET unassigned_at = ? WHERE order_id = ? AND unassigned_at IS NULL',
          [toSqlUtc(now), details.id]);
        await conn.query(
          `INSERT INTO order_assignments (order_id, employee_id, assigned_by_user_id, assigned_at, note)
           VALUES (?, ?, ?, ?, ?)`,
          [details.id, employee.id, actor.id, toSqlUtc(now), note || null]);
        await conn.query(
          `UPDATE order_details SET assigned_employee_id = ?, assigned_at = ?, local_workflow_status = ?
           WHERE id = ?`,
          [employee.id, toSqlUtc(now),
            details.local_workflow_status === Stages.RECEIVED ? Stages.ASSIGNED : details.local_workflow_status,
            details.id]);

        const base = { orderId: details.id, actor, source: 'local_dashboard', occurredAt: now, receivedAt: now };
        await appendEvents(conn, [
          ...(previous
            ? [{ ...base, type: 'unassigned', oldValue: previous.name, metadata: { employee_id: previous.id } }]
            : []),
          {
            ...base, type: 'assigned', description: note, oldValue: previous?.name,
            newValue: employee.name, metadata: { employee_id: employee.id },
          },
        ]);
        return {
          order_id: order.id, assigned_to: person(employee), assigned_by: person(actor), assigned_at: toIso(now),
        };
      },
    });
    return result;
  }

  static async startPreparation({ actor, id, note, req }) {
    const { result } = await runAction({
      action: 'startPreparation', actor, id, req,
      change: async ({ conn, details, order, now }) => {
        // The assignee prepares the order; a manager starting an unassigned order prepares it themselves
        const employeeId = details.assigned_employee_id || actor.id;
        await conn.query(
          `UPDATE order_details
           SET preparation_started_at = ?, preparation_employee_id = ?, local_workflow_status = ? WHERE id = ?`,
          [toSqlUtc(now), employeeId, Stages.PREPARING, details.id]);
        await appendEvents(conn, [{
          orderId: details.id, type: 'preparation_started', description: note, actor,
          source: 'local_dashboard', receivedAt: now, metadata: { employee_id: employeeId },
        }]);
        return { order_id: order.id, preparation_started_at: toIso(now), employee_id: employeeId };
      },
    });
    return result;
  }

  static async completePreparation({ actor, id, note, req }) {
    const { result } = await runAction({
      action: 'completePreparation', actor, id, req,
      change: async ({ conn, details, order, now }) => {
        const duration = secondsBetween(details.preparation_started_at, now);
        await conn.query(
          'UPDATE order_details SET preparation_completed_at = ?, local_workflow_status = ? WHERE id = ?',
          [toSqlUtc(now), Stages.PREPARED, details.id]);
        await appendEvents(conn, [{
          orderId: details.id, type: 'preparation_completed', description: note, actor,
          source: 'local_dashboard', receivedAt: now,
          metadata: { employee_id: details.preparation_employee_id, duration_seconds: duration },
        }]);
        return {
          order_id: order.id,
          preparation_started_at: toIso(details.preparation_started_at),
          preparation_completed_at: toIso(now),
          duration_seconds: duration,
          employee_id: details.preparation_employee_id,
        };
      },
    });
    return result;
  }

  static async startDelivery({ actor, id, deliveryEmployeeId, note, req }) {
    const { result } = await runAction({
      action: 'startDelivery', actor, id, req,
      change: async ({ conn, details, order, now }) => {
        const courier = await findEligibleEmployee(conn, deliveryEmployeeId, order.storeId);
        await conn.query(
          `UPDATE order_details
           SET delivery_employee_id = ?, delivery_started_by_id = ?, delivery_started_at = ?,
               local_workflow_status = ? WHERE id = ?`,
          [courier.id, actor.id, toSqlUtc(now), Stages.OUT_FOR_DELIVERY, details.id]);
        await appendEvents(conn, [{
          orderId: details.id, type: 'delivery_started', description: note, newValue: courier.name, actor,
          source: 'local_dashboard', receivedAt: now, metadata: { delivery_employee_id: courier.id },
        }]);
        return {
          order_id: order.id, delivery_employee: person(courier),
          delivery_started_at: toIso(now), delivery_started_by: person(actor),
        };
      },
    });
    return result;
  }

  static async completeDelivery({ actor, id, note, req }) {
    const { order, result } = await runAction({
      action: 'completeDelivery', actor, id, req,
      change: async ({ conn, details, order, now }) => {
        const courier = await findUser(conn, details.delivery_employee_id);
        const duration = secondsBetween(details.delivery_started_at, now);
        await conn.query(
          `UPDATE order_details
           SET delivered_at = ?, delivery_confirmed_by_id = ?, local_workflow_status = ? WHERE id = ?`,
          [toSqlUtc(now), actor.id, Stages.DELIVERED, details.id]);
        await appendEvents(conn, [{
          orderId: details.id, type: 'delivered', description: note, actor,
          source: 'local_dashboard', receivedAt: now,
          metadata: { delivery_employee_id: courier?.id ?? null, duration_seconds: duration },
        }]);
        return {
          order_id: order.id, delivery_status: 'delivered',
          delivery_started_at: toIso(details.delivery_started_at), delivered_at: toIso(now),
          duration_seconds: duration, delivery_employee: person(courier), confirmed_by: person(actor),
        };
      },
    });

    // The local confirmation is already committed: a WordPress failure is reported, never hidden
    result.external_status_update = { attempted: false };
    if (process.env.ORDER_COMPLETE_ON_DELIVERY === 'true') {
      result.external_status_update = { attempted: true, success: true, status: 'completed' };
      try {
        await this.pushExternalStatus({ actor, id: order.id, status: 'completed', req });
      } catch (error) {
        logger.warn(`[Orders] Delivered order ${order.id} was not completed in WordPress: ${error.code}`);
        result.external_status_update = { attempted: true, success: false, error: error.code };
      }
    }
    return result;
  }

  static async addNote({ actor, id, note, idempotencyKey = null, req }) {
    if (!hasPermission(actor.role, Permissions.ORDER_NOTE)) {
      throw new ForbiddenError('You do not have permission to add notes');
    }
    const order = await OrdersService.loadScopedOrder({ actor, id });
    const saved = await withTransaction(async (conn) => {
      const details = await lockDetails(conn, order);
      if (idempotencyKey) {
        const [existing] = await utcQuery(
          `SELECT * FROM order_notes
           WHERE order_id = ? AND created_by_user_id = ? AND idempotency_key = ?`,
          [details.id, actor.id, idempotencyKey], conn);
        if (existing) return { id: existing.id, note: existing.note, at: existing.noted_at, repeated: true };
      }
      const now = new Date();
      const [inserted] = await conn.query(
        `INSERT INTO order_notes (order_id, note, created_by_user_id, idempotency_key, noted_at)
         VALUES (?, ?, ?, ?, ?)`,
        [details.id, note, actor.id, idempotencyKey, toSqlUtc(now)]);
      await appendEvents(conn, [{
        orderId: details.id, type: 'note_added', actor, source: 'local_dashboard', receivedAt: now,
        metadata: { note_id: inserted.insertId },
      }]);
      return { id: inserted.insertId, note, at: now };
    });
    if (!saved.repeated) {
      await logAudit({
        userId: actor.id, action: 'ORDER_NOTE_ADD', targetType: 'ORDER', targetId: String(order.id), req,
      });
    }
    return {
      note_id: saved.id, order_id: order.id, note: saved.note, visibility: 'internal',
      created_by: person(actor), created_at: toIso(saved.at),
    };
  }

  /** Changes the official WooCommerce status on behalf of an authorized user. */
  static async updateExternalStatus({ actor, id, status, reason = null, req }) {
    if (!hasPermission(actor.role, Permissions.ORDER_UPDATE_STATUS)) {
      throw new ForbiddenError('You do not have permission to change the order status');
    }
    await OrdersService.loadScopedOrder({ actor, id }); // 404 when out of scope
    return this.pushExternalStatus({ actor, id, status, reason, req });
  }

  /**
   * Sends a status to WordPress. The cached status changes only after WordPress confirms it.
   * An unclear outcome is stored as `uncertain` and settled by the next reconciliation.
   */
  static async pushExternalStatus({ actor, id, status, reason = null, req }) {
    const target = normalizeStatus(status);

    // Start from the live status. This also settles any earlier uncertain request for this order.
    const asOf = new Date();
    const live = await OrderSyncService.fetchFresh(id);
    if (!live) {
      throw new ExternalServiceError('The order could not be read from the external store', 'EXTERNAL_ORDER_NOT_FOUND');
    }
    await OrderSyncService.ingest([live], { asOf });
    const current = normalizeStatus(live.status);
    if (current === target) {
      OrderSyncService.invalidate();
      return { order_id: Number(id), status: current, previous_status: current, changed: false };
    }
    if (!getStatusTargets(current, live.allowed_transitions).includes(target)) {
      throw new ConflictError(`Changing the status from "${current}" to "${target}" is not allowed`, 'INVALID_STATUS_TRANSITION');
    }

    const requestId = uuidv4();
    const { detailsId, logId } = await withTransaction(async (conn) => {
      const details = await lockDetails(conn, { id });
      const active = await utcQuery(
        `SELECT id FROM order_sync_logs
         WHERE order_id = ? AND operation = 'status_update' AND status = 'pending' AND started_at > ?`,
        [details.id, toSqlUtc(Date.now() - PENDING_TIMEOUT_MS)], conn);
      if (active.length > 0) {
        throw new ConflictError('Another status change for this order is in progress', 'STATUS_UPDATE_IN_PROGRESS');
      }
      const [log] = await conn.query(
        `INSERT INTO order_sync_logs
           (order_id, direction, operation, status, request_id, requested_value, actor_user_id, started_at)
         VALUES (?, 'outbound', 'status_update', 'pending', ?, ?, ?, ?)`,
        [details.id, requestId, target, actor.id, toSqlUtc(new Date())]);
      return { detailsId: details.id, logId: log.insertId };
    });

    const settleLog = (logStatus, error = null) =>
      utcQuery(
        `UPDATE order_sync_logs SET status = ?, http_status = ?, error_code = ?, error_message = ? WHERE id = ?`,
        [logStatus, error?.httpStatus ?? null, error?.code ?? null, error?.message?.slice(0, 500) ?? null, logId]);

    let response = null;
    let sendError = null;
    try {
      response = await externalApi.updateOrderStatus(id, {
        status: target, expectedStatus: current, reason, requestId,
        actor: { id: actor.id, name: actor.name, role: actor.role.toLowerCase() },
      });
    } catch (error) {
      // 4xx and an explicit success:false mean "not applied". Timeouts, network errors, 5xx and
      // unreadable replies may hide a change that did happen.
      const rejected =
        error.statusCode === 404 ||
        error.statusCode === 409 ||
        error.code === 'EXTERNAL_REPORTED_FAILURE' ||
        (error.httpStatus >= 400 && error.httpStatus < 500);
      if (rejected) {
        await settleLog('failed', error);
        OrderSyncService.invalidate(); // the order may have changed in WordPress meanwhile
        throw error;
      }
      sendError = error;
    }

    // The dashboard route answers with the stored status. Otherwise read back what WordPress has.
    let stored = null;
    const verifiedAt = new Date();
    if (!response?.new_status) {
      try {
        stored = await OrderSyncService.fetchFresh(id);
      } catch (error) {
        logger.warn(`[Orders] Could not verify status of order ${id} (request ${requestId}): ${error.code}`);
      }
    }
    const reported = stored?.status || response?.new_status || response?.status;
    const confirmed = stored
      ? normalizeStatus(stored.status) === target
      : !sendError && (typeof reported !== 'string' || normalizeStatus(reported) === target);

    if (!confirmed) {
      await settleLog('uncertain', sendError);
      OrderSyncService.invalidate();
      logger.error(`[Orders] Status request ${requestId} for order ${id} is unconfirmed`);
      throw new ExternalServiceError(
        'WordPress did not confirm the status change. The order will be rechecked automatically; refresh before trying again.',
        'EXTERNAL_STATUS_UNCERTAIN');
    }

    await withTransaction(async (conn) => {
      const [details] = await utcQuery('SELECT * FROM order_details WHERE id = ? FOR UPDATE', [detailsId], conn);
      const externalEventId = response?.event_id ? String(response.event_id) : null;
      // The webhook or the feed may have arrived first and already recorded this change
      const [known] = externalEventId
        ? await utcQuery('SELECT id FROM order_events WHERE external_event_id = ?', [externalEventId], conn)
        : [];
      if (!known && details.external_status !== target) {
        await conn.query(
          'UPDATE order_details SET external_status = ?, external_status_as_of = ? WHERE id = ?',
          [target, toSqlUtc(verifiedAt), detailsId]);
        await appendEvents(conn, [{
          externalEventId,
          orderId: detailsId, type: 'status_changed', oldValue: current, newValue: target, description: reason,
          occurredAt: response?.changed_at ? new Date(response.changed_at) : verifiedAt,
          actor, source: 'local_dashboard', metadata: { request_id: requestId },
        }]);
      }
      await conn.query(`UPDATE order_sync_logs SET status = 'success' WHERE id = ?`, [logId]);
    });
    OrderSyncService.invalidate();

    await logAudit({
      userId: actor.id, action: 'ORDER_STATUS_UPDATE', targetType: 'ORDER', targetId: String(id),
      details: { from: current, to: target, reason, requestId }, req,
    });
    return { order_id: Number(id), status: target, previous_status: current, changed: true, request_id: requestId };
  }
}
