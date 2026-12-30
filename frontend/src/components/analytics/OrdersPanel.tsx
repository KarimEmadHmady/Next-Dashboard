"use client"
import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, Loader2, X } from "lucide-react"
import { analyticsService } from "@/services/analyticsService"
import { AnalyticsOrdersPage, OrdersQuery } from "@/types/analytics"
import { OrderLines } from "./OrderLines"
import { Empty, useAnalytics } from "./shared"

/** The orders behind a number. Its query is part of the page address, so Back closes it. */
export default function OrdersPanel({ title, query, onClose }: { title: string; query: OrdersQuery; onClose: () => void }) {
  const { t, locale } = useAnalytics()
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<AnalyticsOrdersPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const request = useRef(0)
  const panel = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const id = ++request.current
    setLoading(true)
    setError(null)
    try {
      const next = await analyticsService.getOrders(query, page)
      if (id === request.current) setResult(next)
    } catch (e) {
      if (id === request.current) setError((e as Error).message)
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [query, page])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.focus()
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = ""
      before?.focus?.()
    }
  }, [])

  const isRTL = locale === "ar"
  const [Previous, Next] = isRTL ? [ChevronRight, ChevronLeft] : [ChevronLeft, ChevronRight]
  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex justify-end" onClick={onClose}>
      <div
        ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} dir={isRTL ? "rtl" : "ltr"}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") onClose() }}
        className="bg-white w-full max-w-2xl h-full overflow-y-auto p-5 sm:p-6 outline-none"
      >
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-extrabold text-gray-900">{title}</h2>
            {result && <p className="text-sm text-gray-500">{result.meta.total} {t("طلب", "orders")}</p>}
          </div>
          <button onClick={onClose} aria-label={t("إغلاق", "Close")} className="p-2 rounded-lg hover:bg-gray-100 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        {error ? (
          <div role="alert" className="p-4 rounded-2xl bg-red-50 border border-red-200 text-sm text-red-700 flex justify-between gap-3">
            {error}
            <button onClick={load} className="font-bold underline cursor-pointer">{t("إعادة المحاولة", "Try again")}</button>
          </div>
        ) : !result ? (
          <div role="status" className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-gray-400" /></div>
        ) : result.data.length ? (
          <div className={loading ? "opacity-50" : ""}><OrderLines orders={result.data} onChanged={load} /></div>
        ) : <Empty />}
        {result && result.meta.totalPages > 1 && (
          <div className="flex items-center justify-center gap-4 mt-4 text-sm">
            <button disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} aria-label={t("السابق", "Previous")} className="p-2 rounded-lg border border-gray-200 disabled:opacity-40 cursor-pointer"><Previous className="w-4 h-4" /></button>
            <span className="tabular-nums">{page} / {result.meta.totalPages}</span>
            <button disabled={page >= result.meta.totalPages || loading} onClick={() => setPage(page + 1)} aria-label={t("التالي", "Next")} className="p-2 rounded-lg border border-gray-200 disabled:opacity-40 cursor-pointer"><Next className="w-4 h-4" /></button>
          </div>
        )}
      </div>
    </div>
  )
}
