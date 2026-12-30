"use client"
import { ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { FiX } from "react-icons/fi"
import {
  AlertCircle, Bike, ChefHat, Clock, Home, Loader2, Mail, Package, Phone, Receipt, RefreshCw,
  StickyNote, Store, Timer, User, Wallet,
} from "lucide-react"
import { orderService } from "@/services/orderService"
import { OrderDetails, OrderPerson, OrderStatusOption, OrderTimelineEvent } from "@/types/order"
import ElapsedTime from "./ElapsedTime"
import {
  formatOrderDateTime, getEventLabel, getFulfillmentLabel, getStatusMeta, Locale, stageLabels,
} from "./orderPresentation"

interface Props {
  orderId: string | number | null
  onClose: () => void
  /** Called after a successful change so the parent can refresh its list */
  onChanged?: () => void
  locale: Locale
  statuses?: OrderStatusOption[]
}

const inputClass =
  "h-10 px-3 rounded-xl border border-gray-200 text-sm text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
const buttonClass =
  "h-10 px-4 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="bg-gray-50 p-5 rounded-2xl border border-gray-100 space-y-3">
      <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-sm flex items-start justify-between gap-3">
      <span className="font-semibold text-gray-500 shrink-0">{label}</span>
      <span className="text-gray-900 text-end min-w-0 break-words">{children}</span>
    </div>
  )
}

