"use client"
import { useState } from "react"
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { OrdersQuery, TrendPoint, TrendsReport } from "@/types/analytics"
import { getStatusMeta } from "@/components/orders/orderPresentation"
import { BarList, ChartCard, colors, Empty, formatNumber, hourLabel, ReportState, Section, Segmented, typeLabel, useAnalytics, weekdayName } from "./shared"

type Period = "day" | "week" | "month"
const axis = { tick: { fontSize: 12, fill: "#666666" }, axisLine: { stroke: "#e5e7eb" }, tickLine: false }

export default function TrendsSection({ report }: { report: ReportState<TrendsReport> }) {
  const { t, locale, openOrders } = useAnalytics()
  const [period, setPeriod] = useState<Period>("day")
  const [measure, setMeasure] = useState<"orders" | "revenue">("orders")
  const names = { total: t("كل الطلبات", "All orders"), completed: t("مكتملة", "Completed"), cancelled: t("ملغاة", "Cancelled"), revenue: t("القيمة", "Value") }
  const tooltip = {
    contentStyle: { background: "white", border: "1px solid #e5e7eb", borderRadius: 8, color: "#191919" },
    itemStyle: { color: "#191919" },
    formatter: (value: any, name: any) => [formatNumber(Number(value)), name] as [string, string],
  }

  const columns = (rows: TrendPoint[], label: (key: number) => string, query: (key: number) => OrdersQuery) => (
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={rows.map((r) => ({ ...r, label: label(Number(r.key)) }))} margin={{ left: -16, right: 4 }}
          onClick={(state: any) => {
            const row = rows[Number(state?.activeTooltipIndex)]
            if (row?.total) openOrders(query(Number(row.key)))
          }}>
          <CartesianGrid vertical={false} stroke="#efefef" />
          <XAxis dataKey="label" {...axis} interval="preserveStartEnd" />
          <YAxis {...axis} axisLine={false} allowDecimals={false} />
          <Tooltip {...tooltip} cursor={{ fill: "#f3f4f6" }} />
          <Bar dataKey="total" name={names.total} fill={colors.blue} radius={[4, 4, 0, 0]} maxBarSize={24} className="cursor-pointer" />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
  const countTable = (first: string, rows: TrendPoint[], label: (key: any) => string) => ({
    head: [first, names.total, names.completed, names.cancelled], rows: rows.map((r) => [label(r.key), r.total, r.completed, r.cancelled]),
  })
  const split = (title: string, rows: TrendPoint[], label: (key: string) => string, query: (key: string) => OrdersQuery) => {
    const all = rows.reduce((n, r) => n + r.total, 0)
    return (
      <ChartCard title={title} table={countTable(title, rows, label)}>
        <BarList compact format={(v) => `${formatNumber(v)} (${Math.round((v / all) * 100)}%)`}
          rows={rows.map((r) => ({ key: String(r.key), label: label(String(r.key)), value: r.total, onClick: () => openOrders(query(String(r.key))) }))} />
      </ChartCard>
    )
  }

  return (
    <Section id="trends" title={t("الاتجاهات", "Trends")} report={report}>
      {(data) => {
        const rows = data[`by_${period}`]
        const lines = measure === "orders"
          ? [{ key: "total", color: colors.blue }, { key: "completed", color: colors.aqua }, { key: "cancelled", color: colors.orange }] as const
          : [{ key: "revenue", color: colors.blue }] as const
        return (
          <div className="space-y-4">
            <ChartCard
              title={measure === "orders" ? t("الطلبات عبر الوقت", "Orders over time") : `${t("قيمة الطلبات عبر الوقت", "Order value over time")}${data.currency ? ` (${data.currency})` : ""}`}
              note={measure === "orders" ? t("حسب تاريخ إنشاء الطلب وحالته الحالية", "By order date and current status") : t("بدون الملغي والمسترد والفاشل", "Excl. cancelled, refunded and failed")}
              action={<>
                <Segmented label={t("المقياس", "Measure")} value={measure} onChange={setMeasure} options={[{ value: "orders", label: t("الطلبات", "Orders") }, { value: "revenue", label: t("القيمة", "Value") }]} />
                <Segmented label={t("الفترة", "Period")} value={period} onChange={setPeriod} options={[{ value: "day", label: t("يوم", "Day") }, { value: "week", label: t("أسبوع", "Week") }, { value: "month", label: t("شهر", "Month") }]} />
              </>}
              table={{ ...countTable(t("الفترة", "Period"), rows, String), head: [t("الفترة", "Period"), names.total, names.completed, names.cancelled, names.revenue], rows: rows.map((r) => [r.key, r.total, r.completed, r.cancelled, formatNumber(r.revenue)]) }}
            >
              {rows.length ? (
                <div dir="ltr">
                  <ResponsiveContainer width="100%" height={280}>
                    <LineChart data={rows} margin={{ left: measure === "revenue" ? 8 : -16, right: 8 }}
                      onClick={(state: any) => {
                        const row = rows[Number(state?.activeTooltipIndex)]
                        if (row?.total) openOrders({ [period]: String(row.key) })
                      }}>
                      <CartesianGrid vertical={false} stroke="#efefef" />
                      <XAxis dataKey="key" {...axis} minTickGap={24} />
                      <YAxis {...axis} axisLine={false} allowDecimals={false} tickFormatter={(v) => formatNumber(v)} />
                      <Tooltip {...tooltip} />
                      {lines.length > 1 && <Legend formatter={(name) => <span style={{ color: "#4b5563", fontSize: 12 }}>{name}</span>} />}
                      {lines.map((l) => (
                        <Line key={l.key} type="linear" dataKey={l.key} name={names[l.key]} stroke={l.color} strokeWidth={2} dot={rows.length < 3 ? { r: 4 } : false} activeDot={{ r: 5, stroke: "white", strokeWidth: 2 }} isAnimationActive={false} />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty />}
            </ChartCard>
            <div className="grid lg:grid-cols-2 gap-4">
              <ChartCard title={t("الطلبات حسب الساعة", "Orders by hour")} note={data.peak_hour !== null && `${t("ساعة الذروة", "Peak hour")}: ${hourLabel(data.peak_hour)}`} table={countTable(t("الساعة", "Hour"), data.by_hour, (k) => hourLabel(Number(k)))}>
                {data.peak_hour === null ? <Empty /> : columns(data.by_hour, hourLabel, (hour) => ({ hour }))}
              </ChartCard>
              <ChartCard title={t("الطلبات حسب اليوم", "Orders by weekday")} note={data.busiest_weekday !== null && `${t("أكثر الأيام طلباً", "Busiest day")}: ${weekdayName(data.busiest_weekday, locale)}`} table={countTable(t("اليوم", "Day"), data.by_weekday, (k) => weekdayName(Number(k), locale))}>
                {data.busiest_weekday === null ? <Empty /> : columns(data.by_weekday, (d) => weekdayName(d, locale, "short"), (weekday) => ({ weekday }))}
              </ChartCard>
            </div>
            <div className="grid lg:grid-cols-3 gap-4">
              {split(t("نوع الطلب", "Order type"), data.by_type, (k) => typeLabel(k, locale), (type) => ({ type }))}
              {split(t("طريقة الدفع", "Payment method"), data.by_payment, (k) => (k === "unknown" ? t("غير محدد", "Not specified") : k), (paymentMethod) => ({ paymentMethod }))}
              {split(t("حالة الطلب", "Order status"), data.by_status, (k) => getStatusMeta(k)[locale], (status) => ({ status }))}
            </div>
          </div>
        )
      }}
    </Section>
  )
}
