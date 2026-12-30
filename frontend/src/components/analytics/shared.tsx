"use client"
import { createContext, ReactNode, useContext, useState } from "react"
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Loader2, Table2, BarChart3 } from "lucide-react"
import { AnalyticsFilters, Level, OrdersQuery, Threshold, WaitStage } from "@/types/analytics"
import { formatDuration, getFulfillmentLabel, getStatusMeta, Locale } from "@/components/orders/orderPresentation"

type Text = { ar: string; en: string }

/** Chart colours, checked for colour-blind separation in this order. Each stage always keeps its colour. */
export const colors = { blue: "#257de0", orange: "#f47230", aqua: "#00b894" }
export const stageColors: Record<WaitStage, string> = {
  assignment: "#257de0", start: "#f47230", preparation: "#00b894", handoff: "#f2a600", delivery: "#ee7fac",
}

export const waitStages: WaitStage[] = ["assignment", "start", "preparation", "handoff", "delivery"]
export const stageText: Record<WaitStage, Text> = {
  assignment: { en: "Waiting for assignment", ar: "انتظار التعيين" },
  start: { en: "Waiting to start preparation", ar: "انتظار بدء التحضير" },
  preparation: { en: "In preparation", ar: "قيد التحضير" },
  handoff: { en: "Waiting for delivery", ar: "انتظار التوصيل" },
  delivery: { en: "Out for delivery", ar: "خرج للتوصيل" },
}

const levels: Record<Level, Text & { icon: ReactNode; className: string }> = {
  normal: { en: "Normal", ar: "طبيعي", icon: <CheckCircle2 className="w-3.5 h-3.5" />, className: "bg-green-50 text-green-800 border-green-200" },
  warning: { en: "Delayed", ar: "متأخر", icon: <AlertTriangle className="w-3.5 h-3.5" />, className: "bg-amber-50 text-amber-800 border-amber-300" },
  critical: { en: "Critical", ar: "حرج", icon: <AlertCircle className="w-3.5 h-3.5" />, className: "bg-red-50 text-red-800 border-red-300" },
}

interface AnalyticsContextValue {
  locale: Locale
  t: (ar: string, en: string) => string
  filters: AnalyticsFilters
  thresholds: Threshold[]
  /** Opens the orders behind a number */
  openOrders: (query: OrdersQuery) => void
}
export const AnalyticsContext = createContext<AnalyticsContextValue | null>(null)
export const useAnalytics = () => {
  const value = useContext(AnalyticsContext)
  if (!value) throw new Error("useAnalytics must be used inside AnalyticsContext")
  return value
}

export const levelOf = (seconds: number | null, stage: WaitStage, thresholds: Threshold[]): Level | null => {
  const limit = thresholds.find((l) => l.stage === stage)
  if (seconds === null || !limit) return null
  if (seconds >= limit.critical_minutes * 60) return "critical"
  return seconds >= limit.warning_minutes * 60 ? "warning" : "normal"
}

export const formatNumber = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 })

export const typeLabel = (type: string, locale: Locale) =>
  type === "unknown" ? (locale === "ar" ? "غير محدد" : "Not specified") : getFulfillmentLabel(type, locale)

/** 0 = Sunday */
export const weekdayName = (day: number, locale: Locale, format: "long" | "short" = "long") =>
  new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(locale === "ar" ? "ar-EG" : "en-GB", { weekday: format, timeZone: "UTC" })

