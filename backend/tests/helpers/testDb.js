/**
 * Import this FIRST. It points the app at a separate "<DB_NAME>_test" database, recreated on every
 * run, so tests never write mock orders into the real one.
 */
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';

dotenv.config();
process.env.DB_NAME = `${(process.env.DB_NAME || 'roxy_store_db').replace(/_test$/, '')}_test`;
process.env.ORDERS_CACHE_TTL_SECONDS = '30';
delete process.env.EXTERNAL_DASHBOARD_API_KEY;
process.env.ORDER_COMPLETE_ON_DELIVERY = 'false';
process.env.WOOCOMMERCE_WEBHOOK_SECRET = 'test-secret';
process.env.BUSINESS_TIMEZONE = 'Africa/Cairo';
process.env.ORDER_BRANCH_FIELD = 'branch_id';

export const setupTestDb = async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  });
  await conn.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
  await conn.end();

  const { initializeDatabase } = await import('../../src/db/initDb.js');
  const { query } = await import('../../src/config/db.js');
  await initializeDatabase();
  await initializeDatabase(); // must be safe to run on every start

  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const areaA = id(1), areaB = id(2), storeA = id(11), storeB = id(12);
  await query('INSERT INTO areas (id, external_id, name) VALUES (?, 77, "Area A"), (?, 78, "Area B")', [areaA, areaB]);
  await query('INSERT INTO stores (id, external_id, name, area_id) VALUES (?, 301, "Store A", ?), (?, 302, "Store B", ?)',
    [storeA, areaA, storeB, areaB]);

  const users = {
    op: ['OPERATION_MANAGER', null, null], areaA: ['AREA_MANAGER', areaA, null],
    managerA: ['STORE_MANAGER', areaA, storeA], managerB: ['STORE_MANAGER', areaB, storeB],
    userA: ['STORE_USER', areaA, storeA], userA2: ['STORE_USER', areaA, storeA], userB: ['STORE_USER', areaB, storeB],
  };
  const actors = {};
  let n = 100;
  for (const [name, [role, area, store]] of Object.entries(users)) {
    const userId = id(n++);
    await query('INSERT INTO users (id, name, email, password_hash, role, area_id, store_id) VALUES (?, ?, ?, "x", ?, ?, ?)',
      [userId, name, `${name}@test.local`, role, area, store]);
    actors[name] = { id: userId, name, role, areaId: area, storeId: store };
  }
  return { actors, areaA, areaB, storeA, storeB };
};
