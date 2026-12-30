"use client"
import { ReactNode } from "react"
import { DurationName, Kpis, LiveReport, OrdersQuery, Overview, WaitStage } from "@/types/analytics"
import { formatDuration, formatOrderDateTime } from "@/components/orders/orderPresentation"
import { Card, Empty, formatNumber, LevelBadge, levelOf, ReportState, Section, stageText, useAnalytics, waitStages } from "./shared"
import { OrderLines } from "./OrderLines"

function Tile({ label, value, note, query, badge }: {
  label: string; value: ReactNode; note?: ReactNode; query?: OrdersQuery; badge?: ReactNode
}) {
  const { openOrders } = useAnalytics()
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm text-gray-600">{label}</span>
        {badge}
      </div>
      <div className="text-2xl font-extrabold text-gray-900 mt-1">{value}</div>
      {note && <div className="text-xs text-gray-500 mt-1">{note}</div>}
    </>
  )
  const className = "bg-white rounded-2xl shadow-lg p-5 text-start w-full h-full min-w-0"
  return query
    ? <button onClick={() => openOrders(query)} className={`${className} hover:shadow-xl transition-shadow cursor-pointer`}>{content}</button>
    : <div className={className}>{content}</div>
}

export function LiveSection({ report }: { report: ReportState<LiveReport> }) {
  const { t, locale, openOrders } = useAnalytics()
  return (
    <Section
      id="live"
      title={t("الآن", "Right now")}
      subtitle={t("يتحدث كل 15 ثانية. لا يتأثر بفلاتر التاريخ والحالة والفترة.", "Updates every 15 seconds. Date, status and period filters do not apply here.")}
      report={report}
      action={report.data && (
        <span className="text-xs text-gray-500">{t("آخر تحديث", "Updated")} {formatOrderDateTime(report.data.generated_at).time}</span>
      )}
    >
      {(live) => (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
            <Tile label={t("طلبات نشطة", "Active orders")} value={formatNumber(live.queues.active)}
              query={live.queues.active ? { segment: "queue", queue: "active" } : undefined} />
            <Tile label={t("متأخرة الآن", "Late right now")} value={formatNumber(live.delayed)}
              note={live.critical ? `${t("منها حرجة", "Critical")}: ${live.critical}` : undefined}
              badge={live.critical ? <LevelBadge level="critical" /> : live.delayed ? <LevelBadge level="warning" /> : undefined}
              query={live.delayed ? { segment: "delayed_now" } : undefined} />
            {waitStages.map((stage) => (
              <Tile key={stage} label={stageText[stage][locale]} value={formatNumber(live.queues[stage])}
                query={live.queues[stage] ? { segment: "queue", queue: stage } : undefined} />
            ))}
            <Tile label={t("جاهزة للعميل", "Ready for the customer")} value={formatNumber(live.queues.ready)} note={t("استلام أو داخل الفرع", "Pickup or dine-in")}
              query={live.queues.ready ? { segment: "queue", queue: "ready" } : undefined} />
          </div>
          {(live.queues.historical > 0 || live.queues.blocked > 0) && (
            <p className="text-sm text-gray-600 mb-4">
              {t("غير محسوبة كانتظار:", "Not counted as waiting:")}{" "}
              {live.queues.historical > 0 && (
                <button className="underline underline-offset-4 cursor-pointer" onClick={() => openOrders({ segment: "queue", queue: "historical" })}>
                  {live.queues.historical} {t("طلب مفتوح من قبل بدء التتبع", "open orders from before tracking started")}
                </button>
              )}
              {live.queues.historical > 0 && live.queues.blocked > 0 && t("، ", ", ")}
              {live.queues.blocked > 0 && (
                <button className="underline underline-offset-4 cursor-pointer" onClick={() => openOrders({ segment: "queue", queue: "blocked" })}>
                  {live.queues.blocked} {t("غير مدفوع أو معلق", "unpaid or on hold")}
                </button>
              )}
            </p>
          )}
          <div className="grid lg:grid-cols-3 gap-4">
            <Card title={t("أطول التأخيرات الآن", "Longest delays right now")} className="lg:col-span-2">
              {live.late_now.length ? <OrderLines orders={live.late_now} /> : <Empty>{t("لا توجد طلبات متأخرة", "No late orders")}</Empty>}
            </Card>
            <div className="space-y-4 min-w-0">
              <Card title={t("موظفون يعملون على طلبات", "Employees handling orders")}>
                {live.employees.length ? (
                  <ul className="space-y-2 max-h-56 overflow-y-auto">
                    {live.employees.map((e) => (
                      <li key={e.id}>
                        <button onClick={() => openOrders({ employeeId: e.id, role: "active" })} className="w-full flex items-center justify-between gap-3 text-sm cursor-pointer hover:underline underline-offset-4">
                          <span className="truncate text-gray-700">{e.name || t("موظف محذوف", "Deleted employee")}</span>
                          <span className="font-semibold text-gray-900 tabular-nums whitespace-nowrap">
                            {e.orders}{e.delayed > 0 && ` · ${e.delayed} ${t("متأخر", "late")}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <Empty>{t("لا يوجد طلب لدى أي موظف", "No employee has an order")}</Empty>}
              </Card>
              <Card title={t("فروع بضغط مرتفع", "Branches with high workload")} note={t("مقارنة بمتوسط الفروع التي لديها طلبات الآن", "Compared with the average branch that has orders now")}>
                {live.busy_branches.length ? (
                  <ul className="space-y-2">
                    {live.busy_branches.map((b) => (
                      <li key={b.id}>
                        <button onClick={() => openOrders({ segment: "queue", queue: "active", storeId: b.id })} className="w-full flex justify-between gap-3 text-sm cursor-pointer hover:underline underline-offset-4">
                          <span className="truncate text-gray-700">{b.name}</span>
                          <span className="font-semibold tabular-nums">{b.orders}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <Empty>{t("لا يوجد ضغط غير معتاد", "No unusual workload")}</Empty>}
              </Card>
            </div>
          </div>
        </>
      )}
    </Section>
  )
}

const durationTiles: { key: DurationName; ar: string; en: string }[] = [
  { key: "receipt", ar: "من إنشاء الطلب إلى استلام النظام", en: "Order created to received here" },
  { key: "assignment", ar: "من الاستلام إلى تعيين موظف", en: "Received to assigned" },
  { key: "start", ar: "من التعيين إلى بدء التحضير", en: "Assigned to preparation start" },
  { key: "preparation", ar: "مدة التحضير", en: "Preparation" },
  { key: "handoff", ar: "من التحضير إلى التسليم للتوصيل", en: "Prepared to handed over" },
  { key: "delivery", ar: "مدة التوصيل", en: "Delivery" },
  { key: "total", ar: "إجمالي المعالجة", en: "Total processing" },
]

export function OverviewSection({ report }: { report: ReportState<Overview> }) {
  const { t, locale, thresholds } = useAnalytics()
  return (
    <Section id="overview" title={t("الأداء العام", "Overall performance")} report={report}
      subtitle={t("الطلبات المنشأة في الفترة المختارة", "Orders created in the chosen dates")}>
      {({ kpis, previous, durations, currency, coverage }) => {
        const change = (key: keyof Kpis) => {
          const [now, before] = [kpis[key], previous?.kpis[key]]
          if (!previous || typeof now !== "number" || typeof before !== "number") return undefined
          if (!before) return t(`الفترة السابقة: ${before}`, `Previous period: ${before}`)
          const percent = Math.round(((now - before) / before) * 100)
          return `${percent > 0 ? "+" : ""}${percent}% ${t("عن الفترة السابقة", "vs previous period")}`
        }
        const count = (label: string, key: "completed" | "cancelled" | "processing" | "pending") => (
          <Tile label={label} value={formatNumber(kpis[key])} note={change(key)} query={kpis[key] ? { status: key } : undefined} />
        )
        const money = (value: number | null) => (value === null ? "-" : `${formatNumber(value)} ${currency || ""}`)
        return (
          <>
            {coverage.orders_complete && coverage.missing_orders > 0 && (
              <div role="alert" className="mb-4 p-4 rounded-2xl bg-amber-50 border border-amber-300 text-sm text-amber-900">
                {t(`${coverage.missing_orders} طلب مسجل هنا لم يعد ووردبريس يرسله، لذلك لا يدخل في أي رقم بهذه الصفحة. قد يكون حُذف من ووردبريس.`,
                  `${coverage.missing_orders} orders recorded here are no longer sent by WordPress, so no number on this page includes them. They may have been deleted there.`)}
              </div>
            )}
            {!coverage.orders_complete && (
              <div role="alert" className="mb-4 p-4 rounded-2xl bg-amber-50 border border-amber-300 text-sm text-amber-900">
                {t("لم يُرسل ووردبريس كل الطلبات في آخر قراءة، لذلك قد تكون الأعداد أقل من الواقع.", "WordPress did not send every order in the last read, so these counts may be too low.")}
              </div>
            )}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
              <Tile label={t("إجمالي الطلبات", "Total orders")} value={formatNumber(kpis.total)} note={change("total")} query={kpis.total ? {} : undefined} />
              <Tile label={t("طلبات جديدة اليوم", "New today")} value={formatNumber(kpis.new_today)} note={t("اليوم، مهما كانت الفترة", "Today, whatever the dates")} query={kpis.new_today ? { segment: "today" } : undefined} />
              {count(t("قيد التنفيذ", "Processing"), "processing")}
              {count(t("مكتملة", "Completed"), "completed")}
              {count(t("ملغاة", "Cancelled"), "cancelled")}
              <Tile label={t("طلبات تأخرت", "Delayed orders")} value={kpis.measured ? formatNumber(kpis.delayed) : "-"}
                note={kpis.measured ? t(`من ${kpis.measured} طلب له أوقات مسجلة`, `of ${kpis.measured} orders with recorded times`) : t("لا توجد أوقات مسجلة بعد", "No recorded times yet")}
                query={kpis.delayed ? { segment: "delayed" } : undefined} />
              <Tile label={t("قيمة الطلبات", "Order value")} value={money(kpis.revenue)} note={change("revenue") || t("بدون الملغي والمسترد والفاشل", "Excl. cancelled, refunded, failed")} />
              <Tile label={t("متوسط قيمة الطلب", "Average order value")} value={money(kpis.average_order_value)} note={change("average_order_value")} />
            </div>
            <Card title={t("متوسط الأوقات", "Average times")}
              note={t("من الأوقات المسجلة فقط. الطلب الذي ينقصه وقت يُستبعد ولا يُحسب صفراً.", "From recorded times only. An order with a missing time is left out, never counted as zero.")}>
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {durationTiles.map(({ key, ...label }) => {
                  const d = durations[key]
                  const before = previous?.durations[key]
                  const level = levelOf(d.average_seconds, key as WaitStage, thresholds)
                  const excluded = [
                    d.excluded.historical && `${d.excluded.historical} ${t("من قبل التتبع", "from before tracking")}`,
                    d.excluded.incomplete && `${d.excluded.incomplete} ${t("بلا وقت مكتمل", "without a full time")}`,
                  ].filter(Boolean).join(t("، ", ", "))
                  return (
                    <div key={key} className="p-4 rounded-xl border border-gray-200 min-w-0">
                      <div className="text-xs text-gray-600 min-h-8">{label[locale]}</div>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="text-xl font-extrabold text-gray-900">{d.sample_size ? formatDuration(d.average_seconds, locale) : t("لا توجد بيانات", "No data yet")}</span>
                        {level && <LevelBadge level={level} />}
                      </div>
                      <div className="text-xs text-gray-500 mt-1 space-y-0.5">
                        {d.sample_size > 0 && <div>{t(`من ${d.sample_size} طلب`, `From ${d.sample_size} orders`)}</div>}
                        {before && before.sample_size > 0 && <div>{t("الفترة السابقة", "Previous period")}: {formatDuration(before.average_seconds, locale)}</div>}
                        {excluded && <div>{t("مستبعد", "Left out")}: {excluded}</div>}
                      </div>
                    </div>
                  )
                })}
              </div>
            </Card>
          </>
        )
      }}
    </Section>
  )
}
