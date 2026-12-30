"use client"
import { useEffect, useRef } from "react"
import { AnalyticsFilters, EmployeeRow } from "@/types/analytics"
import { OrderStatusOption } from "@/types/order"
import { StoreItem } from "@/types/store"
import { getStatusMeta } from "@/components/orders/orderPresentation"
import { typeLabel, useAnalytics } from "./shared"

const inputClass = "h-10 w-full px-3 rounded-xl border border-gray-200 text-sm text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"

export const addDays = (day: string, n: number) => {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + n)
  return date.toISOString().slice(0, 10)
}

/** Keeps a half-typed date in the field, and only passes on complete ones */
function DateInput({ value, min, max, onCommit }: { value: string; min?: string; max?: string; onCommit: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (input.current && input.current.value !== value) input.current.value = value
  }, [value])
  return (
    <input
      ref={input} type="date" defaultValue={value} min={min} max={max} className={`${inputClass} mt-1 font-normal`}
      // While the year is typed the field reports years such as 0002
      onChange={(e) => { if (e.target.value >= "2000" && e.target.value !== value) onCommit(e.target.value) }}
      onBlur={(e) => { if (!e.target.value && value) onCommit("") }}
    />
  )
}

export default function FiltersBar({ today, stores, employees, statuses, onChange, onReset }: {
  today: string; stores: StoreItem[]; employees: EmployeeRow[]; statuses: OrderStatusOption[]
  onChange: (changes: AnalyticsFilters) => void; onReset: () => void
}) {
  const { t, locale, filters } = useAnalytics()
  const presets = [
    { label: t("اليوم", "Today"), from: today },
    { label: t("7 أيام", "7 days"), from: addDays(today, -6) },
    { label: t("30 يوماً", "30 days"), from: addDays(today, -29) },
    { label: t("90 يوماً", "90 days"), from: addDays(today, -89) },
    { label: t("كل الفترات", "All time"), from: "" },
  ]
  const select = (key: keyof AnalyticsFilters, label: string, all: string, options: { value: string; label: string }[]) => (
    <label className="text-xs font-semibold text-gray-600 min-w-0">
      {label}
      <select value={filters[key] || ""} onChange={(e) => onChange({ [key]: e.target.value })} className={`${inputClass} mt-1 font-normal`}>
        <option value="">{all}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
  const shown = filters.storeId ? employees.filter((e) => e.store_id === filters.storeId || e.id === filters.employeeId) : employees
  return (
    <div className="bg-white rounded-2xl shadow-lg p-5 mb-6">
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {presets.map((p) => {
          const active = (filters.dateFrom || "") === p.from && (filters.dateTo || "") === (p.from && today)
          return (
            <button key={p.label} aria-pressed={active} onClick={() => onChange({ dateFrom: p.from, dateTo: p.from && today })}
              className={`h-9 px-4 rounded-full text-sm font-semibold cursor-pointer border ${active ? "bg-primary text-white border-primary" : "bg-white text-gray-700 border-gray-200 hover:bg-gray-50"}`}>
              {p.label}
            </button>
          )
        })}
        <button onClick={onReset} className="ms-auto text-sm font-semibold text-gray-600 underline underline-offset-4 cursor-pointer">{t("إعادة ضبط", "Reset")}</button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {([["dateFrom", t("من تاريخ", "From")], ["dateTo", t("إلى تاريخ", "To")]] as const).map(([key, label]) => (
          <label key={key} className="text-xs font-semibold text-gray-600">
            {label}
            <DateInput value={filters[key] || ""} max={key === "dateFrom" ? filters.dateTo : undefined} min={key === "dateTo" ? filters.dateFrom : undefined}
              onCommit={(value) => onChange({ [key]: value })} />
          </label>
        ))}
        {select("storeId", t("الفرع", "Branch"), t("كل الفروع", "All branches"), [
          ...stores.map((s) => ({ value: s.id, label: s.name })), { value: "none", label: t("بدون فرع", "No branch") },
        ])}
        {select("employeeId", t("الموظف", "Employee"), t("كل الموظفين", "All employees"), shown.map((e) => ({ value: e.id, label: e.store_name ? `${e.name} (${e.store_name})` : e.name })))}
        {select("status", t("الحالة", "Status"), t("كل الحالات", "All statuses"), statuses.map((s) => ({ value: s.slug, label: getStatusMeta(s.slug, statuses)[locale] })))}
        {select("type", t("نوع الطلب", "Order type"), t("كل الأنواع", "All types"), ["delivery", "pickup", "din_in", "unknown"].map((v) => ({ value: v, label: typeLabel(v, locale) })))}
        {select("source", t("تسجيل الأوقات", "Time tracking"), t("الكل", "All"), [
          { value: "tracked", label: t("منذ بدء التتبع", "Since tracking started") }, { value: "historical", label: t("من قبل التتبع", "Before tracking") },
        ])}
      </div>
    </div>
  )
}
