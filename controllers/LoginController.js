const LoginModel = require("../models/LoginModel");
const UserModel = require("../models/UserModel");
const bcrypt = require("bcrypt");
const { sendApplyOtpEmail, sendLoginOtpEmail, sendCandidateWelcomeEmail } = require("../models/EmailModel");
const { response, request } = require("express");
const jwt = require("jsonwebtoken");
const moment = require("moment-timezone");
const pool = require("../config/dbConfig.js"); // adjust path to your db.js file
const admin = require("../config/firebase");

const login = async (request, response) => {
  const { email, password, role_id, fcm_token } = request.body;

  try {
    if (!email || !password || !role_id) {
      return response.status(400).json({
        message: "Validation error",
        details: "Please provide email, password and role",
      });
    }

    const result = await LoginModel.login(email, password, role_id);

    if (result && result.length > 0) {
      const token = generateToken(result[0]);

      // ✅ Update last login and last active timestamp
      await pool.query(`UPDATE users SET last_login = NOW(), last_active = NOW() WHERE id = ?`, [
        result[0].id,
      ]).catch(err => console.error("⚠️ Failed to update last_login on login:", err.message));

      // ✅ Save FCM token in DB
      if (fcm_token) {
        await pool.query(`UPDATE users SET fcm_token = ? WHERE id = ?`, [
          fcm_token,
          result[0].id,
        ]);
        // ✅ Subscribe to "allUsers" topic
        try {
          await admin.messaging().subscribeToTopic(fcm_token, "allUsers");
          console.log(`✅ User ${result[0].id} subscribed to 'allUsers' topic on login`);
        } catch (subError) {
          console.error("⚠️ Failed to subscribe to topic on login:", subError.message);
        }
      }

      // ✅ Check if user is a sub-recruiter
      try {
        const [subRows] = await pool.query(
          `SELECT sr.id, sr.main_recruiter_id, sr.designation, sr.role_preset, sr.permissions, sr.status,
                  hp.company_name
           FROM sub_recruiters sr
           LEFT JOIN hr_profiles hp ON sr.main_recruiter_id = hp.user_id
           WHERE sr.sub_recruiter_id = ? AND sr.status = 'active'
           LIMIT 1`,
          [result[0].id]
        );
        if (subRows && subRows.length > 0) {
          let perms = subRows[0].permissions;
          if (typeof perms === 'string') {
            try { perms = JSON.parse(perms); } catch (e) { perms = {}; }
          }
          result[0].is_sub_recruiter = true;
          result[0].sub_recruiter_info = {
            id: subRows[0].id,
            main_recruiter_id: subRows[0].main_recruiter_id,
            company_name: subRows[0].company_name || result[0].organization || 'Company',
            designation: subRows[0].designation || 'Recruiter',
            role_preset: subRows[0].role_preset || 'recruiter',
            permissions: perms
          };
        } else {
          result[0].is_sub_recruiter = false;
        }
      } catch (subErr) {
        console.warn("⚠️ Failed to check sub-recruiter on login:", subErr.message);
      }

      return response.status(200).json({
        message: "Login successful",
        token: token,
        data: result,
      });
    } else {
      throw new Error("Invalid username or password");
    }
  } catch (error) {
    const msg = error.message || "Error while login";
    const isSuspended = msg.toLowerCase().includes("suspended");
    const isAuthError = /invalid|not allowed|authorized/i.test(msg);
    response.status(isSuspended ? 403 : isAuthError ? 401 : 500).json({
      message: msg,
      details: msg,
      account_suspended: isSuspended,
    });
  }
};

// controller
const dailyStreak = async (req, res) => {
  const user_id = Number(req.user?.role_id) === 1 && req.body?.user_id ? req.body.user_id : req.user?.id;
  if (!user_id) {
    return res.status(401).json({ message: "Authentication required" });
  }
  try {
    await LoginModel.dailyStreak(user_id); // insert today's usage
    const streakData = await LoginModel.getDailyStreak(user_id);

    return res.status(200).json({
      message: "Streak data fetched successfully",
      history: streakData.daily_log,
      currentStreak: streakData.currentStreak,
      maxStreak: streakData.maxStreak,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error while fetching streak",
      details: error.message,
    });
  }
};


