const pool = require("./dbConfig");

/**
 * Automatically creates necessary database performance indexes if they do not already exist.
 * This guarantees fast query execution and prevents full table scans on large datasets.
 */

async function ensureDatabaseIndexes() {
  const ensureIndex = async (table, indexName, columns) => {
    try {
      const [rows] = await pool.query(
        `SHOW INDEX FROM ${table} WHERE Key_name = ?`,
        [indexName]
      );
      if (rows.length === 0) {
        await pool.query(`CREATE INDEX ${indexName} ON ${table} (${columns})`);
        console.log(`⚡ [DB Index] Created index ${indexName} on ${table}(${columns})`);
      }
    } catch (err) {
      // Don't crash server if table doesn't exist or column type prevents index
      console.warn(`⚠️ [DB Index] Could not check/create index ${indexName} on ${table}:`, err.message);
    }
  };

  const ensureColumn = async (table, col, def) => {
    try {
      const [cols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE ?`, [col]);
      if (cols.length === 0) {
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        console.log(`⚡ [DB Schema] Added column ${col} to ${table}`);
      }
    } catch (err) {
      console.warn(`⚠️ [DB Schema] Column check ${col} on ${table}:`, err.message);
    }
  };

  try {
    // 0. Ensure created_date / created_at columns NEVER auto-update on row edits
    let strippedOnUpdate = false;
    try {
      const [onUpdateCols] = await pool.query(`
        SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND COLUMN_NAME IN ('created_date', 'created_at')
          AND EXTRA LIKE '%on update%'
      `);
      for (const col of onUpdateCols) {
        const nullSql = col.IS_NULLABLE === 'NO' ? 'NOT NULL' : 'NULL';
        await pool.query(
          `ALTER TABLE \`${col.TABLE_NAME}\` MODIFY COLUMN \`${col.COLUMN_NAME}\` ${col.COLUMN_TYPE} ${nullSql} DEFAULT CURRENT_TIMESTAMP`
        );
        strippedOnUpdate = true;
        console.log(`⚡ [DB Schema] Stripped ON UPDATE CURRENT_TIMESTAMP from ${col.TABLE_NAME}.${col.COLUMN_NAME}`);
      }
    } catch (stripErr) {
      console.warn("⚠️ [DB Schema] Could not strip ON UPDATE from created columns:", stripErr.message);
    }

    // 0b. Repair historical users.created_date rows only when an ON UPDATE trigger was just stripped
    if (strippedOnUpdate) try {
      const [userDateRows] = await pool.query(`
        SELECT u.id, u.created_date,
          LEAST(
            u.created_date,
            COALESCE(IF(u.last_login >= '2020-01-01', u.last_login, NULL), u.created_date),
            COALESCE(aj.d, u.created_date),
            COALESCE(udu.d, u.created_date),
            COALESCE(ua.d, u.created_date),
            COALESCE(usj.d, u.created_date)
          ) AS earliest_d
        FROM users u
        LEFT JOIN (SELECT userId, MIN(created_at) AS d FROM applied_jobs WHERE created_at >= '2020-01-01' GROUP BY userId) aj ON aj.userId = u.id
        LEFT JOIN (SELECT user_id, MIN(created_at) AS d FROM user_daily_usage WHERE created_at >= '2020-01-01' GROUP BY user_id) udu ON udu.user_id = u.id
        LEFT JOIN (SELECT user_id, MIN(created_date) AS d FROM user_address WHERE created_date >= '2020-01-01' GROUP BY user_id) ua ON ua.user_id = u.id
        LEFT JOIN (SELECT user_id, MIN(created_date) AS d FROM user_saved_jobs WHERE created_date >= '2020-01-01' GROUP BY user_id) usj ON usj.user_id = u.id
        ORDER BY u.id DESC
      `);

      const toMs = (s) => {
        if (!s) return NaN;
        return new Date(String(s).replace(' ', 'T')).getTime();
      };
      const ONE_DAY_MS = 24 * 60 * 60 * 1000;
      let minSeenMs = null;
      let minSeenStr = null;
      const repairs = [];

      for (const r of userDateRows) {
        const curMs = toMs(r.created_date);
        if (!Number.isFinite(curMs)) continue;
        const earlyMs = toMs(r.earliest_d);
        let targetStr = null;

        if (Number.isFinite(earlyMs) && curMs - earlyMs > ONE_DAY_MS) {
          targetStr = r.earliest_d;
        }
        const checkMs = targetStr ? toMs(targetStr) : curMs;
        if (minSeenMs !== null && checkMs - minSeenMs > ONE_DAY_MS) {
          targetStr = minSeenStr;
        }
        if (targetStr && targetStr !== r.created_date) {
          repairs.push({ id: r.id, to: targetStr });
        }

        const effectiveMs = targetStr ? toMs(targetStr) : curMs;
        if (minSeenMs === null || effectiveMs < minSeenMs) {
          minSeenMs = effectiveMs;
          minSeenStr = targetStr || r.created_date;
        }
      }

      if (repairs.length > 0) {
        const CHUNK_SIZE = 100;
        for (let i = 0; i < repairs.length; i += CHUNK_SIZE) {
          const chunk = repairs.slice(i, i + CHUNK_SIZE);
          const caseSql = chunk.map(() => "WHEN ? THEN ?").join(" ");
          const caseParams = chunk.flatMap((item) => [item.id, item.to]);
          const idPlaceholders = chunk.map(() => "?").join(",");
          const idParams = chunk.map((item) => item.id);
          await pool.query(
            `UPDATE users SET created_date = CASE id ${caseSql} END WHERE id IN (${idPlaceholders})`,
            [...caseParams, ...idParams]
          );
        }
        console.log(`⚡ [DB Schema] Restored created_date for ${repairs.length} previously overwritten user rows`);
      }
    } catch (repairErr) {
      console.warn("⚠️ [DB Schema] created_date repair check skipped:", repairErr.message);
    }

    // Indexes and columns on `users`
    await ensureColumn("users", "profile_completion", "INT NOT NULL DEFAULT 0");
    await ensureIndex("users", "idx_users_role_active", "role_id, is_active, created_date");
    await ensureIndex("users", "idx_users_role_created", "role_id, created_date, id");
    await ensureIndex("users", "idx_users_role_stats", "role_id, is_active, created_date, profile_completion, last_login, last_active");
    await ensureIndex("users", "idx_users_created_date", "created_date");
    await ensureIndex("users", "idx_users_location", "location(50)");
    await ensureIndex("users", "idx_users_gender", "gender(10)");
    await ensureIndex("users", "idx_users_last_login", "last_login");
    await ensureIndex("users", "idx_users_role_comp", "role_id, profile_completion");
    await ensureIndex("users", "idx_users_email", "email(191)");

    // Indexes on `applied_jobs`
    await ensureIndex("applied_jobs", "idx_applied_jobs_userId", "userId");
    await ensureIndex("applied_jobs", "idx_applied_jobs_postId", "postId");
    await ensureIndex("applied_jobs", "idx_applied_jobs_post_user", "postId, userId");

    // Indexes on `user_saved_jobs`, `job_post_questions`, `user_daily_usage`
    await ensureIndex("user_saved_jobs", "idx_usj_user_job", "user_id, job_post_id");
    await ensureIndex("job_post_questions", "idx_jpq_post_id", "post_id");
    await ensureIndex("user_daily_usage", "idx_udu_user_date", "user_id, usage_date");

    // Indexes on `user_professional`
    await ensureIndex("user_professional", "idx_user_prof_user_del", "user_id, is_deleted");
    await ensureIndex("user_professional", "idx_user_prof_curr", "user_id, currently_working, is_deleted");
    await ensureIndex("user_professional", "idx_user_prof_title", "job_title(100)");
    await ensureIndex("user_professional", "idx_user_prof_comp", "company_name(100)");
    await ensureIndex("user_professional", "idx_user_prof_desig", "designation(100)");

    // Indexes on `user_education`
    await ensureIndex("user_education", "idx_user_edu_user_del", "user_id, is_deleted");
    await ensureIndex("user_education", "idx_user_edu_course", "course(100)");
    await ensureIndex("user_education", "idx_user_edu_qual", "qualification(50)");

    // Ensure industry_types table exists
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS industry_types (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(255) NOT NULL UNIQUE,
          is_active BIT(1) DEFAULT b'1',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
      `);
    } catch (tblErr) {
      console.warn("⚠️ [DB] industry_types check:", tblErr.message);
    }

    // companies columns
    await ensureColumn("companies", "auto_approve", "TINYINT(1) DEFAULT 0");
    await ensureColumn("companies", "max_master_recruiters", "INT DEFAULT 1");
    await ensureColumn("companies", "total_sub_recruiter_seats", "INT DEFAULT 1");
    await ensureColumn("companies", "plan_id", "INT NULL DEFAULT NULL");

    // users columns
    await ensureColumn("users", "auto_approve", "TINYINT(1) DEFAULT 0");
    await ensureColumn("users", "last_login", "DATETIME NULL DEFAULT NULL");
    await ensureColumn("users", "last_active", "DATETIME NULL DEFAULT NULL");
    await ensureColumn("users", "is_profile_active", "TINYINT(1) NOT NULL DEFAULT 1");
    await ensureColumn("users", "profile_deactivated_at", "DATETIME NULL DEFAULT NULL");
    await ensureColumn("users", "profile_deactivation_reason", "VARCHAR(500) NULL DEFAULT NULL");
    await ensureColumn("users", "is_profile_completed", "TINYINT(1) NULL DEFAULT NULL");

    // Replace slow GENERATED LOB-backed columns with regular summary columns + triggers so MariaDB never loads 16MB BLOBs during search
    try {
      const [genCols] = await pool.query(
        `SHOW COLUMNS FROM users WHERE Field IN ('profile_image_src', 'resume_src') AND Extra LIKE '%GENERATED%'`
      );
      if (genCols.length > 0) {
        try {
          await pool.query(`DROP INDEX idx_users_role_resume ON users`).catch(() => {});
          await pool.query(`ALTER TABLE users DROP COLUMN IF EXISTS profile_image_src, DROP COLUMN IF EXISTS resume_src`);
          console.log("⚡ [DB Schema] Replaced generated LOB columns on users with regular summary columns");
        } catch (dropErr) {
          console.warn("⚠️ [DB Schema] Drop generated cols:", dropErr.message);
        }
      }
    } catch (_) {}

    const [addedImgCol] = await pool.query(`SHOW COLUMNS FROM users LIKE 'profile_image_src'`);
    const [addedResCol] = await pool.query(`SHOW COLUMNS FROM users LIKE 'resume_src'`);
    await ensureColumn("users", "profile_image_src", "VARCHAR(512) NULL DEFAULT NULL");
    await ensureColumn("users", "resume_src", "VARCHAR(512) NULL DEFAULT NULL");

    if (addedImgCol.length === 0 || addedResCol.length === 0) {
      try {
        await pool.query(`
          UPDATE users SET
            profile_image_src = CASE
              WHEN profile_image IS NULL OR profile_image = '' OR profile_image = 'null' THEN NULL
              WHEN profile_image LIKE 'http%' OR profile_image LIKE '/uploads/%' THEN LEFT(profile_image, 512)
              ELSE '__BLOB__'
            END,
            resume_src = CASE
              WHEN resume IS NULL OR resume = '' OR resume = 'null' THEN NULL
              WHEN resume LIKE 'http%' OR resume LIKE '/uploads/%' THEN LEFT(resume, 512)
              ELSE '__BLOB__'
            END
        `);
        console.log("⚡ [DB Schema] Backfilled profile_image_src and resume_src on users");
      } catch (bfErr) {
        console.warn("⚠️ [DB Schema] Backfill warning:", bfErr.message);
      }
    }

    try {
      const [existingTriggers] = await pool.query(`SHOW TRIGGERS WHERE \`Table\` = 'users' AND \`Trigger\` IN ('trg_users_media_insert', 'trg_users_media_update')`);
      if (existingTriggers.length < 2) {
        await pool.query(`DROP TRIGGER IF EXISTS trg_users_media_insert`);
        await pool.query(`
          CREATE TRIGGER trg_users_media_insert BEFORE INSERT ON users
          FOR EACH ROW
          BEGIN
            SET NEW.profile_image_src = CASE
              WHEN NEW.profile_image IS NULL OR NEW.profile_image = '' OR NEW.profile_image = 'null' THEN NULL
              WHEN NEW.profile_image LIKE 'http%' OR NEW.profile_image LIKE '/uploads/%' THEN LEFT(NEW.profile_image, 512)
              ELSE '__BLOB__'
            END;
            SET NEW.resume_src = CASE
              WHEN NEW.resume IS NULL OR NEW.resume = '' OR NEW.resume = 'null' THEN NULL
              WHEN NEW.resume LIKE 'http%' OR NEW.resume LIKE '/uploads/%' THEN LEFT(NEW.resume, 512)
              ELSE '__BLOB__'
            END;
          END
        `);
        await pool.query(`DROP TRIGGER IF EXISTS trg_users_media_update`);
        await pool.query(`
          CREATE TRIGGER trg_users_media_update BEFORE UPDATE ON users
          FOR EACH ROW
          BEGIN
            IF NOT (NEW.profile_image <=> OLD.profile_image) THEN
              SET NEW.profile_image_src = CASE
                WHEN NEW.profile_image IS NULL OR NEW.profile_image = '' OR NEW.profile_image = 'null' THEN NULL
                WHEN NEW.profile_image LIKE 'http%' OR NEW.profile_image LIKE '/uploads/%' THEN LEFT(NEW.profile_image, 512)
                ELSE '__BLOB__'
              END;
            END IF;
            IF NOT (NEW.resume <=> OLD.resume) THEN
              SET NEW.resume_src = CASE
                WHEN NEW.resume IS NULL OR NEW.resume = '' OR NEW.resume = 'null' THEN NULL
                WHEN NEW.resume LIKE 'http%' OR NEW.resume LIKE '/uploads/%' THEN LEFT(NEW.resume, 512)
                ELSE '__BLOB__'
              END;
            END IF;
          END
        `);
      }
    } catch (trgErr) {
      console.warn("⚠️ [DB Schema] Trigger setup skipped:", trgErr.message);
    }

    await ensureIndex("users", "idx_users_role_resume", "role_id, resume_src(20)");

    // candidate_folder_items index for fast candidate lookup
    await ensureIndex("candidate_folder_items", "idx_cfi_candidate", "candidate_id");

    // job_post columns
    await ensureColumn("job_post", "approval_status", "VARCHAR(50) DEFAULT 'approved'");
    await ensureColumn("job_post", "approved_at", "DATETIME NULL");
    await ensureColumn("job_post", "rejection_reason", "TEXT NULL");
    await ensureColumn("job_post", "is_closed", "TINYINT(1) DEFAULT 0");
    await ensureColumn("job_post", "team_members", "JSON NULL");
    await ensureColumn("job_post", "apply_link", "VARCHAR(500) NULL");
    await ensureColumn("job_post", "is_walk_in", "TINYINT(1) DEFAULT 0");
    await ensureColumn("job_post", "walk_in_start_date", "DATE NULL");
    await ensureColumn("job_post", "walk_in_end_date", "DATE NULL");
    await ensureColumn("job_post", "walk_in_start_time", "VARCHAR(50) NULL");
    await ensureColumn("job_post", "walk_in_end_time", "VARCHAR(50) NULL");
    await ensureColumn("job_post", "recruiter_name", "VARCHAR(255) NULL");
    await ensureColumn("job_post", "mobile_number", "VARCHAR(50) NULL");
    await ensureColumn("job_post", "venue_address", "TEXT NULL");
    await ensureColumn("job_post", "google_maps_url", "VARCHAR(500) NULL");
    await ensureColumn("job_post", "variable_amount", "DECIMAL(10,2) NULL");
    await ensureColumn("job_post", "variable_format", "VARCHAR(50) NULL");
    await ensureColumn("job_post", "bonus_amount", "DECIMAL(10,2) NULL");
    await ensureColumn("job_post", "bonus_format", "VARCHAR(50) NULL");
    await ensureColumn("job_post", "expire_in_months", "DECIMAL(3,1) NULL DEFAULT 1");
    await pool.query("ALTER TABLE job_post MODIFY COLUMN expire_in_months DECIMAL(3,1) NULL DEFAULT 1").catch(() => {});
    await ensureColumn("job_post", "expires_at", "DATETIME NULL");
    await ensureIndex("job_post", "idx_job_post_expires_at", "expires_at");
    await ensureIndex("job_post", "idx_job_post_company_name", "company_name(100)");
    await ensureIndex("job_post", "idx_job_post_filter_nature", "job_nature, experience_type, is_closed, approval_status");
    await ensureColumn("job_post", "has_logo_priority", "TINYINT(1) GENERATED ALWAYS AS (CASE WHEN company_logo IS NOT NULL AND company_logo != '' AND company_logo NOT LIKE '%dummy%' THEN 0 ELSE 1 END) STORED");
    await ensureIndex("job_post", "idx_logo_created", "approval_status, is_closed, has_logo_priority, created_at DESC");
    await ensureColumn("job_post", "primary_category", "VARCHAR(150) GENERATED ALWAYS AS (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(job_category), job_category, '[]'), '$[0]')), '')) STORED");
    await ensureIndex("job_post", "idx_primary_category", "primary_category, approval_status, is_closed");
    await ensureColumn("job_post", "secondary_category", "VARCHAR(150) GENERATED ALWAYS AS (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(job_category), job_category, '[]'), '$[1]')), '')) STORED");
    await ensureIndex("job_post", "idx_secondary_category", "secondary_category, approval_status, is_closed");

    // subscription_plans columns
    await ensureColumn("subscription_plans", "email_limit", "INT NOT NULL DEFAULT 50");
    await ensureColumn("subscription_plans", "whatsapp_limit", "INT NOT NULL DEFAULT 50");
    await ensureColumn("subscription_plans", "excel_download_limit", "INT NOT NULL DEFAULT 50");
    await ensureColumn("subscription_plans", "sub_recruiter_limit", "INT NOT NULL DEFAULT 1");

    // subscription_usage columns
    await ensureColumn("subscription_usage", "emails_sent", "INT NOT NULL DEFAULT 0");
    await ensureColumn("subscription_usage", "emails_used", "INT NOT NULL DEFAULT 0");
    await ensureColumn("subscription_usage", "whatsapp_messages_sent", "INT NOT NULL DEFAULT 0");
    await ensureColumn("subscription_usage", "whatsapp_used", "INT NOT NULL DEFAULT 0");
    await ensureColumn("subscription_usage", "excel_downloads_used", "INT NOT NULL DEFAULT 0");

    // blogs columns
    await ensureColumn("blogs", "category", "VARCHAR(100) NULL DEFAULT 'Career Advice'");

    // Initialize Support Tickets tables and demo data if needed
    try {
      const SupportTicketModel = require("../models/SupportTicketModel");
      await SupportTicketModel.initTable();
    } catch (ticketErr) {
      console.warn("⚠️ [Support Tickets] Init check:", ticketErr.message);
    }

    console.log("✅ [DB Index] Database search indexes and schemas verified successfully");
  } catch (error) {
    console.warn("⚠️ [DB Index] Index verification warning:", error.message);
  }
}

module.exports = ensureDatabaseIndexes;

