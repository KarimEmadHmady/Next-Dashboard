/** Official WooCommerce status without the "wc-" prefix. Custom statuses are possible. */
export type OrderStatus = string;

/** Local operational stage. Independent from the WooCommerce status. */
export type OrderStage =
  | 'received'
  | 'assigned'
  | 'preparing'
  | 'prepared'
  | 'out_for_delivery'
  | 'delivered';

export interface OrderPerson {
  id: string;
  name: string;
}

export interface OrderCustomer {
  name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
}

export interface OrderLineItem {
  id: number | null;
  name: string;
  quantity: number;
  price: number;
  total: number;
  image: string | null;
  attributes: { label: string; value: string }[];
}

export interface OrderLocalDetails {
  stage: OrderStage;
  receivedAt: string;
  /** "backfill": the order already existed when local tracking started */
  discoverySource: string;
  assignedEmployee: OrderPerson | null;
  assignedAt: string | null;
  preparationEmployee: OrderPerson | null;
  preparationStartedAt: string | null;
  preparationCompletedAt: string | null;
  deliveryEmployee: OrderPerson | null;
  deliveryStartedBy: OrderPerson | null;
  deliveryStartedAt: string | null;
  deliveryConfirmedBy: OrderPerson | null;
  deliveredAt: string | null;
}

export interface OrderItem {
  id: string | number;
  orderNumber: string;
  status: OrderStatus;
  date: string | null;
  updatedAt: string | null;
  total: number;
  currency: string;
  subtotal: number | null;
  discount: number | null;
  loyaltyDiscount: number | null;
  tax: number | null;
  deliveryFee: number | null;
  paymentMethod: string | null;
  paymentStatus: string | null;
  /** null when WordPress did not say. A cash order counts as paid only once completed. */
  isPaid: boolean | null;
  paidAt: string | null;
  coupons: string[];
  reservationDate: string | null;
  reservationTime: string | null;
  shippingMethod: string | null;
  fulfillmentType: string | null;
  regionName: string | null;
  customerNote: string | null;
  shippingAddress: string | null;
  storeId: string | null;
  storeName: string | null;
  /** Branch name in WordPress, also when it is not one of our active stores */
  externalBranchName: string | null;
  externalBranchId: number | null;
  areaId: string | null;
  areaName: string | null;
  externalAreaId: number | null;
  customer: OrderCustomer | null;
  items: OrderLineItem[];
  itemsCount: number | null;
  itemsAvailable: boolean;
  local: OrderLocalDetails | null;
}

export interface OrderAssignment {
  id: number;
  employee: OrderPerson | null;
  assignedBy: OrderPerson | null;
  assignedAt: string;
  unassignedAt: string | null;
  note: string | null;
}

export interface OrderNote {
  id: number;
  note: string;
  visibility: 'internal';
  createdBy: OrderPerson | null;
  createdAt: string;
}

/** What the backend allows the current user to do with this order right now */
export interface OrderActions {
  assign: boolean;
  startPreparation: boolean;
  completePreparation: boolean;
  startDelivery: boolean;
  completeDelivery: boolean;
  addNote: boolean;
  statusTransitions: OrderStatus[];
}

export interface OrderDetails extends OrderItem {
  local: OrderLocalDetails;
  assignments: OrderAssignment[];
  notes: OrderNote[];
  actions: OrderActions;
}

export interface OrderTimelineEvent {
  event_id: string;
  external_event_id: string | null;
  event_type: string;
  title: string;
  description: string | null;
  old_value: string | null;
  new_value: string | null;
  actor: { id: string | null; name: string | null; role: string | null };
  source: string;
  occurred_at: string;
  received_at: string;
  metadata: Record<string, unknown>;
}

export interface OrderTimeline {
  order_id: number;
  timeline: OrderTimelineEvent[];
  pagination: { next_cursor: string | null; has_more: boolean };
}

export interface OrderStatusOption {
  slug: OrderStatus;
  name: string;
}

export interface OrderFilters {
  page?: number;
  limit?: number;
  status?: string;
  stage?: string;
  search?: string;
  storeId?: string;
  areaId?: string;
  dateFrom?: string;
  dateTo?: string;
  orderby?: 'date' | 'total' | 'id';
  order?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

export interface OrdersListResult {
  data: OrderItem[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    complete?: boolean;
    syncedAt?: string | null;
  };
}

export interface AverageMetric {
  average_seconds: number | null;
  sample_size: number;
}

export interface OrderCountRow {
  key: string | number;
  name?: string | null;
  orders: number;
  revenue: number;
}

export interface OrderAnalytics {
  coverage: {
    tracking_started_at: string | null;
    timezone: string;
    orders_complete: boolean;
    orders_synced_at: string | null;
  };
  orders: {
    total: number;
    revenue: number;
    currency: string | null;
    unmapped: number;
    cancellation_rate_percent: number | null;
    refund_rate_percent: number | null;
    by_status: OrderCountRow[];
    by_day: OrderCountRow[];
    by_month: OrderCountRow[];
    by_hour: OrderCountRow[];
    by_branch: OrderCountRow[];
    by_area: OrderCountRow[];
    by_type: OrderCountRow[];
  };
  operations: {
    metrics: Record<
      | 'creation_to_receipt'
      | 'waiting_for_assignment'
      | 'waiting_for_preparation'
      | 'preparation'
      | 'prepared_to_handoff'
      | 'delivery'
      | 'receipt_to_delivery',
      AverageMetric
    >;
    incomplete_workflows: number;
    by_employee: {
      id: string;
      name: string;
      orders_prepared: number;
      orders_delivered: number;
      preparation: AverageMetric;
      delivery: AverageMetric;
    }[];
  };
  status_durations: (AverageMetric & {
    status: string;
    active_intervals: number;
    active_average_seconds: number | null;
  })[];
}