const getDailyStreak = async (request, response) => {
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  if (!user_id) {
    return response.status(401).json({ message: "Authentication required" });
  }
  try {
    const streaks = await LoginModel.getDailyStreak(user_id);
    return response.status(200).json({
      message: "User streaks fetched successfully",
      data: streaks,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching user streaks",
      details: error.message,
    });
  }
};

const changePassword = async (request, response) => {
  const { user_id, currentPassword, newPassword } = request.body;
  const effectiveUserId = Number(request.user?.role_id) === 1 && user_id ? user_id : request.user?.id;
  if (!effectiveUserId) {
    return response.status(401).json({ message: "Authentication required" });
  }
  if (!currentPassword || !newPassword || String(newPassword).length < 8) {
    return response.status(400).json({ message: "Current password and a new password (at least 8 characters) are required." });
  }
  try {
    const result = await LoginModel.changePassword(
      effectiveUserId,
      currentPassword,
      newPassword
    );
    return response.status(200).json({
      message: "Password changed successfully",
      data: result,
    });
  } catch (error) {
    const isInvalid = /invalid/i.test(error.message || "");
    response.status(isInvalid ? 400 : 500).json({
      message: isInvalid ? error.message : "Error while changing password",
      details: error.message,
    });
  }
};

const generateToken = (user) => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET environment variable is not configured.");
  }
  return jwt.sign(
    { id: user.id, email: user.email }, //Payload (role always resolved from DB)
    process.env.JWT_SECRET, // Secret
    { algorithm: "HS256", expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
  );
};

const crypto = require("crypto");

