"use client"
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation"
import { BarChart3, Loader2 } from "lucide-react"
import { analyticsService } from "@/services/analyticsService"
import { orderService } from "@/services/orderService"
import { storeService } from "@/services/storeService"
import { AnalyticsFilters, EmployeeRow, OrdersQuery } from "@/types/analytics"
import { OrderStatusOption } from "@/types/order"
import { StoreItem } from "@/types/store"
import { useAppSelector } from "@/redux/hooks"
import { selectUserRole } from "@/redux/features/auth/authSelectors"
import { formatOrderDateTime, Locale } from "@/components/orders/orderPresentation"
import { AnalyticsContext, describeQuery, ReportState } from "@/components/analytics/shared"
import FiltersBar, { addDays } from "@/components/analytics/FiltersBar"
import { LiveSection, OverviewSection } from "@/components/analytics/OverviewSection"
import BranchesSection from "@/components/analytics/BranchesSection"
import EmployeesSection from "@/components/analytics/EmployeesSection"
import WaitingSection from "@/components/analytics/WaitingSection"
import TrendsSection from "@/components/analytics/TrendsSection"
import OrdersPanel from "@/components/analytics/OrdersPanel"
import LimitsDialog from "@/components/analytics/LimitsDialog"

/** New orders reach the backend within 15 seconds; the reports about a whole period change slower */
const LIVE_REFRESH_MS = 15000
const REPORT_REFRESH_MS = 60000
/** Days are counted in the branches' timezone, whatever the viewer's computer uses */
const BUSINESS_TIMEZONE = "Africa/Cairo"

/** Typing a date changes it several times; only the last one is worth loading */
const FILTER_PAUSE_MS = 400

const filterKeys = ["dateFrom", "dateTo", "storeId", "employeeId", "status", "type", "source"] as const

/** Loads one report, reloads it when the filters change, and refreshes it quietly while the tab is visible */
function useReport<T>(load: (filters: AnalyticsFilters) => Promise<T>, filters: AnalyticsFilters, refreshMs: number): ReportState<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const request = useRef(0)
  const isFirstLoad = useRef(true)

  const run = useCallback(async (silent: boolean) => {
    const id = ++request.current
    if (!silent) setState((s) => ({ ...s, loading: true }))
    try {
      const data = await load(filters)
      if (id === request.current) setState({ data, error: null, loading: false })
    } catch (e) {
      // A failed refresh keeps the last numbers of the same filters. New filters must not show old numbers.
      if (id === request.current) setState((s) => ({ data: silent ? s.data : null, error: (e as Error).message, loading: false }))
    }
  }, [load, filters])

  useEffect(() => {
    setState((s) => ({ ...s, loading: true }))
    const start = setTimeout(() => {
      isFirstLoad.current = false
      run(false)
    }, isFirstLoad.current ? 0 : FILTER_PAUSE_MS)
    const timer = setInterval(() => { if (!document.hidden) run(true) }, refreshMs)
    return () => {
      clearTimeout(start)
      clearInterval(timer)
      request.current++
    }
  }, [run, refreshMs])

  return { ...state, reload: () => run(false) }
}

