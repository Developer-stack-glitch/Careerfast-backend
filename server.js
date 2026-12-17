const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
require("dotenv").config();

const Routes = require("./routes/Routes");
const pool = require("./config/dbConfig"); // your MySQL connection pool
const ensureDatabaseIndexes = require("./config/ensureIndexes");

const app = express();

// =======================
// 🔧 Middleware Setup
// =======================
app.use(express.json({ limit: "200mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);


// Request Logger
/* app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
}); */



// =======================
// 📁 Ensure Upload Directory Exists
// =======================
const uploadDir = path.join(__dirname, "uploads/events");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
  console.log("📁 Created uploads/events directory");
}

// =======================
// 🌐 Serve Uploaded Files Publicly
// =======================
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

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
  console.log("Ping received");
  res.status(200).send("pong");
});


// =======================
// ❌ 404 Handler
// =======================
app.use((req, res) => {
  res.status(404).json({ message: "404 Not Found - Invalid route" });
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

const PORT = 3006;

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

