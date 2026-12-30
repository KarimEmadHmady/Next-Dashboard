import dotenv from 'dotenv';
import { parseExternalDate, toIso } from '../../utils/utc.util.js';

dotenv.config();

/**
 * Normalizes status string by removing any 'wc-' prefix
 */
export function normalizeStatus(status) {
  if (!status || typeof status !== 'string') return 'pending';
  return status.replace(/^wc-/, '').toLowerCase().trim();
}

/**
 * Helper to safely extract a value from an object via direct key, dotted path,
 * or WooCommerce-style meta_data array.
 */
function getFieldValue(obj, fieldPath) {
  if (!obj || !fieldPath) return null;

  // 1. Direct property match
  if (obj[fieldPath] !== undefined && obj[fieldPath] !== null && obj[fieldPath] !== '') {
    return obj[fieldPath];
  }

  // 2. Nested dotted path (e.g. "meta.branch_id")
  if (fieldPath.includes('.')) {
    const parts = fieldPath.split('.');
    let curr = obj;
    for (const part of parts) {
      if (curr && typeof curr === 'object' && curr[part] !== undefined) {
        curr = curr[part];
      } else {
        curr = null;
        break;
      }
    }
    if (curr !== null && curr !== undefined && curr !== '') {
      return curr;
    }
  }

  // 3. WooCommerce meta_data array match (e.g. [{ key: "branch_id", value: 308 }])
  if (Array.isArray(obj.meta_data)) {
    const item = obj.meta_data.find((m) => m && m.key === fieldPath);
    if (item && item.value !== undefined && item.value !== null && item.value !== '') {
      return item.value;
    }
  }

  return null;
}

/**
 * Single mapper function to extract external branch ID and area ID
 * from raw external order payloads in a configurable way.
 * An order without a branch stays unmapped (null): a branch is never guessed.
 */
export function extractBranchAndArea(rawOrder) {
  // Dashboard API: { branch: { id, name } | null, area: { id, name } | null }
  if (rawOrder.branch !== undefined) {
    return {
      externalBranchId: toNumberOrNull(rawOrder.branch?.id),
      externalAreaId: toNumberOrNull(rawOrder.area?.id),
    };
  }

  const branchField = process.env.ORDER_BRANCH_FIELD || 'branch_id';
  const areaField = process.env.ORDER_AREA_FIELD || 'area_id';

  const rawBranch = getFieldValue(rawOrder, branchField);
  const rawArea = getFieldValue(rawOrder, areaField);

  const externalBranchId = rawBranch !== null && !isNaN(Number(rawBranch)) ? Number(rawBranch) : null;
  const externalAreaId = rawArea !== null && !isNaN(Number(rawArea)) ? Number(rawArea) : null;

  return {
    externalBranchId,
    externalAreaId,
  };
}

/**
 * Mask customer PII for STORE_USER
 */
export function maskCustomerPII(customer, mask = false) {
  if (!customer) return null;
  if (!mask) return customer;

  return {
    name: customer.name || null,
    email: customer.email ? '***@***.***' : null,
    phone: customer.phone ? '***' : null,
    address: customer.address ? '***' : null,
  };
}

const toNumberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const formatAddress = (address) =>
  [address.address_1, address.address_2, address.city].filter(Boolean).join(', ') || null;

/**
 * Stable Order DTO mapper. Fields WordPress does not send are null, never defaulted to a guess.
 */
