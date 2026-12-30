"use client"
import { motion } from "framer-motion"
import { useParams } from "next/navigation"
import {
  ShoppingCart,
  Store,
  User,
  Clock,
  CalendarDays,
  Receipt,
  Search,
  Loader2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Timer,
  UserCheck,
} from "lucide-react"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { orderService } from "@/services/orderService"
import { areaService } from "@/services/areaService"
import { storeService } from "@/services/storeService"
import { OrderFilters, OrderItem, OrderStage, OrderStatusOption } from "@/types/order"
import { AreaItem } from "@/types/area"
import { StoreItem } from "@/types/store"
import { useAppSelector } from "@/redux/hooks"
import { selectCurrentUser } from "@/redux/features/auth/authSelectors"
import OrderDetailsModal from "@/components/orders/OrderDetailsModal"
import ElapsedTime from "@/components/orders/ElapsedTime"
import { formatOrderDateTime, getStatusMeta, Locale, stageLabels } from "@/components/orders/orderPresentation"

/** New orders reach the backend within 15 seconds, so the list is refreshed as often */
const REFRESH_MS = 15000

const OrdersView = () => {
  const params = useParams()
  const locale: Locale =
    (typeof params?.locale === "string" && (params.locale === "ar" || params.locale === "en") && params.locale) ||
    (Array.isArray(params?.locale) && (params?.locale[0] === "ar" || params?.locale[0] === "en") && params?.locale[0]) ||
    "en"

  const currentUser = useAppSelector(selectCurrentUser)

  const title = locale === "ar" ? "الطلبات" : "Orders"

  const [orders, setOrders] = useState<OrderItem[]>([])
  const [totalOrders, setTotalOrders] = useState(0)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isIncomplete, setIsIncomplete] = useState(false)
  const [isStale, setIsStale] = useState(false)

  // Filters
  const [search, setSearch] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [stageFilter, setStageFilter] = useState("all")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  const [sort, setSort] = useState("date-DESC")
  const [statusFilter, setStatusFilter] = useState("all")
  const [selectedAreaId, setSelectedAreaId] = useState("all")
  const [selectedStoreId, setSelectedStoreId] = useState("all")

  // Options
  const [areas, setAreas] = useState<AreaItem[]>([])
  const [stores, setStores] = useState<StoreItem[]>([])
  const [statuses, setStatuses] = useState<OrderStatusOption[]>([])

  const [selectedOrderId, setSelectedOrderId] = useState<string | number | null>(null)
  const latestRequest = useRef(0)

  useEffect(() => {
    orderService.getOrderStatuses().then(setStatuses).catch(() => {
      // The filter then only offers "all"; the list itself still works
    })
  }, [])

  // Wait until typing stops instead of sending a request per keystroke
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 400)
    return () => clearTimeout(timer)
  }, [search])

  // Load areas & stores options if actor is Operation Manager or Area Manager
  useEffect(() => {
    let isMounted = true
    if (currentUser?.role === "OPERATION_MANAGER" || currentUser?.role === "AREA_MANAGER") {
      Promise.all([areaService.listAreas(), storeService.listStores()])
        .then(([areaList, storeList]) => {
          if (isMounted) {
            setAreas(areaList)
            setStores(storeList)
          }
        })
        .catch(() => {
          // ignore
        })
    }
    return () => {
      isMounted = false
    }
  }, [currentUser])

  // Filter stores according to selected area
  const availableStores = useMemo(() => {
    if (currentUser?.role === "AREA_MANAGER") {
      return stores.filter((s) => s.areaId === currentUser.areaId)
    }
    if (selectedAreaId !== "all") {
      return stores.filter((s) => s.areaId === selectedAreaId)
    }
    return stores
  }, [stores, selectedAreaId, currentUser])

  // Fetch orders from API
  const fetchOrders = useCallback(async ({ silent = false } = {}) => {
    const request = ++latestRequest.current
    if (!silent) {
      setLoading(true)
      setLoadError(null)
    }
    try {
      const [orderby, order] = sort.split("-") as [OrderFilters["orderby"], OrderFilters["order"]]
      const res = await orderService.listOrders({
        page,
        limit: 20,
        status: statusFilter === "all" ? undefined : statusFilter,
        stage: stageFilter === "all" ? undefined : stageFilter,
        search: debouncedSearch || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        orderby,
        order,
        areaId: selectedAreaId === "all" ? undefined : selectedAreaId,
        storeId: selectedStoreId === "all" ? undefined : selectedStoreId,
      })

      if (request !== latestRequest.current) return // a newer request replaced this one
      setLoadError(null)
      setIsStale(false)
      setOrders(res.data)
      setIsIncomplete(res.meta.complete === false)
      setTotalOrders(res.meta.total)
      setTotalPages(res.meta.totalPages || 1)
    } catch (e) {
      if (request !== latestRequest.current) return
      if (silent) {
        setIsStale(true) // keep showing the last orders, and say so
        return
      }
      setLoadError((e as Error).message)
      setOrders([])
    } finally {
      if (request === latestRequest.current) setLoading(false)
    }
  }, [page, statusFilter, stageFilter, debouncedSearch, dateFrom, dateTo, sort, selectedAreaId, selectedStoreId])

  useEffect(() => {
    fetchOrders()
  }, [fetchOrders])

  // Not while a full load is running: a silent request would replace it
  useEffect(() => {
    if (loading) return
    const timer = setInterval(() => {
      if (!document.hidden) fetchOrders({ silent: true })
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [fetchOrders, loading])

  return (
    <div className="min-h-screen p-4 sm:p-6 md:p-8" style={{ backgroundImage: "url('/background.jpg')", backgroundRepeat: "repeat" }}>
      <OrderDetailsModal
        orderId={selectedOrderId}
        onClose={() => setSelectedOrderId(null)}
        onChanged={() => fetchOrders({ silent: true })}
        locale={locale}
        statuses={statuses}
      />
      <div className="max-w-[1200px] mx-auto">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          className="mb-6 sm:mb-8"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <motion.h2
              initial={{ opacity: 0, x: -30 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, delay: 0.2, ease: "easeOut" }}
              className="flex items-center gap-3 text-gray-900 font-extrabold text-2xl sm:text-3xl rounded-xl"
            >
              <motion.span
                initial={{ scale: 0, rotate: -180 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ duration: 0.8, delay: 0.3, ease: "easeOut" }}
                className="inline-flex items-center justify-center w-10 h-10 rounded-xl"
                style={{ background: "linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)" }}
              >
                <ShoppingCart className="text-white" size={22} />
              </motion.span>
              {title}
            </motion.h2>

            <div className="text-sm font-semibold text-gray-500 bg-white px-4 py-2 rounded-xl border border-gray-100 shadow-sm">
              {locale === "ar" ? "إجمالي الطلبات المسجلة:" : "Total Scoped Orders:"}{" "}
              <span className="font-extrabold text-indigo-600">{loadError ? "-" : totalOrders}</span>
            </div>
          </div>
        </motion.div>

        {/* Filter Bar */}
        <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-100 mb-6 flex flex-wrap gap-3 items-center justify-between">
          {/* Search */}
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 rtl:left-auto rtl:right-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
              placeholder={locale === "ar" ? "ابحث برقم الطلب أو العميل..." : "Search order # or customer..."}
              className="w-full h-10 pl-9 rtl:pl-3 rtl:pr-9 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white text-gray-500 placeholder:text-gray-500"
            />
          </div>

          <div className="flex flex-wrap gap-2.5 items-center w-full sm:w-auto text-gray-500 placeholder:text-gray-500">
            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="h-10 max-w-full px-3 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              <option value="all">{locale === "ar" ? "كل الحالات" : "All Statuses"}</option>
              {statuses.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {getStatusMeta(s.slug, statuses)[locale]}
                </option>
              ))}
            </select>

            {/* Local stage filter */}
            <select
              value={stageFilter}
              aria-label={locale === "ar" ? "مرحلة التشغيل" : "Local stage"}
              onChange={(e) => {
                setStageFilter(e.target.value)
                setPage(1)
              }}
              className="h-10 max-w-full px-3 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              <option value="all">{locale === "ar" ? "كل المراحل" : "All stages"}</option>
              {(Object.keys(stageLabels) as OrderStage[]).map((stage) => (
                <option key={stage} value={stage}>
                  {stageLabels[stage][locale]}
                </option>
              ))}
            </select>

            {/* Date range */}
            {[
              { value: dateFrom, set: setDateFrom, max: dateTo, min: "", label: locale === "ar" ? "من" : "From" },
              { value: dateTo, set: setDateTo, max: "", min: dateFrom, label: locale === "ar" ? "إلى" : "To" },
            ].map((field) => (
              <label key={field.label} className="flex items-center gap-1.5 text-xs">
                {field.label}
                <input
                  type="date"
                  value={field.value}
                  min={field.min || undefined}
                  max={field.max || undefined}
                  onChange={(e) => {
                    field.set(e.target.value)
                    setPage(1)
                  }}
                  className="h-10 px-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
                />
              </label>
            ))}

            {/* Sorting */}
            <select
              value={sort}
              aria-label={locale === "ar" ? "الترتيب" : "Sort"}
              onChange={(e) => {
                setSort(e.target.value)
                setPage(1)
              }}
              className="h-10 max-w-full px-3 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              <option value="date-DESC">{locale === "ar" ? "الأحدث أولاً" : "Newest first"}</option>
              <option value="date-ASC">{locale === "ar" ? "الأقدم أولاً" : "Oldest first"}</option>
              <option value="total-DESC">{locale === "ar" ? "الأعلى قيمة" : "Highest total"}</option>
              <option value="total-ASC">{locale === "ar" ? "الأقل قيمة" : "Lowest total"}</option>
            </select>

            {/* Area Filter (for Operation Manager) */}
            {currentUser?.role === "OPERATION_MANAGER" && (
              <select
                value={selectedAreaId}
                onChange={(e) => {
                  setSelectedAreaId(e.target.value)
                  setSelectedStoreId("all")
                  setPage(1)
                }}
                className="h-10 max-w-full px-3 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
              >
                <option value="all">{locale === "ar" ? "كل المناطق" : "All Areas"}</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}

            {/* Store Filter (for Operation Manager or Area Manager) */}
            {(currentUser?.role === "OPERATION_MANAGER" || currentUser?.role === "AREA_MANAGER") && (
              <select
                value={selectedStoreId}
                onChange={(e) => {
                  setSelectedStoreId(e.target.value)
                  setPage(1)
                }}
                className="h-10 max-w-full px-3 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
              >
                <option value="all">{locale === "ar" ? "كل الفروع" : "All Branches"}</option>
                {availableStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {isStale && !loadError && (
          <div role="status" className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800">
            {locale === "ar"
              ? "تعذر تحديث القائمة. تظهر آخر طلبات تم تحميلها، وستُعاد المحاولة تلقائياً."
              : "The list could not be refreshed. These are the last loaded orders; it will try again automatically."}
          </div>
        )}

        {isIncomplete && (
          <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800">
            {locale === "ar"
              ? "عدد الطلبات تجاوز حد المزامنة، لذلك لا تظهر الطلبات الأقدم."
              : "There are more orders than the sync limit, so the oldest ones are not included."}
          </div>
        )}

        {/* Orders Grid / Cards */}
        {loading ? (
          <div className="flex flex-col items-center justify-center p-16 bg-white rounded-3xl shadow-sm border border-gray-100">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-600 mb-3" />
            <div className="text-gray-500 text-sm">{locale === "ar" ? "جارٍ جلب الطلبات..." : "Loading orders..."}</div>
          </div>
        ) : loadError ? (
          <div role="alert" className="flex flex-col items-center justify-center p-16 bg-white rounded-3xl shadow-sm border border-red-100 text-center">
            <AlertCircle className="w-10 h-10 text-red-400 mb-2" />
            <div className="text-gray-700 font-bold mb-1">
              {locale === "ar" ? "تعذر تحميل الطلبات" : "Could not load orders"}
            </div>
            <div className="text-gray-500 text-xs mb-4">{loadError}</div>
            <button
              onClick={() => fetchOrders()}
              className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold cursor-pointer"
            >
              {locale === "ar" ? "إعادة المحاولة" : "Try again"}
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-16 bg-white rounded-3xl shadow-sm border border-gray-100 text-center">
            <AlertCircle className="w-10 h-10 text-gray-300 mb-2" />
            <div className="text-gray-700 font-bold mb-1">{locale === "ar" ? "لا توجد طلبات مطابقة" : "No orders found"}</div>
            <div className="text-gray-400 text-xs">
              {locale === "ar" ? "تأكد من الصلاحيات أو جرب تغيير معايير الفلترة" : "Check permissions or adjust filters"}
            </div>
          </div>
        ) : (
          <>
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.3, ease: "easeOut" }}
              className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8"
            >
              {orders.map((o, idx) => {
                const meta = getStatusMeta(o.status, statuses)
                const { date, time } = formatOrderDateTime(o.date)

                return (
                  <motion.div
                    key={o.id}
                    initial={{ opacity: 0, y: 30, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: 0.4, delay: 0.03 * idx, ease: "easeOut" }}
                    whileHover={{ y: -3, scale: 1.01, transition: { duration: 0.2 } }}
                    className="bg-white rounded-2xl shadow-md hover:shadow-xl border border-gray-100 p-4 relative overflow-hidden cursor-pointer"
                    onClick={() => {
                      setSelectedOrderId(o.id)
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="flex items-center justify-center w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 shrink-0">
                          <Receipt size={22} />
                        </div>
                        <div className="min-w-0">
                          <div className="text-gray-900 font-bold text-base truncate">
                            #{o.orderNumber || o.id}
                          </div>
                          <div
                            className={`mt-1.5 inline-flex items-center gap-1.5 border rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${meta.className}`}
                          >
                            <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
                            {meta[locale]}
                          </div>
                          {o.local && (
                            <div className="mt-1.5 ms-1 inline-flex items-center border rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-indigo-50 text-indigo-700 border-indigo-200">
                              {stageLabels[o.local.stage][locale]}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="text-end text-xs text-gray-500 space-y-1">
                        <div className="flex items-center gap-1 justify-end">
                          <Clock size={12} className="text-gray-400" />
                          <span className="text-gray-800 font-medium">{time}</span>
                        </div>
                        <div className="flex items-center gap-1 justify-end text-gray-400">
                          <CalendarDays size={12} />
                          <span>{date}</span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {/* Branch */}
                      <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5 min-w-0">
                        <Store size={14} className="text-cyan-600 shrink-0" />
                        <div className="text-xs text-gray-700 truncate font-medium">
                          {o.storeName || o.externalBranchName || (locale === "ar" ? "فرع غير محدد" : "Branch not set")}
                        </div>
                      </div>

                      {/* Customer */}
                      <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5 min-w-0">
                        <User size={14} className="text-indigo-600 shrink-0" />
                        <div className="text-xs text-gray-700 truncate font-medium">
                          {o.customer?.name || "-"}
                        </div>
                      </div>

                      {/* Total */}
                      <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5 min-w-0">
                        <CreditCard size={14} className="text-emerald-600 shrink-0" />
                        <div className="text-xs font-bold text-gray-900 truncate font-mono">
                          {o.total} <span className="text-[10px] text-gray-500 font-normal">{o.currency || "EGP"}</span>
                        </div>
                      </div>
                    </div>

                    {o.local && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
                        <span className="inline-flex items-center gap-1.5">
                          <UserCheck size={13} className="text-gray-400" />
                          {o.local.assignedEmployee?.name || (locale === "ar" ? "غير معيّن" : "Unassigned")}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Timer size={13} className="text-gray-400" />
                          {o.local.deliveredAt
                            ? locale === "ar" ? "من الاستلام للتوصيل:" : "Received to delivered:"
                            : locale === "ar" ? "منذ الاستلام:" : "Since received:"}
                          <ElapsedTime start={o.local.receivedAt} end={o.local.deliveredAt} locale={locale} />
                        </span>
                      </div>
                    )}
                  </motion.div>
                )
              })}
            </motion.div>

            {/* Pagination Controls */}
            {/* Pagination Controls */}
            {totalPages > 1 && (
              <div
                dir="ltr"
                className="flex items-center justify-center gap-3 bg-white p-4 rounded-2xl border border-gray-100 shadow-sm max-w-sm mx-auto"
              >
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-2 rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft size={18} />
                </button>

                <div
                  dir={locale === "ar" ? "rtl" : "ltr"}
                  className="text-sm font-semibold text-gray-700"
                >
                  {locale === "ar" ? `صفحة ${page} من ${totalPages}` : `Page ${page} of ${totalPages}`}
                </div>

                <button
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="p-2 rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default OrdersView
