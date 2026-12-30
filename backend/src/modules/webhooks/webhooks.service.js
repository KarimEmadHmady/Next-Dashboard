import crypto from 'node:crypto';
import { externalEventSchema } from '../orders/orders.schemas.js';
import { normalizeStatus } from '../orders/orders.mapper.js';
import { AppError, UnauthenticatedError, ValidationError } from '../../utils/errors.util.js';

/**
 * Signature contract (Cinnabon-Dashboard-API-EN.pdf, section 9):
 *   X-UWD-Timestamp: unix time in seconds
 *   X-UWD-Signature: sha256=<hex HMAC-SHA256 of "{timestamp}.{raw body}" with the shared secret>
 */
export const signWebhook = (secret, timestamp, rawBody) =>
  `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex')}`;

export const verifyWebhook = ({ rawBody, timestamp, signature, now = Date.now() }) => {
  const secret = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
  if (!secret) {
    throw new AppError('Webhook receiver is not configured', 503, 'WEBHOOK_NOT_CONFIGURED');
  }
  if (!Buffer.isBuffer(rawBody) || !/^\d{1,12}$/.test(timestamp || '') || !signature) {
    throw new UnauthenticatedError('Missing or malformed webhook signature', 'INVALID_SIGNATURE');
  }

  const expected = Buffer.from(signWebhook(secret, timestamp, rawBody));
  const received = Buffer.from(String(signature));
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new UnauthenticatedError('Invalid webhook signature', 'INVALID_SIGNATURE');
  }

  const tolerance = parseInt(process.env.WOOCOMMERCE_WEBHOOK_TOLERANCE_SECONDS || '300', 10);
  if (Math.abs(now / 1000 - Number(timestamp)) > tolerance) {
    throw new UnauthenticatedError('Webhook timestamp is outside the allowed window', 'STALE_SIGNATURE');
  }
};

/** WordPress event names -> the names used in our ledger. Others are stored unchanged. */
const EVENT_TYPES = {
  order_status_changed: 'status_changed',
  order_payment_changed: 'payment_changed',
  order_branch_changed: 'branch_changed',
  order_area_changed: 'area_changed',
};

// PHP sends an empty object as []
const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const asText = (value, max) =>
  ['string', 'number', 'boolean'].includes(typeof value) && value !== '' ? String(value).slice(0, max) : null;

/**
 * One event of the feed or of a webhook, in one shape. The feed has old_status, new_status and
 * metadata at the top level; the webhook puts the same values together in `data`.
 */
export const parseExternalEvent = (payload) => {
  const { error, value } = externalEventSchema.validate(payload, { abortEarly: false });
  if (error) {
    throw new ValidationError(
      'Invalid order event',
      error.details.map((d) => ({ field: d.path.join('.'), message: d.message.replace(/['"]/g, '') }))
    );
  }

  const { old_status: dataOld, new_status: dataNew, ...data } = asObject(value.data);
  const metadata = { ...data, ...asObject(value.metadata) };
  const type = EVENT_TYPES[value.event_type] || value.event_type;
  const isStatusChange = type === 'status_changed';
  const status = (slug) => (slug ? normalizeStatus(asText(slug, 50)) : null);
  const actor = asObject(value.actor);
  return {
    event_id: String(value.event_id),
    event_type: type,
    order_id: String(value.order_id),
    occurred_at: value.occurred_at,
    title: asText(value.title, 255),
    // For a status change WordPress only repeats the two statuses here; the reason says more
    description: asText(isStatusChange ? metadata.reason : value.description, 2000),
    old_value: isStatusChange ? status(value.old_status ?? dataOld) : asText(metadata.old, 255),
    new_value: isStatusChange ? status(value.new_status ?? dataNew) : asText(metadata.new, 255),
    source: asText(value.source, 40) || 'woocommerce',
    actor: { id: asText(actor.id, 100), name: asText(actor.name, 255), role: asText(actor.role, 50) },
    metadata,
  };
};

export const parseWebhookBody = (rawBody) => {
  try {
    return parseExternalEvent(JSON.parse(rawBody.toString('utf8')));
  } catch (error) {
    if (error instanceof SyntaxError) throw new ValidationError('Malformed JSON in webhook body');
    throw error;
  }
};
