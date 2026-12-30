"use client"
import { useState } from "react"
import { AlertTriangle, Settings2 } from "lucide-react"
import { BottlenecksReport, WaitStage } from "@/types/analytics"
import { formatDuration } from "@/components/orders/orderPresentation"
import {
  BarList, Card, ChartCard, CountLink, Empty, LevelBadge, levelOf, ReportState, Section, Segmented, stageColors, stageText, useAnalytics, waitStages,
} from "./shared"

export default function WaitingSection({ report, onEditLimits }: { report: ReportState<BottlenecksReport>; onEditLimits: () => void }) {
  const { t, locale, openOrders, thresholds } = useAnalytics()
  const [stage, setStage] = useState<WaitStage>("preparation")
  const time = (seconds: number | null) => (seconds === null ? <span className="text-gray-400">-</span> : formatDuration(seconds, locale))
  const range = (from: number, to: number | null) => (to === null ? t(`${from} د فأكثر`, `${from}+ min`) : t(`${from} - ${to} د`, `${from}-${to} min`))

  return (
    <Section id="waiting" title={t("الانتظار ونقاط الاختناق", "Waiting time and bottlenecks")} report={report}
      subtitle={t("أين تقضي الطلبات وقتها", "Where orders spend their time")}
      action={
        <button onClick={onEditLimits} className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50 cursor-pointer">
          <Settings2 className="w-4 h-4" />{t("حدود التأخير", "Delay limits")}
        </button>
      }>
      {(data) => {
        const main = data.stages.find((s) => s.stage === data.main_bottleneck)
        const selected = data.stages.find((s) => s.stage === stage)!
        const queueMax = Math.max(...data.branch_queues.map((b) => b.orders), 1)
        const queues = data.branch_queues.slice(0, 10)
        return (
          <div className="space-y-4">
            {main && (
              <div className="p-4 rounded-2xl bg-white shadow-lg border-s-4 border-amber-500 flex items-center gap-3 text-sm text-gray-800">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                <span>
                  {t("أطول مرحلة في هذه الفترة:", "Longest step in this period:")} <b>{stageText[main.stage][locale]}</b>{t("، بمتوسط ", ", on average ")}
                  <b>{formatDuration(main.completed.average_seconds, locale)}</b>.
                </span>
              </div>
            )}
            <Card title={t("كل مرحلة", "Every step")} note={t("\"الآن\" للطلبات المنتظرة حالياً، والباقي للخطوات المنتهية في الفترة.", "\"Now\" is orders waiting at this moment; the rest is steps finished in the chosen dates.")}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-xs text-gray-500">
                      {[t("المرحلة", "Step"), t("الآن", "Now"), t("أطول انتظار الآن", "Longest now"), t("متأخرة الآن", "Late now"), t("المتوسط", "Average"), t("الوسيط", "Median"), t("الأقصى", "Maximum"), t("تأخرت", "Were late"), t("مستبعدة", "Left out")]
                        .map((h) => <th key={h} scope="col" className="py-2 pe-4 text-start font-semibold whitespace-nowrap">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {data.stages.map((s) => {
                      const level = levelOf(s.completed.average_seconds, s.stage, thresholds)
                      return (
                        <tr key={s.stage} className="border-b border-gray-100 tabular-nums text-gray-700">
                          <th scope="row" className="py-3 pe-4 text-start font-semibold text-gray-900 whitespace-nowrap">
                            <span className="inline-block w-2.5 h-2.5 rounded-sm me-2" style={{ background: stageColors[s.stage] }} />{stageText[s.stage][locale]}
                          </th>
                          <td className="pe-4"><CountLink value={s.open.orders} query={{ segment: "queue", queue: s.stage }} label={stageText[s.stage][locale]} /></td>
                          <td className="pe-4 whitespace-nowrap">{time(s.open.max_seconds)}</td>
                          <td className="pe-4 whitespace-nowrap">
                            <CountLink value={s.open.delayed} query={{ segment: "delayed_now", stage: s.stage }} />{" "}
                            {s.open.critical > 0 && <LevelBadge level="critical" />}
                          </td>
                          <td className="pe-4 whitespace-nowrap">{time(s.completed.average_seconds)} {level && <LevelBadge level={level} />}</td>
                          <td className="pe-4 whitespace-nowrap">{time(s.completed.median_seconds)}</td>
                          <td className="pe-4 whitespace-nowrap">{time(s.completed.max_seconds)}</td>
                          <td className="pe-4 whitespace-nowrap">
                            {s.completed.sample_size ? <>{s.completed.delayed} <span className="text-xs text-gray-400">/ {s.completed.sample_size}</span></> : <span className="text-gray-400">-</span>}
                          </td>
                          <td className="pe-4" title={t(`${s.excluded.historical} من قبل التتبع، ${s.excluded.incomplete} بلا وقت مكتمل، ${s.excluded.not_applicable} لا تنطبق`, `${s.excluded.historical} from before tracking, ${s.excluded.incomplete} without a full time, ${s.excluded.not_applicable} not applicable`)}>
                            {s.excluded.historical + s.excluded.incomplete + s.excluded.not_applicable}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
            <div className="grid lg:grid-cols-2 gap-4">
              <ChartCard title={t("توزيع مدة الانتظار", "Orders by waiting time")} note={stageText[stage][locale]}
                action={
                  <select value={stage} onChange={(e) => setStage(e.target.value as WaitStage)} aria-label={t("المرحلة", "Step")} className="h-9 px-2 rounded-lg border border-gray-200 text-sm bg-white">
                    {waitStages.map((s) => <option key={s} value={s}>{stageText[s][locale]}</option>)}
                  </select>
                }
                table={{ head: [t("المدة", "Time"), t("الطلبات", "Orders")], rows: selected.distribution.map((b) => [range(b.from_minutes, b.to_minutes), b.orders]) }}>
                <BarList color={stageColors[stage]} rows={selected.distribution.map((b, bucket) => ({
                  key: String(bucket), label: range(b.from_minutes, b.to_minutes), value: b.orders,
                  onClick: () => openOrders({ segment: "measured", stage, bucket }),
                }))} />
              </ChartCard>
              <Card title={t("موظفون لديهم أكثر التأخيرات", "Employees with the most delays")} note={t("فقط الخطوات التي كانت بيد الموظف نفسه", "Only steps that were in the employee's own hands")}>
                {data.employee_delays.length ? (
                  <ul className="space-y-2">
                    {data.employee_delays.map((e) => (
                      <li key={e.id} className="flex justify-between gap-3 text-sm">
                        <span className="truncate text-gray-700">{e.name || t("موظف محذوف", "Deleted employee")}</span>
                        <span className="whitespace-nowrap">
                          <CountLink value={e.delayed} query={{ employeeId: e.id, role: "delayed" }} /> <span className="text-gray-500">· {t("أطولها", "longest")} {formatDuration(e.longest_seconds, locale)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : <Empty>{t("لا توجد تأخيرات مسجلة لموظفين", "No recorded employee delays")}</Empty>}
              </Card>
            </div>
            <ChartCard title={t("أطول طوابير الفروع الآن", "Longest branch queues right now")}
              table={{
                head: [t("الفرع", "Branch"), ...waitStages.map((s) => stageText[s][locale]), t("متأخرة", "Late")],
                rows: data.branch_queues.map((b) => [b.name || t("بدون فرع", "No branch"), ...waitStages.map((s) => b[s]), b.delayed]),
              }}>
              {queues.length ? (
                <>
                  <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs text-gray-600">
                    {waitStages.map((s) => <li key={s} className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: stageColors[s] }} />{stageText[s][locale]}</li>)}
                  </ul>
                  <ul className="space-y-2">
                    {queues.map((b) => (
                      <li key={b.store_id || "none"} className="flex items-center gap-3">
                        <span className="w-28 sm:w-40 shrink-0 truncate text-sm text-gray-700" title={b.name || undefined}>{b.name || t("بدون فرع", "No branch")}</span>
                        <span className="flex-1 flex items-center gap-2 min-w-0">
                          <span className="flex gap-0.5" style={{ width: `${(b.orders / queueMax) * 60}%` }}>
                            {waitStages.filter((s) => b[s]).map((s) => (
                              <button key={s} title={`${stageText[s][locale]}: ${b[s]}`} aria-label={`${b.name || t("بدون فرع", "No branch")}, ${stageText[s][locale]}: ${b[s]}`}
                                onClick={() => openOrders({ segment: "queue", queue: s, storeId: b.store_id || "none" })}
                                className="h-5 last:rounded-e min-w-1 cursor-pointer hover:opacity-80" style={{ flexGrow: b[s], flexBasis: 0, background: stageColors[s] }} />
                            ))}
                          </span>
                          <span className="text-sm font-semibold tabular-nums whitespace-nowrap">{b.orders}</span>
                          {b.delayed > 0 && <span className="text-xs text-gray-600 whitespace-nowrap">{b.delayed} {t("متأخر", "late")}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <Empty>{t("لا توجد طلبات منتظرة الآن", "No orders are waiting right now")}</Empty>}
            </ChartCard>
          </div>
        )
      }}
    </Section>
  )
}
