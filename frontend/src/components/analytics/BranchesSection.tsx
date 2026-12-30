"use client"
import { useState } from "react"
import { BranchesReport, BranchHighlight, BranchRow, OrdersQuery } from "@/types/analytics"
import { formatDuration } from "@/components/orders/orderPresentation"
import {
  AverageCell, BarList, Card, ChartCard, colors, Column, CountLink, DataTable, formatNumber, OnTimeCell, ReportState, Section, Segmented, useAnalytics,
} from "./shared"

type Metric = "orders" | "waiting" | "preparation" | "delivery" | "total" | "delayed" | "cancellation"

export default function BranchesSection({ report }: { report: ReportState<BranchesReport> }) {
  const { t, locale, openOrders } = useAnalytics()
  const [metric, setMetric] = useState<Metric>("orders")
  const duration = (v: number) => formatDuration(v, locale)
  const percent = (v: number) => `${v}%`

  const metrics: Record<Metric, { label: string; value: (b: BranchRow) => number | null; format: (v: number) => string; query?: OrdersQuery }> = {
    orders: { label: t("الطلبات", "Orders"), value: (b) => b.orders, format: formatNumber, query: {} },
    waiting: { label: t("الانتظار", "Waiting"), value: (b) => b.waiting.average_seconds, format: duration },
    preparation: { label: t("التحضير", "Preparation"), value: (b) => b.durations.preparation.average_seconds, format: duration, query: { segment: "measured", stage: "preparation" } },
    delivery: { label: t("التوصيل", "Delivery"), value: (b) => b.durations.delivery.average_seconds, format: duration, query: { segment: "measured", stage: "delivery" } },
    total: { label: t("الإجمالي", "Total time"), value: (b) => b.durations.total.average_seconds, format: duration },
    delayed: { label: t("المتأخرة", "Delayed"), value: (b) => b.delayed, format: formatNumber, query: { segment: "delayed" } },
    cancellation: { label: t("نسبة الإلغاء", "Cancellation rate"), value: (b) => b.cancellation_rate_percent, format: percent, query: { status: "cancelled" } },
  }
  const highlights: { key: BranchHighlight; label: string; show: (b: BranchRow) => string }[] = [
    { key: "most_orders", label: t("الأكثر طلبات", "Most orders"), show: (b) => formatNumber(b.orders) },
    { key: "longest_waiting", label: t("أطول انتظار", "Longest waiting"), show: (b) => duration(b.waiting.average_seconds!) },
    { key: "most_delayed", label: t("الأكثر تأخيراً", "Most delayed orders"), show: (b) => formatNumber(b.delayed) },
    { key: "highest_cancellation", label: t("أعلى نسبة إلغاء", "Highest cancellation rate"), show: (b) => percent(b.cancellation_rate_percent!) },
  ]
  const count = (key: "orders" | "completed" | "cancelled" | "pending" | "processing" | "delayed" | "active_now", label: string, query: OrdersQuery): Column<BranchRow> => ({
    key, label, value: (b) => b[key], render: (b) => <CountLink value={b[key]} query={{ ...query, storeId: b.id }} label={`${b.name}, ${label}`} />,
  })
  const time = (key: "assignment" | "preparation" | "delivery" | "total", label: string): Column<BranchRow> => ({
    key, label, value: (b) => b.durations[key].average_seconds, render: (b) => <AverageCell value={b.durations[key]} />,
  })
  const columns: Column<BranchRow>[] = [
    { key: "rank", label: t("الترتيب", "Rank"), value: (b) => b.rank },
    {
      key: "name", label: t("الفرع", "Branch"), value: (b) => b.name,
      render: (b) => (
        <div>
          <div className="font-semibold text-gray-900">{b.name}</div>
          <div className="text-xs text-gray-500">{b.area_name}</div>
          {b.high_workload && <div className="text-xs font-semibold text-amber-800">{t("ضغط مرتفع الآن", "High workload now")}</div>}
        </div>
      ),
    },
    count("orders", t("الطلبات", "Orders"), {}),
    count("completed", t("مكتملة", "Completed"), { status: "completed" }),
    count("processing", t("قيد التنفيذ", "Processing"), { status: "processing" }),
    count("pending", t("قيد المراجعة", "Pending"), { status: "pending" }),
    count("cancelled", t("ملغاة", "Cancelled"), { status: "cancelled" }),
    { key: "rate", label: t("نسبة الإلغاء", "Cancel rate"), value: (b) => b.cancellation_rate_percent, render: (b) => (b.cancellation_rate_percent === null ? "-" : percent(b.cancellation_rate_percent)) },
    count("active_now", t("نشطة الآن", "Active now"), { segment: "queue", queue: "active" }),
    count("delayed", t("تأخرت", "Delayed"), { segment: "delayed" }),
    { key: "on_time", label: t("في الوقت", "On time"), value: (b) => b.on_time_percent, render: (b) => <OnTimeCell percent={b.on_time_percent} steps={b.measured_steps} /> },
    time("assignment", t("حتى التعيين", "To assign")),
    time("preparation", t("التحضير", "Preparation")),
    time("delivery", t("التوصيل", "Delivery")),
    time("total", t("الإجمالي", "Total")),
    {
      key: "staff", label: t("موظفون نشطون", "Active staff"), value: (b) => b.staff,
      render: (b) => b.staff || <span className="font-semibold text-red-800">{t("لا يوجد", "None")}</span>,
    },
  ]

  return (
    <Section id="branches" title={t("أداء الفروع", "Branch performance")} report={report}>
      {({ branches, unmapped, highlights: ids }) => {
        const m = metrics[metric]
        const bars = branches.map((b) => ({ b, value: m.value(b) })).filter((x): x is { b: BranchRow; value: number } => Boolean(x.value))
          .sort((x, y) => y.value - x.value).slice(0, 10)
        const unstaffed = branches.filter((b) => !b.staff)
        const unstaffedBusy = unstaffed.filter((b) => b.orders > 0).length
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {highlights.map((h) => {
                const branch = branches.find((b) => b.id === ids[h.key])
                return (
                  <div key={h.key} className="bg-white rounded-2xl shadow-lg p-5 min-w-0">
                    <div className="text-sm text-gray-600">{h.label}</div>
                    <div className="font-extrabold text-gray-900 mt-1 truncate" title={branch?.name}>{branch?.name ?? "-"}</div>
                    <div className="text-xs text-gray-500">{branch ? h.show(branch) : t("لا توجد بيانات كافية", "Not enough data")}</div>
                  </div>
                )
              })}
            </div>
            {unstaffed.length > 0 && (
              <p className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-sm text-amber-900">
                {t(`${unstaffed.length} فرع بلا مدير فرع أو مستخدم فرع نشط، منها ${unstaffedBusy} استقبل طلبات في هذه الفترة.`,
                  `${unstaffed.length} branches have no active Store Manager or Store User; ${unstaffedBusy} of them received orders in this period.`)}
              </p>
            )}
            {unmapped && unmapped.orders > 0 && (
              <p className="text-sm text-gray-700">
                <CountLink value={unmapped.orders} query={{ storeId: "none" }} />{" "}
                {t("طلب لم يحدد له ووردبريس فرعاً معروفاً، فلا يظهر في مقارنة الفروع.", "orders have no known branch in WordPress, so they are not part of the comparison.")}
              </p>
            )}
            <ChartCard
              title={t("مقارنة الفروع", "Branch comparison")}
              note={t("أعلى 10 فروع. الفروع بلا قياس لا تظهر.", "Top 10 branches. Branches without a measurement are not shown.")}
              action={<Segmented label={t("المقياس", "Measure")} value={metric} onChange={setMetric} options={(Object.keys(metrics) as Metric[]).map((k) => ({ value: k, label: metrics[k].label }))} />}
              table={{ head: [t("الفرع", "Branch"), m.label], rows: bars.map((x) => [x.b.name, m.format(x.value)]) }}
            >
              <BarList color={colors.blue} format={m.format} rows={bars.map((x) => ({
                key: x.b.id, label: x.b.name, value: x.value,
                onClick: m.query && (() => openOrders({ ...m.query, storeId: x.b.id })),
              }))} />
            </ChartCard>
            <Card title={t("ترتيب الفروع", "Branch ranking")}
              note={t("الترتيب حسب نسبة الخطوات المنجزة في الوقت، ثم الأقصر إجمالاً. يحتاج 5 خطوات مقاسة على الأقل. الأرقام بين قوسين هي عدد القياسات.",
                "Ranked by share of steps done on time, then shortest total time. Needs at least 5 measured steps. Numbers in brackets are measurements.")}>
              <DataTable rows={branches} columns={columns} initialSort={{ key: "orders", desc: true }} />
            </Card>
          </div>
        )
      }}
    </Section>
  )
}