const safeCompareOtp = (expected, provided) => {
  const a = Buffer.from(String(expected || ""), "utf8");
  const b = Buffer.from(String(provided || "").trim(), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
};
const MAX_OTP_ATTEMPTS = 5;

// In-memory OTP storage for login (keyed by type:identifier)
const loginOtpStorage = new Map();

const sendLoginOTP = async (req, res) => {
  try {
    const { identifier, type, role_id } = req.body;
    if (!identifier) {
      return res.status(400).json({ message: "Email or phone number is required" });
    }

    const cleanType = (type || (identifier.includes("@") ? "email" : "phone")).toLowerCase();
    let user = null;

    if (cleanType === "email") {
      const cleanEmail = identifier.trim().toLowerCase();
      const [rows] = await pool.query(
        `SELECT id, first_name, last_name, email, phone, role_id, is_active FROM users WHERE email = ?`,
        [cleanEmail]
      );
      if (!rows || rows.length === 0) {
        return res.status(404).json({ message: "No account found with this email address. Please register first." });
      }
      user = rows[0];
    } else {
      // Phone number: normalize to last 10 digits
      const digitsOnly = identifier.replace(/\D/g, "");
      const cleanPhone = digitsOnly.length >= 10 ? digitsOnly.slice(-10) : digitsOnly;
      if (cleanPhone.length < 10) {
        return res.status(400).json({ message: "Please enter a valid 10-digit mobile number." });
      }

      const [rows] = await pool.query(
        `SELECT id, first_name, last_name, email, phone, role_id, is_active FROM users WHERE phone = ? OR phone LIKE ?`,
        [cleanPhone, `%${cleanPhone}`]
      );
      if (!rows || rows.length === 0) {
        return res.status(404).json({ message: "No account found with this mobile number. Please register first." });
      }
      user = rows[0];
    }

    // Role check if specified
    if (role_id && user.role_id !== 1 && user.role_id != role_id) {
      return res.status(403).json({ message: "This account is not authorized to log in as a candidate." });
    }

    // Check if account active
    const isUserActive = (val) => {
      if (val === null || val === undefined) return false;
      if (Buffer.isBuffer(val)) return val[0] === 1;
      return Number(val) === 1 || val === true || val === '1';
    };
    if (!isUserActive(user.is_active)) {
      return res.status(403).json({ message: "Your account has been suspended. Please contact support." });
    }

    // Generate 6-digit OTP
    const otp = crypto.randomInt(100000, 999999).toString();
    const storageKey = `${cleanType}:${cleanType === "email" ? user.email.toLowerCase() : user.phone.slice(-10)}`;

    loginOtpStorage.set(storageKey, {
      otp,
      userId: user.id,
      attempts: 0,
      expiresAt: Date.now() + 5 * 60 * 1000, // 5 minutes
    });

    // Always attempt email notification if user has email
    if (user.email) {
      try {
        await sendLoginOtpEmail({
          email: user.email,
          firstName: user.first_name,
          otp,
        });
      } catch (mailErr) {
        console.warn(`⚠️ [Login OTP] Could not send email:`, mailErr.message);
      }
    }

    const recipientLabel = cleanType === "email" ? user.email : `+91 ${user.phone.slice(-10)}`;
    return res.status(200).json({
      success: true,
      message: `OTP sent successfully to ${recipientLabel}`,
      target: recipientLabel,
    });
  } catch (err) {
    console.error("sendLoginOTP error:", err);
    return res.status(500).json({ message: err.message || "Failed to send OTP" });
  }
};

const verifyLoginOTP = async (req, res) => {
  try {
    const { identifier, type, otp, role_id, fcm_token } = req.body;
    if (!identifier || !otp) {
      return res.status(400).json({ message: "Identifier and OTP are required" });
    }

    const cleanType = (type || (identifier.includes("@") ? "email" : "phone")).toLowerCase();
    const cleanId = cleanType === "email" ? identifier.trim().toLowerCase() : identifier.replace(/\D/g, "").slice(-10);
    const storageKey = `${cleanType}:${cleanId}`;

    const storedData = loginOtpStorage.get(storageKey);
    if (!storedData) {
      return res.status(400).json({ message: "OTP expired or not found. Please request a new OTP." });
    }

    if (Date.now() > storedData.expiresAt) {
      loginOtpStorage.delete(storageKey);
      return res.status(400).json({ message: "OTP has expired. Please request a new code." });
    }

    if (!safeCompareOtp(storedData.otp, otp)) {
      storedData.attempts = (storedData.attempts || 0) + 1;
      if (storedData.attempts >= MAX_OTP_ATTEMPTS) {
        loginOtpStorage.delete(storageKey);
        return res.status(429).json({ message: "Too many invalid OTP attempts. Please request a new code." });
      }
      return res.status(400).json({ message: "Invalid OTP. Please check the code and try again." });
    }

    // OTP is valid! Remove from memory so it can't be reused
    loginOtpStorage.delete(storageKey);

    // Fetch full user record
    const [result] = await pool.query(
      `SELECT u.id, u.first_name, u.last_name, u.phone_code, u.phone, u.email, u.organization, o.name AS organization_type, u.is_active, COALESCE(u.is_profile_active, 1) AS is_profile_active, u.profile_deactivated_at, u.role_id, r.name AS role_name, COALESCE(h.profile_image, u.profile_image) AS profile_image, CASE WHEN u.is_email_verified = 1 THEN 1 ELSE 0 END AS is_email_verified,
       u.location, u.user_type, u.headline, u.profile_completion, u.is_profile_completed,
       COALESCE(ap.is_super_admin, CASE WHEN u.id = 1 THEN 1 ELSE 0 END) AS is_super_admin,
       COALESCE(ap.role_title, 'Administrator') AS admin_role_title,
       COALESCE(ap.department, 'Management') AS admin_department,
       ap.permissions AS admin_permissions
       FROM users AS u 
       INNER JOIN role AS r ON u.role_id = r.id 
       LEFT JOIN organization_type o ON u.organization_type_id = o.id 
       LEFT JOIN hr_profiles h ON u.id = h.user_id
       LEFT JOIN admin_permissions ap ON u.id = ap.user_id
       WHERE u.id = ?`,
      [storedData.userId]
    );

    if (!result || result.length === 0) {
      return res.status(404).json({ message: "User account not found" });
    }

    const user = result[0];
    if (role_id && Number(user.role_id) !== 1 && Number(user.role_id) !== Number(role_id)) {
      return res.status(403).json({ message: "This account is not authorized for this portal." });
    }
    if (!isUserActiveFlag(user.is_active)) {
      return res.status(403).json({ message: "Your account has been suspended. Please contact support." });
    }
    user.is_profile_completed = UserModel.computeIsProfileCompleted(user) ? 1 : 0;
    const token = generateToken(user);

    // Update last_login & last_active
    await pool.query(`UPDATE users SET last_login = NOW(), last_active = NOW() WHERE id = ?`, [user.id]).catch(() => { });

    // Save FCM token if provided
    if (fcm_token) {
      await pool.query(`UPDATE users SET fcm_token = ? WHERE id = ?`, [fcm_token, user.id]).catch(() => { });
      try {
        await admin.messaging().subscribeToTopic(fcm_token, "allUsers");
      } catch (e) { }
    }

    // Check sub-recruiter
    try {
      const [subRows] = await pool.query(
        `SELECT sr.id, sr.main_recruiter_id, sr.designation, sr.role_preset, sr.permissions, sr.status, hp.company_name
         FROM sub_recruiters sr
         LEFT JOIN hr_profiles hp ON sr.main_recruiter_id = hp.user_id
         WHERE sr.sub_recruiter_id = ? AND sr.status = 'active'
         LIMIT 1`,
        [user.id]
      );
      if (subRows && subRows.length > 0) {
        let perms = subRows[0].permissions;
        if (typeof perms === 'string') {
          try { perms = JSON.parse(perms); } catch (e) { perms = {}; }
        }
        user.is_sub_recruiter = true;
        user.sub_recruiter_info = {
          id: subRows[0].id,
          main_recruiter_id: subRows[0].main_recruiter_id,
          company_name: subRows[0].company_name || user.organization || 'Company',
          designation: subRows[0].designation || 'Recruiter',
          role_preset: subRows[0].role_preset || 'recruiter',
          permissions: perms
        };
      } else {
        user.is_sub_recruiter = false;
      }
    } catch (e) { }

    return res.status(200).json({
      message: "Login successful",
      token: token,
      data: [user],
    });
  } catch (err) {
    console.error("verifyLoginOTP error:", err);
    return res.status(500).json({ message: err.message || "Failed to verify OTP" });
  }
};

// In-memory OTP storage for Apply Now Email + OTP flow (supports new & existing candidates)
const applyEmailOtpStorage = new Map();

const isUserActiveFlag = (val) => {
  if (val === null || val === undefined) return false;
  if (Buffer.isBuffer(val)) return val[0] === 1;
  return Number(val) === 1 || val === true || val === "1";
};

const sendApplyEmailOTP = async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ message: "Please enter a valid email address." });
    }

    const [rows] = await pool.query(
      `SELECT id, first_name, role_id, is_active FROM users WHERE LOWER(email) = ? LIMIT 1`,
      [cleanEmail]
    );

    let firstName = "";
    if (rows && rows.length > 0) {
      const existing = rows[0];
      if (Number(existing.role_id) === 3) {
        return res.status(403).json({
          message: "This email belongs to a recruiter account. Please use a candidate email address.",
        });
      }
      if (!isUserActiveFlag(existing.is_active)) {
        return res.status(403).json({
          message: "Your account has been suspended. Please contact support.",
        });
      }
      firstName = existing.first_name || "";
    }

    const otp = crypto.randomInt(100000, 999999).toString();
    applyEmailOtpStorage.set(cleanEmail, {
      otp,
      attempts: 0,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    try {
      await sendApplyOtpEmail({ email: cleanEmail, otp, firstName });
    } catch (mailErr) {
      console.warn(`⚠️ [Apply Email OTP] Could not send email:`, mailErr.message);
    }

    return res.status(200).json({
      success: true,
      message: `OTP sent successfully to ${cleanEmail}`,
      target: cleanEmail,
    });
  } catch (err) {
    console.error("sendApplyEmailOTP error:", err);
    return res.status(500).json({ message: err.message || "Failed to send OTP" });
  }
};

