import dotenv from 'dotenv';
import { logger } from '../utils/logger.util.js';
import {
  ConflictError, ExternalServiceError, ExternalServiceTimeoutError, NotFoundError,
} from '../utils/errors.util.js';

dotenv.config();

/**
 * Decodes HTML entities (both numeric &#8220; and named &quot;)
 */
export function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return str;
  return str
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Normalizes latitude / longitude to finite number or null
 */
export function normalizeCoordinate(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = parseFloat(val);
  return Number.isFinite(num) ? num : null;
}

/** Orders Dashboard API (Cinnabon-Dashboard-API-EN.pdf). */
const DASHBOARD_PATH = '/wp-json/api/v1/dashboard';
const DASHBOARD_PAGE_SIZE = 100;
// The older admin/orders route silently caps `limit` at 50 (verified 2026-12-30)
const LEGACY_PAGE_SIZE = 50;
/** How long to keep using the older routes before checking for the dashboard ones again. */
const LEGACY_RECHECK_MS = 5 * 60 * 1000;

const isMissingRoute = (res) => res.status === 404 && res.data?.code === 'rest_no_route';

/** 409 answers of PATCH /orders/{id}/status: the change was not applied. */
const UPSTREAM_CONFLICTS = {
  invalid_status_transition: ['INVALID_STATUS_TRANSITION', 'WordPress does not allow this status change'],
  status_conflict: ['STATUS_CONFLICT', 'Somebody else changed this order first. Check its new status and try again'],
  order_in_progress: ['STATUS_UPDATE_IN_PROGRESS', 'WordPress is still updating this order. Try again in a moment'],
};

const UPSTREAM_ERRORS = {
  400: ['EXTERNAL_BAD_REQUEST', 'External store service rejected the request'],
  401: ['EXTERNAL_UNAUTHORIZED', 'External store service rejected our credentials'],
  403: ['EXTERNAL_FORBIDDEN', 'External store service denied access'],
  422: ['EXTERNAL_VALIDATION_ERROR', 'External store service rejected the submitted data'],
  429: ['EXTERNAL_RATE_LIMITED', 'External store service is rate limiting requests'],
};

/**
 * Single place that turns a WordPress response ({ success, message, data }) into data or a typed error.
 */
export function unwrapEnvelope(res) {
  if (isMissingRoute(res)) {
    throw new ExternalServiceError(
      'This feature is not available in the external store yet', 'EXTERNAL_NOT_AVAILABLE', null, res.status);
  }
  if (res.status === 409) {
    const [code, message] = UPSTREAM_CONFLICTS[res.data?.code] || [
      'EXTERNAL_CONFLICT', 'The external store refused the change because of a conflict'];
    throw new ConflictError(message, code);
  }
  if (res.status === 404) {
    throw new NotFoundError('Resource not found in the external store');
  }
  if (!res.ok) {
    const [code, message] = UPSTREAM_ERRORS[res.status] || [
      'EXTERNAL_SERVICE_ERROR',
      `External store service returned status ${res.status}`,
    ];
    throw new ExternalServiceError(message, code, null, res.status);
  }
  if (res.data === null || typeof res.data !== 'object') {
    throw new ExternalServiceError(
      'External store service returned an invalid response', 'EXTERNAL_INVALID_RESPONSE', null, res.status);
  }
  if (res.data.success === false) {
    throw new ExternalServiceError(
      'External store service reported a failure', 'EXTERNAL_REPORTED_FAILURE', null, res.status);
  }
  return res.data.data !== undefined ? res.data.data : res.data;
}

class ExternalApiClient {
  constructor() {
    this.baseUrl = (process.env.EXTERNAL_API_BASE_URL || 'https://backend.roxy-shawerma.com').replace(/\/+$/, '');
    this.lang = process.env.EXTERNAL_API_LANG || 'ar';
    this.timeoutMs = parseInt(process.env.EXTERNAL_API_TIMEOUT_MS || '10000', 10);

    // In-memory token cache
    this.cachedToken = null;
    this.cachedRefreshToken = null;
    this.tokenExpiresAt = null;

    // Which order routes this WordPress has (see usesDashboardApi)
    this.dashboardReady = false;
    this.legacyUntil = 0;
    this.probe = null;
  }

