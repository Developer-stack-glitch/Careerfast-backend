const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
require("dotenv").config();

const Routes = require("./routes/Routes");
const pool = require("./config/dbConfig"); // your MySQL connection pool
const ensureDatabaseIndexes = require("./config/ensureIndexes");
const { apiLimiter } = require("./middlewares/rateLimiter");

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.warn(
    "⚠️ SECURITY WARNING: JWT_SECRET is missing or shorter than 32 characters. Please configure a strong random secret in .env."
  );
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

// =======================
// 🛡️ Security Headers Middleware
// =======================
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// =======================
// 🔧 CORS Allowlist & Body Parsing
// =======================
const defaultAllowedOrigins = [
  "https://careerfast.in",
  "https://www.careerfast.in",
  "https://hr.careerfast.in",
  "https://recruit.careerfast.in",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:3002",
  "http://localhost:3003",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
];
const envAllowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const allowedOrigins = new Set([...defaultAllowedOrigins, ...envAllowedOrigins]);
const careerfastSubdomainPattern = /^https:\/\/([a-z0-9-]+\.)?careerfast\.in$/i;

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin / server-to-server / curl requests with no Origin header
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin) || careerfastSubdomainPattern.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error("CORS policy: Origin not allowed"), false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-access-token"],
    credentials: true,
    maxAge: 86400,
  })
);

app.use(express.json({ limit: "20mb" }));
app.use(express.urlencoded({ extended: true, limit: "20mb" }));

// Lightweight zero-dependency gzip compression for JSON/text responses >= 1KB
app.use((req, res, next) => {
  const acceptEncoding = req.headers["accept-encoding"] || "";
  if (!acceptEncoding.includes("gzip") || req.method === "HEAD") {
    return next();
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      if (res.headersSent) return originalJson(body);
      const jsonStr = JSON.stringify(body);
      if (!jsonStr || jsonStr.length < 1024) {
        return originalJson(body);
      }
      zlib.gzip(Buffer.from(jsonStr, "utf8"), { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
        if (err || res.headersSent) {
          return originalJson(body);
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader("Content-Length", compressed.length);
        return res.end(compressed);
      });
      return res;
    } catch (_) {
      return originalJson(body);
    }
  };
  next();
});

// Apply global API rate limiting
app.use("/api", apiLimiter);
app.use("/auth", apiLimiter);

// =======================
// 📁 Ensure Upload Directory Exists
// =======================
const uploadDir = path.join(__dirname, "uploads/events");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
  console.log("📁 Created uploads/events directory");
}

// =======================
// 🌐 Serve Uploaded Files Safely
// =======================
const safeInlineImageExts = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".ico"]);
app.use(
  "/uploads",
  express.static(path.join(__dirname, "uploads"), {
    dotfiles: "deny",
    index: false,
    setHeaders: (res, filePath) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      const ext = path.extname(filePath).toLowerCase();
      if (!safeInlineImageExts.has(ext)) {
        res.setHeader("Content-Disposition", "attachment");
      }
    },
  })
);

// =======================
//  API Routes
// =======================
const authRoutes = require("./routes/auth");
app.use("/api", Routes);
app.use("/auth", authRoutes);

// =======================
// 🔍 Health Check
// =======================
app.get("/", (req, res) => {
  res.status(200).send({ message: "✅ CareerFast backend running fine!" });
});

app.get("/ping", (req, res) => {
  res.status(200).send("pong");
});

// =======================
// ❌ 404 Handler
// =======================
app.use((req, res) => {
  res.status(404).json({ message: "404 Not Found - Invalid route" });
});

// =======================
// 🛡️ Global Error Handler
// =======================
app.use((err, req, res, next) => {
  if (err && err.message && err.message.startsWith("CORS policy")) {
    return res.status(403).json({ success: false, message: "Origin not allowed by CORS policy." });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "Request payload too large." });
  }
  if (err && err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ success: false, message: "Uploaded file exceeds the allowed size limit." });
  }
  if (err && /Invalid file type/i.test(err.message || "")) {
    return res.status(400).json({ success: false, message: err.message });
  }
  console.error("Unhandled Express error:", err?.message || err);
  return res.status(err?.status || 500).json({
    success: false,
    message: process.env.NODE_ENV === "production" ? "Internal server error" : (err?.message || "Internal server error"),
  });
});

// =======================
// 🚀 Start Server & Error Shields
// =======================
process.on("unhandledRejection", (reason, promise) => {
  console.error("⚠️ Unhandled Rejection at:", promise, "reason:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("⚠️ Uncaught Exception:", error);
});

const PORT = process.env.PORT || 3006;

(async () => {
  try {
    await ensureDatabaseIndexes();
  } catch (err) {
    console.warn("⚠️ Startup index check warning:", err.message);
  }

  app.listen(PORT, () => {
    console.log(`⚡ Server running at http://0.0.0.0:${PORT}`);
    setTimeout(async () => {
      try {
        const JobsModel = require("./models/JobsModel");
        await JobsModel.warmCache();
      } catch (_) {}
      try {
        const CandidateSearchModel = require("./models/CandidateSearchModel");
        await CandidateSearchModel.warmCache();
      } catch (_) {}
    }, 1000);
  });
})();

