// routes/tokenRoutes.js
const express = require("express");
const router = express.Router();
const pool = require("../config/dbConfig");
const admin = require("../config/firebase");
const { verifyToken } = require("../Validation/Validation");

// 🔹 Save or update FCM token for the authenticated user
router.post("/save-token", verifyToken, async (req, res) => {
    const { token } = req.body;
    const userId = req.user.id;

    if (!token || typeof token !== "string" || token.length > 4096) {
        return res.status(400).json({ error: "Valid FCM token is required" });
    }

    try {
        // Check if token is already the same
        const [rows] = await pool.query(
            "SELECT fcm_token FROM users WHERE id = ?",
            [userId]
        );

        if (rows.length && rows[0].fcm_token === token) {
            // Token matches, skip DB update
        } else {
            await pool.query("UPDATE users SET fcm_token = ? WHERE id = ?", [
                token,
                userId,
            ]);
        }

        // ✅ Subscribe to "allUsers" topic
        await admin.messaging().subscribeToTopic(token, "allUsers");

        res.json({ success: true, message: "Token saved and subscribed" });
    } catch (err) {
        console.error("❌ Error saving token:", err.message);
        res.status(500).json({ error: "Failed to save token" });
    }
});

module.exports = router;
