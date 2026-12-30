// src/services/orderService.ts
import { apiClient } from '@/lib/api';
import {
  OrderAnalytics,
  OrderDetails,
  OrderFilters,
  OrderItem,
  OrderPerson,
  OrdersListResult,
  OrderStatusOption,
  OrderTimeline,
} from '@/types/order';

type OrderId = string | number;

const toQuery = (values: object) => {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params.append(key, String(value));
  });
  const text = params.toString();
  return text ? `?${text}` : '';
};

const post = async (path: string, body: object = {}, headers: Record<string, string> = {}) => {
  const res = await apiClient(path, { method: 'POST', body: JSON.stringify(body), headers });
  return res.data;
};

export const orderService = {
  /**
   * List orders with automatic backend role-scoping, search, and pagination
   */
  async listOrders(filters: OrderFilters = {}): Promise<OrdersListResult> {
    const res = await apiClient<OrderItem[]>(`/orders${toQuery(filters)}`, { method: 'GET' });

    return {
      data: res.data || [],
      meta: (res as any).meta || {
        page: filters.page || 1,
        limit: filters.limit || 20,
        total: (res.data || []).length,
        totalPages: 1,
      },
    };
  },

  /**
   * Get single order with local workflow, assignments, notes and allowed actions
   */
  async getOrderById(id: OrderId): Promise<OrderDetails> {
    const res = await apiClient<OrderDetails>(`/orders/${id}`, { method: 'GET' });
    return res.data;
  },

  /**
   * Get one page of the combined timeline (oldest first)
   */
  async getOrderTimeline(id: OrderId, cursor?: string | null): Promise<OrderTimeline> {
    const res = await apiClient<OrderTimeline>(`/orders/${id}/timeline${toQuery({ cursor })}`, { method: 'GET' });
    return res.data;
  },

  /**
   * Get order statuses registered in WooCommerce
   */
  async getOrderStatuses(): Promise<OrderStatusOption[]> {
    const res = await apiClient<OrderStatusOption[]>('/orders/statuses', { method: 'GET' });
    return res.data || [];
  },

  async getAnalytics(
    filters: Pick<OrderFilters, 'dateFrom' | 'dateTo' | 'storeId' | 'areaId'> = {}
  ): Promise<OrderAnalytics> {
    const res = await apiClient<OrderAnalytics>(`/orders/analytics${toQuery(filters)}`, { method: 'GET' });
    return res.data;
  },

  async getEligibleEmployees(id: OrderId): Promise<OrderPerson[]> {
    const res = await apiClient<OrderPerson[]>(`/orders/${id}/eligible-employees`, { method: 'GET' });
    return res.data || [];
  },

  assign: (id: OrderId, employeeId: string, note?: string) =>
    post(`/orders/${id}/assign`, { employee_id: employeeId, note }),

  startPreparation: (id: OrderId, note?: string) => post(`/orders/${id}/preparation/start`, { note }),

  completePreparation: (id: OrderId, note?: string) => post(`/orders/${id}/preparation/complete`, { note }),

  startDelivery: (id: OrderId, deliveryEmployeeId: string, note?: string) =>
    post(`/orders/${id}/delivery/start`, { delivery_employee_id: deliveryEmployeeId, note }),

  completeDelivery: (
    id: OrderId,
    note?: string
  ): Promise<{ external_status_update: { attempted: boolean; success?: boolean } }> =>
    post(`/orders/${id}/delivery/complete`, { delivery_status: 'delivered', note }),

  /** The key makes a retried submit of the same note safe */
  addNote: (id: OrderId, note: string, idempotencyKey: string) =>
    post(`/orders/${id}/notes`, { note, visibility: 'internal' }, { 'Idempotency-Key': idempotencyKey }),

  /** Changes the official WooCommerce status through our backend */
  async updateStatus(id: OrderId, status: string, reason?: string): Promise<{ status: string; changed: boolean }> {
    const res = await apiClient(`/orders/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, reason }) });
    return res.data;
  },
};
