"use client"
import { useState } from "react"
import { analyticsService } from "@/services/analyticsService"
import { Threshold } from "@/types/analytics"
import { stageText, useAnalytics } from "./shared"

export default function LimitsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { t, locale, thresholds } = useAnalytics()
  const [limits, setLimits] = useState<Threshold[]>(thresholds)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const isValid = limits.every((l) => Number.isInteger(l.warning_minutes) && l.warning_minutes >= 1 && l.critical_minutes > l.warning_minutes && l.critical_minutes <= 1440)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await analyticsService.updateThresholds(limits)
      onSaved()
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }
  const field = (l: Threshold, key: "warning_minutes" | "critical_minutes", label: string) => (
    <input
      type="number" min={1} max={1440} value={l[key] || ""} aria-label={`${stageText[l.stage][locale]}, ${label}`}
      onChange={(e) => setLimits(limits.map((x) => (x.stage === l.stage ? { ...x, [key]: Number(e.target.value) } : x)))}
      className="h-10 w-full px-3 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400"
    />
  )
  const [late, critical] = [t("متأخر بعد", "Delayed after"), t("حرج بعد", "Critical after")]
  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("حدود التأخير", "Delay limits")} dir={locale === "ar" ? "rtl" : "ltr"}
        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") onClose() }}
        className="bg-white rounded-2xl p-6 w-full max-w-lg max-h-full overflow-y-auto">
        <h2 className="text-lg font-extrabold text-gray-900">{t("حدود التأخير (بالدقائق)", "Delay limits (minutes)")}</h2>
        <p className="text-sm text-gray-600 mt-1 mb-4">
          {t("تُطبق على كل الفروع، وعلى الطلبات السابقة أيضاً عند عرضها.", "Used for every branch, and for past orders too when they are shown.")}
          {thresholds.some((l) => l.is_default) && ` ${t("القيم الحالية مبدئية؛ راجعها لتناسب عملكم.", "The current values are starting values; set them to what your business expects.")}`}
        </p>
        <div className="grid grid-cols-[1fr_5.5rem_5.5rem] gap-3 items-center text-sm">
          <span /><span className="text-xs font-semibold text-gray-500">{late}</span><span className="text-xs font-semibold text-gray-500">{critical}</span>
          {limits.map((l) => (
            <div key={l.stage} className="contents">
              <span className="text-gray-800">{stageText[l.stage][locale]}</span>
              {field(l, "warning_minutes", late)}
              {field(l, "critical_minutes", critical)}
            </div>
          ))}
        </div>
        {!isValid && <p className="text-sm text-red-700 mt-3">{t("أدخل أرقاماً صحيحة من 1 إلى 1440، على أن يكون الحرج أكبر من المتأخر.", "Use whole numbers from 1 to 1440, with critical higher than delayed.")}</p>}
        {error && <p role="alert" className="text-sm text-red-700 mt-3">{error}</p>}
        <div className="flex justify-end gap-3 mt-6">
          <button onClick={onClose} className="h-10 px-4 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 cursor-pointer">{t("إلغاء", "Cancel")}</button>
          <button onClick={save} disabled={!isValid || saving} className="h-10 px-4 rounded-xl text-sm font-semibold text-white bg-primary disabled:opacity-50 cursor-pointer">{saving ? t("جارٍ الحفظ...", "Saving...") : t("حفظ", "Save")}</button>
        </div>
      </div>
    </div>
  )
}
