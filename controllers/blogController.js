const pool = require("../config/dbConfig");

let categoryColumnEnsured = false;
const ensureCategoryColumn = async () => {
    if (categoryColumnEnsured) return true;
    try {
        const [cols] = await pool.query(`SHOW COLUMNS FROM blogs LIKE 'category'`);
        if (cols.length === 0) {
            await pool.query(`ALTER TABLE blogs ADD COLUMN category VARCHAR(100) NULL DEFAULT 'Career Advice'`);
        }
        categoryColumnEnsured = true;
        return true;
    } catch (err) {
        console.warn("⚠️ [Blogs] Could not verify category column:", err.message);
        return false;
    }
};

const stripHtml = (html = "") =>
    String(html)
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .trim();

const ALLOWED_BLOG_IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);

const validateBase64ImageSize = (blogImage) => {
    if (!blogImage || typeof blogImage !== "string") return true;
    if (!blogImage.startsWith("data:")) return true;
    const match = blogImage.match(/^data:([a-zA-Z0-9.+\/-]+);base64,/);
    if (!match || !ALLOWED_BLOG_IMAGE_MIMES.has(match[1].toLowerCase())) {
        return false;
    }
    const base64Length = blogImage.length * (3 / 4);
    const maxSize = 5 * 1024 * 1024; // 5MB
    return base64Length <= maxSize;
};