  /**
   * Resolve an auth token if configured; returns null if no credentials configured.
   */
  async getAuthToken(forceRefresh = false) {
    // 1. Static token takes precedence if provided in env
    if (process.env.EXTERNAL_API_TOKEN) {
      return process.env.EXTERNAL_API_TOKEN.trim();
    }

    const username = process.env.EXTERNAL_API_USERNAME;
    const password = process.env.EXTERNAL_API_PASSWORD;

    // If no credentials configured, return null (public endpoints will proceed without token)
    if (!username || !password) {
      return null;
    }

    // 2. Return cached token if valid and not forcing refresh (buffer 60 seconds)
    const now = Date.now();
    if (!forceRefresh && this.cachedToken && this.tokenExpiresAt && this.tokenExpiresAt - now > 60000) {
      return this.cachedToken;
    }

    // 3. If refresh token is available and forceRefresh is requested, try refresh endpoint first
    if (forceRefresh && this.cachedRefreshToken) {
      try {
        const refreshRes = await this.executeRawRequest('/wp-json/api/v1/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: this.cachedRefreshToken }),
        });

        if (refreshRes.ok) {
          const data = await refreshRes.json();
          const newToken = data.token || data.accessToken || data.data?.token || data.data?.accessToken;
          if (newToken) {
            this.cachedToken = newToken;
            if (data.refreshToken || data.data?.refreshToken) {
              this.cachedRefreshToken = data.refreshToken || data.data?.refreshToken;
            }
            // Assume 1 hour expiry if not specified
            const expiresInSec = data.expiresIn || data.data?.expiresIn || 3600;
            this.tokenExpiresAt = Date.now() + expiresInSec * 1000;
            return this.cachedToken;
          }
        }
      } catch (err) {
        logger.warn('External token refresh attempt failed, falling back to login');
      }
    }