export const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`

const roleText: Record<string, Text> = {
  assigned: { en: "Assigned to", ar: "معيّنة إلى" },
  prepared: { en: "Prepared by", ar: "حضّرها" },
  delivered: { en: "Delivered by", ar: "وصّلها" },
  completed: { en: "Prepared or delivered by", ar: "حضّرها أو وصّلها" },
  cancelled: { en: "Cancelled orders of", ar: "الملغاة لدى" },
  delayed: { en: "Delayed with", ar: "تأخرت لدى" },
  active: { en: "Now with", ar: "حالياً لدى" },
}

/** The heading of an order list, built from its query, so a shared or reloaded link reads the same */
export function describeQuery(q: OrdersQuery, locale: Locale, names: { stores: Map<string, string>; employees: Map<string, string> }) {
  const t = (ar: string, en: string) => (locale === "ar" ? ar : en)
  const parts: string[] = []
  const employee = q.employeeId && (names.employees.get(q.employeeId) || t("موظف", "Employee"))
  if (q.role && roleText[q.role]) parts.push(`${roleText[q.role][locale]} ${employee}`)
  else if (employee) parts.push(employee)
  if (q.segment === "today") parts.push(t("طلبات اليوم", "Received today"))
  if (q.segment === "queue" && q.queue) {
    const other: Record<string, Text> = {
      active: { en: "Active now", ar: "نشطة الآن" }, ready: { en: "Ready for the customer", ar: "جاهزة للعميل" },
      blocked: { en: "Unpaid or on hold", ar: "غير مدفوعة أو معلقة" }, historical: { en: "Open from before tracking", ar: "مفتوحة من قبل التتبع" },
    }
    parts.push((stageText[q.queue as WaitStage] || other[q.queue])?.[locale] ?? q.queue)
  }
  if (q.segment === "delayed") parts.push(t("طلبات تأخرت", "Delayed orders"))
  if (q.segment === "delayed_now") parts.push(t("متأخرة الآن", "Late right now"))
  if (q.segment === "critical_now") parts.push(t("حرجة الآن", "Critical right now"))
  if (q.stage && stageText[q.stage]) parts.push(stageText[q.stage][locale])
  if (q.status) parts.push(getStatusMeta(q.status)[locale])
  if (q.type) parts.push(typeLabel(q.type, locale))
  if (q.storeId) parts.push(q.storeId === "none" ? t("بدون فرع", "No branch") : names.stores.get(q.storeId) || t("فرع", "Branch"))
  if (q.paymentMethod) parts.push(q.paymentMethod === "unknown" ? t("دفع غير محدد", "Payment not specified") : q.paymentMethod)
  if (q.day) parts.push(q.day)
  if (q.week) parts.push(`${t("أسبوع", "Week of")} ${q.week}`)
  if (q.month) parts.push(q.month)
  if (q.hour !== undefined) parts.push(hourLabel(Number(q.hour)))
  if (q.weekday !== undefined) parts.push(weekdayName(Number(q.weekday), locale))
  return parts.join(" · ") || t("كل الطلبات", "All orders")
}

export function LevelBadge({ level }: { level: Level }) {
  const { locale } = useAnalytics()
  const meta = levels[level]
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-semibold whitespace-nowrap ${meta.className}`}>
      {meta.icon}
      {meta[locale]}
    </span>
  )
}

/** A number that opens its orders. Zero has nothing to open. */
export function CountLink({ value, query, label }: { value: number; query: OrdersQuery; label?: string }) {
  const { openOrders, t } = useAnalytics()
  if (!value) return <span className="tabular-nums text-gray-500">0</span>
  return (
    <button
      onClick={() => openOrders(query)}
      aria-label={`${label ? `${label}: ` : ""}${value}. ${t("عرض الطلبات", "Show orders")}`}
      className="tabular-nums font-semibold text-gray-900 underline decoration-gray-300 underline-offset-4 hover:decoration-gray-900 cursor-pointer"
    >
      {formatNumber(value)}
    </button>
  )
}

