const jwt = require("jsonwebtoken");
const pool = require("../config/dbConfig");

const LAST_ACTIVE_THROTTLE_MS = 60 * 1000;
const lastActiveUpdateMap = new Map();

const isUserActive = (val) => {
  if (val === null || val === undefined) return false;
  if (Buffer.isBuffer(val)) return val[0] === 1;
  return Number(val) === 1 || val === true || val === "1";
};

const convertUTCDateToLocalDate = (date) => {
  var newDate = new Date(date.getTime() + date.getTimezoneOffset() * 60 * 1000);

  var offset = date.getTimezoneOffset() / 60;
  var hours = date.getHours();

  newDate.setHours(hours - offset);

  return newDate;
};

const verifyToken = (req, res, next) => {
  let token = null;
  const authHeader = req.headers["authorization"];
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.split(" ")[1];
  } else if (authHeader) {
    token = authHeader;
  } else if (req.headers["x-access-token"]) {
    token = req.headers["x-access-token"];
  } else if (req.headers.cookie) {
    const match = req.headers.cookie.match(/(?:^|;\s*)AccessToken=([^;]*)/);
    if (match) token = decodeURIComponent(match[1]);
  }

  if (!token) {
    return res.status(401).json({ success: false, error: "No token provided", message: "No token provided" });
  }

  if (!process.env.JWT_SECRET) {
    console.error("CRITICAL: JWT_SECRET is not configured.");
    return res.status(500).json({ success: false, message: "Authentication service misconfigured." });
  }

  // Verify the token with explicit algorithm allowlist to prevent alg confusion
  jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] }, async (err, decoded) => {
    if (err || !decoded || !decoded.id) {
      return res.status(401).json({ success: false, message: "Unauthorized! Invalid or expired token" });
    }

    try {
      const [rows] = await pool.query(
        "SELECT id, email, role_id, is_active FROM users WHERE id = ? LIMIT 1",
        [decoded.id]
      );
      if (rows.length === 0) {
        return res.status(401).json({ success: false, message: "User account not found." });
      }
      const user = rows[0];

      if (!isUserActive(user.is_active)) {
        return res.status(403).json({
          success: false,
          account_suspended: true,
          message: "Your account has been suspended. Please contact the administrator.",
        });
      }

      // Always source identity & role from DB rather than trusting token claims
      req.user = {
        id: user.id,
        email: user.email,
        role_id: Number(user.role_id),
        is_active: user.is_active,
      };

      const now = Date.now();
      const prevUpdate = lastActiveUpdateMap.get(user.id) || 0;
      if (now - prevUpdate >= LAST_ACTIVE_THROTTLE_MS) {
        if (lastActiveUpdateMap.size > 5000) lastActiveUpdateMap.clear();
        lastActiveUpdateMap.set(user.id, now);
        pool.query("UPDATE users SET last_active = NOW() WHERE id = ?", [user.id]).catch(() => {});
      }
      next();
    } catch (dbErr) {
      // Fail closed on DB errors so suspended/deleted users or forged roles cannot slip through
      console.error("verifyToken DB verification error:", dbErr.message);
      return res.status(503).json({
        success: false,
        message: "Unable to verify session right now. Please try again.",
      });
    }
  });
};

const verifySuperAdmin = async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ success: false, message: "Access denied. Authentication required." });
  }

  try {
    const [rows] = await pool.query("SELECT id, role_id, is_active FROM users WHERE id = ? LIMIT 1", [req.user.id]);
    if (rows.length === 0 || !isUserActive(rows[0].is_active)) {
      return res.status(403).json({ success: false, message: "Access denied. User not found or inactive." });
    }
    const roleId = Number(rows[0].role_id);
    req.user.role_id = roleId;
    if (roleId !== 1) {
      return res.status(403).json({ success: false, message: "Access denied. Super Admin clearance required." });
    }
    next();
  } catch (err) {
    console.error("Error in verifySuperAdmin:", err);
    return res.status(500).json({ success: false, message: "Authorization verification failed." });
  }
};

const verifyRecruiterOrAdmin = async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ success: false, message: "Access denied. Authentication required." });
  }

  const roleId = Number(req.user.role_id);
  if (roleId === 1 || roleId === 3) {
    return next();
  }

  return res.status(403).json({ success: false, message: "Access denied. Recruiter or Admin clearance required." });
};

const isSuperAdminUser = (user) => Boolean(user && Number(user.role_id) === 1);

const isRecruiterOrAdminUser = (user) =>
  Boolean(user && (Number(user.role_id) === 1 || Number(user.role_id) === 3));

module.exports = {
  verifyToken,
  verifySuperAdmin,
  verifyRecruiterOrAdmin,
  isSuperAdminUser,
  isRecruiterOrAdminUser,
  convertUTCDateToLocalDate,
};

