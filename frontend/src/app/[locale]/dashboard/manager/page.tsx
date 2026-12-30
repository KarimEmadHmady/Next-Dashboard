"use client"
import { useEffect, useState, useMemo, useCallback } from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { FiMapPin, FiLayers, FiShoppingCart, FiUsers, FiUserCheck, FiHome } from "react-icons/fi"
import { UserPlus, CalendarDays, Clock, Store, User } from "lucide-react"
import {  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar } from 'recharts'
import OutOfCoverageChart from "@/components/ui/OutOfCoverageChart"
import { motion } from "framer-motion"
import { userService } from "@/services/userService"
import { areaService } from "@/services/areaService"
import { storeService } from "@/services/storeService"
import { orderService } from "@/services/orderService"
import { AreaItem } from "@/types/area"
import { OrderAnalytics, OrderCountRow, OrderItem } from "@/types/order"
import OrderDetailsModal from "@/components/orders/OrderDetailsModal"
import { formatDuration, formatOrderDateTime, getStatusMeta, Locale } from "@/components/orders/orderPresentation"
import UserModal from "@/components/common/UserModal"

type CityData = {
  id: number
  name: { ar: string; en: string }
  coordinates: { lat: number; lng: number }
  orders: number
  percentage: number
  color: string
  region: { ar: string; en: string }
}

const stats = [
  {
    key: "areas",
    label: { ar: "المناطق", en: "Areas" },
    icon: <FiMapPin size={28} />,
    color: "#06b6d4", // Cyan-500
    href: "area-manager",
  },
  {
    key: "branches",
    label: { ar: "الفروع", en: "Branches" },
    icon: <FiLayers size={28} />,
    color: "#facc15", // Yellow-500
    href: "branch-manager",
  },
  {
    key: "orders",
    label: { ar: "الطلبات", en: "Orders" },
    icon: <FiShoppingCart size={28} />,
    color: "#a78bfa", // Purple-500
    href: "orders",
  },
  {
    key: "storeManagers",
    label: { ar: "مسؤولي الفروع", en: "Branch Responsibles" },
    icon: <FiUsers size={28} />,
    color: "#fb923c", // Orange-500
    href: "branch-responsible",
  },
  {
    key: "storeUsers",
    label: { ar: "مستخدمو الفروع", en: "Branch Users" },
    icon: <FiUserCheck size={28} />,
    color: "#f472b6", // Pink-500
    href: "branch-user",
  },
]

const statusCircles = [
  { slug: "completed", label: { ar: "مكتمل", en: "Completed" }, color: "#22c55e" },
  { slug: "processing", label: { ar: "قيد التنفيذ", en: "In Progress" }, color: "#facc15" },
  { slug: "cancelled", label: { ar: "ملغي", en: "Cancelled" }, color: "#ef4444" },
]

const operationMetrics = [
  { key: "waiting_for_assignment", ar: "الانتظار قبل التعيين", en: "Wait before assignment" },
  { key: "waiting_for_preparation", ar: "الانتظار قبل التحضير", en: "Wait before preparation" },
  { key: "preparation", ar: "مدة التحضير", en: "Preparation" },
  { key: "prepared_to_handoff", ar: "الانتظار قبل التسليم للتوصيل", en: "Wait before handoff" },
  { key: "delivery", ar: "مدة التوصيل", en: "Delivery" },
  { key: "receipt_to_delivery", ar: "من الاستلام إلى التوصيل", en: "Receipt to delivery" },
] as const

/** Last 7 days / 6 months ending today. Days without orders are real zeros: the feed is complete. */
function buildSeries(analytics: OrderAnalytics, locale: Locale) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: analytics.coverage.timezone }).format(new Date())
  const [year, month, day] = today.split("-").map(Number)
  const lang = locale === "ar" ? "ar-EG" : "en-US"
  const pick = (rows: OrderCountRow[], key: string) => rows.find((r) => r.key === key)
  const daily = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 1, day - 6 + i))
    const row = pick(analytics.orders.by_day, date.toISOString().slice(0, 10))
    return { name: date.toLocaleDateString(lang, { weekday: "short", timeZone: "UTC" }), orders: row?.orders ?? 0 }
  })
  const monthly = Array.from({ length: 6 }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 6 + i, 1))
    const row = pick(analytics.orders.by_month, date.toISOString().slice(0, 7))
    return { name: date.toLocaleDateString(lang, { month: "short", timeZone: "UTC" }), revenue: row?.revenue ?? 0 }
  })
  return { daily, monthly }
}

