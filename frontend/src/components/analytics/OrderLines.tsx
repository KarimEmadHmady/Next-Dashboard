"use client"
import { useState } from "react"
import { AnalyticsOrder } from "@/types/analytics"
import { formatDuration, formatOrderDateTime, getStatusMeta } from "@/components/orders/orderPresentation"
import OrderDetailsModal from "@/components/orders/OrderDetailsModal"
import { formatNumber, LevelBadge, stageText, typeLabel, useAnalytics } from "./shared"

/** Compact order list; a click opens the normal order details */
export function OrderLines({ orders, onChanged }: { orders: AnalyticsOrder[]; onChanged?: () => void }) {
  const { t, locale } = useAnalytics()
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <>
      <OrderDetailsModal orderId={selected} onClose={() => setSelected(null)} onChanged={onChanged} locale={locale} />
      <ul className="divide-y divide-gray-100">
        {orders.map((o) => {
          const status = getStatusMeta(o.status)
          const created = formatOrderDateTime(o.created_at)
          return (
            <li key={o.id}>
              <button onClick={() => setSelected(o.id)} className="w-full py-3 px-2 -mx-2 rounded-lg text-start hover:bg-gray-50 cursor-pointer flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="min-w-0">
                  <span className="font-bold text-gray-900">#{o.order_number}</span>{" "}
                  <span className="text-sm text-gray-600">{o.branch_name || t("بدون فرع", "No branch")}</span>
                  <span className="block text-xs text-gray-500">
                    {created.date} {created.time} · {typeLabel(o.type || "unknown", locale)} · {formatNumber(o.total)} {o.currency}
                    {!o.is_tracked && ` · ${t("من قبل التتبع", "Before tracking")}`}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  {o.step && (
                    <span className="text-gray-700">
                      {stageText[o.step.stage][locale]}: <b className="tabular-nums">{formatDuration(o.step.seconds, locale)}</b>
                    </span>
                  )}
                  {o.step && <LevelBadge level={o.step.level} />}
                  <span className={`px-2 py-0.5 rounded-full border font-semibold ${status.className}`}>{status[locale]}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}