// =============================
// ➕ Add Blog (Unlimited for HR / Recruiters & Admins)
// =============================
exports.addBlog = async (req, res) => {
    try {
        await ensureCategoryColumn();
        const { blogTitle, overview, blogImage, author, readingTime, blogDescription, category, userId } = req.body;
        const effectiveUserId = req.user?.id || userId;

        if (!effectiveUserId) {
            return res.status(401).json({ message: "Unauthorized: User session not found" });
        }

        if (!blogTitle?.trim() || !overview?.trim() || !stripHtml(blogDescription) || !blogImage) {
            return res.status(400).json({ message: "Missing required fields (title, overview, content, and featured image are required)" });
        }

        if (!validateBase64ImageSize(blogImage)) {
            return res.status(400).json({ message: "Featured image must be less than 5MB" });
        }

        const finalCategory = (category && String(category).trim()) || "Career Advice";
        const finalAuthor = (author && String(author).trim()) || "CareerFast Team";
        const finalReadingTime = (readingTime && String(readingTime).trim()) || "5 min";

        const sql = categoryColumnEnsured
            ? `INSERT INTO blogs (blogTitle, overview, blogImage, author, readingTime, blogDescription, category, userId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            : `INSERT INTO blogs (blogTitle, overview, blogImage, author, readingTime, blogDescription, userId) VALUES (?, ?, ?, ?, ?, ?, ?)`;

        const params = categoryColumnEnsured
            ? [blogTitle.trim(), overview.trim(), blogImage, finalAuthor, finalReadingTime, blogDescription, finalCategory, effectiveUserId]
            : [blogTitle.trim(), overview.trim(), blogImage, finalAuthor, finalReadingTime, blogDescription, effectiveUserId];

        const [result] = await pool.execute(sql, params);

        return res.status(200).json({
            message: "Blog added successfully",
            blogId: result.insertId,
        });

    } catch (error) {
        console.error("Error adding blog:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};

// =============================
// ✏️ Update Blog
// =============================
exports.updateBlog = async (req, res) => {
    try {
        await ensureCategoryColumn();
        const blogId = req.params.id;
        const { blogTitle, overview, blogImage, author, readingTime, blogDescription, category, userId } = req.body;
        const effectiveUserId = req.user?.id || userId;

        if (!effectiveUserId) {
            return res.status(401).json({ message: "Unauthorized: No User ID provided" });
        }

        const [existing] = await pool.execute("SELECT userId, blogImage FROM blogs WHERE id = ?", [blogId]);
        if (existing.length === 0) {
            return res.status(404).json({ message: "Blog not found" });
        }

        const isAdmin = Number(req.user?.role_id) === 1;
        if (!isAdmin && Number(existing[0].userId) !== Number(effectiveUserId)) {
            return res.status(403).json({ message: "Forbidden: You are not the author of this blog" });
        }

        let finalImage = blogImage;
        if (!blogImage || (blogImage.startsWith("/api/blogs/image/") || blogImage.includes("/api/blogs/image/"))) {
            finalImage = existing[0].blogImage;
        } else if (!validateBase64ImageSize(blogImage)) {
            return res.status(400).json({ message: "Featured image must be less than 5MB" });
        }

        if (!blogTitle?.trim() || !overview?.trim() || !stripHtml(blogDescription)) {
            return res.status(400).json({ message: "Title, overview, and blog content are required" });
        }

        const finalCategory = (category && String(category).trim()) || "Career Advice";
        const finalAuthor = (author && String(author).trim()) || "CareerFast Team";
        const finalReadingTime = (readingTime && String(readingTime).trim()) || "5 min";

        const sql = categoryColumnEnsured
            ? `UPDATE blogs SET blogTitle=?, overview=?, blogImage=?, author=?, readingTime=?, blogDescription=?, category=?, updatedDate=NOW() WHERE id=?`
            : `UPDATE blogs SET blogTitle=?, overview=?, blogImage=?, author=?, readingTime=?, blogDescription=?, updatedDate=NOW() WHERE id=?`;

        const params = categoryColumnEnsured
            ? [blogTitle.trim(), overview.trim(), finalImage, finalAuthor, finalReadingTime, blogDescription, finalCategory, blogId]
            : [blogTitle.trim(), overview.trim(), finalImage, finalAuthor, finalReadingTime, blogDescription, blogId];

        await pool.execute(sql, params);

        return res.status(200).json({
            message: "Blog updated successfully",
        });

    } catch (error) {
        console.error("Error updating blog:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};


// =============================
// 📌 Get All Blogs
// =============================
exports.getBlogs = async (req, res) => {
    try {
        await ensureCategoryColumn();
        const { userId } = req.query;

        const categorySelect = categoryColumnEnsured ? ", category" : "";
        let sql = `SELECT id, blogTitle, overview, author, readingTime, createdDate, updatedDate, userId${categorySelect} FROM blogs`;
        const params = [];

        if (userId) {
            sql += ` WHERE userId = ?`;
            params.push(userId);
        }

        sql += ` ORDER BY createdDate DESC`;

        const [rows] = await pool.execute(sql, params);

        const mapped = rows.map(row => ({
            ...row,
            category: row.category || "Career Advice",
            blogImage: `/api/blogs/image/${row.id}?t=${row.updatedDate ? new Date(row.updatedDate).getTime() : ''}`
        }));

        return res.status(200).json(mapped);

    } catch (error) {
        console.error("Error fetching blogs:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};

// =============================
// 📌 Get Blog Image
// =============================
exports.getBlogImage = async (req, res) => {
    try {
        const [rows] = await pool.execute("SELECT blogImage FROM blogs WHERE id = ?", [req.params.id]);
        if (rows.length === 0 || !rows[0].blogImage) {
            return res.status(404).send("Not Found");
        }
        const img = rows[0].blogImage;
        if (img.startsWith("data:")) {
            const matches = img.match(/^data:([a-zA-Z0-9.+\/-]+);base64,(.*)$/);
            if (matches && matches.length === 3) {
                const contentType = matches[1].toLowerCase();
                if (!ALLOWED_BLOG_IMAGE_MIMES.has(contentType)) {
                    return res.status(400).send("Unsupported image type");
                }
                const buffer = Buffer.from(matches[2], 'base64');
                res.setHeader('Content-Type', contentType);
                res.setHeader('X-Content-Type-Options', 'nosniff');
                res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day cache
                return res.send(buffer);
            }
        }
        if (/^https?:\/\//i.test(img) || (img.startsWith("/") && !img.startsWith("//"))) {
            return res.redirect(img);
        }
        return res.status(400).send("Invalid image format");
    } catch (error) {
        console.error("Error fetching blog image:", error);
        return res.status(500).send("Internal server error");
    }
};


// =============================
// 📌 Get Single Blog
// =============================
exports.getBlogById = async (req, res) => {
    try {
        await ensureCategoryColumn();
        const sql = `SELECT * FROM blogs WHERE id = ?`;
        const [rows] = await pool.execute(sql, [req.params.id]);

        if (rows.length === 0)
            return res.status(404).json({ message: "Blog not found" });

        return res.status(200).json({
            ...rows[0],
            category: rows[0].category || "Career Advice",
        });

    } catch (error) {
        console.error("Error fetching blog:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};


// =============================
// 🗑 Delete Blog
// =============================
exports.deleteBlog = async (req, res) => {
    try {
        const { id } = req.params;
        const effectiveUserId = req.user?.id || req.body?.userId;

        if (!effectiveUserId) {
            return res.status(401).json({ message: "Unauthorized: No User ID provided" });
        }

        const [existing] = await pool.execute("SELECT userId FROM blogs WHERE id = ?", [id]);
        if (existing.length === 0) {
            return res.status(404).json({ message: "Blog not found" });
        }

        const isAdmin = Number(req.user?.role_id) === 1;
        if (!isAdmin && Number(existing[0].userId) !== Number(effectiveUserId)) {
            return res.status(403).json({ message: "Forbidden: You are not the author of this blog" });
        }

        const sql = `DELETE FROM blogs WHERE id = ?`;
        const [result] = await pool.execute(sql, [id]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ message: "Blog not found" });
        }

        return res.status(200).json({ message: "Blog deleted successfully" });

    } catch (error) {
        console.error("❌ Error deleting blog:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};