const verifyApplyEmailOTP = async (req, res) => {
  try {
    const { email, otp, fcm_token } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanOtp = String(otp || "").trim();

    if (!cleanEmail || !cleanOtp) {
      return res.status(400).json({ message: "Email and OTP are required." });
    }

    const storedData = applyEmailOtpStorage.get(cleanEmail);
    if (!storedData) {
      return res.status(400).json({ message: "OTP expired or not found. Please request a new OTP." });
    }

    if (Date.now() > storedData.expiresAt) {
      applyEmailOtpStorage.delete(cleanEmail);
      return res.status(400).json({ message: "OTP has expired. Please request a new code." });
    }

    if (!safeCompareOtp(storedData.otp, cleanOtp)) {
      storedData.attempts = (storedData.attempts || 0) + 1;
      if (storedData.attempts >= MAX_OTP_ATTEMPTS) {
        applyEmailOtpStorage.delete(cleanEmail);
        return res.status(429).json({ message: "Too many invalid OTP attempts. Please request a new code." });
      }
      return res.status(400).json({ message: "Invalid OTP. Please check the code and try again." });
    }

    applyEmailOtpStorage.delete(cleanEmail);

    const [existingRows] = await pool.query(
      `SELECT id, role_id, is_active FROM users WHERE LOWER(email) = ? LIMIT 1`,
      [cleanEmail]
    );

    let userId;
    if (!existingRows || existingRows.length === 0) {
      // New user registration via Email OTP: generate random temporary password & email welcome credentials
      const tempPassword = crypto.randomBytes(9).toString("base64url");
      const tempPasswordHash = await bcrypt.hash(tempPassword, 10);

      const [insertRes] = await pool.query(
        `INSERT INTO users (
          role_id, first_name, last_name, phone_code, phone, email, password,
          is_email_verified, is_profile_completed, is_active, allocated_seats,
          created_date, last_login, last_active
        ) VALUES (2, '', '', '+91', '', ?, ?, 1, 0, 1, 0, NOW(), NOW(), NOW())`,
        [cleanEmail, tempPasswordHash]
      );
      userId = insertRes.insertId;

      sendCandidateWelcomeEmail({
        email: cleanEmail,
        first_name: "",
        last_name: "",
        password: tempPassword,
      }).catch((mailErr) => {
        console.error("⚠️ Failed to send Email OTP candidate welcome email:", mailErr.message);
      });
    } else {
      const existing = existingRows[0];
      if (Number(existing.role_id) === 3) {
        return res.status(403).json({
          message: "This email belongs to a recruiter account. Please use a candidate email address.",
        });
      }
      if (!isUserActiveFlag(existing.is_active)) {
        return res.status(403).json({
          message: "Your account has been suspended. Please contact support.",
        });
      }
      userId = existing.id;
      await pool
        .query(`UPDATE users SET is_email_verified = 1, last_login = NOW(), last_active = NOW() WHERE id = ?`, [userId])
        .catch(() => {});
    }

    const [result] = await pool.query(
      `SELECT u.id, u.first_name, u.last_name, u.phone_code, u.phone, u.email, u.organization, o.name AS organization_type, u.is_active, COALESCE(u.is_profile_active, 1) AS is_profile_active, u.profile_deactivated_at, u.role_id, r.name AS role_name, COALESCE(h.profile_image, u.profile_image) AS profile_image, CASE WHEN u.is_email_verified = 1 THEN 1 ELSE 0 END AS is_email_verified,
       u.location, u.user_type, u.headline, u.profile_completion, u.is_profile_completed,
       COALESCE(ap.is_super_admin, CASE WHEN u.id = 1 THEN 1 ELSE 0 END) AS is_super_admin,
       COALESCE(ap.role_title, 'Administrator') AS admin_role_title,
       COALESCE(ap.department, 'Management') AS admin_department,
       ap.permissions AS admin_permissions
       FROM users AS u
       INNER JOIN role AS r ON u.role_id = r.id
       LEFT JOIN organization_type o ON u.organization_type_id = o.id
       LEFT JOIN hr_profiles h ON u.id = h.user_id
       LEFT JOIN admin_permissions ap ON u.id = ap.user_id
       WHERE u.id = ?`,
      [userId]
    );

    if (!result || result.length === 0) {
      return res.status(404).json({ message: "User account not found" });
    }

    const user = result[0];
    const isCompleted = UserModel.computeIsProfileCompleted(user);
    user.is_profile_completed = isCompleted ? 1 : 0;
    user.is_sub_recruiter = false;

    if (fcm_token) {
      await pool.query(`UPDATE users SET fcm_token = ? WHERE id = ?`, [fcm_token, user.id]).catch(() => {});
      try {
        await admin.messaging().subscribeToTopic(fcm_token, "allUsers");
      } catch (e) {}
    }

    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      message: "Email verified successfully!",
      token,
      user,
      data: [user],
      is_profile_completed: isCompleted,
    });
  } catch (err) {
    console.error("verifyApplyEmailOTP error:", err);
    return res.status(500).json({ message: err.message || "Failed to verify OTP" });
  }
};

module.exports = {
  login,
  dailyStreak,
  getDailyStreak,
  changePassword,
  sendLoginOTP,
  verifyLoginOTP,
  sendApplyEmailOTP,
  verifyApplyEmailOTP,
};
