"use client"
import { EmployeeRole, EmployeeRow, EmployeesReport, EmployeeStage } from "@/types/analytics"
import { formatDuration } from "@/components/orders/orderPresentation"
import { AverageCell, BarList, Card, ChartCard, Column, CountLink, DataTable, Empty, OnTimeCell, ReportState, Section, useAnalytics } from "./shared"

export default function EmployeesSection({ report }: { report: ReportState<EmployeesReport> }) {
  const { t, locale, openOrders } = useAnalytics()
  const stages: Record<EmployeeStage, string> = {
    start: t("بدء العمل", "Starting work"), preparation: t("التحضير", "Preparation"), delivery: t("التوصيل", "Delivery"),
  }
  const count = (key: EmployeeRole, label: string): Column<EmployeeRow> => ({
    key, label, value: (e) => e[key], render: (e) => <CountLink value={e[key]} query={{ employeeId: e.id, role: key }} label={`${e.name}, ${label}`} />,
  })
  const time = (key: EmployeeStage | "task", label: string): Column<EmployeeRow> => ({
    key: `time_${key}`, label, value: (e) => e.durations[key].average_seconds,
    render: (e) => (
      <div>
        <AverageCell value={e.durations[key]} />
        {key !== "task" && e.slow_stages.includes(key) && <div className="text-xs font-semibold text-amber-800">{t("أبطأ من المعتاد", "Unusually slow")}</div>}
      </div>
    ),
  })
  const columns: Column<EmployeeRow>[] = [
    { key: "rank", label: t("الترتيب", "Rank"), value: (e) => e.rank },
    {
      key: "name", label: t("الموظف", "Employee"), value: (e) => e.name,
      render: (e) => (
        <div>
          <div className="font-semibold text-gray-900">{e.name}{!e.is_active && <span className="text-xs text-gray-500"> ({t("غير نشط", "inactive")})</span>}</div>
          <div className="text-xs text-gray-500">{e.store_name || "-"}</div>
        </div>
      ),
    },
    count("assigned", t("عُيّن له", "Assigned")),
    count("prepared", t("حضّر", "Prepared")),
    count("delivered", t("وصّل", "Delivered")),
    count("active", t("لديه الآن", "Has now")),
    count("delayed", t("تأخر", "Delayed")),
    count("cancelled", t("ملغاة", "Cancelled")),
    { key: "on_time", label: t("في الوقت", "On time"), value: (e) => e.on_time_percent, render: (e) => <OnTimeCell percent={e.on_time_percent} steps={e.measured_steps} /> },
    time("start", t("حتى بدء العمل", "To start")),
    time("preparation", t("التحضير", "Preparation")),
    time("task", t("من التعيين للانتهاء", "Assigned to prepared")),
    time("delivery", t("التوصيل", "Delivery")),
  ]
  return (
    <Section id="employees" title={t("أداء الموظفين", "Employee performance")} report={report}
      subtitle={t("من يُعيَّن للطلب، ومن يحضّره، ومن يوصّله تُحسب كلٌ على حدة.", "Who was assigned, who prepared and who delivered are counted separately.")}>
      {({ employees, fastest }) => {
        const work = employees.filter((e) => e.assigned + e.completed > 0).sort((a, b) => b.completed - a.completed).slice(0, 10)
        return (
          <div className="space-y-4">
            <div className="grid lg:grid-cols-2 gap-4">
              <ChartCard title={t("عبء العمل", "Workload")} note={t("طلبات حضّرها الموظف أو وصّلها", "Orders the employee prepared or delivered")}
                table={{ head: [t("الموظف", "Employee"), t("أنجز", "Completed"), t("عُيّن له", "Assigned")], rows: work.map((e) => [e.name, e.completed, e.assigned]) }}>
                <BarList rows={work.map((e) => ({
                  key: e.id, label: e.name, value: e.completed, note: e.store_name || undefined, onClick: () => openOrders({ employeeId: e.id, role: "completed" }),
                }))} />
              </ChartCard>
              <Card title={t("الأسرع", "Fastest")} note={t("5 قياسات على الأقل للموظف في المرحلة", "At least 5 measurements per employee and stage")}>
                <div className="space-y-4">
                  {(Object.keys(stages) as EmployeeStage[]).map((stage) => (
                    <div key={stage}>
                      <div className="text-xs font-semibold text-gray-500 mb-1">{stages[stage]}</div>
                      {fastest[stage].length ? (
                        <ol className="space-y-1">
                          {fastest[stage].map((e, i) => (
                            <li key={e.id} className="flex justify-between gap-3 text-sm">
                              <span className="truncate text-gray-700">{i + 1}. {e.name}{e.store_name && <span className="text-gray-400"> · {e.store_name}</span>}</span>
                              <span className="font-semibold tabular-nums whitespace-nowrap">{formatDuration(e.average_seconds, locale)}</span>
                            </li>
                          ))}
                        </ol>
                      ) : <p className="text-sm text-gray-400">{t("لا توجد بيانات كافية", "Not enough data")}</p>}
                    </div>
                  ))}
                </div>
              </Card>
            </div>
            <Card title={t("ترتيب الموظفين", "Employee ranking")}
              note={t("اختر فرعاً من الفلاتر لمقارنة موظفيه. الترتيب حسب نسبة الخطوات في الوقت، ويحتاج 5 خطوات مقاسة على الأقل.",
                "Choose a branch in the filters to compare its own staff. Ranked by share of steps on time; needs at least 5 measured steps.")}>
              {employees.length
                ? <DataTable rows={employees} columns={columns} initialSort={{ key: "rank", desc: false }} />
                : <Empty>{t("لا يوجد موظفون نشطون هنا", "No active employees here")}</Empty>}
            </Card>
          </div>
        )
      }}
    </Section>
  )
}