const ManagerView = () => {
  const params = useParams()
  const locale: "ar" | "en" =
    typeof params?.locale === "string" && (params.locale === "ar" || params.locale === "en")
      ? params.locale
      : Array.isArray(params?.locale) && (params?.locale[0] === "ar" || params?.locale[0] === "en")
        ? params?.locale[0]
        : "en"

  const [isSmallScreen, setIsSmallScreen] = useState<undefined | boolean>(undefined)
  const [open, setOpen] = useState(false)
  const fabPosition = locale === "ar" ? "left-6" : "right-6"
  const [selectedOrderId, setSelectedOrderId] = useState<string | number | null>(null)
  const [latestOrders, setLatestOrders] = useState<OrderItem[]>([])

  const [areas, setAreas] = useState<AreaItem[]>([])
  const [analytics, setAnalytics] = useState<OrderAnalytics | null>(null)
  const [ordersError, setOrdersError] = useState<string | null>(null)

  // null = not loaded, shown as "-" instead of a misleading 0
  const [counts, setCounts] = useState<Record<string, number | null>>({
    areas: null,
    branches: null,
    orders: null,
    storeManagers: null,
    storeUsers: null,
  })

  const fetchCounts = useCallback(async () => {
    try {
      const [areasList, storesList, smRes, suRes, ordersRes, analyticsRes] = await Promise.allSettled([
        areaService.listAreas(),
        storeService.listStores(),
        userService.listUsers({ role: "STORE_MANAGER" }),
        userService.listUsers({ role: "STORE_USER" }),
        orderService.listOrders({ limit: 5 }),
        orderService.getAnalytics(),
      ])

      if (areasList.status === "fulfilled") setAreas(areasList.value)

      if (ordersRes.status === "fulfilled") {
        setLatestOrders(ordersRes.value.data)
      }
      if (analyticsRes.status === "fulfilled") setAnalytics(analyticsRes.value)
      const failed = [ordersRes, analyticsRes].find((r) => r.status === "rejected")
      setOrdersError(failed ? (failed as PromiseRejectedResult).reason?.message || "Error" : null)

      setCounts((prev) => ({
        ...prev,
        areas: areasList.status === "fulfilled" ? areasList.value.length : prev.areas,
        branches: storesList.status === "fulfilled" ? storesList.value.length : prev.branches,
        orders: ordersRes.status === "fulfilled" ? ordersRes.value.meta.total : prev.orders,
        storeManagers: smRes.status === "fulfilled" ? smRes.value.meta.total : prev.storeManagers,
        storeUsers: suRes.status === "fulfilled" ? suRes.value.meta.total : prev.storeUsers,
      }))
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    fetchCounts()
  }, [fetchCounts])

  useEffect(() => {
    const checkScreen = () => setIsSmallScreen(window.innerWidth <= 500)
    checkScreen()
    window.addEventListener("resize", checkScreen)
    return () => window.removeEventListener("resize", checkScreen)
  }, [])

  const small = isSmallScreen === true

  const series = useMemo(() => (analytics ? buildSeries(analytics, locale) : null), [analytics, locale])

  // Orders per area, only for areas that have coordinates
  const mapCities = useMemo<CityData[]>(() => {
    if (!analytics) return []
    const colors = ["#06b6d4", "#f59e0b", "#8b5cf6", "#ef4444", "#10b981", "#3b82f6"]
    return areas
      .filter((a) => a.lat !== null && a.lng !== null)
      .map((a, idx) => {
        const orders = analytics.orders.by_area.find((r) => r.key === a.id)?.orders ?? 0
        return {
          id: idx + 1,
          name: { ar: a.name, en: a.name },
          coordinates: { lat: Number(a.lat), lng: Number(a.lng) },
          orders,
          percentage: analytics.orders.total ? Math.round((orders / analytics.orders.total) * 100) : 0,
          color: colors[idx % colors.length],
          region: { ar: a.name, en: a.name },
        }
      })
  }, [analytics, areas])

  return (
    <>
      <style jsx global>{`
        html {
          scrollbar-color: #66c7c7 transparent; 
          scrollbar-width: thin;
        }
        body {
          background-image: url('/background.jpg');
          background-repeat: repeat;
        }
        ::-webkit-scrollbar {
          width: 10px;
          background: url('/background.jpg') repeat;
        }
        ::-webkit-scrollbar-thumb {
          background: #66c7c7;
          border-radius: 8px;
        }
        ::-webkit-scrollbar-track {
          background: url('/background.jpg') repeat;
        }
      `}</style>
      <div className="min-h-screen  p-4 sm:p-6 md:p-8" style={{ backgroundImage: "url('/background.jpg')", backgroundRepeat: 'repeat' }}>
        <div className="max-w-[1200px] mx-auto">
          <motion.h2
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: "easeOut" }}
            className={`flex items-center gap-3 font-extrabold text-gray-900 mb-${small ? "6" : "8"} text-${small ? "2xl" : "3xl"}`}
          >
            <motion.div
              initial={{ scale: 0, rotate: -180 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ duration: 0.8, delay: 0.2, ease: "easeOut" }}
            >
              <FiHome className="inline align-middle text-blue-600" />
            </motion.div>
            {locale === "ar" ? "نظرة عامة على الداشبورد" : "Dashboard Overview"}
          </motion.h2>

          {ordersError && (
            <div role="alert" className="mb-6 p-4 rounded-2xl bg-red-50 border border-red-200 text-sm text-red-700 flex flex-wrap items-center justify-between gap-3">
              <span>
                {locale === "ar" ? "تعذر تحميل بيانات الطلبات:" : "Could not load order data:"} {ordersError}
              </span>
              <button onClick={fetchCounts} className="font-bold underline cursor-pointer">
                {locale === "ar" ? "إعادة المحاولة" : "Try again"}
              </button>
            </div>
          )}

          {/* Stats Cards */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: "easeOut" }}
            className={`grid ${small ? "grid-cols-1 gap-4" : "sm:grid-cols-2 md:grid-cols-5 gap-6"} w-full mb-${small ? "6" : "8"}`}
          >
            {stats.map((stat, idx) => (
              <motion.div
                key={idx}
                initial={{ opacity: 0, y: 30, scale: 0.8 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ 
                  duration: 0.6, 
                  delay: idx * 0.1, 
                  ease: "easeOut",
                  type: "spring",
                  stiffness: 100
                }}
                whileHover={{ 
                  scale: 1.05,
                  y: -5,
                  transition: { duration: 0.2 }
                }}
              >
                <Link
                  href={`/${locale}/dashboard/${stat.href}`}
                  className={`flex items-center bg-white rounded-2xl shadow-lg hover:shadow-xl transition-all duration-300 cursor-pointer w-full ${small ? "max-w-[300px] mx-auto p-5 gap-3" : "p-6 gap-4"}`}
                  style={{ textDecoration: "none" }}
                >
                <div
                  className={`flex items-center justify-center rounded-full text-white shrink-0 ${small ? "w-12 h-12 text-xl" : "w-16 h-16 text-3xl"}`}
                  style={{ background: stat.color }}
                >
                  {stat.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <div
                    className={`font-extrabold text-gray-900 truncate ${small ? "text-2xl" : "3xl"}`}
                  >
                    {counts[stat.key] ?? "-"}
                  </div>
                                <div className={`text-gray-600 truncate ${small ? "text-sm" : "base"}`}>
                  {stat.label[locale]}
                </div>
              </div>
                </Link>
              </motion.div>
            ))}
          </motion.div>

          {/* Statistical Circles Section */}
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.3, ease: "easeOut" }}
            className={`grid ${small ? "grid-cols-1 gap-6" : "grid-cols-10 gap-6"} mb-8`}
          >
            {/* Progress Circles - 70% width */}
            <motion.div 
              initial={{ opacity: 0, x: -50 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, delay: 0.4, ease: "easeOut" }}
              className={`bg-white rounded-2xl shadow-lg ${small ? "p-5" : "p-8"} ${small ? "col-span-1" : "col-span-7"}`}
            >
            <h3 className="text-lg font-bold text-gray-900 mb-4">
                {locale === "ar" ? "الإيرادات الشهرية (بدون الملغي والمسترد والفاشل)" : "Monthly Revenue (excl. cancelled, refunded, failed)"}
              </h3>
              <ResponsiveContainer width="100%" height={small ? 200 : 250}>
                <AreaChart data={series?.monthly ?? []}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis 
                    dataKey="name" 
                    tick={{ fontSize: 12, fill: '#6b7280' }}
                    axisLine={{ stroke: '#e5e7eb' }}
                  />
                  <YAxis 
                    tick={{ fontSize: 12, fill: '#6b7280' }}
                    axisLine={{ stroke: '#e5e7eb' }}
                    allowDecimals={false}
                  />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: 'white', 
                      border: '1px solid #e5e7eb',
                      borderRadius: '8px',
                      boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
                    }}
                    formatter={(value: any) => [`${value} L.E`, locale === "ar" ? "الإيرادات" : "Revenue"]}
                  />
                  <Area 
                    type="monotone" 
                    dataKey="revenue" 
                    stroke="#3b82f6" 
                    fill="#3b82f6" 
                    fillOpacity={0.3}
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </motion.div>

            {/* Out of Coverage Chart - 30% width */}
            <motion.div 
              initial={{ opacity: 0, x: 50 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, delay: 0.5, ease: "easeOut" }}
              className={`${small ? "col-span-1 w-full mt-4" : "col-span-3"} p-0`}
            >
              {/* Map Title */}
            <div className="bg-teal-100 h-full flex flex-col pt-2 rounded-[20px] ">
              <div className="mb-4 text-center">
                <h3 className="text-lg font-bold text-gray-900 mb-1">
                  {locale === "ar" ? "خريطة توزيع المناطق والفروع" : "Areas & Branches Distribution"}
                </h3>
                <p className="text-sm text-gray-600">
                  {locale === "ar" ? "المواقع الجغرافية الحية من قاعدة البيانات" : "Live geographical locations from backend"}
                </p>
              </div>
              {analytics && mapCities.length === 0 ? (
                <p className="flex-1 flex items-center justify-center p-6 text-center text-sm text-gray-600">
                  {locale === "ar"
                    ? "لا توجد إحداثيات للمناطق في ووردبريس لعرضها على الخريطة"
                    : "WordPress has no area coordinates to show on the map"}
                </p>
              ) : (
                <OutOfCoverageChart key={analytics ? "ready" : "loading"} cities={mapCities} locale={locale} />
              )}
            </div>
            </motion.div>
          </motion.div>

          {/* Charts Section */}
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.6, ease: "easeOut" }}
            className={`grid ${small ? "grid-cols-1 gap-6" : "grid-cols-2 gap-8"} mb-8`}
          >
            {/* Monthly Revenue Chart */}
            <motion.div 
              initial={{ opacity: 0, x: -50 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, delay: 0.7, ease: "easeOut" }}
              className="bg-white rounded-2xl shadow-lg p-6"
            >

            <h3 className="text-lg font-bold text-gray-900 mb-4">
                {locale === "ar" ? "حالة الطلبات" : "Order Status"}
              </h3>
              <div className="flex flex-wrap justify-center gap-8 mt-0 sm:mt-15">
                {statusCircles.map((stat, idx) => {
                  const count = analytics?.orders.by_status.find((r) => r.key === stat.slug)?.orders ?? 0
                  const percent = analytics?.orders.total ? Math.round((count / analytics.orders.total) * 100) : null
                  const radius = small ? 35 : 45
                  const stroke = small ? 6 : 8
                  const normalizedRadius = radius - stroke / 2
                  const circumference = normalizedRadius * 2 * Math.PI
                  const offset = circumference - ((percent ?? 0) / 100) * circumference

                  return (
                    <div
                      key={idx}
                      className={`flex flex-col items-center ${small ? "min-w-[100px] max-w-[120px] mx-auto" : "min-w-[120px] max-w-[150px]"}`}
                    >
                      <svg width={radius * 2} height={radius * 2}>
                        <circle
                          stroke="#e5e7eb" // Gray-200
                          fill="none"
                          strokeWidth={stroke}
                          cx={radius}
                          cy={radius}
                          r={normalizedRadius}
                        />
                        <circle
                          stroke={stat.color}
                          fill="none"
                          strokeWidth={stroke}
                          strokeLinecap="round"
                          cx={radius}
                          cy={radius}
                          r={normalizedRadius}
                          strokeDasharray={circumference}
                          strokeDashoffset={offset}
                          style={{ transition: "stroke-dashoffset 1.2s cubic-bezier(.4,2,.6,1)" }}
                        />
                        <text
                          x="50%"
                          y="50%"
                          textAnchor="middle"
                          dy="0.3em"
                          fontSize={small ? 18 : 20}
                          fontWeight="bold"
                          fill={stat.color}
                        >
                          {percent === null ? "-" : `${percent}%`}
                        </text>
                      </svg>
                      <span
                        className={`font-semibold mt-2 text-gray-700`}
                        style={{ color: stat.color, fontSize: small ? 14 : 16 }}
                      >
                        {stat.label[locale]}
                      </span>


                        
                    </div>
                  )
                })}
              </div>
            </motion.div>

            {/* Weekly Orders Chart */}
            <motion.div 
              initial={{ opacity: 0, x: 50 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, delay: 0.8, ease: "easeOut" }}
              className="bg-white rounded-2xl shadow-lg p-6"
            >
              <h3 className="text-lg font-bold text-gray-900 mb-4">
                {locale === "ar" ? "الطلبات آخر 7 أيام" : "Orders, last 7 days"}
              </h3>
              <ResponsiveContainer width="100%" height={small ? 200 : 250}>
                <BarChart data={series?.daily ?? []}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis 
                    dataKey="name" 
                    tick={{ fontSize: 12, fill: '#6b7280' }}
                    axisLine={{ stroke: '#e5e7eb' }}
                  />
                  <YAxis 
                    tick={{ fontSize: 12, fill: '#6b7280' }}
                    axisLine={{ stroke: '#e5e7eb' }}
                  />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: 'white', 
                      border: '1px solid #e5e7eb',
                      borderRadius: '8px',
                      boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
                    }}
                    formatter={(value: any) => [value, locale === "ar" ? "الطلبات" : "Orders"]}
                  />
                  <Bar 
                    dataKey="orders" 
                    fill="#10b981" 
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </motion.div>
          </motion.div>

          {/* Operational times from recorded workflow timestamps */}
          {analytics && (
            <div className="bg-white rounded-2xl shadow-lg p-6 mb-8">
              <h3 className="text-lg font-bold text-gray-900">
                {locale === "ar" ? "متوسط أوقات التشغيل" : "Average operation times"}
              </h3>
              <p className="text-xs text-gray-500 mb-4">
                {locale === "ar" ? "مسجلة منذ" : "Recorded since"}{" "}
                {formatOrderDateTime(analytics.coverage.tracking_started_at).date}
              </p>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {operationMetrics.map((metric) => {
                  const value = analytics.operations.metrics[metric.key]
                  return (
                    <div key={metric.key} className="p-4 rounded-xl border border-gray-200">
                      <div className="text-xs text-gray-500">{metric[locale]}</div>
                      <div className="text-xl font-extrabold text-gray-900 mt-1">
                        {value.sample_size
                          ? formatDuration(value.average_seconds, locale)
                          : locale === "ar" ? "لا توجد بيانات" : "No data yet"}
                      </div>
                      {value.sample_size > 0 && (
                        <div className="text-xs text-gray-500">
                          {value.sample_size} {locale === "ar" ? "طلب" : "orders"}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Latest Orders Cards (vertical) */}
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.9, ease: "easeOut" }}
            className={`bg-white rounded-2xl shadow-lg ${small ? "max-w-[300px] mx-auto p-5" : "p-8"}`}
          >
            <div className={`font-extrabold mb-4 text-gray-900 ${small ? "text-xl" : "2xl"}`}>
              {locale === "ar" ? "أحدث الطلبات" : "Latest Orders"}
            </div>
            <div className="flex flex-col gap-3">
              {latestOrders.length === 0 ? (
                <div className="p-6 text-center text-sm text-gray-500 bg-gray-50 rounded-xl">
                  {locale === "ar" ? "لا توجد طلبات مسجلة حالياً" : "No recent orders"}
                </div>
              ) : (
                latestOrders.map((order: OrderItem) => {
                  const meta = getStatusMeta(order.status)
                  const { date: fDate, time: fTime } = formatOrderDateTime(order.date)

                  return (
                    <div
                      key={order.id}
                      className="border border-gray-200 rounded-xl p-4 hover:shadow-md transition cursor-pointer"
                      onClick={() => {
                        setSelectedOrderId(order.id)
                      }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-gray-900 font-bold text-base truncate">
                            #{order.orderNumber || order.id}
                          </div>
                          <div
                            className={`mt-1.5 inline-flex items-center gap-2 border rounded-full px-2 py-0.5 text-[10px] font-medium ${meta.className}`}
                          >
                            <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
                            {meta[locale]}
                          </div>
                        </div>
                        <div className="text-end text-xs text-gray-500">
                          <div>
                            {locale === "ar" ? "الوقت" : "Time"}:{" "}
                            <span className="text-gray-800 font-medium">{fTime}</span>
                          </div>
                          <div className="mt-1">
                            {locale === "ar" ? "التاريخ" : "Date"}:{" "}
                            <span className="text-gray-800 font-medium">{fDate}</span>
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div className="flex items-center gap-2 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5">
                          <Store size={14} className="text-cyan-600 shrink-0" />
                          <div className="text-xs text-gray-700 truncate">
                            {order.storeName || order.externalBranchName || (locale === "ar" ? "فرع غير محدد" : "Branch not set")}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5">
                          <User size={14} className="text-indigo-600 shrink-0" />
                          <div className="text-xs text-gray-700 truncate">
                            {order.customer?.name || "-"}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 bg-gray-50 border border-gray-100 rounded-xl px-2.5 py-1.5">
                          <div className="text-xs text-gray-700 truncate font-semibold font-mono">
                            {order.total}{" "}
                            <span className="text-[10px] text-gray-500 font-normal">
                              {order.currency || "L.E"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </motion.div>
          {/* زر إضافة مستخدم جديد (صغير + أيقونة) */}
          <div className="w-full flex justify-center mt-12 mb-8">
            <button
              onClick={() => setOpen(true)}
              className="w-full max-w-md bg-secondary hover:bg-primary text-white font-bold py-2 px-4 rounded-lg text-base shadow-lg transition-all duration-200 flex items-center justify-center gap-2"
            >
              <UserPlus size={20} />
              {locale === "ar" ? "إضافة مستخدم جديد" : "Add New User"}
            </button>
          </div>
          {/* زر عائم دائري */}
          <button
            onClick={() => setOpen(true)}
            className={`fixed bottom-6 ${fabPosition} z-50 bg-secondary hover:bg-primary text-white rounded-full shadow-lg w-14 h-14 flex items-center justify-center transition-all duration-200 border-4 border-white`}
            aria-label={locale === "ar" ? "إضافة مستخدم جديد" : "Add New User"}
          >
            <UserPlus size={28} />
          </button>
          <UserModal
            open={open}
            onClose={() => setOpen(false)}
            defaultRole="AREA_MANAGER"
            onSuccess={() => {
              fetchCounts()
            }}
          />
          <OrderDetailsModal
            orderId={selectedOrderId}
            onClose={() => setSelectedOrderId(null)}
            onChanged={fetchCounts}
            locale={locale}
          />
        </div>
      </div>
    </>
  )
}

export default ManagerView
