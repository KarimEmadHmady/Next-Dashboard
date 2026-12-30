import { OrderStage, OrderStatusOption } from '@/types/order';

export type Locale = 'ar' | 'en';

interface Meta {
  en: string;
  ar: string;
  className: string;
  dot: string;
}

/** Official WooCommerce statuses */
const statusMeta: Record<string, Meta> = {
  completed: { en: 'Completed', ar: 'مكتمل', className: 'bg-green-50 text-green-700 border-green-200', dot: 'bg-green-500' },
  processing: { en: 'Processing', ar: 'قيد التنفيذ', className: 'bg-yellow-50 text-yellow-700 border-yellow-200', dot: 'bg-yellow-500' },
  pending: { en: 'Pending', ar: 'قيد المراجعة', className: 'bg-blue-50 text-blue-700 border-blue-200', dot: 'bg-blue-500' },
  'on-hold': { en: 'On Hold', ar: 'معلق', className: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  cancelled: { en: 'Cancelled', ar: 'ملغي', className: 'bg-red-50 text-red-700 border-red-200', dot: 'bg-red-500' },
  refunded: { en: 'Refunded', ar: 'مسترد', className: 'bg-purple-50 text-purple-700 border-purple-200', dot: 'bg-purple-500' },
  failed: { en: 'Failed', ar: 'فاشل', className: 'bg-gray-100 text-gray-700 border-gray-300', dot: 'bg-gray-500' },
};

/** Custom statuses use the name WordPress sent, or the slug */
export const getStatusMeta = (status: string, options: OrderStatusOption[] = []): Meta => {
  if (statusMeta[status]) return statusMeta[status];
  const name = options.find((o) => o.slug === status)?.name || status;
  return { en: name, ar: name, className: 'bg-gray-50 text-gray-700 border-gray-200', dot: 'bg-gray-400' };
};

/** Local operational stages, kept visually separate from the official status */
export const stageLabels: Record<OrderStage, { en: string; ar: string }> = {
  received: { en: 'Received', ar: 'تم الاستلام' },
  assigned: { en: 'Assigned', ar: 'تم التعيين' },
  preparing: { en: 'Preparing', ar: 'جارٍ التحضير' },
  prepared: { en: 'Prepared', ar: 'تم التحضير' },
  out_for_delivery: { en: 'Out for delivery', ar: 'خرج للتوصيل' },
  delivered: { en: 'Delivered', ar: 'تم التوصيل' },
};

const eventLabels: Record<string, string> = {
  order_created: 'تم إنشاء الطلب',
  order_received: 'استلم النظام الطلب',
  status_changed: 'تغيرت الحالة',
  branch_changed: 'تغير الفرع',
  area_changed: 'تغيرت المنطقة',
  payment_changed: 'تغيرت بيانات الدفع',
  order_updated: 'تم تحديث الطلب',
  assigned: 'تم تعيين موظف',
  unassigned: 'أُلغي تعيين موظف',
  preparation_started: 'بدأ التحضير',
  preparation_completed: 'اكتمل التحضير',
  delivery_started: 'سُلّم الطلب للتوصيل',
  delivered: 'تم توصيل الطلب',
  note_added: 'أُضيفت ملاحظة داخلية',
};

export const getEventLabel = (type: string, title: string, locale: Locale) =>
  (locale === 'ar' && eventLabels[type]) || title;

const fulfillmentLabels: Record<string, { en: string; ar: string }> = {
  delivery: { en: 'Delivery', ar: 'توصيل' },
  pickup: { en: 'Pickup', ar: 'استلام من الفرع' },
  din_in: { en: 'Dine in', ar: 'داخل الفرع' },
};

export const getFulfillmentLabel = (type: string, locale: Locale) => fulfillmentLabels[type]?.[locale] || type;

export function formatOrderDateTime(value: string | null) {
  const d = value ? new Date(value) : null;
  if (!d || isNaN(d.getTime())) return { date: '-', time: '-' };
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  };
}

/** 3725 -> "1h 2m", 65 -> "1m 5s". Null means there is no measurement. */
export function formatDuration(seconds: number | null | undefined, locale: Locale) {
  if (seconds === null || seconds === undefined) return '-';
  const units = locale === 'ar' ? ['ي', 'س', 'د', 'ث'] : ['d', 'h', 'm', 's'];
  const s = Math.max(0, Math.floor(seconds));
  const values = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60];
  const first = values.findIndex((v) => v > 0);
  if (first === -1) return `0${units[3]}`;
  return values
    .map((v, i) => `${v}${units[i]}`)
    .slice(first, first + 2)
    .join(' ');
}
