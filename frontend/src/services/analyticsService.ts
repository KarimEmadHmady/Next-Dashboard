// src/services/analyticsService.ts
// Operation Manager only: the backend answers 403 to every other role.
import { apiClient } from '@/lib/api';
import {
  AnalyticsFilters, AnalyticsOrder, AnalyticsOrdersPage, BottlenecksReport, BranchesReport, EmployeesReport,
  LiveReport, OrdersQuery, Overview, Threshold, TrendsReport,
} from '@/types/analytics';

const toQuery = (values: object) => {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params.append(key, String(value));
  });
  return params.size ? `?${params}` : '';
};

const report = <T>(name: string) => async (filters: AnalyticsFilters = {}): Promise<T> =>
  (await apiClient<T>(`/analytics/${name}${toQuery(filters)}`, { method: 'GET' })).data;

export const analyticsService = {
  getOverview: report<Overview>('overview'),
  getBranches: report<BranchesReport>('branches'),
  getEmployees: report<EmployeesReport>('employees'),
  getBottlenecks: report<BottlenecksReport>('bottlenecks'),
  getTrends: report<TrendsReport>('trends'),
  getLive: report<LiveReport>('live'),

  async getOrders(query: OrdersQuery, page = 1): Promise<AnalyticsOrdersPage> {
    const res = await apiClient<AnalyticsOrder[]>(`/analytics/orders${toQuery({ ...query, page, limit: 20 })}`, { method: 'GET' });
    return { data: res.data, meta: (res as any).meta };
  },

  async updateThresholds(thresholds: Threshold[]): Promise<Threshold[]> {
    const body = thresholds.map(({ stage, warning_minutes, critical_minutes }) => ({ stage, warning_minutes, critical_minutes }));
    return (await apiClient<Threshold[]>('/analytics/thresholds', { method: 'PUT', body: JSON.stringify({ thresholds: body }) })).data;
  },
};