    // 4. Authenticate via login endpoint
    try {
      const loginRes = await this.executeRawRequest('/wp-json/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: username,
          password: password,
        }),
      });

      if (!loginRes.ok) {
        throw new Error(`Login failed with status ${loginRes.status}`);
      }

      const data = await loginRes.json();
      const token = data.token || data.accessToken || data.data?.token || data.data?.accessToken;
      if (!token) {
        throw new Error('Token not found in login response');
      }

      this.cachedToken = token;
      this.cachedRefreshToken = data.refreshToken || data.data?.refreshToken || null;
      const expiresInSec = data.expiresIn || data.data?.expiresIn || 3600;
      this.tokenExpiresAt = Date.now() + expiresInSec * 1000;

      return this.cachedToken;
    } catch (err) {
      logger.error('Failed to authenticate external service account:', err.message);
      return null;
    }
  }

  /**
   * Raw low-level fetch with timeout
   */
  async executeRawRequest(path, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      return await fetch(url, {
        ...options,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Main request method with token injection, timeout, retry (max 2 on network/5xx),
   * token refresh on 401 (1 retry), and safe logging.
   */
  async request(path, options = {}, retryCount = 0, isAuthRetry = false) {
    const startTime = Date.now();
    const method = options.method || 'GET';
    // Only idempotent reads are retried: a timed-out write may already have been applied.
    const canRetry = method === 'GET';
    // Query strings can hold customer phone numbers / names, so they are never logged
    const logPath = path.split('?')[0];
    // The server key opens the dashboard routes only, and replaces the user login there
    const dashboardKey = path.startsWith(`${DASHBOARD_PATH}/`) && process.env.EXTERNAL_DASHBOARD_API_KEY?.trim();
    const token = dashboardKey ? null : await this.getAuthToken(isAuthRetry);

    const headers = {
      lang: this.lang,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(dashboardKey ? { 'X-Dashboard-Key': dashboardKey } : {}),
      ...(options.headers || {}),
    };

    let response;
    try {
      response = await this.executeRawRequest(path, {
        ...options,
        headers,
      });
    } catch (err) {
      const duration = Date.now() - startTime;
      if (err.name === 'AbortError') {
        logger.error(`[ExternalApi] ${method} ${logPath} - TIMEOUT (${duration}ms)`);
        throw new ExternalServiceTimeoutError('External store service timed out');
      }

      // Retry network errors up to 2 times
      if (canRetry && retryCount < 2) {
        const backoff = (retryCount + 1) * 300;
        await new Promise((r) => setTimeout(r, backoff));
        return this.request(path, options, retryCount + 1, isAuthRetry);
      }

      logger.error(`[ExternalApi] ${method} ${logPath} - NETWORK_ERROR (${duration}ms)`);
      throw new ExternalServiceError('External store service is unavailable');
    }

    const duration = Date.now() - startTime;
    logger.info(`[ExternalApi] ${method} ${logPath} - Status: ${response.status} (${duration}ms)`);

    // Handle 401 with 1 token refresh retry (if credentials are configured)
    if (response.status === 401 && !dashboardKey && !isAuthRetry && (process.env.EXTERNAL_API_USERNAME || process.env.EXTERNAL_API_TOKEN)) {
      logger.warn(`[ExternalApi] 401 received for ${logPath}. Refreshing token and retrying once...`);
      return this.request(path, options, retryCount, true);
    }

    // Retry 5xx errors up to 2 times
    if (canRetry && response.status >= 500 && retryCount < 2) {
      const backoff = (retryCount + 1) * 300;
      await new Promise((r) => setTimeout(r, backoff));
      return this.request(path, options, retryCount + 1, isAuthRetry);
    }

    if (response.status >= 500) {
      throw new ExternalServiceError(
        'External store service returned a server error', 'EXTERNAL_SERVICE_ERROR', null, response.status);
    }

    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = text;
    }

    return {
      status: response.status,
      ok: response.ok,
      data,
    };
  }

  // ================== Areas & Branches APIs ==================

  /**
   * Fetch all external areas
   * Endpoint: GET /wp-json/api/v1/areas
   */
  async getAreas() {
    const res = await this.request('/wp-json/api/v1/areas');
    if (!res.ok) {
      throw new ExternalServiceError(`Failed to fetch areas from external API (status ${res.status})`);
    }

    const rawList = res.data?.data || res.data || [];
    if (!Array.isArray(rawList)) {
      throw new ExternalServiceError('Unexpected areas payload from external API');
    }

    return rawList.map((area) => ({
      externalId: Number(area.id),
      name: decodeHtmlEntities(area.name),
      slug: area.slug || null,
      description: area.description || '',
      lat: normalizeCoordinate(area.lat),
      lng: normalizeCoordinate(area.long !== undefined ? area.long : area.lng),
    }));
  }

  /**
   * Fetch branches for an area
   * Endpoint: GET /wp-json/api/v1/areas/{areaId}/branches/
   */
  async getBranchesByArea(areaExternalId) {
    const res = await this.request(`/wp-json/api/v1/areas/${areaExternalId}/branches/`);
    if (!res.ok) {
      throw new ExternalServiceError(
        `Failed to fetch branches for area ${areaExternalId} from external API (status ${res.status})`
      );
    }

    const rawList = res.data?.data || res.data || [];
    if (!Array.isArray(rawList)) {
      return [];
    }

    return rawList.map((branch) => ({
      externalId: Number(branch.id),
      name: decodeHtmlEntities(branch.title || branch.name),
      lat: normalizeCoordinate(branch.lat),
      lng: normalizeCoordinate(branch.long !== undefined ? branch.long : branch.lng),
    }));
  }

  // ================== Orders APIs ==================

  /**
   * True once WordPress has the dashboard routes. Until they are deployed it answers rest_no_route,
   * and the older admin routes are used (no line items, no events feed, branch often missing).
   */
  async usesDashboardApi() {
    if (this.dashboardReady) return true;
    if (Date.now() < this.legacyUntil) return false;
    this.probe ??= this.request(`${DASHBOARD_PATH}/orders/statuses`)
      .then((res) => {
        this.dashboardReady = !isMissingRoute(res);
        if (!this.dashboardReady) {
          this.legacyUntil = Date.now() + LEGACY_RECHECK_MS;
          logger.warn('[ExternalApi] WordPress has no dashboard routes yet, using the older order routes');
        }
        return this.dashboardReady;
      })
      .finally(() => {
        this.probe = null;
      });
    return this.probe;
  }

  async requireToken() {
    const token = await this.getAuthToken();
    if (!token) {
      throw new ExternalServiceError(
        'External credentials are not configured or were rejected', 'EXTERNAL_UNAUTHORIZED');
    }
  }

  /** One page of the older administrative order feed (raw response). */
  async getAdminOrders(params = {}) {
    await this.requireToken();
    const queryParams = new URLSearchParams();
    for (const key of ['page', 'limit', 'status', 'search', 'order']) {
      if (params[key]) queryParams.set(key, params[key]);
    }
    const queryString = queryParams.toString() ? `?${queryParams.toString()}` : '';
    return this.request(`/wp-json/api/v1/admin/orders${queryString}`);
  }

  /**
   * Every order in the feed, newest first. Fails as a whole if any page fails, so a partial
   * list is never presented as the full one. `complete` is false only when the page cap is hit.
   */
  async getAllOrders() {
    return (await this.usesDashboardApi())
      ? this.readAllPages((page) =>
          this.request(
            `${DASHBOARD_PATH}/orders?page=${page}&limit=${DASHBOARD_PAGE_SIZE}&sort=created_at&order=desc`))
      : this.readAllPages((page) => this.getAdminOrders({ page, limit: LEGACY_PAGE_SIZE }));
  }

  async readAllPages(requestPage) {
    const maxPages = parseInt(process.env.EXTERNAL_ORDERS_MAX_PAGES || '200', 10);
    const fetchPage = async (page) => {
      const data = unwrapEnvelope(await requestPage(page));
      const orders = Array.isArray(data) ? data : data.results || data.orders;
      if (!Array.isArray(orders)) {
        throw new ExternalServiceError(
          'Unexpected orders payload from external API', 'EXTERNAL_INVALID_RESPONSE');
      }
      return { orders, pagination: data.pagination || null };
    };

    const first = await fetchPage(1);
    const totalPages = Number(first.pagination?.pages ?? first.pagination?.total_pages) || 1;
    const lastPage = Math.min(totalPages, maxPages);
    const pages = [first.orders];

    for (let start = 2; start <= lastPage; start += 4) {
      const batch = [];
      for (let p = start; p < start + 4 && p <= lastPage; p++) batch.push(fetchPage(p));
      for (const result of await Promise.all(batch)) pages.push(result.orders);
    }

    // An order created while we page shifts later rows, so the same order can appear twice
    const byId = new Map();
    for (const order of pages.flat()) {
      const id = String(order.order_id ?? order.id);
      if (!byId.has(id)) byId.set(id, order);
    }

    if (totalPages > maxPages) {
      logger.warn(`[ExternalApi] Order feed has ${totalPages} pages, only ${maxPages} were loaded`);
    }
    return { orders: [...byId.values()], complete: totalPages <= maxPages };
  }

  /** One order, or null when WordPress does not have it. The dashboard route includes its items. */
  async getOrder(orderId) {
    if (!(await this.usesDashboardApi())) {
      const { orders } = await this.readAllPages((page) =>
        this.getAdminOrders({ page, limit: LEGACY_PAGE_SIZE, search: String(orderId) }));
      return orders.find((o) => String(o.order_id ?? o.id) === String(orderId)) || null;
    }
    const res = await this.request(`${DASHBOARD_PATH}/orders/${encodeURIComponent(orderId)}`);
    if (res.status === 404 && !isMissingRoute(res)) return null;
    const order = unwrapEnvelope(res);
    // The list has these two at the top level, the details inside `timestamps`
    return {
      ...order,
      created_at: order.created_at ?? order.timestamps?.created_at ?? null,
      updated_at: order.updated_at ?? order.timestamps?.updated_at ?? null,
    };
  }

  async getOrderStatuses() {
    return this.request(
      (await this.usesDashboardApi()) ? `${DASHBOARD_PATH}/orders/statuses` : '/wp-json/api/v1/orders/statuses');
  }

  /**
   * Change the official WooCommerce status. Never retried automatically.
   * @param actor the local employee; WordPress records it only when the server key is used
   * @param requestId WordPress applies one request id once
   */
  async updateOrderStatus(orderId, { status, expectedStatus, reason, actor, requestId }) {
    const id = encodeURIComponent(orderId);
    const send = async (path, method, body) =>
      unwrapEnvelope(
        await this.request(path, {
          method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }));

    if (await this.usesDashboardApi()) {
      return send(`${DASHBOARD_PATH}/orders/${id}/status`, 'PATCH', {
        status, expected_status: expectedStatus, reason: reason || undefined, actor, request_id: requestId,
      });
    }
    await this.requireToken();
    return send(`/wp-json/api/v1/admin/orders/${id}/status`, 'PUT', { status, note: reason || '' });
  }

  /** Events after a cursor, oldest first. Only the dashboard routes have them. */
  async getOrderEvents({ after = null, limit = 100 } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (after) params.set('after', after);
    const data = unwrapEnvelope(await this.request(`${DASHBOARD_PATH}/orders/events?${params}`));
    if (!Array.isArray(data.events)) {
      throw new ExternalServiceError(
        'Unexpected events payload from external API', 'EXTERNAL_INVALID_RESPONSE');
    }
    return { events: data.events, nextCursor: data.next_cursor ?? null, hasMore: Boolean(data.has_more) };
  }
}

export const externalApi = new ExternalApiClient();
