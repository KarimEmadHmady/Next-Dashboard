import { pool } from '../config/db.js';

/**
 * UTC access to the order_* tables. The shared pool reads DATETIME in the server's local timezone,
 * which existing tables rely on, so UTC is opted into per query instead of changing the pool.
 */

/** Date -> 'YYYY-MM-DD HH:MM:SS.mmm' in UTC */
export const toSqlUtc = (date) =>
  date ? new Date(date).toISOString().replace('T', ' ').replace('Z', '') : null;

export const utcQuery = async (sql, params = [], conn = pool) => {
  const [rows] = await conn.query({ sql, timezone: 'Z' }, params);
  return rows;
};

export const toIso = (date) => (date ? new Date(date).toISOString() : null);

/**
 * Parses a WordPress timestamp. The site runs on UTC (gmt_offset 0) and sends
 * "YYYY-MM-DD HH:MM:SS" with no offset, so a missing offset means UTC. Returns null if invalid.
 */
export const parseExternalDate = (value) => {
  if (!value) return null;
  let text = String(value).trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(text)) text += 'Z';
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** Runs fn inside a transaction and always releases the connection. */
export const withTransaction = async (fn) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};
