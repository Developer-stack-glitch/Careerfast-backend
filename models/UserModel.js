const pool = require("../config/dbConfig");
const bcrypt = require("bcrypt");

const computeIsProfileCompleted = (user) => {
  if (!user) return false;
  if (user.is_profile_completed !== null && user.is_profile_completed !== undefined) {
    return Number(user.is_profile_completed) === 1;
  }
  const hasName = Boolean(user.first_name && String(user.first_name).trim());
  const hasLoc = Boolean(user.location && String(user.location).trim());
  const hasProf = Boolean(
    (user.user_type && String(user.user_type).trim()) ||
    (user.headline && String(user.headline).trim()) ||
    Number(user.profile_completion || 0) >= 50
  );
  return hasName && hasLoc && hasProf;
};

const UserModel = {
  computeIsProfileCompleted,
  recalculateProfileCompletion: async (userId) => {
    try {
      if (!userId) return;
      // Use lightweight indexed/VARCHAR(512) columns (profile_image_src, resume_src)
      // instead of reading multi-MB LONGTEXT blobs (profile_image, resume) on every save.
      // Only write if profile_completion actually changed to avoid unnecessary row locks.
      await pool.query(`
        UPDATE users u
        LEFT JOIN (SELECT user_id FROM user_education WHERE is_deleted = 0 AND user_id = ? LIMIT 1) ue ON u.id = ue.user_id
        SET u.profile_completion = (
          (CASE WHEN NULLIF(TRIM(u.first_name), '') IS NOT NULL AND NULLIF(TRIM(u.email), '') IS NOT NULL AND NULLIF(TRIM(u.phone), '') IS NOT NULL THEN 20
                WHEN NULLIF(TRIM(u.first_name), '') IS NOT NULL AND (NULLIF(TRIM(u.email), '') IS NOT NULL OR NULLIF(TRIM(u.phone), '') IS NOT NULL) THEN 10 ELSE 0 END) +
          (CASE WHEN u.profile_image_src IS NOT NULL AND u.profile_image_src != '' THEN 10 ELSE 0 END) +
          (CASE WHEN u.location IS NOT NULL AND u.location != '' AND u.location != 'null' AND u.location != 'Not Specified' AND u.location != 'Location N/A' THEN 10 ELSE 0 END) +
          (CASE WHEN (u.about IS NOT NULL AND u.about != '') OR (u.headline IS NOT NULL AND u.headline != '') THEN 10 ELSE 0 END) +
          (CASE WHEN (u.experince_type IS NOT NULL AND u.experince_type != '') OR u.total_years > 0 THEN 15 ELSE 0 END) +
          (CASE WHEN ue.user_id IS NOT NULL OR NULLIF(u.course, '') IS NOT NULL OR NULLIF(u.class, '') IS NOT NULL THEN 15 ELSE 0 END) +
          (CASE WHEN u.skills IS NOT NULL AND u.skills != '' AND u.skills != '[]' AND u.skills != 'null' THEN 10 ELSE 0 END) +
          (CASE WHEN u.resume_src IS NOT NULL AND u.resume_src != '' THEN 10 ELSE 0 END)
        ),
        u.updated_date = CURRENT_TIMESTAMP
        WHERE u.id = ?
      `, [userId, userId]);
    } catch (e) {
      console.warn("Failed to recalculate profile_completion for user", userId, e.message);
    }
  },

  getUsers: async (page = null, limit = null, search = "", status = "", role = null, startDate = null, endDate = null, timeFilter = null, sortBy = null, sortOrder = null, excludeDeactivated = false) => {
    try {
      let baseWhere = " WHERE 1=1";
      let baseParams = [];

      if (role) {
        const rolesArray = String(role).split(',').map(r => r.trim());
        baseWhere += ` AND u.role_id IN (?)`;
        baseParams.push(rolesArray);
      }

      if (excludeDeactivated) {
        baseWhere += ` AND (u.is_profile_active = 1 OR u.is_profile_active IS NULL)`;
      }

      if (search && String(search).trim()) {
        const trimmed = String(search).trim();
        const searchPattern = `%${trimmed}%`;
        const digitsOnly = trimmed.replace(/\D/g, '');
        const tokens = trimmed.split(/\s+/).filter(Boolean);

        let fullPhraseClauses = [
          "CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) LIKE ?",
          "CONCAT(COALESCE(u.last_name, ''), ' ', COALESCE(u.first_name, '')) LIKE ?",
          "CONCAT(COALESCE(u.phone_code, ''), ' ', COALESCE(u.phone, '')) LIKE ?",
          "CONCAT(COALESCE(u.phone_code, ''), COALESCE(u.phone, '')) LIKE ?",
          "u.first_name LIKE ?",
          "u.last_name LIKE ?",
          "u.email LIKE ?",
          "u.phone LIKE ?",
          "u.location LIKE ?",
          "u.skills LIKE ?",
          "u.headline LIKE ?",
          "u.about LIKE ?",
          "u.course LIKE ?",
          "u.class LIKE ?",
          "u.organization LIKE ?",
          `EXISTS (
            SELECT 1 FROM user_education ue 
            WHERE ue.user_id = u.id AND ue.is_deleted = 0 AND (
              ue.qualification LIKE ? OR ue.course LIKE ? OR ue.specialization LIKE ? OR ue.college LIKE ?
            )
          )`
        ];
        let fullPhraseParams = [
          searchPattern, searchPattern,
          searchPattern, searchPattern,
          searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern, searchPattern,
          searchPattern, searchPattern, searchPattern, searchPattern
        ];

        if (digitsOnly.length >= 6) {
          fullPhraseClauses.push("REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?");
          fullPhraseParams.push(`%${digitsOnly}%`);

          if (digitsOnly.length > 10) {
            const last10 = digitsOnly.slice(-10);
            fullPhraseClauses.push("REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?");
            fullPhraseParams.push(`%${last10}%`);
          }
        }

        let tokenClauses = [];
        let tokenParams = [];

        if (tokens.length > 1) {
          for (const tok of tokens) {
            const tokPattern = `%${tok}%`;
            const tokDigits = tok.replace(/\D/g, '');
            let tokFieldClauses = [
              "u.first_name LIKE ?",
              "u.last_name LIKE ?",
              "u.email LIKE ?",
              "u.phone LIKE ?",
              "u.phone_code LIKE ?",
              "u.location LIKE ?",
              "u.skills LIKE ?",
              "u.headline LIKE ?",
              "u.about LIKE ?",
              "u.course LIKE ?",
              "u.class LIKE ?",
              "u.organization LIKE ?",
              `EXISTS (
                SELECT 1 FROM user_education ue 
                WHERE ue.user_id = u.id AND ue.is_deleted = 0 AND (
                  ue.qualification LIKE ? OR ue.course LIKE ? OR ue.specialization LIKE ? OR ue.college LIKE ?
                )
              )`
            ];
            let tokFieldParams = [
              tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern, tokPattern,
              tokPattern, tokPattern, tokPattern, tokPattern
            ];

            if (tokDigits.length >= 6) {
              tokFieldClauses.push("REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), ' ', ''), '-', ''), '+', '') LIKE ?");
              tokFieldParams.push(`%${tokDigits}%`);
            }

            tokenClauses.push(`(${tokFieldClauses.join(' OR ')})`);
            tokenParams.push(...tokFieldParams);
          }
        }

        let combinedSql = `(${fullPhraseClauses.join(' OR ')})`;
        let combinedParams = [...fullPhraseParams];

        if (tokenClauses.length > 0) {
          combinedSql = `(${combinedSql} OR (${tokenClauses.join(' AND ')}))`;
          combinedParams = [...combinedParams, ...tokenParams];
        }

        baseWhere += ` AND ${combinedSql}`;
        baseParams.push(...combinedParams);
      }

      // 1. Resolve date filtering conditions
      let hasDateFilter = false;
      let regDateCond = "";
      let regDateParams = [];
      let loginDateCond = "";
      let loginDateParams = [];

      if (startDate && endDate) {
        hasDateFilter = true;
        regDateCond = "DATE(u.created_date) BETWEEN ? AND ?";
        regDateParams = [startDate, endDate];
        loginDateCond = "(DATE(u.last_login) BETWEEN ? AND ? OR DATE(u.last_active) BETWEEN ? AND ?)";
        loginDateParams = [startDate, endDate, startDate, endDate];
      } else if (startDate) {
        hasDateFilter = true;
        regDateCond = "DATE(u.created_date) >= ?";
        regDateParams = [startDate];
        loginDateCond = "(DATE(u.last_login) >= ? OR DATE(u.last_active) >= ?)";
        loginDateParams = [startDate, startDate];
      } else if (endDate) {
        hasDateFilter = true;
        regDateCond = "DATE(u.created_date) <= ?";
        regDateParams = [endDate];
        loginDateCond = "(DATE(u.last_login) <= ? OR DATE(u.last_active) <= ?)";
        loginDateParams = [endDate, endDate];
      } else if (timeFilter && timeFilter !== "All Time") {
        hasDateFilter = true;
        if (timeFilter === "Today") {
          regDateCond = "DATE(u.created_date) = CURDATE()";
          loginDateCond = "(DATE(u.last_login) = CURDATE() OR DATE(u.last_active) = CURDATE())";
        } else if (timeFilter === "Yesterday") {
          regDateCond = "DATE(u.created_date) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)";
          loginDateCond = "(DATE(u.last_login) = DATE_SUB(CURDATE(), INTERVAL 1 DAY) OR DATE(u.last_active) = DATE_SUB(CURDATE(), INTERVAL 1 DAY))";
        } else if (timeFilter === "Last 7 Days") {
          regDateCond = "u.created_date >= DATE_SUB(NOW(), INTERVAL 7 DAY)";
          loginDateCond = "(u.last_login >= DATE_SUB(NOW(), INTERVAL 7 DAY) OR u.last_active >= DATE_SUB(NOW(), INTERVAL 7 DAY))";
        } else if (timeFilter === "Last 30 Days") {
          regDateCond = "u.created_date >= DATE_SUB(NOW(), INTERVAL 30 DAY)";
          loginDateCond = "(u.last_login >= DATE_SUB(NOW(), INTERVAL 30 DAY) OR u.last_active >= DATE_SUB(NOW(), INTERVAL 30 DAY))";
        } else if (timeFilter === "This Month") {
          regDateCond = "u.created_date >= DATE_FORMAT(NOW(), '%Y-%m-01')";
          loginDateCond = "(u.last_login >= DATE_FORMAT(NOW(), '%Y-%m-01') OR u.last_active >= DATE_FORMAT(NOW(), '%Y-%m-01'))";
        } else if (timeFilter === "Last Month") {
          regDateCond = "u.created_date >= DATE_FORMAT(DATE_SUB(NOW(), INTERVAL 1 MONTH), '%Y-%m-01') AND u.created_date < DATE_FORMAT(NOW(), '%Y-%m-01')";
          loginDateCond = "((u.last_login >= DATE_FORMAT(DATE_SUB(NOW(), INTERVAL 1 MONTH), '%Y-%m-01') AND u.last_login < DATE_FORMAT(NOW(), '%Y-%m-01')) OR (u.last_active >= DATE_FORMAT(DATE_SUB(NOW(), INTERVAL 1 MONTH), '%Y-%m-01') AND u.last_active < DATE_FORMAT(NOW(), '%Y-%m-01')))";
        } else if (timeFilter === "This Quarter") {
          regDateCond = "u.created_date >= DATE_SUB(NOW(), INTERVAL 3 MONTH)";
          loginDateCond = "(u.last_login >= DATE_SUB(NOW(), INTERVAL 3 MONTH) OR u.last_active >= DATE_SUB(NOW(), INTERVAL 3 MONTH))";
        } else if (timeFilter === "This Year") {
          regDateCond = "u.created_date >= DATE_SUB(NOW(), INTERVAL 1 YEAR)";
          loginDateCond = "(u.last_login >= DATE_SUB(NOW(), INTERVAL 1 YEAR) OR u.last_active >= DATE_SUB(NOW(), INTERVAL 1 YEAR))";
        } else {
          hasDateFilter = false;
        }
      }

      // 2. Build filtered WHERE clause for current tab
      let filterWhere = baseWhere;
      let filterParams = [...baseParams];

      if (status === 'Active') {
        filterWhere += ` AND u.is_active = 1`;
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        }
      } else if (status === 'Pending' || status === 'Disabled') {
        filterWhere += ` AND (u.is_active = 0 OR u.is_active IS NULL)`;
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        }
      } else if (status === 'Complete' || status === 'Completed') {
        filterWhere += ` AND COALESCE(u.profile_completion, 0) >= 80`;
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        }
      } else if (status === 'Uncompleted' || status === 'Incomplete') {
        filterWhere += ` AND COALESCE(u.profile_completion, 0) < 80`;
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        }
      } else if (status === 'New Registered' || status === 'Recent' || status === 'Recently Registered' || status === 'Registered') {
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        } else {
          filterWhere += ` AND (u.created_date >= DATE_SUB(NOW(), INTERVAL 30 DAY))`;
        }
      } else if (status === 'Last Login' || status === 'Login') {
        if (hasDateFilter) {
          filterWhere += ` AND (${loginDateCond})`;
          filterParams.push(...loginDateParams);
        } else {
          filterWhere += ` AND (u.last_login IS NOT NULL OR u.last_active IS NOT NULL)`;
        }
      } else {
        // All Candidates tab
        if (hasDateFilter) {
          filterWhere += ` AND (${regDateCond})`;
          filterParams.push(...regDateParams);
        }
      }

      // 3. Build dynamic ORDER BY clause (avoid expression in default sort so MySQL can use index scan)
      const dir = (sortOrder && String(sortOrder).toLowerCase() === 'asc') ? 'ASC' : 'DESC';
      let orderByClause = ` ORDER BY u.created_date ${dir}, u.id ${dir}`;

      if (sortBy === 'candidate' || sortBy === 'employer') {
        orderByClause = ` ORDER BY NULLIF(TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))), '') ${dir}, u.email ${dir}`;
      } else if (sortBy === 'education') {
        orderByClause = ` ORDER BY display_education ${dir}, u.location ${dir}`;
      } else if (sortBy === 'completion' || sortBy === 'profile_completion') {
        orderByClause = ` ORDER BY u.profile_completion ${dir}, u.id ${dir}`;
      } else if (sortBy === 'status') {
        orderByClause = ` ORDER BY u.is_active ${dir}, u.id ${dir}`;
      } else if (sortBy === 'last_login' || sortBy === 'last_active') {
        orderByClause = ` ORDER BY COALESCE(u.last_login, u.created_date) ${dir}, u.id ${dir}`;
      } else if (sortBy === 'created_date' || sortBy === 'registered_date' || sortBy === 'recent') {
        orderByClause = ` ORDER BY u.created_date ${dir}, u.id ${dir}`;
      } else if (status === 'New Registered' || status === 'Recent' || status === 'Recently Registered') {
        orderByClause = ` ORDER BY u.created_date ${dir}, u.id ${dir}`;
      } else if (status === 'Last Login' || status === 'Login') {
        orderByClause = ` ORDER BY COALESCE(u.last_login, u.last_active, u.created_date) ${dir}, u.id ${dir}`;
      }

      const isPaginated = Boolean(page && limit);
      const parsedPage = isPaginated ? Math.max(1, parseInt(page, 10) || 1) : 1;
      const parsedLimit = isPaginated ? Math.max(1, parseInt(limit, 10) || 10) : null;
      const offset = isPaginated ? (parsedPage - 1) * parsedLimit : 0;

      // 4. Stats query promise (only needed for paginated responses; runs in parallel with user IDs lookup)
      const fetchStats = async () => {
        if (!isPaginated) return null;
        if (hasDateFilter) {
          const statsQuery1 = `
            SELECT 
              COUNT(*) as total,
              SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
              SUM(CASE WHEN is_active = 0 OR is_active IS NULL THEN 1 ELSE 0 END) as pending,
              COUNT(*) as new_registered,
              SUM(CASE WHEN COALESCE(profile_completion, 0) >= 80 THEN 1 ELSE 0 END) as completed,
              SUM(CASE WHEN COALESCE(profile_completion, 0) < 80 THEN 1 ELSE 0 END) as uncompleted
            FROM users u
            ${baseWhere} AND (${regDateCond})
          `;
          const statsQuery2 = `
            SELECT COUNT(*) as last_login
            FROM users u
            ${baseWhere} AND (${loginDateCond})
          `;
          const [[res1], [res2]] = await Promise.all([
            pool.query(statsQuery1, [...baseParams, ...regDateParams]),
            pool.query(statsQuery2, [...baseParams, ...loginDateParams])
          ]);
          const r1 = res1[0] || {};
          const r2 = res2[0] || {};
          return {
            total: Number(r1.total || 0),
            active: Number(r1.active || 0),
            pending: Number(r1.pending || 0),
            new_registered: Number(r1.new_registered || 0),
            last_login: Number(r2.last_login || 0),
            completed: Number(r1.completed || 0),
            uncompleted: Number(r1.uncompleted || 0)
          };
        }

        const statsQuery = `
          SELECT 
            COUNT(*) as total,
            SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
            SUM(CASE WHEN is_active = 0 OR is_active IS NULL THEN 1 ELSE 0 END) as pending,
            SUM(CASE WHEN u.created_date >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) as new_registered,
            SUM(CASE WHEN u.last_login IS NOT NULL OR u.last_active IS NOT NULL THEN 1 ELSE 0 END) as last_login,
            SUM(CASE WHEN COALESCE(profile_completion, 0) >= 80 THEN 1 ELSE 0 END) as completed,
            SUM(CASE WHEN COALESCE(profile_completion, 0) < 80 THEN 1 ELSE 0 END) as uncompleted
          FROM users u
          ${baseWhere}
        `;
        const [statsResult] = await pool.query(statsQuery, baseParams);
        const r = statsResult[0] || {};
        return {
          total: Number(r.total || 0),
          active: Number(r.active || 0),
          pending: Number(r.pending || 0),
          new_registered: Number(r.new_registered || 0),
          last_login: Number(r.last_login || 0),
          completed: Number(r.completed || 0),
          uncompleted: Number(r.uncompleted || 0)
        };
      };

      // Shared column list: return lightweight image route instead of multi-MB base64 blobs
      const userColumnsSelect = `
        u.id, u.role_id, u.first_name, u.last_name, u.phone_code, u.phone, u.email, u.gender,
        u.is_email_verified,
        CASE
          WHEN u.profile_image IS NULL OR CHAR_LENGTH(LEFT(u.profile_image, 16)) = 0 OR LEFT(u.profile_image, 16) IN ('null', '#', 'default.png') THEN NULL
          WHEN LEFT(u.profile_image, 4) = 'http' OR LEFT(u.profile_image, 1) = '/' OR LEFT(u.profile_image, 8) = 'uploads/' THEN u.profile_image
          ELSE CONCAT('/api/users/profile-image/', u.id)
        END AS profile_image,
        u.about, u.skills, u.organization, u.user_type,
        u.class, u.course, u.start_year, u.end_year, u.experince_type, u.total_years, u.total_months,
        u.location, u.organization_type_id, u.is_active, COALESCE(u.is_profile_active, 1) AS is_profile_active, u.profile_deactivated_at, u.created_date, u.updated_date,
        u.last_active, u.languages, u.visa_status, u.preferred_job_type, u.dob,
        u.company_headcount, u.visibility_mode, u.hidden_companies, u.allow_contact, u.show_in_search,
        u.certifications, u.accomplishments, u.additional_info, u.marital_status, u.notice_period,
        u.expected_salary, u.available_from, u.preferred_roles, u.preferred_locations,
        u.willing_to_relocate, u.current_salary, u.career_level, u.headline, u.auto_approve,
        u.company_id, u.allocated_seats, u.master_recruiter_id, u.last_login,
        COALESCE(u.profile_completion, 0) AS profile_completion,
        CASE WHEN u.resume IS NOT NULL AND CHAR_LENGTH(LEFT(u.resume, 12)) > 0 AND LEFT(u.resume, 12) NOT IN ('#', 'null', 'Resume') THEN 1 ELSE 0 END AS has_resume,
        r.name AS role_name, 
        ot.name AS organization_type
      `;

      // Helper: fetch full user rows + education + application counts for a small page of IDs
      const hydrateUsersByPageIds = async (pageIds) => {
        if (!pageIds || pageIds.length === 0) return [];

        const usersByIdQuery = `
          SELECT ${userColumnsSelect}
          FROM users u
          LEFT JOIN role r ON u.role_id = r.id
          LEFT JOIN organization_type ot ON u.organization_type_id = ot.id
          WHERE u.id IN (?)
        `;
        const eduByIdsQuery = `
          SELECT user_id, qualification, course, college
          FROM user_education
          WHERE is_deleted = 0 AND user_id IN (?)
          ORDER BY id DESC
        `;
        const appCountsByIdsQuery = `
          SELECT userId, COUNT(*) AS cnt
          FROM applied_jobs
          WHERE userId IN (?)
          GROUP BY userId
        `;

        const [[userRows], [eduRows], [appRows]] = await Promise.all([
          pool.query(usersByIdQuery, [pageIds]),
          pool.query(eduByIdsQuery, [pageIds]),
          pool.query(appCountsByIdsQuery, [pageIds])
        ]);

        const userMap = new Map();
        for (const row of userRows) {
          userMap.set(row.id, row);
        }

        const eduMap = new Map();
        for (const edu of eduRows) {
          if (!eduMap.has(edu.user_id)) {
            eduMap.set(edu.user_id, edu);
          }
        }

        const appCountMap = new Map();
        for (const app of appRows) {
          appCountMap.set(app.userId, Number(app.cnt || 0));
        }

        const orderedRows = [];
        for (const id of pageIds) {
          const u = userMap.get(id);
          if (!u) continue;
          const edu = eduMap.get(id);
          const eduQual = edu?.qualification || null;
          const eduCourse = edu?.course || null;
          const eduCollege = edu?.college || null;
          const courseCollege = [eduCourse, eduCollege].filter(v => v && String(v).trim() !== '').join(' - ') || null;
          const displayEducation = courseCollege || eduCollege || eduCourse || eduQual || u.course || u.class || null;

          orderedRows.push({
            ...u,
            education_qualification: eduQual,
            education_course: eduCourse,
            education_college: eduCollege,
            applications_count: appCountMap.get(id) || 0,
            display_education: displayEducation,
          });
        }
        return orderedRows;
      };

      // 5. Fetch user rows (Deferred Join for all paginated queries avoids scanning/sorting wide longtext rows)
      const fetchUsersRows = async () => {
        if (isPaginated) {
          let idQuery;
          if (sortBy === 'education') {
            idQuery = `
              SELECT u.id,
                COALESCE(
                  NULLIF(CONCAT_WS(' - ', NULLIF(ue.course, ''), NULLIF(ue.college, '')), ''),
                  NULLIF(ue.college, ''),
                  NULLIF(ue.course, ''),
                  NULLIF(ue.qualification, ''),
                  NULLIF(u.course, ''),
                  NULLIF(u.class, '')
                ) AS display_education
              FROM users u
              LEFT JOIN (
                SELECT ue1.user_id, ue1.qualification, ue1.course, ue1.college
                FROM user_education ue1
                INNER JOIN (
                  SELECT user_id, MAX(id) AS max_id
                  FROM user_education
                  WHERE is_deleted = 0
                  GROUP BY user_id
                ) latest ON ue1.id = latest.max_id
              ) ue ON u.id = ue.user_id
              ${filterWhere}
              ${orderByClause}
              LIMIT ? OFFSET ?
            `;
          } else {
            idQuery = `SELECT u.id FROM users u ${filterWhere} ${orderByClause} LIMIT ? OFFSET ?`;
          }

          const [idRows] = await pool.query(idQuery, [...filterParams, parsedLimit, offset]);
          if (idRows.length === 0) return [];
          return hydrateUsersByPageIds(idRows.map(r => r.id));
        }

        // Unpaginated fallback path (e.g. AllRegisteredCandidates)
        const dataQuery = `
          SELECT 
            ${userColumnsSelect},
            ue.qualification AS education_qualification,
            ue.course AS education_course,
            ue.college AS education_college,
            COALESCE(aj.applications_count, 0) AS applications_count,
            COALESCE(
              NULLIF(CONCAT_WS(' - ', NULLIF(ue.course, ''), NULLIF(ue.college, '')), ''),
              NULLIF(ue.college, ''), 
              NULLIF(ue.course, ''), 
              NULLIF(ue.qualification, ''), 
              NULLIF(u.course, ''), 
              NULLIF(u.class, '')
            ) AS display_education
          FROM users u 
          LEFT JOIN role r ON u.role_id = r.id
          LEFT JOIN organization_type ot ON u.organization_type_id = ot.id
          LEFT JOIN (
            SELECT ue1.user_id, ue1.qualification, ue1.course, ue1.college
            FROM user_education ue1
            INNER JOIN (
              SELECT user_id, MAX(id) AS max_id
              FROM user_education
              WHERE is_deleted = 0
              GROUP BY user_id
            ) latest ON ue1.id = latest.max_id
          ) ue ON u.id = ue.user_id
          LEFT JOIN (SELECT userId, COUNT(*) AS applications_count FROM applied_jobs GROUP BY userId) aj ON aj.userId = u.id
          ${filterWhere}
          ${orderByClause}
        `;

        const [rows] = await pool.query(dataQuery, filterParams);
        return rows;
      };

      const [stats, users] = await Promise.all([fetchStats(), fetchUsersRows()]);

      // Derive totalCount directly from stats (which shares exact same filters) without an extra COUNT(*) query
      let totalCount = 0;
      if (isPaginated && stats) {
        if (status === 'Active') totalCount = stats.active;
        else if (status === 'Pending' || status === 'Disabled') totalCount = stats.pending;
        else if (status === 'Complete' || status === 'Completed') totalCount = stats.completed;
        else if (status === 'Uncompleted' || status === 'Incomplete') totalCount = stats.uncompleted;
        else if (status === 'New Registered' || status === 'Recent' || status === 'Recently Registered' || status === 'Registered') totalCount = stats.new_registered;
        else if (status === 'Last Login' || status === 'Login') totalCount = stats.last_login;
        else totalCount = stats.total;
      }

      const formattedUsers = users.map(user => {
        let profileImage = user.profile_image || null;
        if (profileImage && profileImage.startsWith('/api/users/profile-image/') && user.updated_date) {
          const ts = Date.parse(user.updated_date);
          if (!Number.isNaN(ts)) {
            profileImage = `${profileImage}?v=${Math.floor(ts / 1000)}`;
          }
        }
        return {
          ...user,
          profile_image: profileImage,
          resume: user.has_resume ? 'Resume' : null,
          last_active: user.last_active || user.updated_date || user.created_date,
          last_login: user.last_login || user.created_date,
          profile_completion: Number(user.profile_completion || 0),
          skills: (() => {
            try {
              return user.skills ? JSON.parse(user.skills) : [];
            } catch (e) {
              return user.skills
                ? user.skills.split(",").map(s => s.replace(/['"]+/g, "").trim())
                : [];
            }
          })(),
        };
      });

      if (isPaginated) {
        return {
          users: formattedUsers,
          total: totalCount,
          totalPages: Math.ceil(totalCount / parsedLimit),
          currentPage: parsedPage,
          stats: {
            total: stats.total || 0,
            active: stats.active || 0,
            pending: stats.pending || 0,
            recent: Number(stats.new_registered !== undefined ? stats.new_registered : (stats.recent || 0)),
            new_registered: Number(stats.new_registered !== undefined ? stats.new_registered : (stats.recent || 0)),
            last_login: Number(stats.last_login || 0),
            completed: Number(stats.completed || 0),
            uncompleted: Number(stats.uncompleted || 0)
          }
        };
      }

      return formattedUsers;
    } catch (error) {
      throw new Error("Error fetching users: " + error.message);
    }
  },

  createUser: async (
    first_name,
    last_name,
    phone_code,
    phone,
    email,
    password,
    organization,
    organization_type_id,
    role_id,
    extraData = {}
  ) => {
    try {
      const [isPhoneExists] = await pool.query(
        `SELECT id FROM users WHERE phone_code = ? AND phone = ?`,
        [phone_code, phone]
      );
      if (isPhoneExists.length > 0)
        throw new Error("Phone number already exists!");

      const [isEmailExists] = await pool.query(
        `SELECT id FROM users WHERE email = ?`,
        [email]
      );
      if (isEmailExists.length > 0) throw new Error("Email already exists!");

      const hashedPassword = await hashPassword(password);

      // Recruiter and candidate organization data
      const userOrg = organization || null;
      const userOrgType = organization_type_id || null;
      const isVerified = (extraData?.is_email_verified === 1 || extraData?.is_email_verified === true || role_id == 3) ? 1 : 0;
      const isProfileCompleted = role_id == 3 ? 1 : 0;

      const query = `INSERT INTO users (first_name, last_name, phone_code, phone, email, password, organization, organization_type_id, role_id, is_email_verified, is_profile_completed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const [user] = await pool.query(query, [
        first_name,
        last_name,
        phone_code,
        phone,
        email,
        hashedPassword,
        userOrg,
        userOrgType,
        role_id,
        isVerified,
        isProfileCompleted,
      ]);

      let result;
      if (user.affectedRows > 0) {
        const userId = user.insertId;

        if (role_id == 3) {
          let orgTypeName = "";
          if (organization_type_id) {
            const [orgRows] = await pool.query(
              `SELECT name FROM organization_type WHERE id = ?`,
              [organization_type_id]
            );
            if (orgRows.length > 0) orgTypeName = orgRows[0].name;
          }

          const indType = Array.isArray(extraData?.industries)
            ? extraData.industries.join(', ')
            : (extraData?.industries || orgTypeName || null);
          const mapLoc = [extraData?.address1, extraData?.address2, extraData?.city, extraData?.state, extraData?.country, extraData?.pincode].filter(Boolean).join(', ') || null;
          const profImg = extraData?.profile_image || null;

          // 1. Sync / Create Company in `companies` table
          let realCompanyId = null;
          if (organization && organization.trim()) {
            try {
              const compName = organization.trim();
              const [existingComp] = await pool.query(
                `SELECT id, name FROM companies WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1`,
                [compName]
              );
              if (existingComp.length > 0) {
                realCompanyId = existingComp[0].id;
                await pool.query(
                  `UPDATE companies SET 
                    email = COALESCE(NULLIF(email, ''), ?),
                    phone = COALESCE(NULLIF(phone, ''), ?),
                    website = COALESCE(NULLIF(website, ''), ?),
                    city = COALESCE(NULLIF(city, ''), ?),
                    state = COALESCE(NULLIF(state, ''), ?),
                    country = COALESCE(NULLIF(country, ''), ?),
                    pincode = COALESCE(NULLIF(pincode, ''), ?),
                    address = COALESCE(NULLIF(address, ''), ?),
                    logo = COALESCE(NULLIF(logo, ''), ?),
                    industry = COALESCE(NULLIF(industry, ''), ?),
                    company_type = COALESCE(NULLIF(company_type, ''), ?),
                    updated_at = NOW()
                   WHERE id = ?`,
                  [
                    email,
                    phone,
                    extraData?.website_url || null,
                    extraData?.city || null,
                    extraData?.state || null,
                    extraData?.country || 'India',
                    extraData?.pincode || null,
                    [extraData?.address1, extraData?.address2].filter(Boolean).join(', ') || null,
                    profImg,
                    indType,
                    orgTypeName || 'Corporate',
                    realCompanyId
                  ]
                );
              } else {
                const [newComp] = await pool.query(
                  `INSERT INTO companies (
                    name, email, phone, website, industry, company_type, logo, address, city, state, country, pincode, status, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NOW(), NOW())`,
                  [
                    compName,
                    email,
                    phone,
                    extraData?.website_url || null,
                    indType || 'Information Technology',
                    orgTypeName || 'Corporate',
                    profImg,
                    [extraData?.address1, extraData?.address2].filter(Boolean).join(', ') || null,
                    extraData?.city || null,
                    extraData?.state || null,
                    extraData?.country || 'India',
                    extraData?.pincode || null,
                  ]
                );
                realCompanyId = newComp.insertId;
              }
            } catch (compErr) {
              console.warn("Notice syncing company in companies table:", compErr.message);
            }
          }

          // 2. Insert into `hr_profiles` table
          let companyProfileId = null;
          try {
            const [hrRes] = await pool.query(
              `INSERT INTO hr_profiles (user_id, company_name, organization_type, industry_type, map_location, contact_email, contact_phone, profile_image, website_url, year_established) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [userId, organization, orgTypeName, indType, mapLoc, email, phone, profImg, extraData?.website_url || null, extraData?.year_established || null]
            );
            companyProfileId = hrRes.insertId;
          } catch (hrErr) {
            console.warn("Notice inserting into hr_profiles:", hrErr.message);
          }

          // 3. Save recruiter's address into `user_address`
          if (extraData?.address1 || extraData?.city || extraData?.state || extraData?.pincode) {
            try {
              await pool.query(
                `INSERT INTO user_address (user_id, address1, address2, city, district, state, country, pincode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  userId,
                  extraData.address1 || '',
                  extraData.address2 || '',
                  extraData.city || '',
                  extraData.city || '',
                  extraData.state || '',
                  extraData.country || 'India',
                  extraData.pincode || '',
                ]
              );
            } catch (addrErr) {
              console.warn("Notice inserting recruiter address:", addrErr.message);
            }
          }

          // 4. Save recruiter's current professional experience into `user_professional`
          if (extraData?.designation || organization) {
            try {
              const skillStr = Array.isArray(extraData?.skills) ? extraData.skills.join(', ') : (extraData?.skills || '');
              await pool.query(
                `INSERT INTO user_professional (user_id, job_title, company_name, designation, start_date, end_date, currently_working, skills, location) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
                [
                  userId,
                  extraData.designation || 'Recruiter',
                  organization || '',
                  extraData.designation || 'Recruiter',
                  extraData.experience_from || null,
                  extraData.experience_to || 'Present',
                  skillStr,
                  extraData.location || extraData.city || ''
                ]
              );
            } catch (profErr) {
              console.warn("Notice inserting recruiter current professional experience:", profErr.message);
            }
          }

          // 5. Save previous companies if provided into `user_professional`
          if (Array.isArray(extraData?.previous_companies)) {
            for (const prev of extraData.previous_companies) {
              if (prev && (prev.company_name || prev.designation)) {
                try {
                  await pool.query(
                    `INSERT INTO user_professional (user_id, job_title, company_name, designation, start_date, end_date, currently_working, location) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
                    [
                      userId,
                      prev.designation || 'Previous Role',
                      prev.company_name || '',
                      prev.designation || 'Previous Role',
                      prev.from_year || prev.start_date || null,
                      prev.to_year || prev.end_date || null,
                      prev.location || ''
                    ]
                  );
                } catch (prevErr) {
                  console.warn("Notice inserting recruiter previous company:", prevErr.message);
                }
              }
            }
          }

          // 6. Update user details with all dynamic recruiter fields
          try {
            const skillStr = Array.isArray(extraData?.skills) ? extraData.skills.join(', ') : (extraData?.skills || null);
            const preferredRoles = Array.isArray(extraData?.functions) ? extraData.functions.join(', ') : (extraData?.functions || null);
            const careerLevel = Array.isArray(extraData?.hiring_levels) ? extraData.hiring_levels.join(', ') : (extraData?.hiring_levels || null);

            const dynamicDetails = {
              referral_code: extraData?.referral_code || '',
              industries: extraData?.industries || [],
              functions: extraData?.functions || [],
              hiring_levels: extraData?.hiring_levels || [],
              hiring_experience: extraData?.hiring_experience || '',
              skills: extraData?.skills || [],
              previous_companies: extraData?.previous_companies || [],
              company_address: {
                address1: extraData?.address1 || '',
                address2: extraData?.address2 || '',
                city: extraData?.city || '',
                state: extraData?.state || '',
                country: extraData?.country || 'India',
                pincode: extraData?.pincode || '',
              },
              registered_at: new Date().toISOString()
            };

            await pool.query(
              `UPDATE users SET 
                location = ?, 
                skills = ?, 
                headline = ?, 
                total_years = ?, 
                profile_image = ?, 
                preferred_roles = ?,
                career_level = ?,
                organization = ?,
                organization_type_id = ?,
                company_id = ?,
                additional_info = ?,
                profile_completion = 100,
                is_email_verified = 1,
                is_active = 1
               WHERE id = ?`,
              [
                extraData?.location || extraData?.city || null,
                skillStr,
                extraData?.designation || null,
                extraData?.hiring_experience || null,
                profImg,
                preferredRoles,
                careerLevel,
                organization || null,
                organization_type_id || null,
                realCompanyId || null,
                JSON.stringify(dynamicDetails),
                userId
              ]
            );
          } catch (uErr) {
            console.warn("Notice updating user recruiter extra details:", uErr.message);
          }

          // 🎁 Automatically assign Free Plan (20 jobs/month, 40 total jobs) to newly registered recruiter
          try {
            let [freePlanRows] = await pool.query(
              `SELECT * FROM subscription_plans WHERE slug = 'free' OR name LIKE '%Free%' ORDER BY id ASC LIMIT 1`
            );

            let freePlan = freePlanRows[0];
            if (!freePlan) {
              const insertFreePlanQuery = `
                INSERT INTO subscription_plans (
                  name, slug, description, plan_type, price, currency, validity_days,
                  job_post_limit, active_job_limit, featured_job_limit, urgent_job_limit, sub_recruiter_limit,
                  resume_view_limit, resume_download_limit, email_limit, whatsapp_limit, excel_download_limit,
                  candidate_search, candidate_contact, resume_database,
                  interview_management, application_management, shortlisting, company_profile, recruiter_dashboard, email_notifications, company_branding,
                  status
                ) VALUES (
                  'Free Plan', 'free', 'Free plan for new recruiters with 20 job postings per month up to 40 total job postings.', 'monthly', 0.00, 'INR', 60,
                  40, 20, 0, 0, 1,
                  50, 10, 50, 50, 50,
                  0, 0, 0,
                  1, 1, 1, 1, 1, 1, 0,
                  'active'
                )
              `;
              const [newPlanRes] = await pool.query(insertFreePlanQuery);
              const [newPlanRows] = await pool.query(`SELECT * FROM subscription_plans WHERE id = ?`, [newPlanRes.insertId]);
              freePlan = newPlanRows[0];
            }

            if (freePlan) {
              const startDate = new Date();
              const expiryDate = new Date();
              expiryDate.setDate(expiryDate.getDate() + (freePlan.validity_days || 60));

              const [subRes] = await pool.query(
                `INSERT INTO recruiter_subscriptions (
                  recruiter_id, company_id, plan_id, billing_cycle, price_paid,
                  start_date, expiry_date, status, payment_status
                ) VALUES (?, ?, ?, 'monthly', 0.00, ?, ?, 'Active', 'Paid')`,
                [userId, realCompanyId || companyProfileId || null, freePlan.id, startDate, expiryDate]
              );
              const subId = subRes.insertId;

              await pool.query(
                `INSERT INTO subscription_usage (
                  subscription_id, recruiter_id, billing_period_start, billing_period_end,
                  job_posts_used, resume_views_used, resume_downloads_used,
                  featured_jobs_used, urgent_jobs_used, candidate_contacts_used
                ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0)`,
                [subId, userId, startDate, expiryDate]
              );

              await pool.query(
                `INSERT INTO subscription_history (
                  subscription_id, recruiter_id, old_plan_id, new_plan_id,
                  change_type, effective_type, previous_expiry, new_expiry, reason, changed_by_admin_id
                ) VALUES (?, ?, NULL, ?, 'initial_assignment', 'immediately', NULL, ?, 'Free Plan automatically assigned upon recruiter registration', NULL)`,
                [subId, userId, freePlan.id, expiryDate]
              );
            }
          } catch (subErr) {
            console.error("⚠️ Error auto-assigning Free Plan to new recruiter:", subErr.message);
          }
        }

        const [rows] = await pool.query(
          `SELECT * FROM users WHERE id = ?`,
          [userId]
        );
        result = rows;
      }

      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateUser: async (id, name, email, gender, password) => {
    try {
      const query = `UPDATE users SET name = ?, email = ?, gender = ?, password = ? WHERE id = ?`;
      const [user] = await pool.query(query, [
        name,
        email,
        gender,
        password,
        id,
      ]);
      return user.affectedRows;
    } catch (error) {
      throw new Error("Error updating user: " + error.message);
    }
  },

  deleteUser: async (id) => {
    if (!id) throw new Error("User ID is required for deletion");
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const safeDelete = async (sql, params) => {
        try {
          await connection.query(sql, params);
        } catch (err) {
          console.warn(`[deleteUser cleanup notice - ${sql.split(' ')[2]}]:`, err.message);
        }
      };

      // 1. Delete support ticket messages linked to this user's tickets
      await safeDelete(
        `DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)`,
        [id]
      );
      await safeDelete(`DELETE FROM support_tickets WHERE user_id = ?`, [id]);

      // 2. Delete job application answers & history
      await safeDelete(`DELETE FROM applied_job_status_history WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM job_post_answers WHERE userId = ?`, [id]);
      await safeDelete(`DELETE FROM applied_jobs WHERE userId = ?`, [id]);
      await safeDelete(`DELETE FROM job_applications WHERE user_id = ?`, [id]);

      // 3. Delete education, experience & professional details
      await safeDelete(`DELETE FROM user_education WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM user_professional WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM user_projects WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM user_address WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM user_social_links WHERE user_id = ?`, [id]);

      // 4. Delete saved jobs, alerts, usage
      await safeDelete(`DELETE FROM user_saved_jobs WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM job_alerts WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM user_daily_usage WHERE user_id = ?`, [id]);

      // 5. Delete recruiter / folder / nvite associations
      await safeDelete(`DELETE FROM candidate_folder_items WHERE candidate_id = ?`, [id]);
      await safeDelete(`DELETE FROM hr_saved_candidates WHERE candidate_id = ?`, [id]);
      await safeDelete(`DELETE FROM recruiter_resume_access WHERE candidate_id = ?`, [id]);
      await safeDelete(`DELETE FROM job_nvites WHERE candidate_id = ?`, [id]);

      // 6. Delete event & workshop registrations
      await safeDelete(`DELETE FROM event_registrations WHERE userId = ?`, [id]);
      await safeDelete(`DELETE FROM workshop_registrations WHERE userId = ?`, [id]);

      // 7. Delete admin permissions or HR profiles if any
      await safeDelete(`DELETE FROM admin_permissions WHERE user_id = ?`, [id]);
      await safeDelete(`DELETE FROM hr_profiles WHERE user_id = ?`, [id]);

      // 8. Finally delete the user account and login credentials
      const [user] = await connection.query(`DELETE FROM users WHERE id = ?`, [id]);
      if (!user || user.affectedRows === 0) {
        throw new Error("User account not found");
      }

      await connection.commit();
      return user.affectedRows;
    } catch (error) {
      await connection.rollback();
      throw new Error(error.message);
    } finally {
      connection.release();
    }
  },

  forgotPassword: async (email, password, role_id) => {
    try {
      if (role_id) {
        const [u] = await pool.query(
          `SELECT id, role_id FROM users WHERE email = ?`,
          [email]
        );
        if (!u || u.length === 0) {
          throw new Error("No account found with this email");
        }
        if (u[0].role_id !== 1 && u[0].role_id != role_id) {
          throw new Error("This email does not belong to a recruiter account");
        }
      }

      const hashedPassword = await hashPassword(password);

      const [result] = await pool.query(
        `UPDATE users SET password = ? WHERE email = ?`,
        [hashedPassword, email]
      );

      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  insertProfile: async (
    profile_image,
    user_id,
    country,
    state,
    city,
    pincode,
    address,
    professional,
    is_email_verified,
    user_type,
    experince_type,
    total_years,
    total_months,
    classes,
    course,
    start_year,
    end_year,
    gender,
    resume,
    languages,
    visa_status,
    preferred_job_type,
    dob,
    company_headcount
  ) => {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // Update profile image
      const [personal] = await conn.query(
        `UPDATE users SET profile_image = ?, is_email_verified = ?, user_type = ?, experince_type = ?, total_years = ?, total_months = ?, class = ?, course = ?, start_year = ?, end_year = ?, gender = ?, resume = ?, languages = ?, visa_status = ?, preferred_job_type = ?, dob = ?, company_headcount = ? WHERE id = ?`,
        [
          profile_image,
          (is_email_verified === "verified" || is_email_verified === "Verified") ? 1 : 0,  // ✅ convert to 1/0
          user_type,
          experince_type,
          total_years,
          total_months,
          classes,
          course,
          start_year,
          end_year,
          gender,
          resume,
          languages ? JSON.stringify(languages) : null,
          visa_status || null,
          preferred_job_type ? JSON.stringify(preferred_job_type) : null,
          dob || null,
          company_headcount || null,
          user_id,
        ]
      );


      // insert user address
      const [address_result] = await conn.query(
        `INSERT INTO user_address (user_id, address1, city, state, country, pincode, created_date) VALUES(?, ?, ?, ?, ?, ?, ?)`,
        [user_id, address, city, state, country, pincode, new Date()]
      );

      if (professional.length > 0) {
        for (const p of professional) {
          await conn.query(
            `INSERT INTO user_professional (user_id, job_title, company_name, designation, start_date, end_date, currently_working) 
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              user_id,
              p.job_title,
              p.company_name,
              p.designation,
              p.start_date,
              p.end_date,
              p.currently_working,
            ]
          );
        }
      }

      // collect all skills from companies
      const allSkills = professional.flatMap((p) => p.skills || []);

      // update skills column in users table
      await conn.query(
        `UPDATE users SET skills = ? WHERE id = ?`,
        [JSON.stringify(allSkills), user_id]
      );


      const [social_links] = await conn.query(
        `INSERT IGNORE INTO user_social_links (user_id) VALUES(?)`,
        user_id
      );

      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw new Error(error.message);
    } finally {
      conn.release();
    }
  },

  updateSocialLinks: async (
    dataOrLinkedin,
    facebook,
    instagram,
    twitter,
    dribble,
    behance,
    user_id
  ) => {
    try {
      let data = {};
      if (typeof dataOrLinkedin === "object" && dataOrLinkedin !== null) {
        data = dataOrLinkedin;
      } else {
        data = {
          linkedin: dataOrLinkedin,
          facebook,
          instagram,
          twitter,
          dribble,
          behance,
          user_id,
        };
      }
      const uid = data.user_id || data.userId || data.id;
      if (!uid) {
        throw new Error("Invalid user ID");
      }
      const linkedin = data.linkedin !== undefined ? data.linkedin : (data.Linkedin || "");
      const github = data.github !== undefined ? data.github : (data.Github || "");
      const portfolio = data.portfolio !== undefined ? data.portfolio : (data.Portfolio || "");
      const fb = data.facebook !== undefined ? data.facebook : (data.Facebook || "");
      const insta = data.instagram !== undefined ? data.instagram : (data.Instagram || "");
      const tw = data.twitter !== undefined ? data.twitter : (data.Twitter || "");
      const dr = data.dribble !== undefined ? data.dribble : (data.dribbble !== undefined ? data.dribbble : (data.Dribbble || ""));
      const be = data.behance !== undefined ? data.behance : (data.Behance || "");

      const query = `
        INSERT INTO user_social_links (user_id, linkedin, github, portfolio, facebook, instagram, twitter, dribble, behance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          linkedin = VALUES(linkedin),
          github = VALUES(github),
          portfolio = VALUES(portfolio),
          facebook = VALUES(facebook),
          instagram = VALUES(instagram),
          twitter = VALUES(twitter),
          dribble = VALUES(dribble),
          behance = VALUES(behance)
      `;
      const [result] = await pool.query(query, [uid, linkedin, github, portfolio, fb, insta, tw, dr, be]);
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  getUserAppliedJobs: async (userId) => {
    const query = `
  SELECT 
    applied_jobs.id AS applied_job_id,
    job_post.id AS post_id,
    job_post.*,
    CASE WHEN job_post.is_closed = 1 THEN 1 ELSE 0 END AS is_closed
  FROM applied_jobs
  JOIN job_post ON applied_jobs.postId = job_post.id
  WHERE applied_jobs.userId = ?`;

    const values = [userId];

    try {
      const [result] = await pool.query(query, values);

      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateUserAppliedJobStatus: async (post_id, user_id, status) => {
    const get_appliedjob_query = `SELECT * FROM applied_jobs WHERE postId = ? AND userId = ?`;
    const appliedjob_value = [post_id, user_id];

    try {
      const [appliedjob_data] = await pool.query(
        get_appliedjob_query,
        appliedjob_value
      );
      if (!appliedjob_data || appliedjob_data.length === 0) {
        throw new Error("Application not found for the given user and job post");
      }
      const appliedjob_id = appliedjob_data[0].id;

      // Update primary application status so candidate and recruiter views stay synchronized
      await pool.query(
        `UPDATE applied_jobs SET status = ? WHERE id = ?`,
        [status, appliedjob_id]
      );

      const query = `INSERT INTO applied_job_status_history (applied_job_id, status, user_id) VALUES(?,?,?)`;
      const values = [appliedjob_id, status, appliedjob_data[0].userId];

      const [result] = await pool.query(query, values);
      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  getUserJobPostStatus: async (applied_job_id) => {
    const query = `SELECT * FROM applied_job_status_history WHERE applied_job_id = ?`;
    const values = [applied_job_id];

    try {
      const [result] = await pool.query(query, values);
      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  getUserType: async () => {
    try {
      const [result] = await pool.query(
        `SELECT id, name FROM user_type WHERE is_deleted = 0 ORDER BY name`
      );
      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateBasicDetails: async (
    first_name_or_data,
    last_name,
    gender,
    user_type,
    classes,
    course,
    start_year,
    end_year,
    experince_type,
    total_years,
    total_months,
    location,
    user_id
  ) => {
    try {
      let data = {};
      if (typeof first_name_or_data === "object" && first_name_or_data !== null) {
        data = first_name_or_data;
      } else {
        data = {
          first_name: first_name_or_data,
          last_name,
          gender,
          user_type,
          class: classes,
          course,
          start_year,
          end_year,
          experince_type,
          total_years,
          total_months,
          location,
          user_id,
        };
      }

      const uid = data.user_id || data.id;
      if (!uid) {
        throw new Error("Invalid user ID");
      }

      // Handle name splitting if provided as single string
      let firstName = data.first_name || data.firstName;
      let lastName = data.last_name !== undefined ? data.last_name : data.lastName;
      if (data.name && (!firstName || !lastName)) {
        const parts = String(data.name).trim().split(" ");
        if (!firstName) firstName = parts[0] || "";
        if (!lastName) lastName = parts.slice(1).join(" ") || "";
      }

      // Handle location combining
      let loc = data.location;
      if (!loc && (data.city || data.state)) {
        loc = [data.city, data.state].filter(Boolean).join(", ");
      }

      // Handle experience type & years
      let expType = data.experince_type || data.experience_type;
      if (data.is_fresher !== undefined) {
        expType = data.is_fresher ? "Fresher" : "Experience";
      }
      let totYears = data.total_years !== undefined ? data.total_years : data.experience;
      let totMonths = data.total_months;

      // Handle user type / job title
      let userTypeVal = data.user_type || data.job_title || data.jobTitle;

      // Handle job preferences stored in preferred_job_type
      let preferredJobTypeVal = data.preferred_job_type;
      if (
        !preferredJobTypeVal &&
        (data.preferred_roles ||
          data.preferred_locations ||
          data.work_mode ||
          data.job_type ||
          data.expected_salary ||
          data.notice_period ||
          data.relocation)
      ) {
        preferredJobTypeVal = JSON.stringify({
          preferredRoles: data.preferred_roles || [],
          preferredLocations: data.preferred_locations || [],
          workMode: data.work_mode || [],
          jobType: data.job_type || [],
          expectedSalary: data.expected_salary || "",
          noticePeriod: data.notice_period || null,
          relocation: data.relocation || null,
        });
      }

      // Build dynamic SET fields so we only update fields that were actually provided
      const updates = [];
      const params = [];

      const fieldMappings = [
        { key: firstName, col: "first_name" },
        { key: lastName, col: "last_name" },
        { key: data.gender, col: "gender" },
        { key: data.dob, col: "dob" },
        {
          key: data.phone_code
            ? String(data.phone_code).trim().slice(0, 7)
            : undefined,
          col: "phone_code",
        },
        { key: data.phone, col: "phone" },
        { key: loc, col: "location" },
        { key: data.is_email_verified, col: "is_email_verified" },
        { key: userTypeVal, col: "user_type" },
        { key: expType, col: "experince_type" },
        { key: totYears, col: "total_years" },
        { key: totMonths, col: "total_months" },
        { key: data.careerLevel || data.career_level, col: "career_level" },
        { key: data.headline, col: "headline" },
        { key: data.class || data.classes, col: "class" },
        { key: data.course, col: "course" },
        { key: data.start_year, col: "start_year" },
        { key: data.end_year, col: "end_year" },
        { key: data.about, col: "about" },
        { key: data.resume, col: "resume" },
        { key: preferredJobTypeVal, col: "preferred_job_type" },
        {
          key: data.languages !== undefined
            ? typeof data.languages === "string"
              ? data.languages
              : JSON.stringify(data.languages)
            : undefined,
          col: "languages",
        },
        { key: data.visa_status, col: "visa_status" },
        {
          key: data.certifications !== undefined
            ? typeof data.certifications === "string"
              ? data.certifications
              : JSON.stringify(data.certifications)
            : undefined,
          col: "certifications",
        },
        {
          key: data.accomplishments !== undefined
            ? typeof data.accomplishments === "string"
              ? data.accomplishments
              : JSON.stringify(data.accomplishments)
            : undefined,
          col: "accomplishments",
        },
        {
          key: data.additional_info !== undefined
            ? typeof data.additional_info === "string"
              ? data.additional_info
              : JSON.stringify(data.additional_info)
            : undefined,
          col: "additional_info",
        },
        { key: data.marital_status, col: "marital_status" },
        { key: data.notice_period, col: "notice_period" },
        { key: data.expected_salary, col: "expected_salary" },
        { key: data.current_salary, col: "current_salary" },
        { key: data.available_from, col: "available_from" },
        {
          key: data.preferred_roles !== undefined
            ? Array.isArray(data.preferred_roles)
              ? data.preferred_roles.join(", ")
              : data.preferred_roles
            : undefined,
          col: "preferred_roles",
        },
        {
          key: data.preferred_locations !== undefined
            ? Array.isArray(data.preferred_locations)
              ? data.preferred_locations.join(", ")
              : data.preferred_locations
            : undefined,
          col: "preferred_locations",
        },
        { key: data.willing_to_relocate !== undefined ? data.willing_to_relocate : data.relocation, col: "willing_to_relocate" },
        { key: data.highest_education, col: "highest_education" },
        {
          key: data.whatsapp_updates !== undefined && data.whatsapp_updates !== null
            ? (Number(data.whatsapp_updates) === 1 || data.whatsapp_updates === true ? 1 : 0)
            : undefined,
          col: "whatsapp_updates",
        },
        { key: data.area, col: "area" },
        { key: data.pincode, col: "pincode" },
        { key: data.school_medium, col: "school_medium" },
        {
          key: data.is_profile_completed !== undefined && data.is_profile_completed !== null
            ? (Number(data.is_profile_completed) === 1 || data.is_profile_completed === true ? 1 : 0)
            : undefined,
          col: "is_profile_completed",
        },
      ];

      // Update email only if provided, actually changed, and not already used by another user
      if (data.email && String(data.email).trim()) {
        const cleanEmail = String(data.email).trim().toLowerCase();
        const currentEmail = data._currentEmail ? String(data._currentEmail).trim().toLowerCase() : "";
        const emailChanged = !currentEmail || cleanEmail !== currentEmail;
        if (emailChanged) {
          const [dup] = await pool.query(
            `SELECT id FROM users WHERE LOWER(email) = ? AND id != ? LIMIT 1`,
            [cleanEmail, uid]
          );
          if (dup.length > 0) {
            const dupErr = new Error("This email address already exists. Please use a different email address.");
            dupErr.statusCode = 409;
            dupErr.code = "EMAIL_EXISTS";
            dupErr.field = "email";
            throw dupErr;
          }
          updates.push(`email = ?`);
          params.push(cleanEmail);
        }
      }

      for (const item of fieldMappings) {
        if (item.key !== undefined && item.key !== null) {
          updates.push(`${item.col} = ?`);
          params.push(item.key);
        }
      }

      if (updates.length === 0) {
        return 0;
      }

      params.push(uid);
      const query = `UPDATE users SET ${updates.join(", ")} WHERE id = ?`;
      const [result] = await pool.query(query, params);
      UserModel.recalculateProfileCompletion(uid).catch(() => {});
      return result.affectedRows;
    } catch (error) {
      if (error?.code === "EMAIL_EXISTS" || error?.statusCode === 409) {
        throw error;
      }
      if (error?.code === "ER_DUP_ENTRY" && /email/i.test(error?.sqlMessage || error?.message || "")) {
        const dupErr = new Error("This email address already exists. Please use a different email address.");
        dupErr.statusCode = 409;
        dupErr.code = "EMAIL_EXISTS";
        dupErr.field = "email";
        throw dupErr;
      }
      throw new Error(error.message);
    }
  },

  updateEducation: async (
    qualification,
    course,
    specialization,
    college,
    start_date,
    end_date,
    course_type,
    percentage,
    cgpa,
    roll_number,
    lateral_entry,
    user_id,
    id,
    is_pursuing = 0,
    end_month = null,
    school_medium = null
  ) => {
    try {
      const [chechId] = await pool.query(
        `SELECT id FROM user_education WHERE id = ?`,
        [id]
      );
      if (chechId.length === 0) {
        throw new Error("Invalid Id");
      }

      const updateQuery = `UPDATE user_education SET qualification = ?, course = ?, specialization = ?, college = ?, start_date = ?, end_date = ?, course_type = ?, percentage = ?, cgpa = ?, roll_number = ?, lateral_entry = ?, is_pursuing = ?, end_month = ?, school_medium = ? WHERE user_id = ? AND id = ?`;
      const params = [
        qualification,
        course,
        specialization,
        college,
        start_date,
        end_date,
        course_type,
        percentage,
        cgpa,
        roll_number,
        lateral_entry,
        is_pursuing ? 1 : 0,
        end_month || null,
        school_medium || null,
        user_id,
        id,
      ];
      const [result] = await pool.query(updateQuery, params);
      UserModel.recalculateProfileCompletion(user_id);
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  deleteEducation: async (id) => {
    try {
      const [result] = await pool.query(
        `DELETE FROM user_education WHERE id = ?`,
        id
      );
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  insertEducation: async (
    user_id,
    qualification,
    course,
    specialization,
    college,
    start_date,
    end_date,
    course_type,
    percentage,
    cgpa,
    roll_number,
    lateral_entry,
    is_pursuing = 0,
    end_month = null,
    school_medium = null
  ) => {
    try {
      const insertQuery = `INSERT INTO user_education(
                              user_id,
                              qualification,
                              course,
                              specialization,
                              college,
                              start_date,
                              end_date,
                              course_type,
                              percentage,
                              cgpa,
                              roll_number,
                              lateral_entry,
                              is_pursuing,
                              end_month,
                              school_medium
                          )
                          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      const values = [
        user_id,
        qualification,
        course,
        specialization,
        college,
        start_date,
        end_date,
        course_type,
        percentage,
        cgpa,
        roll_number,
        lateral_entry,
        is_pursuing ? 1 : 0,
        end_month || null,
        school_medium || null,
      ];
      const [result] = await pool.query(insertQuery, values);
      UserModel.recalculateProfileCompletion(user_id);
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  getUserProfile: async (user_id) => {
    try {
      const [isIdExists] = await pool.query(
        `SELECT id FROM users WHERE id = ?`,
        [user_id]
      );
      if (isIdExists.length == 0) {
        throw new Error("Invalid user Id");
      }
      // Get user basic information
      const query = `SELECT
                        u.id,
                        u.role_id,
                        r.name AS role_name,
                        u.first_name,
                        u.last_name,
                        u.phone_code,
                        u.phone,
                        u.email,
                        CASE WHEN u.is_email_verified = 1 THEN 1 ELSE 0
                        END AS is_email_verified,
                        u.gender,
                        u.user_type,
                        u.class,
                        u.course,
                        u.start_year,
                        u.end_year,
                        u.profile_image,
                        u.banner_color,
                        u.banner_image,
                        u.resume,
                        u.about,
                        u.skills,
                        u.organization,
                        u.experince_type,
                        u.total_years,
                        u.total_months,
                        u.location,
                        u.languages,
                        u.visa_status,
                        u.preferred_job_type,
                        u.dob,
                        u.certifications,
                        u.accomplishments,
                        u.additional_info,
                        u.marital_status,
                        u.notice_period,
                        u.expected_salary,
                        u.current_salary,
                        u.available_from,
                        u.preferred_roles,
                        u.preferred_locations,
                        u.willing_to_relocate,
                        u.highest_education,
                        u.whatsapp_updates,
                        u.area,
                        u.pincode,
                        u.school_medium,
                        u.company_headcount,
                        u.visibility_mode,
                        u.hidden_companies,
                        u.allow_contact,
                        u.show_in_search,
                        CAST(u.is_active AS UNSIGNED) AS is_active,
                        COALESCE(u.is_profile_active, 1) AS is_profile_active,
                        u.profile_deactivated_at,
                        u.profile_deactivation_reason,
                        u.career_level,
                        u.headline,
                        u.profile_completion,
                        u.is_profile_completed,
                        u.created_date,
                        COALESCE(u.updated_date, u.last_active, u.created_date) AS updated_date,
                        COALESCE(u.last_active, (SELECT MAX(created_at) FROM user_daily_usage WHERE user_id = u.id), u.updated_date, u.created_date) AS last_active,
                        ot.name AS organization_type
                    FROM
                        users u
                    INNER JOIN role r ON
                        u.role_id = r.id
                    LEFT JOIN organization_type ot ON
                      u.organization_type_id = ot.id
                    WHERE
                        u.id = ?`;
      // Define queries
      const educationQuery = `SELECT
                                  u.id,
                                  u.qualification,
                                  u.course,
                                  u.specialization,
                                  u.college,
                                  u.start_date,
                                  u.end_date,
                                  u.course_type,
                                  u.percentage,
                                  u.cgpa,
                                  u.roll_number,
                                  u.lateral_entry,
                                  u.is_pursuing,
                                  u.end_month,
                                  u.school_medium
                              FROM
                                  user_education u
                              WHERE
                                  u.is_deleted = 0
                                  AND u.user_id = ?`;

      const professionalQuery = `
                                SELECT
                                    u.id,
                                    u.job_title,
                                    u.company_name,
                                    u.designation,
                                    u.start_date,
                                    u.end_date,
                                    CASE WHEN u.currently_working = 1 THEN 1 ELSE 0 END AS currently_working,
                                    u.skills,
                                    u.location,
                                    u.description,
                                    u.industry
                                FROM user_professional u
                                WHERE u.is_deleted = 0 AND u.user_id = ?`;

      const projectQuery = `SELECT
                              u.id,
                              u.company_name,
                              u.project_title,
                              u.project_type,
                              u.start_date,
                              u.end_date,
                              u.description
                          FROM
                              user_projects u
                          WHERE
                              u.is_deleted = 0
                              AND u.user_id = ?`;

      const linksQuery = `SELECT
                            linkedin,
                            github,
                            portfolio,
                            facebook,
                            instagram,
                            twitter,
                            dribble,
                            behance
                        FROM
                            user_social_links
                        WHERE
                            user_id = ?`;

      // Execute all independent queries concurrently
      const [
        [result],
        [getEducation],
        [rows],
        [getProjects],
        [getLinks]
      ] = await Promise.all([
        pool.query(query, [user_id]),
        pool.query(educationQuery, [user_id]),
        pool.query(professionalQuery, [user_id]),
        pool.query(projectQuery, [user_id]),
        pool.query(linksQuery, [user_id])
      ]);

      const getUsers = result.map((row) => {
        let hiddenCompanies = [];
        try {
          if (row.hidden_companies) {
            hiddenCompanies = typeof row.hidden_companies === 'string' ? JSON.parse(row.hidden_companies) : row.hidden_companies;
          }
        } catch (e) {
          hiddenCompanies = [];
        }

        let certifications = [];
        try {
          if (row.certifications) {
            certifications = typeof row.certifications === 'string' ? JSON.parse(row.certifications) : row.certifications;
          }
        } catch (e) {
          certifications = [];
        }

        let accomplishments = [];
        try {
          if (row.accomplishments) {
            accomplishments = typeof row.accomplishments === 'string' ? JSON.parse(row.accomplishments) : row.accomplishments;
          }
        } catch (e) {
          accomplishments = [];
        }

        let additionalInfo = {};
        try {
          if (row.additional_info) {
            additionalInfo = typeof row.additional_info === 'string' ? JSON.parse(row.additional_info) : row.additional_info;
          }
        } catch (e) {
          additionalInfo = {};
        }

        let languages = [];
        try {
          if (row.languages) {
            languages = typeof row.languages === 'string'
              ? (row.languages.startsWith('[') ? JSON.parse(row.languages) : row.languages.split(',').map(s => s.trim()))
              : row.languages;
          }
        } catch (e) {
          languages = row.languages ? [row.languages] : [];
        }

        let preferredJobType = row.preferred_job_type;
        try {
          if (preferredJobType && typeof preferredJobType === 'string' && preferredJobType.startsWith('{')) {
            preferredJobType = JSON.parse(preferredJobType);
          }
        } catch (e) {
          // keep as string
        }

        return {
          ...row,
          skills: row.skills ? (typeof row.skills === 'string' ? (() => { try { const p = JSON.parse(row.skills); return Array.isArray(p) ? p : [p]; } catch (e) { return row.skills.split(',').map(s => s.trim()).filter(Boolean); } })() : row.skills) : [],
          certifications: Array.isArray(certifications) ? certifications : [],
          accomplishments: Array.isArray(accomplishments) ? accomplishments : [],
          additional_info: additionalInfo || {},
          languages: Array.isArray(languages) ? languages : (languages ? [languages] : []),
          preferred_job_type: preferredJobType,
          visibility_mode: row.visibility_mode || 'Limited',
          hidden_companies: Array.isArray(hiddenCompanies) ? hiddenCompanies : [],
          allow_contact: row.allow_contact === null || row.allow_contact === undefined ? true : Boolean(row.allow_contact),
          show_in_search: row.show_in_search === null || row.show_in_search === undefined ? true : Boolean(row.show_in_search),
          is_active: row.is_active === null || row.is_active === undefined ? true : Boolean(Number(row.is_active)),
          is_profile_active: row.is_profile_active === null || row.is_profile_active === undefined ? true : Boolean(Number(row.is_profile_active)),
          is_profile_completed: computeIsProfileCompleted(row) ? 1 : 0,
          profile_deactivated_at: row.profile_deactivated_at || null,
          profile_deactivation_reason: row.profile_deactivation_reason || null,
        };
      });

      // Convert skills string to array for each row
      const getProfessional = rows.map((row) => {
        return {
          ...row,
          skills: row.skills ? (typeof row.skills === 'string' ? (() => { try { const p = JSON.parse(row.skills); return Array.isArray(p) ? p : [p]; } catch (e) { return row.skills.split(',').map(s => s.trim()).filter(Boolean); } })() : row.skills) : [],
        };
      });

      //Get combined result set
      const formattedResult = {
        ...getUsers[0],
        education: getEducation,
        professional: getProfessional,
        projects: getProjects,
        social_links: getLinks[0] || null, // handle empty links gracefully
      };
      return formattedResult;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  getHrProfile: async (user_id) => {
    try {
      const query = `
        SELECT
          COALESCE(h.profile_image, u.profile_image) AS profile_image,
          h.banner_image,
          COALESCE(h.company_name, u.organization) AS company_name,
          COALESCE(h.about_us, u.about) AS about_us,
          COALESCE(h.organization_type, ot.name) AS organization_type,
          COALESCE(h.industry_type, u.preferred_roles) AS industry_type,
          h.team_size,
          COALESCE(h.year_established, JSON_UNQUOTE(JSON_EXTRACT(u.additional_info, '$.year_established'))) AS year_established,
          COALESCE(h.website_url, c.website, JSON_UNQUOTE(JSON_EXTRACT(u.additional_info, '$.website_url'))) AS website_url,
          h.vision,
          COALESCE(h.map_location, ua.address1, u.location) AS map_location,
          COALESCE(h.contact_phone, u.phone) AS contact_phone,
          COALESCE(h.contact_email, u.email) AS contact_email,
          CASE WHEN u.is_email_verified = 1 THEN 1 ELSE 0 END AS is_email_verified,
          u.first_name,
          u.last_name,
          u.headline,
          u.location,
          u.skills,
          u.total_years,
          u.preferred_roles,
          u.career_level,
          u.additional_info,
          u.company_id,
          ua.address1,
          ua.address2,
          ua.city,
          ua.state,
          ua.country,
          ua.pincode,
          s.facebook,
          s.twitter,
          s.instagram,
          s.linkedin as youtube
        FROM users u
        LEFT JOIN hr_profiles h ON h.user_id = u.id
        LEFT JOIN companies c ON u.company_id = c.id
        LEFT JOIN organization_type ot ON u.organization_type_id = ot.id
        LEFT JOIN (
          SELECT ua1.*
          FROM user_address ua1
          JOIN (
            SELECT user_id, MAX(id) AS max_id
            FROM user_address
            WHERE (is_deleted = 0 OR is_deleted IS NULL)
            GROUP BY user_id
          ) ua2 ON ua1.id = ua2.max_id
        ) ua ON u.id = ua.user_id
        LEFT JOIN user_social_links s ON u.id = s.user_id
        WHERE u.id = ?
      `;
      const [rows] = await pool.query(query, [user_id]);
      if (rows && rows.length > 0) {
        const profile = rows[0];
        try {
          const [profRows] = await pool.query(
            `SELECT id, job_title, company_name, designation, start_date, end_date, currently_working, location, skills 
             FROM user_professional 
             WHERE user_id = ? 
             ORDER BY currently_working DESC, id DESC`,
            [user_id]
          );
          profile.experiences = profRows || [];
          profile.previous_companies = (profRows || []).filter(p => !p.currently_working);
          profile.current_experience = (profRows || []).find(p => p.currently_working) || null;
        } catch (e) {
          console.warn('user_professional fetch error:', e.message);
        }
        return profile;
      }

      // Fallback: Check if user belongs to a company or is a team/sub-recruiter linked to an HR profile
      const fallbackQuery = `
        SELECT
          h.profile_image,
          h.banner_image,
          h.company_name,
          h.about_us,
          h.organization_type,
          h.industry_type,
          h.team_size,
          h.year_established,
          h.website_url,
          h.vision,
          h.map_location,
          h.contact_phone,
          h.contact_email,
          CASE WHEN target_u.is_email_verified = 1 THEN 1 ELSE 0 END AS is_email_verified,
          s.facebook,
          s.twitter,
          s.instagram,
          s.linkedin as youtube
        FROM users req_u
        LEFT JOIN sub_recruiters sr ON sr.sub_recruiter_id = req_u.id
        JOIN users target_u ON (
          (req_u.company_id IS NOT NULL AND target_u.company_id = req_u.company_id)
          OR (sr.main_recruiter_id IS NOT NULL AND target_u.id = sr.main_recruiter_id)
        )
        JOIN hr_profiles h ON h.user_id = target_u.id
        LEFT JOIN user_social_links s ON h.user_id = s.user_id
        WHERE req_u.id = ?
        ORDER BY h.id DESC
        LIMIT 1
      `;
      const [fallbackRows] = await pool.query(fallbackQuery, [user_id]);
      return fallbackRows && fallbackRows.length > 0 ? fallbackRows[0] : null;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  insertHrProfile: async (payloadOrUserId, ...rest) => {
    let payload = {};
    if (typeof payloadOrUserId === "object" && payloadOrUserId !== null) {
      payload = payloadOrUserId;
    } else {
      const [
        profile_image,
        banner_image,
        company_name,
        about_us,
        organization_type,
        industry_type,
        team_size,
        year_established,
        website_url,
        vision,
        social_links,
        map_location,
        contact_phone,
        contact_email,
      ] = rest;
      payload = {
        user_id: payloadOrUserId,
        profile_image,
        banner_image,
        company_name,
        about_us,
        organization_type,
        industry_type,
        team_size,
        year_established,
        website_url,
        vision,
        social_links,
        map_location,
        contact_phone,
        contact_email,
      };
    }

    const {
      user_id,
      profile_image,
      banner_image,
      company_name,
      about_us,
      organization_type,
      industry_type,
      team_size,
      year_established,
      website_url,
      vision,
      social_links,
      map_location,
      contact_phone,
      contact_email,
      first_name,
      last_name,
      headline,
      address1,
      address2,
      city,
      state,
      country,
      pincode,
      skills,
      total_years,
      preferred_roles,
      career_level,
    } = payload;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // 1. Insert or update hr_profiles table
      const [existingHr] = await conn.query(`SELECT id FROM hr_profiles WHERE user_id = ?`, [user_id]);
      if (existingHr.length > 0) {
        await conn.query(
          `UPDATE hr_profiles SET
            profile_image = COALESCE(?, profile_image),
            banner_image = COALESCE(?, banner_image),
            company_name = COALESCE(?, company_name),
            about_us = COALESCE(?, about_us),
            organization_type = COALESCE(?, organization_type),
            industry_type = COALESCE(?, industry_type),
            team_size = COALESCE(?, team_size),
            year_established = COALESCE(?, year_established),
            website_url = COALESCE(?, website_url),
            vision = COALESCE(?, vision),
            map_location = COALESCE(?, map_location),
            contact_phone = COALESCE(?, contact_phone),
            contact_email = COALESCE(?, contact_email)
          WHERE user_id = ?`,
          [
            profile_image ?? null,
            banner_image ?? null,
            company_name ?? null,
            about_us ?? null,
            organization_type ?? null,
            industry_type ?? null,
            team_size ?? null,
            year_established ?? null,
            website_url ?? null,
            vision ?? null,
            map_location ?? null,
            contact_phone ?? null,
            contact_email ?? null,
            user_id,
          ]
        );
      } else {
        await conn.query(
          `INSERT INTO hr_profiles (
            user_id, profile_image, banner_image, company_name, about_us,
            organization_type, industry_type, team_size, year_established,
            website_url, vision, map_location, contact_phone, contact_email
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            user_id,
            profile_image ?? null,
            banner_image ?? null,
            company_name ?? null,
            about_us ?? null,
            organization_type ?? null,
            industry_type ?? null,
            team_size ?? null,
            year_established ?? null,
            website_url ?? null,
            vision ?? null,
            map_location ?? null,
            contact_phone ?? null,
            contact_email ?? null,
          ]
        );
      }

      // 2. Update users table with basic info, recruiter details, and JSON additional_info
      const [uRows] = await conn.query(`SELECT additional_info, company_id FROM users WHERE id = ?`, [user_id]);
      let currentExtra = {};
      let companyId = null;
      if (uRows.length > 0) {
        companyId = uRows[0].company_id;
        if (uRows[0].additional_info) {
          try {
            currentExtra = typeof uRows[0].additional_info === "string"
              ? JSON.parse(uRows[0].additional_info)
              : (uRows[0].additional_info || {});
          } catch (e) {
            currentExtra = {};
          }
        }
      }

      const updatedExtra = {
        ...currentExtra,
        ...(first_name !== undefined && { first_name }),
        ...(last_name !== undefined && { last_name }),
        ...(headline !== undefined && { designation: headline }),
        ...(company_name !== undefined && { company_name }),
        ...(organization_type !== undefined && { organization_type }),
        ...(industry_type !== undefined && { industry_type }),
        ...(year_established !== undefined && { year_established }),
        ...(website_url !== undefined && { website_url }),
        ...(about_us !== undefined && { about_us }),
        ...(address1 !== undefined && { address1 }),
        ...(address2 !== undefined && { address2 }),
        ...(city !== undefined && { city }),
        ...(state !== undefined && { state }),
        ...(country !== undefined && { country }),
        ...(pincode !== undefined && { pincode }),
        ...(total_years !== undefined && { hiring_experience: total_years }),
        ...(career_level !== undefined && { hiring_levels: career_level }),
        ...(preferred_roles !== undefined && { functions: preferred_roles }),
        ...(skills !== undefined && { skills }),
        ...(contact_phone !== undefined && { phone: contact_phone }),
        ...(contact_email !== undefined && { email: contact_email }),
      };

      const skillsFormatted = skills !== undefined
        ? (Array.isArray(skills) ? JSON.stringify(skills) : skills)
        : null;
      const careerLevelFormatted = career_level !== undefined
        ? (Array.isArray(career_level) ? JSON.stringify(career_level) : career_level)
        : null;
      const preferredRolesFormatted = preferred_roles !== undefined
        ? (Array.isArray(preferred_roles) ? JSON.stringify(preferred_roles) : preferred_roles)
        : null;

      const computedLocation = (city && state) ? `${city}, ${state}` : (map_location || null);

      await conn.query(
        `UPDATE users SET
          first_name = COALESCE(?, first_name),
          last_name = COALESCE(?, last_name),
          headline = COALESCE(?, headline),
          organization = COALESCE(?, organization),
          profile_image = COALESCE(?, profile_image),
          phone = COALESCE(?, phone),
          location = COALESCE(?, location),
          skills = COALESCE(?, skills),
          total_years = COALESCE(?, total_years),
          career_level = COALESCE(?, career_level),
          preferred_roles = COALESCE(?, preferred_roles),
          about = COALESCE(?, about),
          additional_info = ?,
          updated_date = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [
          first_name ?? null,
          last_name ?? null,
          headline ?? null,
          company_name ?? null,
          profile_image ?? null,
          contact_phone ?? null,
          computedLocation,
          skillsFormatted,
          total_years ?? null,
          careerLevelFormatted,
          preferredRolesFormatted,
          about_us ?? null,
          JSON.stringify(updatedExtra),
          user_id,
        ]
      );

      // 3. Update or Insert user_address
      if (address1 !== undefined || address2 !== undefined || city !== undefined || state !== undefined || pincode !== undefined || country !== undefined) {
        const [existingAddr] = await conn.query(
          `SELECT id FROM user_address WHERE user_id = ? AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY id DESC LIMIT 1`,
          [user_id]
        );
        if (existingAddr.length > 0) {
          await conn.query(
            `UPDATE user_address SET
              address1 = COALESCE(?, address1),
              address2 = COALESCE(?, address2),
              city = COALESCE(?, city),
              state = COALESCE(?, state),
              country = COALESCE(?, country),
              pincode = COALESCE(?, pincode)
            WHERE id = ?`,
            [
              address1 ?? null,
              address2 ?? null,
              city ?? null,
              state ?? null,
              country ?? null,
              pincode ?? null,
              existingAddr[0].id,
            ]
          );
        } else {
          await conn.query(
            `INSERT INTO user_address (user_id, address1, address2, city, state, country, pincode, created_date, is_deleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), 0)`,
            [
              user_id,
              address1 ?? null,
              address2 ?? null,
              city ?? null,
              state ?? null,
              country ?? "India",
              pincode ?? null,
            ]
          );
        }
      }

      // 4. Update current experience in user_professional
      if (headline || company_name) {
        const [currExp] = await conn.query(
          `SELECT id FROM user_professional WHERE user_id = ? AND currently_working = 1 AND (is_deleted = 0 OR is_deleted IS NULL) LIMIT 1`,
          [user_id]
        );
        if (currExp.length > 0) {
          await conn.query(
            `UPDATE user_professional SET
              job_title = COALESCE(?, job_title),
              designation = COALESCE(?, designation),
              company_name = COALESCE(?, company_name),
              location = COALESCE(?, location)
            WHERE id = ?`,
            [headline ?? null, headline ?? null, company_name ?? null, computedLocation, currExp[0].id]
          );
        } else {
          await conn.query(
            `INSERT INTO user_professional (user_id, job_title, designation, company_name, location, currently_working, is_deleted)
             VALUES (?, ?, ?, ?, ?, 1, 0)`,
            [user_id, headline || "Recruiter", headline || "Recruiter", company_name || "", computedLocation || ""]
          );
        }
      }

      // 5. Update linked company if exists
      if (companyId) {
        await conn.query(
          `UPDATE companies SET
            name = COALESCE(?, name),
            website = COALESCE(?, website),
            company_type = COALESCE(?, company_type),
            industry = COALESCE(?, industry),
            description = COALESCE(?, description),
            logo = COALESCE(?, logo),
            address = COALESCE(?, address),
            city = COALESCE(?, city),
            state = COALESCE(?, state),
            country = COALESCE(?, country),
            pincode = COALESCE(?, pincode),
            phone = COALESCE(?, phone),
            email = COALESCE(?, email),
            updated_at = NOW()
          WHERE id = ?`,
          [
            company_name ?? null,
            website_url ?? null,
            organization_type ?? null,
            industry_type ?? null,
            about_us ?? null,
            profile_image ?? null,
            address1 ?? null,
            city ?? null,
            state ?? null,
            country ?? null,
            pincode ?? null,
            contact_phone ?? null,
            contact_email ?? null,
            companyId,
          ]
        );
      }

      // 6. Update user_social_links
      if (social_links) {
        const { facebook, twitter, instagram, youtube, linkedin } = social_links;
        const [existingSocials] = await conn.query(`SELECT id FROM user_social_links WHERE user_id = ?`, [user_id]);
        if (existingSocials.length > 0) {
          await conn.query(
            `UPDATE user_social_links SET facebook = ?, twitter = ?, instagram = ?, linkedin = ? WHERE user_id = ?`,
            [facebook, twitter, instagram, youtube || linkedin, user_id].map((v) => (v === undefined ? null : v))
          );
        } else {
          await conn.query(
            `INSERT INTO user_social_links (user_id, facebook, twitter, instagram, linkedin) VALUES (?, ?, ?, ?, ?)`,
            [user_id, facebook, twitter, instagram, youtube || linkedin].map((v) => (v === undefined ? null : v))
          );
        }
      }

      await conn.commit();
    } catch (error) {
      console.error("Original error in insertHrProfile:", error);
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Rollback failed:", rollbackError);
      }
      throw new Error(error.message);
    } finally {
      conn.release();
    }
  },

  isProfileUpdated: async (email, user_id = null) => {
    try {
      let rows = [];
      if (user_id) {
        const [byId] = await pool.query(
          `SELECT id, first_name, location, user_type, headline, profile_completion, is_profile_completed, is_email_verified FROM users WHERE id = ? LIMIT 1`,
          [user_id]
        );
        rows = byId;
      } else if (email) {
        const [byEmail] = await pool.query(
          `SELECT id, first_name, location, user_type, headline, profile_completion, is_profile_completed, is_email_verified FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1`,
          [email.trim()]
        );
        rows = byEmail;
      }
      if (!rows || rows.length === 0) {
        throw new Error("Invalid email");
      }
      return computeIsProfileCompleted(rows[0]);
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateProfileImage: async (user_id, base64Image) => {
    try {
      const [isUserExists] = await pool.query(
        `SELECT id, company_id FROM users WHERE id = ?`,
        [user_id]
      );
      if (isUserExists.length <= 0) {
        throw new Error("Invalid Id");
      }
      const [result] = await pool.query(
        `UPDATE users SET profile_image = ? WHERE id = ?`,
        [base64Image, user_id]
      );
      await pool.query(
        `UPDATE hr_profiles SET profile_image = ? WHERE user_id = ?`,
        [base64Image, user_id]
      );
      if (base64Image && isUserExists[0].company_id) {
        await pool.query(
          `UPDATE companies SET logo = ? WHERE id = ?`,
          [base64Image, isUserExists[0].company_id]
        );
      }
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateBanner: async (user_id, banner_color, banner_image) => {
    try {
      const [result] = await pool.query(
        `UPDATE users SET banner_color = ?, banner_image = ? WHERE id = ?`,
        [banner_color, banner_image, user_id]
      );
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  // addNewUser: async (
  //   user_id,
  //   first_name,
  //   last_name,
  //   email,
  //   phone_code,
  //   phone
  // ) => {
  //   try {
  //     const [getRoleId] = await pool.query(
  //       `SELECT id FROM role WHERE name = 'SUB-RECRUITER'`
  //     );
  //     if (getRoleId.length <= 0) {
  //       throw new Error("Cannot find role");
  //     }
  //     const insertQuery = `INSERT INTO users (role_id, first_name, last_name, phone_code, phone, email) VALUES (?, ?, ?, ?, ?, ?)`;
  //     const values = [
  //       getRoleId[0].id,
  //       first_name,
  //       last_name,
  //       phone_code,
  //       phone,
  //       email,
  //     ];
  //     const [result] = await pool.query(insertQuery, values);
  //     return result.affectedRows;
  //   } catch (error) {
  //     throw new Error(error.message);
  //   }
  // },
  getFcmToken: async (userId) => {
    try {
      const [rows] = await pool.query(
        `SELECT fcm_token FROM users WHERE id = ?`,
        [userId]
      );
      return rows.length > 0 ? rows[0].fcm_token : null;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateUserStatus: async (user_id, is_active) => {
    try {
      const [result] = await pool.query(
        `UPDATE users SET is_active = ? WHERE id = ?`,
        [is_active, user_id]
      );
      return result.affectedRows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  updateCandidateProfileStatus: async (user_id, { is_profile_active, reason = null }) => {
    if (!user_id) throw new Error("User ID is required");
    const activeFlag = is_profile_active ? 1 : 0;
    const cleanReason = !activeFlag && reason ? String(reason).trim().slice(0, 500) : null;
    try {
      const [result] = await pool.query(
        `UPDATE users
         SET is_profile_active = ?,
             profile_deactivated_at = CASE WHEN ? = 1 THEN NULL ELSE NOW() END,
             profile_deactivation_reason = CASE WHEN ? = 1 THEN NULL ELSE ? END,
             updated_date = NOW()
         WHERE id = ?`,
        [activeFlag, activeFlag, activeFlag, cleanReason, user_id]
      );
      if (result.affectedRows === 0) {
        throw new Error("Candidate account not found");
      }
      const [rows] = await pool.query(
        `SELECT COALESCE(is_profile_active, 1) AS is_profile_active, profile_deactivated_at, profile_deactivation_reason
         FROM users WHERE id = ? LIMIT 1`,
        [user_id]
      );
      const row = rows[0] || {};
      return {
        is_profile_active: Boolean(Number(row.is_profile_active ?? activeFlag)),
        profile_deactivated_at: row.profile_deactivated_at || null,
        profile_deactivation_reason: row.profile_deactivation_reason || null,
      };
    } catch (error) {
      throw new Error(error.message);
    }
  },
};

// 🔐 Encrypt (Hash) Password
const hashPassword = async (plainPassword) => {
  const saltRounds = 10;
  const hashedPassword = await bcrypt.hash(plainPassword, saltRounds);
  return hashedPassword;
};

module.exports = UserModel;