function AnalyticsDashboard({ locale }: { locale: Locale }) {
  const isRTL = locale === "ar"
  const t = useCallback((ar: string, en: string) => (locale === "ar" ? ar : en), [locale])
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIMEZONE }).format(new Date())

  // Filters and the opened list live in the address: reload, Back and a copied link all work
  const filters = useMemo<AnalyticsFilters>(() => {
    const params = new URLSearchParams(search)
    const values = Object.fromEntries(filterKeys.map((k) => [k, params.get(k) || undefined]))
    if (!params.has("dateFrom") && !params.has("dateTo")) return { ...values, dateFrom: addDays(today, -29), dateTo: today }
    return values
  }, [search, today])
  const ordersParam = new URLSearchParams(search).get("orders")
  const ordersQuery = useMemo<OrdersQuery | null>(
    () => (ordersParam === null ? null : { ...filters, ...Object.fromEntries(new URLSearchParams(ordersParam)) }), [ordersParam, filters])

  const go = useCallback((change: (params: URLSearchParams) => void, mode: "push" | "replace") => {
    const params = new URLSearchParams(search)
    change(params)
    router[mode](`${pathname}?${params}`, { scroll: false })
  }, [router, pathname, search])

  const changeFilters = (changes: AnalyticsFilters) => go((params) => {
    // An empty date is kept in the address: "all time" is a choice, no date at all means the last 30 days
    const next = { dateFrom: filters.dateFrom || "", dateTo: filters.dateTo || "", ...changes }
    Object.entries(next).forEach(([k, v]) => (v || k.startsWith("date") ? params.set(k, v || "") : params.delete(k)))
  }, "replace")
  const openOrders = useCallback((query: OrdersQuery) => go((params) => {
    const values = Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])
    params.set("orders", new URLSearchParams(values).toString())
  }, "push"), [go])

  const live = useReport(analyticsService.getLive, filters, LIVE_REFRESH_MS)
  const overview = useReport(analyticsService.getOverview, filters, REPORT_REFRESH_MS)
  const branches = useReport(analyticsService.getBranches, filters, REPORT_REFRESH_MS)
  const employees = useReport(analyticsService.getEmployees, filters, REPORT_REFRESH_MS)
  const waiting = useReport(analyticsService.getBottlenecks, filters, REPORT_REFRESH_MS)
  const trends = useReport(analyticsService.getTrends, filters, REPORT_REFRESH_MS)

  const [stores, setStores] = useState<StoreItem[]>([])
  const [allEmployees, setAllEmployees] = useState<EmployeeRow[]>([])
  const [statuses, setStatuses] = useState<OrderStatusOption[]>([])
  const [editLimits, setEditLimits] = useState(false)
  useEffect(() => {
    // Choices for the filters. If one fails, that filter only offers "all"; the reports still work.
    storeService.listStores({ isActive: true }).then(setStores).catch(() => {})
    orderService.getOrderStatuses().then(setStatuses).catch(() => {})
    analyticsService.getEmployees().then((r) => setAllEmployees([...r.employees].sort((a, b) => a.name.localeCompare(b.name)))).catch(() => {})
  }, [])

  const names = {
    stores: new Map(stores.map((s) => [s.id, s.name])),
    employees: new Map(allEmployees.map((e) => [e.id, e.name])),
  }
  const thresholds = waiting.data?.thresholds
  const context = useMemo(() => ({ locale, t, filters, thresholds: thresholds || [], openOrders }), [locale, t, filters, thresholds, openOrders])
  const coverage = overview.data?.coverage
  const sections = [
    ["live", t("الآن", "Right now")], ["overview", t("الأداء العام", "Overall")], ["branches", t("الفروع", "Branches")],
    ["employees", t("الموظفون", "Employees")], ["waiting", t("الانتظار", "Waiting")], ["trends", t("الاتجاهات", "Trends")],
  ]

  return (
    <AnalyticsContext.Provider value={context}>
      <div dir={isRTL ? "rtl" : "ltr"} className="min-h-screen p-4 sm:p-6 md:p-8" style={{ backgroundImage: "url('/background.jpg')", backgroundRepeat: "repeat" }}>
        <div className="max-w-[1200px] mx-auto">
          <h1 className="flex items-center gap-3 text-gray-900 font-extrabold text-2xl sm:text-3xl mb-6">
            <BarChart3 className="w-8 h-8 text-indigo-600" />
            {t("تحليلات الطلبات", "Order Analytics")}
          </h1>
          <FiltersBar today={today} stores={stores} employees={allEmployees} statuses={statuses} onChange={changeFilters}
            onReset={() => router.replace(pathname, { scroll: false })} />
          <nav aria-label={t("أقسام الصفحة", "Page sections")} className="sticky top-0 z-20 -mx-1 mb-6 py-2 px-1 flex gap-2 overflow-x-auto">
            {sections.map(([id, label]) => (
              <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }) }}
                className="px-4 py-2 rounded-full bg-white shadow text-sm font-semibold text-gray-700 hover:text-gray-900 whitespace-nowrap">{label}</a>
            ))}
          </nav>
          {coverage && coverage.historical_orders > 0 && (
            <div className="mb-6 p-4 rounded-2xl bg-blue-50 border border-blue-200 text-sm text-blue-900">
              {t(
                `${coverage.historical_orders} من ${coverage.historical_orders + coverage.tracked_orders} طلب في هذا الاختيار سابقة لبدء التتبع (${formatOrderDateTime(coverage.tracking_started_at).date}). تدخل في الأعداد والقيم، لكن أوقات استلامها وتعيينها السابقة غير معروفة، فلا تدخل في متوسطاتها.`,
                `${coverage.historical_orders} of ${coverage.historical_orders + coverage.tracked_orders} orders in this selection are from before tracking started (${formatOrderDateTime(coverage.tracking_started_at).date}). They count in totals and values, but their earlier receipt and assignment times are unknown and are not part of those averages.`)}
            </div>
          )}
          <LiveSection report={live} />
          <OverviewSection report={overview} />
          <BranchesSection report={branches} />
          <EmployeesSection report={employees} />
          <WaitingSection report={waiting} onEditLimits={() => setEditLimits(true)} />
          <TrendsSection report={trends} />
        </div>
        {ordersQuery && (
          <OrdersPanel key={ordersParam} title={describeQuery(ordersQuery, locale, names)} query={ordersQuery} onClose={() => go((params) => params.delete("orders"), "replace")} />
        )}
        {editLimits && thresholds && (
          <LimitsDialog onClose={() => setEditLimits(false)} onSaved={() => {
            setEditLimits(false)
            for (const report of [live, overview, branches, employees, waiting]) report.reload()
          }} />
        )}
      </div>
    </AnalyticsContext.Provider>
  )
}

export default function AnalyticsPage() {
  const params = useParams()
  const locale: Locale = params?.locale === "ar" ? "ar" : "en"
  // AuthGuard redirects other roles. Until it does, nothing here is rendered or requested for them.
  if (useAppSelector(selectUserRole) !== "OPERATION_MANAGER") return null
  return (
    <Suspense fallback={<div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div>}>
      <AnalyticsDashboard locale={locale} />
    </Suspense>
  )
}
