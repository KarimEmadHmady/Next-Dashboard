import { Roles } from '../config/roles.js';
import { Permissions, hasPermission } from '../config/permissions.js';
import {
  ActionStages,
  CLOSED_EXTERNAL_STATUSES,
  getStatusTargets,
} from '../config/orderWorkflow.js';
import { ConflictError, ForbiddenError } from '../utils/errors.util.js';

const ACTION_PERMISSIONS = {
  assign: Permissions.ORDER_ASSIGN,
  startPreparation: Permissions.ORDER_PREPARE,
  completePreparation: Permissions.ORDER_PREPARE,
  startDelivery: Permissions.ORDER_DELIVERY_HANDOFF,
  completeDelivery: Permissions.ORDER_DELIVERY_CONFIRM,
};

/**
 * Checks one local action against permission, ownership, stage and external status.
 * Branch/area scope is checked before this, when the order is loaded.
 * @param details order_details row
 * @throws ForbiddenError | ConflictError
 */
export const assertOrderAction = (action, { actor, details }) => {
  if (!hasPermission(actor.role, ACTION_PERMISSIONS[action])) {
    throw new ForbiddenError('You do not have permission to perform this action');
  }

  // STORE_USER only works on what was given to them personally
  if (actor.role === Roles.STORE_USER) {
    const owner =
      action === 'completeDelivery' ? details.delivery_employee_id : details.assigned_employee_id;
    if (owner !== actor.id) {
      throw new ForbiddenError('This order is not assigned to you');
    }
  }

  if (!ActionStages[action].includes(details.local_workflow_status)) {
    throw new ConflictError(
      `This action is not allowed while the order is "${details.local_workflow_status}"`,
      'INVALID_ORDER_STAGE'
    );
  }

  if (action !== 'completeDelivery' && CLOSED_EXTERNAL_STATUSES.includes(details.external_status)) {
    throw new ConflictError(`The order is ${details.external_status}`, 'ORDER_CLOSED');
  }

  // Employees belong to a store, so nobody is eligible for an order without a known branch
  if ((action === 'assign' || action === 'startDelivery') && !details.store_id) {
    throw new ConflictError(
      'WordPress has not set a known branch on this order, so no employee can be selected',
      'ORDER_UNMAPPED'
    );
  }
};

/** What the UI may offer to this user. The same checks run again on every mutation. */
export const getOrderCapabilities = ({ actor, details, allowedTransitions = null }) => {
  const actions = {};
  for (const action of Object.keys(ACTION_PERMISSIONS)) {
    try {
      assertOrderAction(action, { actor, details });
      actions[action] = true;
    } catch {
      actions[action] = false;
    }
  }
  return {
    ...actions,
    addNote: hasPermission(actor.role, Permissions.ORDER_NOTE),
    statusTransitions: hasPermission(actor.role, Permissions.ORDER_UPDATE_STATUS)
      ? getStatusTargets(details.external_status, allowedTransitions)
      : [],
  };
};
