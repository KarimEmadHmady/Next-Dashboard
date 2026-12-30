import { EventTitles } from '../../config/orderWorkflow.js';
import { toIso, toSqlUtc, utcQuery } from '../../utils/utc.util.js';

const COLUMNS = `external_event_id, order_id, event_type, title, description, old_value, new_value,
  actor_user_id, actor_name_snapshot, actor_role_snapshot, source, occurred_at, received_at, metadata`;

const toRow = (event) => {
  const receivedAt = event.receivedAt || new Date();
  return [
    event.externalEventId || null,
    event.orderId,
    event.type,
    event.title || EventTitles[event.type] || event.type,
    event.description || null,
    event.oldValue ?? null,
    event.newValue ?? null,
    event.actor?.id || null,
    event.actor?.name || null,
    event.actor?.role || null,
    event.source,
    toSqlUtc(event.occurredAt || receivedAt),
    toSqlUtc(receivedAt),
    event.metadata ? JSON.stringify(event.metadata) : null,
  ];
};

/** Appends events to the ledger. Must run on the transaction that changes the related state. */
export const appendEvents = async (conn, events) => {
  for (let i = 0; i < events.length; i += 200) {
    await conn.query(`INSERT INTO order_events (${COLUMNS}) VALUES ?`, [
      events.slice(i, i + 200).map(toRow),
    ]);
  }
};

const encodeCursor = (row) =>
  Buffer.from(`${toSqlUtc(row.occurred_at)}|${row.id}`).toString('base64url');

/** @returns {[string, string] | null} [occurred_at, id] */
export const decodeCursor = (cursor) => {
  const match = /^(\d{4}-\d{2}-\d{2} [\d:.]+)\|(\d+)$/.exec(
    Buffer.from(String(cursor), 'base64url').toString('utf8')
  );
  return match ? [match[1], match[2]] : null;
};

/** Oldest first; the event id breaks ties between events with the same time. */
export const listEvents = async ({ orderId, cursor = null, limit = 100 }) => {
  const rows = await utcQuery(
    `SELECT * FROM order_events
     WHERE order_id = ? ${cursor ? 'AND (occurred_at > ? OR (occurred_at = ? AND id > ?))' : ''}
     ORDER BY occurred_at, id LIMIT ?`,
    [orderId, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : []), limit + 1]
  );
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;

  return {
    timeline: page.map((row) => ({
      event_id: String(row.id),
      external_event_id: row.external_event_id,
      event_type: row.event_type,
      title: row.title,
      description: row.description,
      old_value: row.old_value,
      new_value: row.new_value,
      actor: {
        id: row.actor_user_id,
        name: row.actor_name_snapshot,
        role: row.actor_role_snapshot,
      },
      source: row.source,
      occurred_at: toIso(row.occurred_at),
      received_at: toIso(row.received_at),
      metadata: (typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata) || {},
    })),
    pagination: {
      next_cursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
      has_more: hasMore,
    },
  };
};