export default function OrderDetailsModal({ orderId, onClose, onChanged, locale, statuses = [] }: Props) {
  const isRTL = locale === "ar"
  const t = (ar: string, en: string) => (isRTL ? ar : en)

  const [order, setOrder] = useState<OrderDetails | null>(null)
  const [events, setEvents] = useState<OrderTimelineEvent[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [employees, setEmployees] = useState<OrderPerson[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [employeeId, setEmployeeId] = useState("")
  const [courierId, setCourierId] = useState("")
  const [nextStatus, setNextStatus] = useState("")
  const [statusReason, setStatusReason] = useState("")
  const [note, setNote] = useState("")
  const noteKey = useRef("")

  // Ignores answers that arrive after another order was opened
  const currentId = useRef(orderId)
  currentId.current = orderId

  const load = useCallback(async () => {
    if (orderId === null) return
    setLoadError(null)
    try {
      const details = await orderService.getOrderById(orderId)
      const [timeline, people] = await Promise.all([
        orderService.getOrderTimeline(orderId),
        details.actions.assign || details.actions.startDelivery ? orderService.getEligibleEmployees(orderId) : [],
      ])
      if (currentId.current !== orderId) return
      setOrder(details)
      setEvents(timeline.timeline)
      setNextCursor(timeline.pagination.next_cursor)
      setEmployees(people)
    } catch (e) {
      if (currentId.current === orderId) setLoadError((e as Error).message)
    }
  }, [orderId])

  useEffect(() => {
    setOrder(null)
    setEvents([])
    setActionError(null)
    setEmployeeId("")
    setCourierId("")
    setNextStatus("")
    setStatusReason("")
    setNote("")
    noteKey.current = ""
    load()
  }, [load])

  if (orderId === null) return null

  /** Runs one change, then reloads so the screen always shows what the server stored */
  const run = async (action: () => Promise<unknown>, confirmText?: string) => {
    if (busy || (confirmText && !window.confirm(confirmText))) return false
    setBusy(true)
    setActionError(null)
    let succeeded = false
    try {
      await action()
      succeeded = true
      onChanged?.()
    } catch (e) {
      setActionError((e as Error).message)
    }
    await load()
    setBusy(false)
    return succeeded
  }

  const loadMoreEvents = async () => {
    try {
      const page = await orderService.getOrderTimeline(orderId, nextCursor)
      if (currentId.current !== orderId) return
      setEvents((prev) => [...prev, ...page.timeline])
      setNextCursor(page.pagination.next_cursor)
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  const submitNote = async () => {
    if (!noteKey.current) noteKey.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    if (await run(() => orderService.addNote(orderId, note.trim(), noteKey.current))) {
      setNote("")
      noteKey.current = ""
    }
  }

  const confirmDelivery = () =>
    run(async () => {
      const result = await orderService.completeDelivery(orderId)
      if (result.external_status_update.attempted && !result.external_status_update.success) {
        window.alert(
          t(
            "تم تسجيل التوصيل هنا، لكن لم يتم تأكيد تحديث الحالة في ووردبريس.",
            "Delivery was recorded here, but WordPress did not confirm the status update."
          )
        )
      }
    }, t("تأكيد توصيل الطلب؟", "Confirm that this order was delivered?"))

  const statusName = (slug: string) => getStatusMeta(slug, statuses)[locale]
  const money = (value: number) => `${value} ${order?.currency ?? ""}`
  const when = (value: string | null) => {
    if (!value) return "-"
    const { date, time } = formatOrderDateTime(value)
    return `${date} • ${time}`
  }
  const eventChange = (e: OrderTimelineEvent) => {
    if (e.event_type === "status_changed") {
      return [e.old_value, e.new_value].filter((v): v is string => Boolean(v)).map(statusName).join(isRTL ? " ← " : " → ")
    }
    return e.new_value || e.old_value
  }

  const renderBody = (o: OrderDetails) => {
    const { local, actions } = o
    const status = getStatusMeta(o.status, statuses)
    const hasWorkflowAction =
      actions.assign || actions.startPreparation || actions.completePreparation ||
      actions.startDelivery || actions.completeDelivery
    const amounts: [string, number | null][] = [
      [t("المجموع الفرعي", "Subtotal"), o.subtotal],
      [t("الخصم", "Discount"), o.discount],
      [t("خصم الولاء", "Loyalty discount"), o.loyaltyDiscount],
      [t("الضريبة (ضمن الأسعار)", "Tax (included in prices)"), o.tax],
      [t("رسوم التوصيل", "Delivery fee"), o.deliveryFee],
    ]

    return (
      <div className="space-y-5">
        <div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-900 flex items-center gap-2">
            <Receipt className="text-indigo-600" />
            {t("طلب رقم", "Order")} #{o.orderNumber || o.id}
          </h2>
          <div className="text-xs text-gray-500 mt-1">
            {t("تاريخ الإنشاء:", "Created:")} {when(o.date)}
          </div>
          <div className="flex flex-wrap gap-2 mt-3 text-sm font-semibold">
            <span className={`inline-flex items-center gap-2 border rounded-full px-3 py-1 ${status.className}`}>
              <span className={`w-2.5 h-2.5 rounded-full ${status.dot}`} />
              WooCommerce: {status[locale]}
            </span>
            <span className="inline-flex items-center gap-2 border rounded-full px-3 py-1 bg-indigo-50 text-indigo-700 border-indigo-200">
              {t("مرحلة التشغيل:", "Stage:")} {stageLabels[local.stage][locale]}
            </span>
          </div>
        </div>

        {actionError && (
          <div role="alert" className="sticky top-0 z-10 flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 shadow-md">
            <AlertCircle size={18} className="shrink-0 mt-0.5" />
            {actionError}
          </div>
        )}

        {/* Timers */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[
            {
              icon: <Timer size={16} className="text-indigo-600" />,
              label: t("منذ الاستلام في النظام", "Since received here"),
              start: local.receivedAt, end: local.deliveredAt,
            },
            {
              icon: <ChefHat size={16} className="text-orange-600" />,
              label: t("مدة التحضير", "Preparation time"),
              start: local.preparationStartedAt, end: local.preparationCompletedAt,
            },
            {
              icon: <Bike size={16} className="text-emerald-600" />,
              label: t("مدة التوصيل", "Delivery time"),
              start: local.deliveryStartedAt, end: local.deliveredAt,
            },
          ].map((timer) => (
            <div key={timer.label} className="p-3 rounded-2xl border border-gray-200">
              <div className="text-xs text-gray-500 flex items-center gap-1.5">{timer.icon}{timer.label}</div>
              <div className="text-lg font-bold text-gray-900 mt-1">
                <ElapsedTime start={timer.start} end={timer.end} locale={locale} />
              </div>
            </div>
          ))}
        </div>
        {local.discoverySource === "backfill" && (
          <p className="text-xs text-gray-500">
            {t(
              "هذا الطلب كان موجوداً قبل بدء المتابعة في هذا النظام، لذلك يُحسب وقت الاستلام من لحظة اكتشافه.",
              "This order existed before tracking started here, so its received time is when the system first saw it."
            )}
          </p>
        )}

        {/* Workflow */}
        <Section icon={<ChefHat size={17} className="text-orange-600" />} title={t("سير العمل", "Workflow")}>
          <Row label={t("الموظف المعيّن", "Assigned to")}>{local.assignedEmployee?.name || t("غير معيّن", "Unassigned")}</Row>
          <Row label={t("بدء التحضير", "Preparation started")}>{when(local.preparationStartedAt)}</Row>
          <Row label={t("انتهاء التحضير", "Preparation completed")}>{when(local.preparationCompletedAt)}</Row>
          <Row label={t("موظف التوصيل", "Delivery employee")}>{local.deliveryEmployee?.name || "-"}</Row>
          <Row label={t("سلّمه للتوصيل", "Handed over by")}>{local.deliveryStartedBy?.name || "-"}</Row>
          <Row label={t("بدء التوصيل", "Delivery started")}>{when(local.deliveryStartedAt)}</Row>
          <Row label={t("تم التوصيل", "Delivered")}>
            {when(local.deliveredAt)}
            {local.deliveryConfirmedBy && ` (${local.deliveryConfirmedBy.name})`}
          </Row>

          {!o.storeId && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
              {o.externalBranchId
                ? t(
                    "فرع هذا الطلب غير موجود ضمن الفروع النشطة هنا، لذلك لا يمكن تعيين موظف له.",
                    "This order's branch is not one of the active stores here, so no employee can be assigned."
                  )
                : t(
                    "لم يحدد ووردبريس فرعاً لهذا الطلب، لذلك لا يمكن تعيين موظف له.",
                    "WordPress has not set a branch on this order, so no employee can be assigned."
                  )}
            </p>
          )}

          {hasWorkflowAction && (
            <div className="pt-3 border-t border-gray-200 space-y-3">
              {actions.assign && (
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label={t("اختر موظفاً", "Select employee")}
                    className={`${inputClass} flex-1 min-w-40`}
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                  >
                    <option value="">
                      {employees.length ? t("اختر موظفاً", "Select employee") : t("لا يوجد موظفون في الفرع", "No employees in this store")}
                    </option>
                    {employees.filter((p) => p.id !== local.assignedEmployee?.id).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <button
                    className={buttonClass}
                    disabled={busy || !employeeId}
                    onClick={async () => {
                      if (await run(() => orderService.assign(orderId, employeeId))) setEmployeeId("")
                    }}
                  >
                    {local.assignedEmployee ? t("إعادة تعيين", "Reassign") : t("تعيين", "Assign")}
                  </button>
                </div>
              )}
              {actions.startDelivery && (
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label={t("اختر موظف التوصيل", "Select delivery employee")}
                    className={`${inputClass} flex-1 min-w-40`}
                    value={courierId}
                    onChange={(e) => setCourierId(e.target.value)}
                  >
                    <option value="">{t("اختر موظف التوصيل", "Select delivery employee")}</option>
                    {employees.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <button
                    className={buttonClass}
                    disabled={busy || !courierId}
                    onClick={() => run(() => orderService.startDelivery(orderId, courierId))}
                  >
                    {t("تسليم للتوصيل", "Hand over")}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {actions.startPreparation && (
                  <button className={buttonClass} disabled={busy} onClick={() => run(() => orderService.startPreparation(orderId))}>
                    {t("بدء التحضير", "Start preparation")}
                  </button>
                )}
                {actions.completePreparation && (
                  <button className={buttonClass} disabled={busy} onClick={() => run(() => orderService.completePreparation(orderId))}>
                    {t("إنهاء التحضير", "Complete preparation")}
                  </button>
                )}
                {actions.completeDelivery && (
                  <button className={buttonClass} disabled={busy} onClick={confirmDelivery}>
                    {t("تأكيد التوصيل", "Confirm delivery")}
                  </button>
                )}
              </div>
            </div>
          )}
        </Section>

        {actions.statusTransitions.length > 0 && (
          <Section icon={<RefreshCw size={17} className="text-purple-600" />} title={t("تغيير حالة WooCommerce", "Change WooCommerce status")}>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={t("الحالة الجديدة", "New status")}
                className={`${inputClass} flex-1 min-w-40`}
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value)}
              >
                <option value="">{t("اختر الحالة الجديدة", "Select new status")}</option>
                {actions.statusTransitions.map((s) => <option key={s} value={s}>{statusName(s)}</option>)}
              </select>
              <input
                aria-label={t("سبب التغيير", "Reason for the change")}
                className={`${inputClass} flex-1 min-w-40`}
                value={statusReason}
                maxLength={500}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder={t("السبب (اختياري)، يُحفظ في ووردبريس", "Reason (optional), saved in WordPress")}
              />
              <button
                className={buttonClass}
                disabled={busy || !nextStatus}
                onClick={async () => {
                  const text = t(
                    `تغيير الحالة الرسمية إلى "${statusName(nextStatus)}"؟ قد يصل إشعار للعميل.`,
                    `Change the official status to "${statusName(nextStatus)}"? The customer may be notified.`
                  )
                  if (await run(() => orderService.updateStatus(orderId, nextStatus, statusReason.trim()), text)) {
                    setNextStatus("")
                    setStatusReason("")
                  }
                }}
              >
                {t("تحديث", "Update")}
              </button>
            </div>
          </Section>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Section icon={<Store size={17} className="text-cyan-600" />} title={t("الفرع والتوصيل", "Branch & fulfilment")}>
            <Row label={t("الفرع", "Branch")}>
              {o.storeName || o.externalBranchName || (o.externalBranchId ? `#${o.externalBranchId}` : t("غير محدد", "Not set"))}
            </Row>
            {o.areaName && <Row label={t("المنطقة", "Area")}>{o.areaName}</Row>}
            {o.fulfillmentType && <Row label={t("نوع الطلب", "Order type")}>{getFulfillmentLabel(o.fulfillmentType, locale)}</Row>}
            {o.reservationDate && (
              <Row label={t("موعد الحجز", "Reservation")}>
                <span dir="ltr">{[o.reservationDate, o.reservationTime].filter(Boolean).join(" • ")}</span>
              </Row>
            )}
            {o.regionName && <Row label={t("منطقة التوصيل", "Delivery region")}>{o.regionName}</Row>}
            {o.shippingMethod && <Row label={t("طريقة الشحن", "Shipping method")}>{o.shippingMethod}</Row>}
            {o.shippingAddress && <Row label={t("عنوان الشحن", "Shipping address")}>{o.shippingAddress}</Row>}
          </Section>

          <Section icon={<User size={17} className="text-indigo-600" />} title={t("بيانات العميل", "Customer")}>
            <Row label={t("الاسم", "Name")}>{o.customer?.name || "-"}</Row>
            {o.customer?.phone && <Row label={t("الهاتف", "Phone")}><span dir="ltr" className="inline-flex items-center gap-1.5"><Phone size={13} />{o.customer.phone}</span></Row>}
            {o.customer?.email && <Row label={t("البريد", "Email")}><span dir="ltr" className="inline-flex items-center gap-1.5 break-all"><Mail size={13} />{o.customer.email}</span></Row>}
            {o.customer?.address && <Row label={t("العنوان", "Address")}><span className="inline-flex items-start gap-1.5"><Home size={13} className="mt-1 shrink-0" />{o.customer.address}</span></Row>}
            {o.customerNote && <Row label={t("ملاحظة العميل", "Customer note")}>{o.customerNote}</Row>}
          </Section>
        </div>

        <Section icon={<Package size={17} className="text-purple-600" />} title={`${t("عناصر الطلب", "Order items")}${o.itemsCount !== null ? ` (${o.itemsCount})` : ""}`}>
          {!o.itemsAvailable ? (
            <p className="text-xs text-gray-500">
              {t("تعذر الحصول على تفاصيل المنتجات من ووردبريس حالياً.", "Product details could not be read from WordPress.")}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-xs text-gray-500">
                  <tr>
                    <th className="py-2 text-start">{t("العنصر", "Item")}</th>
                    <th className="py-2 px-3 text-center">{t("الكمية", "Qty")}</th>
                    <th className="py-2 px-3 text-center">{t("السعر", "Price")}</th>
                    <th className="py-2 text-end">{t("الإجمالي", "Total")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 text-gray-900">
                  {o.items.map((item, idx) => (
                    <tr key={item.id ?? idx}>
                      <td className="py-2">
                        <div className="flex items-center gap-3">
                          {/* eslint-disable-next-line @next/next/no-img-element -- hosted by WordPress */}
                          {item.image && <img src={item.image} alt="" loading="lazy" className="w-10 h-10 rounded-lg object-cover shrink-0" />}
                          <div>
                            <div className="font-semibold">{item.name}</div>
                            {item.attributes.map((a, i) => (
                              <div key={i} className="text-xs text-gray-500">{a.label}: {a.value}</div>
                            ))}
                          </div>
                        </div>
                      </td>
                      <td className="py-2 px-3 text-center">{item.quantity}</td>
                      <td className="py-2 px-3 text-center">{money(item.price)}</td>
                      <td className="py-2 text-end font-bold">{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section icon={<Wallet size={17} className="text-emerald-600" />} title={t("الدفع", "Payment")}>
          {o.paymentMethod && <Row label={t("طريقة الدفع", "Method")}>{o.paymentMethod}</Row>}
          {o.isPaid !== null ? (
            <Row label={t("حالة الدفع", "Payment status")}>
              {o.isPaid ? t("مدفوع", "Paid") : t("غير مدفوع", "Not paid")}
              {o.paidAt && ` • ${when(o.paidAt)}`}
            </Row>
          ) : (
            o.paymentStatus && <Row label={t("حالة الدفع", "Payment status")}>{o.paymentStatus}</Row>
          )}
          {o.coupons.length > 0 && <Row label={t("الكوبونات", "Coupons")}>{o.coupons.join(", ")}</Row>}
          {amounts.filter(([, value]) => value !== null).map(([label, value]) => (
            <Row key={label} label={label}>{money(value as number)}</Row>
          ))}
          <div className="flex items-center justify-between pt-3 border-t border-gray-200 font-bold text-indigo-700">
            <span>{t("الإجمالي", "Total")}</span>
            <span className="text-xl font-extrabold">{money(o.total)}</span>
          </div>
        </Section>

        {o.assignments.length > 0 && (
          <Section icon={<User size={17} className="text-indigo-600" />} title={t("سجل التعيينات", "Assignment history")}>
            {o.assignments.map((a) => (
              <div key={a.id} className="text-sm text-gray-700">
                <span className="font-semibold text-gray-900">{a.employee?.name || t("مستخدم محذوف", "Removed user")}</span>
                <div className="text-xs text-gray-500">
                  {when(a.assignedAt)} → {a.unassignedAt ? when(a.unassignedAt) : t("حالياً", "current")}
                  {a.assignedBy && ` • ${t("بواسطة", "by")} ${a.assignedBy.name}`}
                </div>
              </div>
            ))}
          </Section>
        )}

        <Section icon={<StickyNote size={17} className="text-amber-600" />} title={t("ملاحظات داخلية", "Internal notes")}>
          {o.notes.length === 0 && <p className="text-xs text-gray-500">{t("لا توجد ملاحظات", "No notes yet")}</p>}
          {o.notes.map((n) => (
            <div key={n.id} className="text-sm text-gray-900">
              <p className="whitespace-pre-wrap break-words">{n.note}</p>
              <div className="text-xs text-gray-500">{n.createdBy?.name || "-"} • {when(n.createdAt)}</div>
            </div>
          ))}
          {actions.addNote && (
            <div className="flex flex-wrap gap-2">
              <input
                className={`${inputClass} flex-1 min-w-40`}
                value={note}
                maxLength={2000}
                onChange={(e) => {
                  setNote(e.target.value)
                  noteKey.current = "" // a different text is a different note
                }}
                placeholder={t("ملاحظة للفريق فقط، لا يراها العميل", "Team only, the customer never sees this")}
              />
              <button className={buttonClass} disabled={busy || !note.trim()} onClick={submitNote}>
                {t("إضافة", "Add note")}
              </button>
            </div>
          )}
        </Section>

        <Section icon={<Clock size={17} className="text-gray-600" />} title={t("التسلسل الزمني", "Timeline")}>
          <ol className="border-s-2 border-gray-200 ms-1.5 space-y-4">
            {events.map((e) => (
              <li key={e.event_id} className="relative ps-5 text-sm">
                <span className="absolute -start-[7px] top-1.5 w-3 h-3 rounded-full bg-indigo-500 border-2 border-white" />
                <div className="font-semibold text-gray-900">{getEventLabel(e.event_type, e.title, locale)}</div>
                {eventChange(e) && <div className="text-gray-700">{eventChange(e)}</div>}
                {e.description && <div className="text-gray-600 break-words">{e.description}</div>}
                <div className="text-xs text-gray-500">
                  {e.metadata.time_precision === "observed" && `${t("رُصد في", "Noticed at")} `}
                  {when(e.occurred_at)}
                  {e.actor.name && ` • ${e.actor.name}`}
                </div>
              </li>
            ))}
          </ol>
          {nextCursor && (
            <button className="text-sm font-semibold text-indigo-600 cursor-pointer" onClick={loadMoreEvents}>
              {t("عرض المزيد", "Load more")}
            </button>
          )}
        </Section>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      dir={isRTL ? "rtl" : "ltr"}
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl font-[Cairo] flex flex-col border border-gray-100 max-h-[90vh]">
        <button
          onClick={onClose}
          aria-label={t("إغلاق", "Close")}
          className="self-end m-3 text-gray-400 hover:text-gray-700 text-2xl rounded-full p-1 cursor-pointer"
        >
          <FiX />
        </button>
        <div className="overflow-y-auto px-5 sm:px-8 pb-8">
          {order ? (
            renderBody(order)
          ) : loadError ? (
            <div role="alert" className="py-12 text-center">
              <AlertCircle className="w-10 h-10 text-red-400 mx-auto mb-2" />
              <p className="text-sm text-gray-700 mb-4">{loadError}</p>
              <button className={buttonClass} onClick={load}>{t("إعادة المحاولة", "Try again")}</button>
            </div>
          ) : (
            <div className="py-16 flex justify-center"><Loader2 className="w-8 h-8 animate-spin text-indigo-600" /></div>
          )}
        </div>
      </div>
    </div>
  )
}
