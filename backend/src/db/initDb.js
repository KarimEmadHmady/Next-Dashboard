import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import { logger } from '../utils/logger.util.js';

dotenv.config();

const DB_HOST = process.env.DB_HOST || 'localhost';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';
const DB_NAME = process.env.DB_NAME || 'roxy_store_db';

export const initializeDatabase = async () => {
  let connection;
  try {
    // 1. Connect without db to ensure database exists
    connection = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
    });

    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
    );
    await connection.changeUser({ database: DB_NAME });

    logger.info(`Database "${DB_NAME}" ready. Initializing tables...`);

    const columnExists = async (table, col) => {
      const [rows] = await connection.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS 
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [DB_NAME, table, col]
      );
      return rows.length > 0;
    };

    // 2. Table: areas
    await connection.query(`
      CREATE TABLE IF NOT EXISTS areas (
        id VARCHAR(36) PRIMARY KEY,
        external_id INT NOT NULL UNIQUE,
        name VARCHAR(255) NOT NULL,
        slug VARCHAR(255) DEFAULT NULL,
        lat DECIMAL(10,8) DEFAULT NULL,
        lng DECIMAL(11,8) DEFAULT NULL,
        is_active BOOLEAN DEFAULT TRUE,
        synced_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_areas_is_active (is_active),
        INDEX idx_areas_external_id (external_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 3. Table: stores
    await connection.query(`
      CREATE TABLE IF NOT EXISTS stores (
        id VARCHAR(36) PRIMARY KEY,
        external_id INT NOT NULL UNIQUE,
        name VARCHAR(255) NOT NULL,
        area_id VARCHAR(36) NOT NULL,
        lat DECIMAL(10,8) DEFAULT NULL,
        lng DECIMAL(11,8) DEFAULT NULL,
        is_active BOOLEAN DEFAULT TRUE,
        synced_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_stores_area_id (area_id),
        INDEX idx_stores_is_active (is_active),
        INDEX idx_stores_external_id (external_id),
        CONSTRAINT fk_stores_area FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // ================== Non-Destructive Migrations ==================
    // Migrate areas table
    if (!(await columnExists('areas', 'external_id'))) {
      logger.info('Migrating areas: adding external_id column...');
      await connection.query(`ALTER TABLE areas ADD COLUMN external_id INT NULL`);
      const [existingAreas] = await connection.query(`SELECT id, name FROM areas WHERE external_id IS NULL`);
      let syntheticAreaId = -100;
      for (const a of existingAreas) {
        if (a.name === 'New Cairo') {
          await connection.query(`UPDATE areas SET external_id = 77 WHERE id = ?`, [a.id]);
        } else if (a.name === 'Nasr City') {
          await connection.query(`UPDATE areas SET external_id = 78 WHERE id = ?`, [a.id]);
        } else if (a.name === 'Heliopolis') {
          await connection.query(`UPDATE areas SET external_id = 79 WHERE id = ?`, [a.id]);
        } else {
          await connection.query(`UPDATE areas SET external_id = ? WHERE id = ?`, [syntheticAreaId--, a.id]);
        }
      }
      await connection.query(`ALTER TABLE areas MODIFY COLUMN external_id INT NOT NULL UNIQUE`);
    }
    if (!(await columnExists('areas', 'slug'))) {
      await connection.query(`ALTER TABLE areas ADD COLUMN slug VARCHAR(255) NULL`);
    }
    if (!(await columnExists('areas', 'lat'))) {
      await connection.query(`ALTER TABLE areas ADD COLUMN lat DECIMAL(10,8) NULL`);
    }
    if (!(await columnExists('areas', 'lng'))) {
      await connection.query(`ALTER TABLE areas ADD COLUMN lng DECIMAL(11,8) NULL`);
    }
    if (!(await columnExists('areas', 'is_active'))) {
      await connection.query(`ALTER TABLE areas ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE`);
      await connection.query(`ALTER TABLE areas ADD INDEX idx_areas_is_active (is_active)`);
    }
    if (!(await columnExists('areas', 'synced_at'))) {
      await connection.query(`ALTER TABLE areas ADD COLUMN synced_at TIMESTAMP NULL`);
    }

    // Migrate stores table
    if (!(await columnExists('stores', 'external_id'))) {
      logger.info('Migrating stores: adding external_id column...');
      await connection.query(`ALTER TABLE stores ADD COLUMN external_id INT NULL`);
      const [existingStores] = await connection.query(`SELECT id FROM stores WHERE external_id IS NULL`);
      let syntheticStoreId = -200;
      for (const s of existingStores) {
        await connection.query(`UPDATE stores SET external_id = ? WHERE id = ?`, [syntheticStoreId--, s.id]);
      }
      await connection.query(`ALTER TABLE stores MODIFY COLUMN external_id INT NOT NULL UNIQUE`);
    }
    if (!(await columnExists('stores', 'lat'))) {
      await connection.query(`ALTER TABLE stores ADD COLUMN lat DECIMAL(10,8) NULL`);
    }
    if (!(await columnExists('stores', 'lng'))) {
      await connection.query(`ALTER TABLE stores ADD COLUMN lng DECIMAL(11,8) NULL`);
    }
    if (!(await columnExists('stores', 'synced_at'))) {
      await connection.query(`ALTER TABLE stores ADD COLUMN synced_at TIMESTAMP NULL`);
    }

    // 4. Table: users
    await connection.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(36) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,

        email VARCHAR(255) NOT NULL,
        phone VARCHAR(50) DEFAULT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('OPERATION_MANAGER', 'AREA_MANAGER', 'STORE_MANAGER', 'STORE_USER') NOT NULL,
        area_id VARCHAR(36) DEFAULT NULL,
        store_id VARCHAR(36) DEFAULT NULL,
        is_active BOOLEAN DEFAULT TRUE,
        created_by_id VARCHAR(36) DEFAULT NULL,
        failed_login_count INT DEFAULT 0,
        locked_until DATETIME DEFAULT NULL,
        last_login_at DATETIME DEFAULT NULL,
        token_version INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        deleted_at DATETIME DEFAULT NULL,
        UNIQUE KEY uq_users_email (email),
        UNIQUE KEY uq_users_phone (phone),
        INDEX idx_users_role (role),
        INDEX idx_users_area_id (area_id),
        INDEX idx_users_store_id (store_id),
        INDEX idx_users_is_active (is_active),
        INDEX idx_users_deleted_at (deleted_at),
        CONSTRAINT fk_users_area FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE SET NULL,
        CONSTRAINT fk_users_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE SET NULL,
        CONSTRAINT fk_users_created_by FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 5. Table: refresh_tokens
    await connection.query(`
      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id VARCHAR(36) PRIMARY KEY,
        user_id VARCHAR(36) NOT NULL,
        token_hash VARCHAR(64) NOT NULL,
        family_id VARCHAR(36) NOT NULL,
        expires_at DATETIME NOT NULL,
        revoked_at DATETIME DEFAULT NULL,
        replaced_by_id VARCHAR(36) DEFAULT NULL,
        user_agent VARCHAR(500) DEFAULT NULL,
        ip VARCHAR(45) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_refresh_tokens_user_id (user_id),
        INDEX idx_refresh_tokens_token_hash (token_hash),
        INDEX idx_refresh_tokens_family_id (family_id),
        CONSTRAINT fk_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 6. Table: audit_logs
    await connection.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR(36) PRIMARY KEY,
        user_id VARCHAR(36) DEFAULT NULL,
        action VARCHAR(100) NOT NULL,
        target_type VARCHAR(50) DEFAULT NULL,
        target_id VARCHAR(36) DEFAULT NULL,
        details JSON DEFAULT NULL,
        ip VARCHAR(45) DEFAULT NULL,
        user_agent VARCHAR(500) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_audit_logs_user_id (user_id),
        INDEX idx_audit_logs_action (action),
        INDEX idx_audit_logs_created_at (created_at),
        CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // ================== Local order operations ==================
    // WordPress stays the owner of the order itself; these tables hold only what happens locally.
    // All DATETIME(3) columns below are UTC (written and read through utils/utc.util.js).

    // 7. Table: order_details (one row per external order)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_details (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        external_order_id BIGINT UNSIGNED NOT NULL,
        received_at DATETIME(3) NOT NULL,
        discovery_source VARCHAR(20) NOT NULL,
        external_created_at DATETIME(3) DEFAULT NULL,
        external_updated_at DATETIME(3) DEFAULT NULL,
        external_status VARCHAR(50) DEFAULT NULL,
        external_status_as_of DATETIME(3) DEFAULT NULL,
        external_branch_id INT DEFAULT NULL,
        external_area_id INT DEFAULT NULL,
        assigned_employee_id VARCHAR(36) DEFAULT NULL,
        assigned_at DATETIME(3) DEFAULT NULL,
        preparation_employee_id VARCHAR(36) DEFAULT NULL,
        preparation_started_at DATETIME(3) DEFAULT NULL,
        preparation_completed_at DATETIME(3) DEFAULT NULL,
        delivery_employee_id VARCHAR(36) DEFAULT NULL,
        delivery_started_by_id VARCHAR(36) DEFAULT NULL,
        delivery_started_at DATETIME(3) DEFAULT NULL,
        delivery_confirmed_by_id VARCHAR(36) DEFAULT NULL,
        delivered_at DATETIME(3) DEFAULT NULL,
        local_workflow_status ENUM('received','assigned','preparing','prepared','out_for_delivery','delivered')
          NOT NULL DEFAULT 'received',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_order_details_external (external_order_id),
        INDEX idx_order_details_stage (local_workflow_status),
        INDEX idx_order_details_received (received_at),
        INDEX idx_order_details_branch (external_branch_id),
        CONSTRAINT fk_od_assignee FOREIGN KEY (assigned_employee_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_od_preparer FOREIGN KEY (preparation_employee_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_od_courier FOREIGN KEY (delivery_employee_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_od_handoff FOREIGN KEY (delivery_started_by_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_od_confirmer FOREIGN KEY (delivery_confirmed_by_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 8. Table: order_events (append-only ledger; the application never updates or deletes rows)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_events (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        external_event_id VARCHAR(191) DEFAULT NULL,
        order_id BIGINT UNSIGNED NOT NULL,
        event_type VARCHAR(60) NOT NULL,
        title VARCHAR(255) NOT NULL,
        description TEXT DEFAULT NULL,
        old_value VARCHAR(255) DEFAULT NULL,
        new_value VARCHAR(255) DEFAULT NULL,
        actor_user_id VARCHAR(36) DEFAULT NULL,
        actor_name_snapshot VARCHAR(255) DEFAULT NULL,
        actor_role_snapshot VARCHAR(50) DEFAULT NULL,
        source VARCHAR(40) NOT NULL,
        occurred_at DATETIME(3) NOT NULL,
        received_at DATETIME(3) NOT NULL,
        metadata JSON DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_order_events_external (external_event_id),
        INDEX idx_order_events_timeline (order_id, occurred_at, id),
        INDEX idx_order_events_type (event_type, occurred_at),
        CONSTRAINT fk_oe_order FOREIGN KEY (order_id) REFERENCES order_details(id),
        CONSTRAINT fk_oe_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 9. Table: order_assignments (history; the open row has unassigned_at = NULL)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_assignments (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        order_id BIGINT UNSIGNED NOT NULL,
        employee_id VARCHAR(36) DEFAULT NULL,
        assigned_by_user_id VARCHAR(36) DEFAULT NULL,
        assigned_at DATETIME(3) NOT NULL,
        unassigned_at DATETIME(3) DEFAULT NULL,
        note VARCHAR(1000) DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_order_assignments_order (order_id, assigned_at),
        INDEX idx_order_assignments_employee (employee_id),
        CONSTRAINT fk_oa_order FOREIGN KEY (order_id) REFERENCES order_details(id),
        CONSTRAINT fk_oa_employee FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_oa_assigner FOREIGN KEY (assigned_by_user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 10. Table: order_notes (internal only, never sent to WordPress)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_notes (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        order_id BIGINT UNSIGNED NOT NULL,
        note TEXT NOT NULL,
        visibility ENUM('internal') NOT NULL DEFAULT 'internal',
        created_by_user_id VARCHAR(36) DEFAULT NULL,
        idempotency_key VARCHAR(100) DEFAULT NULL,
        noted_at DATETIME(3) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_order_notes_idempotency (order_id, created_by_user_id, idempotency_key),
        INDEX idx_order_notes_order (order_id, noted_at),
        CONSTRAINT fk_on_order FOREIGN KEY (order_id) REFERENCES order_details(id),
        CONSTRAINT fk_on_author FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 11. Table: order_sync_logs (inbound event inbox + outbound status updates)
    // status: pending | success | failed | uncertain (sent, outcome unknown until reconciled)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_sync_logs (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        external_event_id VARCHAR(191) DEFAULT NULL,
        order_id BIGINT UNSIGNED DEFAULT NULL,
        direction VARCHAR(20) NOT NULL,
        operation VARCHAR(50) NOT NULL,
        status VARCHAR(20) NOT NULL,
        attempt_count INT NOT NULL DEFAULT 1,
        request_id VARCHAR(36) DEFAULT NULL,
        requested_value VARCHAR(100) DEFAULT NULL,
        actor_user_id VARCHAR(36) DEFAULT NULL,
        http_status INT DEFAULT NULL,
        error_code VARCHAR(100) DEFAULT NULL,
        error_message VARCHAR(500) DEFAULT NULL,
        matched_event_id BIGINT UNSIGNED DEFAULT NULL,
        started_at DATETIME(3) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_order_sync_logs_event (external_event_id),
        INDEX idx_order_sync_logs_order (order_id, operation, status),
        INDEX idx_order_sync_logs_status (status, operation),
        INDEX idx_order_sync_logs_matched (matched_event_id),
        CONSTRAINT fk_osl_order FOREIGN KEY (order_id) REFERENCES order_details(id),
        CONSTRAINT fk_osl_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 12. Table: order_sync_state (last committed cursor of the WordPress events feed)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_sync_state (
        name VARCHAR(50) PRIMARY KEY,
        cursor_value VARCHAR(255) DEFAULT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 13. Table: analytics_thresholds (waiting-time limits saved by the Operation Manager)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS analytics_thresholds (
        stage VARCHAR(20) PRIMARY KEY,
        warning_minutes INT UNSIGNED NOT NULL,
        critical_minutes INT UNSIGNED NOT NULL,
        updated_by VARCHAR(36) DEFAULT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT fk_at_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    logger.info('Database tables initialized successfully');
    return true;
  } catch (error) {
    logger.error('Database initialization failed:', error.message);
    throw error;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
};
