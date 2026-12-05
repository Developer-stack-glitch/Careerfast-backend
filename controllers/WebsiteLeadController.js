const pool = require("../config/dbConfig");
const EmailModel = require("../models/EmailModel");

let leadsTableInitialized = false;

const ensureWebsiteLeadsTable = async () => {
  if (leadsTableInitialized) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS website_leads (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(50) DEFAULT '',
      email VARCHAR(255) DEFAULT '',
      course VARCHAR(255) DEFAULT '',
      comments TEXT,
      location VARCHAR(255) DEFAULT '',
      training VARCHAR(255) DEFAULT '',
      domain_origin VARCHAR(255) DEFAULT 'careerfast.in',
      corporate_training VARCHAR(50) DEFAULT 'No',
      email_sent TINYINT(1) DEFAULT 0,
      sheet_synced TINYINT(1) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  leadsTableInitialized = true;
};

const DEFAULT_WEBSITE_LEAD_CRM_URL = "https://actecrm.com/api/websiteLead";

const forwardJsonWebhook = async (url, payload, label) => {
  if (!url) return { skipped: true, ok: false };
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`[WebsiteLead] ${label} returned HTTP ${res.status}: ${text.slice(0, 200)}`);
      return { skipped: false, ok: false, status: res.status };
    }
    return { skipped: false, ok: true, status: res.status };
  } catch (err) {
    console.warn(`[WebsiteLead] ${label} error:`, err.message);
    return { skipped: false, ok: false, error: err.message };
  }
};

/**
 * Handle course counselling / callback leads:
 * 1. Persist lead in website_leads table
 * 2. Send notification email to careerfastcontact@gmail.com
 * 3. Forward to Google Sheet webhook / external websiteLead CRM if configured in .env
 */
const submitWebsiteLead = async (req, res) => {
  try {
    const {
      name,
      phone,
      email,
      course,
      comments,
      location,
      training,
      domain_origin,
      corporate_training,
    } = req.body || {};

    const cleanName = String(name || "").trim();
    const cleanPhone = String(phone || "").trim();
    const cleanEmail = String(email || "").trim();

    if (!cleanName) {
      return res.status(400).json({
        success: false,
        message: "Name is required.",
      });
    }

    if (!cleanPhone && !cleanEmail) {
      return res.status(400).json({
        success: false,
        message: "Please provide at least a phone number or email address.",
      });
    }

    const leadPayload = {
      name: cleanName,
      phone: cleanPhone,
      email: cleanEmail,
      course: String(course || "").trim(),
      comments: String(comments || "").trim(),
      location: String(location || "").trim(),
      training: String(training || "").trim(),
      domain_origin: String(domain_origin || "careerfast.in").trim() || "careerfast.in",
      corporate_training: corporate_training ? String(corporate_training).trim() : "No",
    };

    let leadId = null;
    try {
      await ensureWebsiteLeadsTable();
      const [insertRes] = await pool.query(
        `INSERT INTO website_leads
          (name, phone, email, course, comments, location, training, domain_origin, corporate_training)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          leadPayload.name,
          leadPayload.phone,
          leadPayload.email,
          leadPayload.course,
          leadPayload.comments,
          leadPayload.location,
          leadPayload.training,
          leadPayload.domain_origin,
          leadPayload.corporate_training,
        ]
      );
      leadId = insertRes.insertId;
    } catch (dbErr) {
      console.error("[WebsiteLead] DB insert failed:", dbErr.message);
    }

    const sheetWebhookUrl =
      process.env.GOOGLE_SHEET_WEBHOOK_URL ||
      process.env.COURSE_LEAD_SHEET_WEBHOOK_URL ||
      "";
    const externalCrmUrl = (process.env.WEBSITE_LEAD_CRM_URL || DEFAULT_WEBSITE_LEAD_CRM_URL).trim();

    const [emailResult, sheetResult, crmResult] = await Promise.all([
      EmailModel.sendWebsiteLeadEmail(leadPayload),
      forwardJsonWebhook(sheetWebhookUrl, leadPayload, "Google Sheet Webhook"),
      forwardJsonWebhook(externalCrmUrl, leadPayload, "External websiteLead CRM"),
    ]);

    if (!emailResult?.success) {
      console.error("[WebsiteLead] Enquiry email failed:", emailResult?.error || "Unknown SMTP error");
    }
    if (!crmResult?.ok) {
      console.error("[WebsiteLead] External CRM forwarding failed:", crmResult?.error || `HTTP ${crmResult?.status || "unknown"}`);
    }

    if (leadId) {
      pool
        .query(
          "UPDATE website_leads SET email_sent = ?, sheet_synced = ? WHERE id = ?",
          [emailResult?.success ? 1 : 0, sheetResult?.ok ? 1 : 0, leadId]
        )
        .catch(() => {});
    }

    const anyExternalDelivered = Boolean(emailResult?.success || sheetResult?.ok || crmResult?.ok);

    if (!leadId && !anyExternalDelivered) {
      return res.status(500).json({
        success: false,
        message: "Unable to process your request right now. Please try again.",
      });
    }

    if (!anyExternalDelivered) {
      return res.status(502).json({
        success: false,
        message: "Your enquiry was saved, but email/CRM delivery failed on the server. Please try again later or call +91 76691 00251.",
        leadId,
        emailSent: false,
        sheetSynced: false,
        crmSynced: false,
        debugError: emailResult?.error || null,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Enquiry submitted successfully! Our team will contact you soon.",
      leadId,
      emailSent: Boolean(emailResult?.success),
      sheetSynced: Boolean(sheetResult?.ok),
      crmSynced: Boolean(crmResult?.ok),
    });
  } catch (error) {
    console.error("[WebsiteLead] submitWebsiteLead error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to submit enquiry.",
    });
  }
};

module.exports = {
  submitWebsiteLead,
};
