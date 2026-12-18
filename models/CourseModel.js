const db = require("../config/dbConfig");
let coursesCache = new Map();
const COURSES_CACHE_TTL = 5 * 60 * 1000;

const CourseModel = {
    checkSlugExists: async (slug, excludeId = null) => {
        try {
            if (!slug) return false;
            let sql = "SELECT id FROM courses WHERE slug = ?";
            const params = [slug];
            if (excludeId) {
                sql += " AND id != ?";
                params.push(excludeId);
            }
            const [rows] = await db.execute(sql, params);
            return rows.length > 0;
        } catch (error) {
            console.error("checkSlugExists DB Error:", error);
            return false;
        }
    },

    create: async (title, description, link, imageBase64, content, slug, category) => {
        coursesCache.clear();
        const sql =
            "INSERT INTO courses (title, description, link, image, content, slug, category) VALUES (?, ?, ?, ?, ?, ?, ?)";
        try {
            const safeDescription = description !== undefined && description !== null ? description : "";
            const safeLink = link !== undefined && link !== null ? link : "";

            const params = [title, safeDescription, safeLink, imageBase64, content, slug, category]
                .map(p => p === undefined ? null : p);
            
            const [result] = await db.execute(sql, params);
            return { 
                success: true, 
                message: "Course added successfully", 
                result, 
                id: result.insertId 
            };
        } catch (error) {
            console.error("CourseModel.create DB Error:", error);
            return { success: false, message: "Database error: " + error.message, error: error.message };
        }
    },

    getAll: async (limit) => {
        try {
            const cacheKey = `limit_${limit || 'all'}`;
            const cached = coursesCache.get(cacheKey);
            const now = Date.now();
            if (cached && (now - cached.time < COURSES_CACHE_TTL)) {
                return { success: true, data: cached.data };
            }

            let sql = `SELECT id, title,
                COALESCE(
                    NULLIF(TRIM(description), ''),
                    CASE
                        WHEN JSON_VALID(content) THEN NULLIF(NULLIF(TRIM(JSON_UNQUOTE(JSON_EXTRACT(content, '$.aboutCourse.description'))), ''), 'null')
                        ELSE NULL
                    END,
                    ''
                ) AS description,
                link, image, slug, category, created_at FROM courses ORDER BY id DESC`;
            const params = [];
            if (limit && !isNaN(limit)) {
                sql += " LIMIT ?";
                params.push(limit);
            }
            const [rows] = await db.query(sql, params);
            coursesCache.set(cacheKey, { data: rows, time: now });
            return { success: true, data: rows };
        } catch (error) {
            console.error("CourseModel.getAll DB Error:", error);
            return { success: false, message: "Failed to fetch courses", error: error.message };
        }
    },

    getPaginated: async ({ page = 1, limit = 9, category = "", search = "" } = {}) => {
        try {
            const safePage = Math.max(1, parseInt(page, 10) || 1);
            const safeLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 9));
            const offset = (safePage - 1) * safeLimit;
            const cleanCategory = String(category || "").trim();
            const cleanSearch = String(search || "").trim();

            const cacheKey = `paginated_${safePage}_${safeLimit}_${cleanCategory.toLowerCase()}_${cleanSearch.toLowerCase()}`;
            const cached = coursesCache.get(cacheKey);
            const now = Date.now();
            if (cached && (now - cached.time < COURSES_CACHE_TTL)) {
                return { success: true, ...cached.payload };
            }

            const conditions = [];
            const filterParams = [];

            if (cleanCategory && cleanCategory.toLowerCase() !== "all courses") {
                conditions.push("LOWER(TRIM(category)) = LOWER(?)");
                filterParams.push(cleanCategory);
            }

            if (cleanSearch) {
                const terms = cleanSearch
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean);
                if (terms.length > 0) {
                    const termClauses = terms.map(() =>
                        "(LOWER(COALESCE(title, '')) LIKE LOWER(?) OR LOWER(COALESCE(category, '')) LIKE LOWER(?) OR LOWER(COALESCE(description, '')) LIKE LOWER(?) OR LOWER(COALESCE(slug, '')) LIKE LOWER(?))"
                    );
                    conditions.push(`(${termClauses.join(" OR ")})`);
                    terms.forEach((term) => {
                        const pattern = `%${term}%`;
                        filterParams.push(pattern, pattern, pattern, pattern);
                    });
                }
            }

            const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

            const dataSql = `SELECT id, title,
                COALESCE(
                    NULLIF(TRIM(description), ''),
                    CASE
                        WHEN JSON_VALID(content) THEN NULLIF(NULLIF(TRIM(JSON_UNQUOTE(JSON_EXTRACT(content, '$.aboutCourse.description'))), ''), 'null')
                        ELSE NULL
                    END,
                    ''
                ) AS description,
                link, image, slug, category, created_at
                FROM courses
                ${whereSql}
                ORDER BY id DESC
                LIMIT ? OFFSET ?`;

            const countSql = `SELECT COUNT(*) AS total FROM courses ${whereSql}`;
            const categoriesSql = `SELECT DISTINCT TRIM(category) AS category FROM courses WHERE category IS NOT NULL AND TRIM(category) != '' ORDER BY TRIM(category) ASC`;

            const [[rows], [countRows], [catRows]] = await Promise.all([
                db.query(dataSql, [...filterParams, safeLimit, offset]),
                db.query(countSql, filterParams),
                db.query(categoriesSql),
            ]);

            const total = Number(countRows?.[0]?.total || 0);
            const totalPages = Math.max(1, Math.ceil(total / safeLimit));
            const seenCats = new Set();
            const categories = [];
            (catRows || []).forEach((r) => {
                const name = String(r.category || "").trim();
                if (!name) return;
                const key = name.toLowerCase();
                if (!seenCats.has(key)) {
                    seenCats.add(key);
                    categories.push(name);
                }
            });

            const payload = {
                data: rows,
                meta: {
                    page: safePage,
                    limit: safeLimit,
                    total,
                    totalPages,
                    hasMore: offset + rows.length < total,
                    categories,
                },
            };

            coursesCache.set(cacheKey, { payload, time: now });
            return { success: true, ...payload };
        } catch (error) {
            console.error("CourseModel.getPaginated DB Error:", error);
            return { success: false, message: "Failed to fetch paginated courses", error: error.message };
        }
    },

    getBySlug: async (slug) => {
        try {
            let [rows] = await db.execute("SELECT * FROM courses WHERE slug = ?", [slug || null]);
            if (rows.length === 0 && slug) {
                [rows] = await db.execute("SELECT * FROM courses WHERE LOWER(TRIM(slug)) = LOWER(TRIM(?)) LIMIT 1", [String(slug)]);
            }
            if (rows.length === 0) return { success: false, message: "Course not found" };
            return { success: true, data: rows[0] };
        } catch (error) {
            console.error("CourseModel.getBySlug DB Error:", error);
            return { success: false, message: "Failed to fetch course", error: error.message };
        }
    },

    getById: async (id) => {
        try {
            const [rows] = await db.execute("SELECT * FROM courses WHERE id = ?", [id || null]);
            if (rows.length === 0) return { success: false, message: "Course not found" };
            return { success: true, data: rows[0] };
        } catch (error) {
            console.error("CourseModel.getById DB Error:", error);
            return { success: false, message: "Failed to fetch course", error: error.message };
        }
    },

    update: async (id, title, description, link, imageBase64, content, slug, category) => {
        coursesCache.clear();
        const sql =
            "UPDATE courses SET title=?, description=?, link=?, image=?, content=?, slug=?, category=? WHERE id=?";
        try {
            const safeDescription = description !== undefined && description !== null ? description : "";
            const safeLink = link !== undefined && link !== null ? link : "";

            const params = [title, safeDescription, safeLink, imageBase64, content, slug, category, id]
                .map(p => p === undefined ? null : p);

            const [result] = await db.execute(sql, params);
            return { success: true, message: "Course updated successfully", result, id };
        } catch (error) {
            console.error("CourseModel.update DB Error:", error);
            return { success: false, message: "Database error: " + error.message, error: error.message };
        }
    },

    deleteById: async (id) => {
        coursesCache.clear();
        try {
            const [result] = await db.execute("DELETE FROM courses WHERE id = ?", [id]);
            return { success: true, message: "Course deleted successfully", result };
        } catch (error) {
            console.error("CourseModel.deleteById DB Error:", error);
            return { success: false, message: "Failed to delete course", error: error.message };
        }
    },
};

// Pre-warm courses cache on startup
setTimeout(() => {
    CourseModel.getAll(3).catch(() => {});
    CourseModel.getAll(4).catch(() => {});
    CourseModel.getAll().catch(() => {});
}, 1000);

module.exports = CourseModel;