export function Card({ title, note, action, children, className = "" }: {
  title: string; note?: ReactNode; action?: ReactNode; children: ReactNode; className?: string
}) {
  return (
    <div className={`bg-white rounded-2xl shadow-lg p-5 sm:p-6 min-w-0 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-gray-900">{title}</h3>
          {note && <p className="text-xs text-gray-500 mt-1">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </div>
  )
}

export function Empty({ children }: { children?: ReactNode }) {
  const { t } = useAnalytics()
  return (
    <div className="p-6 text-center text-sm text-gray-500 bg-gray-50 rounded-xl">
      {children || t("لا توجد بيانات لهذا الاختيار", "No data for this selection")}
    </div>
  )
}

export interface ReportState<T> {
  data: T | null
  error: string | null
  loading: boolean
  reload: () => void
}

/** One section of the page, with the loading and error states every section needs */
export function Section<T>({ id, title, subtitle, action, report, children }: {
  id: string; title: string; subtitle?: string; action?: ReactNode; report: ReportState<T>; children: (data: T) => ReactNode
}) {
  const { t } = useAnalytics()
  return (
    <section id={id} aria-label={title} className="scroll-mt-20 mb-10">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl font-extrabold text-gray-900">{title}</h2>
          {subtitle && <p className="text-sm text-gray-600 mt-1">{subtitle}</p>}
        </div>
        {action}
      </div>
      {report.error && (
        <div role="alert" className="mb-4 p-4 rounded-2xl bg-red-50 border border-red-200 text-sm text-red-700 flex flex-wrap items-center justify-between gap-3">
          <span>
            {report.data ? t("تعذر التحديث، تُعرض آخر الأرقام:", "Could not refresh, showing the last numbers:") : t("تعذر تحميل هذا القسم:", "Could not load this section:")} {report.error}
          </span>
          <button onClick={report.reload} className="font-bold underline cursor-pointer">{t("إعادة المحاولة", "Try again")}</button>
        </div>
      )}
      {report.data ? (
        <div aria-busy={report.loading} className={`transition-opacity ${report.loading ? "opacity-50" : ""}`}>{children(report.data)}</div>
      ) : !report.error && (
        <div role="status" className="bg-white rounded-2xl shadow-lg p-10 flex items-center justify-center gap-3 text-sm text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin" />
          {t("جارٍ التحميل...", "Loading...")}
        </div>
      )}
    </section>
  )
}

export function Segmented<V extends string>({ value, onChange, options, label }: {
  value: V; onChange: (value: V) => void; options: { value: V; label: string }[]; label: string
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap rounded-xl bg-gray-100 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${value === o.value ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 hover:text-gray-900"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export interface Column<R> {
  key: string
  label: string
  /** Used for sorting. Null (not measured) always goes last. */
  value: (row: R) => number | string | null
  render?: (row: R) => ReactNode
}

export function DataTable<R extends { id: string }>({ rows, columns, initialSort, limit = 10, footer }: {
  rows: R[]; columns: Column<R>[]; initialSort: { key: string; desc: boolean }; limit?: number; footer?: ReactNode
}) {
  const { t } = useAnalytics()
  const [sort, setSort] = useState(initialSort)
  const [showAll, setShowAll] = useState(false)
  if (!rows.length) return <Empty />

  const column = columns.find((c) => c.key === sort.key) || columns[0]
  const sorted = [...rows].sort((a, b) => {
    const [x, y] = [column.value(a), column.value(b)]
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    const order = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y)
    return sort.desc ? -order : order
  })
  return (
    <>
      <div className="overflow-x-auto -mx-5 sm:-mx-6 px-5 sm:px-6">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200">
              {columns.map((c) => (
                <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"} className="py-2 pe-4 text-start align-bottom">
                  <button
                    onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : typeof c.value(sorted[0]) !== "string" && c.key !== "rank" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-gray-900 text-start cursor-pointer"
                  >
                    {c.label}
                    {sort.key === c.key && (sort.desc ? <ArrowDown className="w-3 h-3 shrink-0" /> : <ArrowUp className="w-3 h-3 shrink-0" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(showAll ? sorted : sorted.slice(0, limit)).map((row) => (
              <tr key={row.id} className="border-b border-gray-100 hover:bg-gray-50">
                {columns.map((c) => (
                  <td key={c.key} className="py-2.5 pe-4 whitespace-nowrap text-gray-700 tabular-nums">{c.render ? c.render(row) : c.value(row) ?? "-"}</td>
                ))}
              </tr>
            ))}
          </tbody>
          {footer}
        </table>
      </div>
      {rows.length > limit && (
        <button onClick={() => setShowAll(!showAll)} className="mt-3 text-sm font-semibold text-gray-700 underline underline-offset-4 cursor-pointer">
          {showAll ? t("عرض أقل", "Show fewer") : `${t("عرض الكل", "Show all")} (${rows.length})`}
        </button>
      )}
    </>
  )
}

/** Average with its number of orders, or "not measured" */
export function AverageCell({ value }: { value: { average_seconds: number | null; sample_size: number } }) {
  const { locale, t } = useAnalytics()
  if (!value.sample_size) return <span className="text-gray-400" title={t("لا توجد أوقات مسجلة", "No recorded times")}>-</span>
  return (
    <span title={`${value.sample_size} ${t("قياس", "measured")}`}>
      {formatDuration(value.average_seconds, locale)} <span className="text-xs text-gray-400">({value.sample_size})</span>
    </span>
  )
}

export function OnTimeCell({ percent, steps }: { percent: number | null; steps: number }) {
  if (percent === null) return <span className="text-gray-400">-</span>
  return <span>{percent}% <span className="text-xs text-gray-400">({steps})</span></span>
}

/** Horizontal bars in plain HTML: names stay readable and Arabic runs right to left */
export function BarList({ rows, color = colors.blue, format = formatNumber, compact = false }: {
  rows: { key: string; label: string; value: number; note?: string; onClick?: () => void }[]
  color?: string
  format?: (value: number) => string
  /** For narrow cards: leaves more room for the value */
  compact?: boolean
}) {
  const max = Math.max(...rows.map((r) => r.value), 0)
  if (!max) return <Empty />
  return (
    <ul className="space-y-1">
      {rows.map((r) => {
        const content = (
          <>
            <span className={`w-28 ${compact ? "" : "sm:w-40"} shrink-0 truncate text-sm text-gray-700 text-start`} title={r.label}>{r.label}</span>
            <span className="flex-1 flex items-center gap-2 min-w-0">
              <span className="h-4 rounded-e shrink-0" style={{ width: `${(r.value / max) * (compact ? 45 : 72)}%`, minWidth: r.value ? 2 : 0, background: color }} />
              <span className="text-sm font-semibold text-gray-900 tabular-nums whitespace-nowrap">{format(r.value)}</span>
            </span>
          </>
        )
        const className = "w-full flex items-center gap-3 py-1 px-2 -mx-2 rounded-lg"
        return (
          <li key={r.key} title={r.note && `${r.label}: ${r.note}`}>
            {r.onClick && r.value
              ? <button onClick={r.onClick} className={`${className} hover:bg-gray-50 cursor-pointer`}>{content}</button>
              : <div className={className}>{content}</div>}
          </li>
        )
      })}
    </ul>
  )
}

/** A chart that can be read as a table too */
export function ChartCard({ title, note, action, table, children, className }: {
  title: string; note?: ReactNode; action?: ReactNode; children: ReactNode; className?: string
  table: { head: string[]; rows: (string | number)[][] }
}) {
  const { t } = useAnalytics()
  const [asTable, setAsTable] = useState(false)
  return (
    <Card title={title} note={note} className={className} action={
      <div className="flex flex-wrap items-center gap-2">
        {action}
        <button
          onClick={() => setAsTable(!asTable)}
          title={asTable ? t("عرض كرسم", "Show as chart") : t("عرض كجدول", "Show as table")}
          aria-label={asTable ? t("عرض كرسم", "Show as chart") : t("عرض كجدول", "Show as table")}
          className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 cursor-pointer"
        >
          {asTable ? <BarChart3 className="w-4 h-4" /> : <Table2 className="w-4 h-4" />}
        </button>
      </div>
    }>
      {asTable ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200">{table.head.map((h) => <th key={h} className="py-2 pe-3 text-start text-xs font-semibold text-gray-500">{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => <tr key={i} className="border-b border-gray-100">{r.map((c, j) => <td key={j} className="py-1.5 pe-3 tabular-nums text-gray-700">{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : children}
    </Card>
  )
}
