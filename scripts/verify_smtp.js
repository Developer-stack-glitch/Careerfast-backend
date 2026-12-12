const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { verifyEmailTransport, closeEmailTransport, sendTestEmail, getSenderEmail } = require("../models/EmailModel");
const pool = require("../config/dbConfig");

const run = async () => {
  const testRecipient = process.argv[2] || "santhoshkathirvel007@gmail.com";
  try {
    console.log("Verifying SMTP transport...");
    const status = await verifyEmailTransport();
    if (!status.ok) {
      console.error("SMTP verification failed:", status.error);
      process.exitCode = 1;
      return;
    }

    console.log("SMTP transport verified:", {
      provider: status.provider,
      host: status.host,
      port: status.port,
      from: status.from || getSenderEmail(),
    });

    if (testRecipient) {
      console.log(`Sending test email to ${testRecipient}...`);
      const info = await sendTestEmail(testRecipient);
      console.log("Test email sent:", info?.messageId || info);
    } else {
      console.log("Tip: pass a recipient email to send a live test email, e.g. node scripts/verify_smtp.js you@example.com");
    }
  } catch (err) {
    console.error("SMTP test error:", err?.message || err);
    process.exitCode = 1;
  } finally {
    closeEmailTransport();
    await pool.end().catch(() => {});
  }
};

run();
