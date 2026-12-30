export type WaitStage = 'assignment' | 'start' | 'preparation' | 'handoff' | 'delivery';
export type DurationName = 'receipt' | WaitStage | 'total';
export type Level = 'normal' | 'warning' | 'critical';
export type Queue = WaitStage | 'ready' | 'blocked' | 'historical' | 'active';

/** Nulls mean "never measured", which is different from zero */
export interface Average {
  average_seconds: number | null;
  max_seconds: number | null;
  sample_size: number;
}

export interface Measure extends Average {
  median_seconds: number | null;
  excluded: { historical: number; incomplete: number; not_applicable: number };
}

export interface AnalyticsFilters {
  dateFrom?: string;
  dateTo?: string;
  storeId?: string;
  employeeId?: string;
  status?: string;
  type?: string;
  source?: string;
}

export type EmployeeRole = 'assigned' | 'prepared' | 'delivered' | 'completed' | 'cancelled' | 'delayed' | 'active';

/** Which orders to open. Added to the filters of the page. */
export interface OrdersQuery extends AnalyticsFilters {
  segment?: 'today' | 'queue' | 'delayed' | 'delayed_now' | 'critical_now' | 'measured';
  queue?: Queue;
  stage?: WaitStage;
  bucket?: number;
  role?: EmployeeRole;
  day?: string;
  week?: string;
  month?: string;
  hour?: number;
  weekday?: number;
  paymentMethod?: string;
}

export interface Coverage {
  tracking_started_at: string | null;
  timezone: string;
  tracked_orders: number;
  historical_orders: number;
  unmapped_orders: number;
  /** Recorded in this system, but no longer sent by WordPress. Counted over all orders, not the selection. */
  missing_orders: number;
  orders_complete: boolean;
  orders_synced_at: string | null;
  generated_at: string;
  minimum_sample: number;
}

export interface Kpis {
  total: number;
  completed: number;
  cancelled: number;
  processing: number;
  pending: number;
  delayed: number;
  measured: number;
  revenue: number;
  average_order_value: number | null;
}

export type Durations = Record<DurationName, Measure>;

export interface Overview {
  coverage: Coverage;
  kpis: Kpis & { new_today: number };
  currency: string | null;
  durations: Durations;
  previous: { date_from: string; date_to: string; kpis: Kpis; durations: Durations } | null;
}

interface OnTime {
  on_time_percent: number | null;
  measured_steps: number;
}

export interface BranchNumbers extends OnTime {
  orders: number;
  completed: number;
  cancelled: number;
  processing: number;
  pending: number;
  delayed: number;
  measured: number;
  cancellation_rate_percent: number | null;
  share_percent: number | null;
  durations: Record<WaitStage | 'total', Average>;
  waiting: Average;
  active_now: number;
  delayed_now: number;
}

export interface BranchRow extends BranchNumbers {
  id: string;
  name: string;
  area_name: string | null;
  staff: number;
  high_workload: boolean;
  rank: number | null;
}

export type BranchHighlight = 'most_orders' | 'longest_waiting' | 'most_delayed' | 'highest_cancellation';

export interface BranchesReport {
  branches: BranchRow[];
  unmapped: BranchNumbers | null;
  highlights: Record<BranchHighlight, string | null>;
}

export type EmployeeStage = 'start' | 'preparation' | 'delivery';

export interface EmployeeRow extends OnTime, Record<EmployeeRole, number> {
  id: string;
  name: string;
  role: string;
  is_active: boolean;
  store_id: string | null;
  store_name: string | null;
  durations: Record<EmployeeStage | 'task', Average>;
  slow_stages: EmployeeStage[];
  rank: number | null;
}

export interface EmployeesReport {
  coverage: Coverage;
  employees: EmployeeRow[];
  fastest: Record<EmployeeStage, (Average & { id: string; name: string; store_name: string | null })[]>;
}

export interface Threshold {
  stage: WaitStage;
  warning_minutes: number;
  critical_minutes: number;
  is_default?: boolean;
}

export interface AnalyticsOrder {
  id: string;
  order_number: string;
  status: string;
  stage: string;
  store_id: string | null;
  branch_name: string | null;
  type: string | null;
  total: number;
  currency: string | null;
  created_at: string | null;
  is_tracked: boolean;
  step: { stage: WaitStage; seconds: number; level: Level; open: boolean } | null;
}

export interface StageReport {
  stage: WaitStage;
  completed: Average & { median_seconds: number | null; delayed: number };
  excluded: Measure['excluded'];
  distribution: { from_minutes: number; to_minutes: number | null; orders: number }[];
  open: { orders: number; average_seconds: number | null; max_seconds: number | null; delayed: number; critical: number };
}

export interface BottlenecksReport {
  stages: StageReport[];
  main_bottleneck: WaitStage | null;
  branch_queues: (Record<WaitStage, number> & {
    store_id: string | null;
    name: string | null;
    orders: number;
    delayed: number;
    longest_seconds: number;
  })[];
  employee_delays: { id: string; name: string | null; delayed: number; longest_seconds: number }[];
  thresholds: Threshold[];
}

export interface TrendPoint {
  key: string | number;
  total: number;
  completed: number;
  cancelled: number;
  revenue: number;
}

export interface TrendsReport {
  currency: string | null;
  by_day: TrendPoint[];
  by_week: TrendPoint[];
  by_month: TrendPoint[];
  by_hour: TrendPoint[];
  by_weekday: TrendPoint[];
  by_type: TrendPoint[];
  by_payment: TrendPoint[];
  by_status: TrendPoint[];
  peak_hour: number | null;
  busiest_weekday: number | null;
}

export interface LiveReport {
  generated_at: string;
  orders_synced_at: string | null;
  queues: Record<Queue, number>;
  delayed: number;
  critical: number;
  late_now: AnalyticsOrder[];
  busy_branches: { id: string; name: string; orders: number }[];
  employees: { id: string; name: string | null; orders: number; delayed: number }[];
}

export interface AnalyticsOrdersPage {
  data: AnalyticsOrder[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}
