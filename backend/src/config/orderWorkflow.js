/**
 * Local operational stages. Independent from the official WooCommerce status.
 */
export const Stages = Object.freeze({
  RECEIVED: 'received',
  ASSIGNED: 'assigned',
  PREPARING: 'preparing',
  PREPARED: 'prepared',
  OUT_FOR_DELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered',
});

/** Stages from which each local action may start. */
export const ActionStages = Object.freeze({
  assign: [Stages.RECEIVED, Stages.ASSIGNED, Stages.PREPARING, Stages.PREPARED],
  startPreparation: [Stages.RECEIVED, Stages.ASSIGNED],
  completePreparation: [Stages.PREPARING],
  startDelivery: [Stages.PREPARED],
  completeDelivery: [Stages.OUT_FOR_DELIVERY],
});

/** Work on these orders must stop. A delivery already on the road can still be confirmed. */
export const CLOSED_EXTERNAL_STATUSES = Object.freeze(['cancelled', 'refunded', 'failed']);

/** Status changes WordPress documents. Used when it did not send `allowed_transitions` for the order. */
const ExternalStatusTransitions = Object.freeze({
  pending: ['processing', 'on-hold', 'completed', 'cancelled', 'failed'],
  'on-hold': ['processing', 'completed', 'cancelled', 'failed'],
  processing: ['on-hold', 'completed', 'cancelled', 'refunded'],
  completed: ['refunded'],
  failed: ['pending', 'processing', 'on-hold', 'cancelled'],
});

/**
 * Official statuses the dashboard may request. `refunded` is left out: in WordPress it is final and
 * only records a refund, without returning the money.
 */
export const getStatusTargets = (current, allowedByWordPress = null) =>
  (allowedByWordPress || ExternalStatusTransitions[current] || []).filter((s) => s !== 'refunded');

export const EventTitles = Object.freeze({
  order_created: 'Order Created',
  order_received: 'Order Received',
  status_changed: 'Status Changed',
  branch_changed: 'Branch Changed',
  area_changed: 'Area Changed',
  payment_changed: 'Payment Changed',
  order_updated: 'Order Updated',
  assigned: 'Order Assigned',
  unassigned: 'Order Unassigned',
  preparation_started: 'Preparation Started',
  preparation_completed: 'Preparation Completed',
  delivery_started: 'Handed Over For Delivery',
  delivered: 'Order Delivered',
  note_added: 'Internal Note Added',
});