export function mapOrderToDTO(rawOrder, { storeMap = new Map(), maskPII = false } = {}) {
  const { externalBranchId, externalAreaId } = extractBranchAndArea(rawOrder);
  const matchedStore = externalBranchId !== null ? storeMap.get(Number(externalBranchId)) : null;

  const rawStatus = rawOrder.status || rawOrder.order_status || rawOrder.post_status;
  const status = normalizeStatus(rawStatus);

  // Extract customer info
  const billing = rawOrder.billing || rawOrder.billing_address || {};
  const shipping = rawOrder.shipping || rawOrder.shipping_address || {};
  const firstName = billing.first_name || shipping.first_name || '';
  const lastName = billing.last_name || shipping.last_name || '';
  const fullName = `${firstName} ${lastName}`.trim();
  const customerName = fullName || rawOrder.customer?.name || rawOrder.customer_name || billing.name || null;

  const rawCustomer = {
    name: customerName,
    email: billing.email || rawOrder.customer?.email || rawOrder.customer_email || rawOrder.email || null,
    phone: billing.phone || rawOrder.customer?.phone || rawOrder.customer_phone || rawOrder.phone || null,
    address:
      formatAddress(billing) ||
      rawOrder.customer_address ||
      null,
  };

  // Line items
  const suppliedItems = rawOrder.line_items || rawOrder.items;
  const rawItems = suppliedItems || [];
  const items = Array.isArray(rawItems)
    ? rawItems.map((item) => ({
        id: item.item_id || item.id || null,
        name: item.name || item.title || '',
        quantity: Number(item.quantity) || 1,
        price: parseFloat(item.price || item.subtotal || 0),
        total: parseFloat(item.total || 0),
        image: item.image || null,
        attributes: Array.isArray(item.attributes)
          ? item.attributes.map((a) => ({ label: a.label || a.key, value: a.value }))
          : [],
      }))
    : [];

  const orderId =
    rawOrder.id !== undefined && rawOrder.id !== null ? rawOrder.id : rawOrder.order_id;

  return {
    id: orderId,
    orderNumber: rawOrder.number || rawOrder.order_number || String(orderId),
    status,
    date: toIso(parseExternalDate(rawOrder.date_created || rawOrder.created_at || rawOrder.date)),
    updatedAt: toIso(parseExternalDate(rawOrder.date_modified || rawOrder.updated_at)),
    total: parseFloat(rawOrder.total || 0),
    currency: rawOrder.currency || 'EGP',
    subtotal: toNumberOrNull(rawOrder.subtotal),
    discount: toNumberOrNull(rawOrder.discount_total ?? rawOrder.discount),
    loyaltyDiscount: toNumberOrNull(rawOrder.loyalty_discount ?? rawOrder.totals?.loyalty_discount),
    tax: toNumberOrNull(rawOrder.tax_total ?? rawOrder.tax),
    deliveryFee: toNumberOrNull(rawOrder.shipping_total ?? rawOrder.delivery_fee),
    coupons: (rawOrder.coupons || []).map((c) => c?.code ?? c).filter((c) => typeof c === 'string'),
    paymentMethod: rawOrder.payment_method_title || rawOrder.payment_method || null,
    paymentStatus: rawOrder.payment_status || null,
    // For cash orders WordPress says true only once the order is completed
    isPaid: typeof rawOrder.is_paid === 'boolean' ? rawOrder.is_paid : null,
    paidAt: toIso(parseExternalDate(rawOrder.timestamps?.paid_at)),
    shippingMethod:
      rawOrder.shipping_method ||
      rawOrder.shipping_lines?.map((l) => l.method_title || l.title || l.name).filter(Boolean).join(', ') ||
      null,
    fulfillmentType: rawOrder.fulfillment_type || null,
    // Delivery region chosen by the customer. It is NOT the branch's area and grants no access.
    regionName: rawOrder.region_name || null,
    // Pickup and dine-in only, already in Cairo time
    reservationDate: rawOrder.reservation_date || null,
    reservationTime: rawOrder.reservation_time || null,
    customerNote: rawOrder.customer_note || null,
    shippingAddress: maskPII && formatAddress(shipping) ? '***' : formatAddress(shipping),
    storeId: matchedStore?.id || null,
    externalBranchId: externalBranchId !== null ? Number(externalBranchId) : null,
    storeName: matchedStore?.name || null,
    // Shown when the branch is not one of our active stores. Grants no access.
    externalBranchName: rawOrder.branch?.name || null,
    areaId: matchedStore?.areaId || null,
    externalAreaId:
      externalAreaId !== null ? Number(externalAreaId) : (matchedStore?.areaExternalId || null),
    areaName: matchedStore?.areaName || null,
    customer: maskCustomerPII(rawCustomer, maskPII),
    items,
    itemsCount: toNumberOrNull(rawOrder.items_count) ?? (Array.isArray(suppliedItems) ? items.length : null),
    // false when WordPress did not send line items, so the UI does not claim the order is empty
    itemsAvailable: Array.isArray(suppliedItems),
  };
}
