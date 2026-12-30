const nodemailer = require("nodemailer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const pool = require("../config/dbConfig");

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const safeCompareStrings = (expected, provided) => {
  const a = Buffer.from(String(expected || ""), "utf8");
  const b = Buffer.from(String(provided || ""), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
};

// Generate a 6-digit OTP
const generateOTP = () => {
  return crypto.randomInt(100000, 999999).toString();
};

const cleanEnv = (value) =>
  String(value || "")
    .trim()
    .replace(/^["']|["']$/g, "");

const smtpHost = cleanEnv(process.env.SMTP_HOST) || "gmail";
const smtpPort = Number(cleanEnv(process.env.SMTP_PORT) || 587);
const isHostDomain = smtpHost.includes(".");
const isSesHost = /\.amazonaws\.com$/i.test(smtpHost);
const isSecurePort = smtpPort === 465 || smtpPort === 2465;

const getSenderEmail = () => {
  const fromEnv = cleanEnv(process.env.SMTP_FROM);
  if (fromEnv && fromEnv.includes("@")) return fromEnv;
  const emailUser = cleanEnv(process.env.EMAIL_USER);
  if (emailUser && emailUser.includes("@")) return emailUser;
  const smtpUser = cleanEnv(process.env.SMTP_USER);
  if (smtpUser && smtpUser.includes("@")) return smtpUser;
  return "careerfastcontact@gmail.com";
};

const formatFromAddress = (displayName = "CareerFast") => {
  const safeName = String(displayName || "CareerFast").replace(/"/g, "").trim() || "CareerFast";
  return `"${safeName}" <${getSenderEmail()}>`;
};

const rawSmtpUser = cleanEnv(process.env.SMTP_USER) || getSenderEmail();
const rawSmtpPass = cleanEnv(process.env.SMTP_PASS);
const normalizedSmtpPass = /^[a-zA-Z]{4}(?:\s+[a-zA-Z]{4}){3}$/.test(rawSmtpPass)
  ? rawSmtpPass.replace(/\s+/g, "")
  : rawSmtpPass;

const transporter = nodemailer.createTransport({
  ...(isHostDomain
    ? {
        host: smtpHost,
        port: smtpPort,
        secure: isSecurePort,
        ...(!isSecurePort ? { requireTLS: true } : {}),
      }
    : {
        service: smtpHost,
      }),
  pool: true,
  maxConnections: Number(process.env.SMTP_MAX_CONNECTIONS || (isSesHost ? 5 : 2)),
  maxMessages: Number(process.env.SMTP_MAX_MESSAGES || (isSesHost ? 100 : 50)),
  rateDelta: 1000,
  rateLimit: Number(process.env.SMTP_RATE_LIMIT || (isSesHost ? 10 : 1)),
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 20000,
  auth: {
    user: rawSmtpUser,
    pass: normalizedSmtpPass,
  },
});

const maskIdentity = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "(unset)";
  if (raw.includes("@")) {
    const parts = raw.split("@");
    return `${parts[0].slice(0, 2)}***@${parts[1]}`;
  }
  if (raw.length <= 8) return `${raw.slice(0, 2)}***`;
  return `${raw.slice(0, 4)}***${raw.slice(-4)}`;
};

const verifyEmailTransport = async () => {
  if (!normalizedSmtpPass) {
    return {
      ok: false,
      error: `SMTP_PASS is not configured on the server (user: ${maskIdentity(rawSmtpUser)}).`,
    };
  }
  try {
    await transporter.verify();
    return {
      ok: true,
      provider: isSesHost ? "aws-ses" : isHostDomain ? "custom-smtp" : smtpHost,
      host: smtpHost,
      port: smtpPort,
      from: getSenderEmail(),
    };
  } catch (err) {
    const msg = err?.message || "SMTP connection verification failed";
    if (/535|5\.7\.8|BadCredentials|Invalid login|Authentication Credentials Invalid/i.test(msg)) {
      if (isSesHost) {
        return {
          ok: false,
          error: `Amazon SES rejected SMTP login for ${maskIdentity(rawSmtpUser)} on ${smtpHost}:${smtpPort}. Ensure you are using SES SMTP credentials (not IAM console keys) created for the same AWS region, and that SMTP_FROM (${getSenderEmail()}) is a verified SES identity. (${msg})`,
        };
      }
      return {
        ok: false,
        error: `SMTP server rejected login for ${maskIdentity(rawSmtpUser)}. Check SMTP_USER and SMTP_PASS in .env. (${msg})`,
      };
    }
    return { ok: false, error: msg };
  }
};

// Store OTPs temporarily (in production, use Redis or database)
const otpStorage = new Map();

const sendVerificationEmail = async (email, role_id) => {
  try {
    const [is_email_exists] = await pool.query(
      `SELECT id, role_id FROM users WHERE email = ?`,
      [email]
    );
    console.log("eee", is_email_exists);

    if (is_email_exists.length == 0) {
      throw new Error("The given email does not exist in the database");
    }

    if (role_id && is_email_exists[0].role_id !== 1 && is_email_exists[0].role_id != role_id) {
      throw new Error("This email does not belong to a recruiter account. Candidate accounts cannot reset password here.");
    }

    const otp = generateOTP();
    const mailOptions = {
      from: formatFromAddress("CareerFast"),
      to: email,
      subject: "Your Email Verification OTP",
      text: `Your OTP for email verification is: ${otp}`,
      html: `<p>Your OTP for email verification is: <strong>${otp}</strong></p>`,
    };

    // Store OTP with expiration (5 minutes)
    otpStorage.set(email.toLowerCase().trim(), {
      otp,
      attempts: 0,
      expiresAt: Date.now() + 300000, // 5 minutes
    });

    await transporter.sendMail(mailOptions);
    return { success: true, message: "OTP sent successfully" };
  } catch (error) {
    throw new Error(error.message);
  }
};

// Map to track emails that have successfully verified OTP for password reset (15 min validity)
const verifiedResets = new Map();

const isResetAuthorized = (email, resetToken) => {
  if (!email || !resetToken) return false;
  const key = email.toLowerCase().trim();
  const data = verifiedResets.get(key);
  if (!data || !data.resetToken) return false;
  if (Date.now() > data.expiresAt) {
    verifiedResets.delete(key);
    return false;
  }
  return safeCompareStrings(data.resetToken, String(resetToken));
};

const consumeResetAuthorization = (email) => {
  if (!email) return;
  verifiedResets.delete(email.toLowerCase().trim());
};

const MAX_EMAIL_OTP_ATTEMPTS = 5;

const verifyOTP = async (email, userOTP) => {
  const normEmail = (email || '').toLowerCase().trim();
  const storedData = otpStorage.get(normEmail) || otpStorage.get(email);

  if (!storedData) {
    return { success: false, message: "OTP expired or not found. Please request a new code." };
  }

  if (Date.now() > storedData.expiresAt) {
    otpStorage.delete(normEmail);
    otpStorage.delete(email);
    return { success: false, message: "OTP has expired. Please request a new code." };
  }

  if (safeCompareStrings(storedData.otp, (userOTP || '').toString().trim())) {
    otpStorage.delete(normEmail);
    otpStorage.delete(email);
    const resetToken = crypto.randomBytes(32).toString("hex");
    verifiedResets.set(normEmail, {
      resetToken,
      expiresAt: Date.now() + 15 * 60 * 1000 // 15 minutes
    });
    try {
      await pool.query("UPDATE users SET is_email_verified = 1 WHERE LOWER(email) = ?", [normEmail]);
    } catch (error) {
      console.error("Failed to update email verification status", error);
    }
    return { success: true, message: "Email verified successfully!", reset_token: resetToken };
  }

  storedData.attempts = (storedData.attempts || 0) + 1;
  if (storedData.attempts >= MAX_EMAIL_OTP_ATTEMPTS) {
    otpStorage.delete(normEmail);
    otpStorage.delete(email);
    return { success: false, message: "Too many invalid OTP attempts. Please request a new code." };
  }

  return { success: false, message: "Invalid OTP. Please check the code and try again." };
};

const VerifyEmail = async (email) => {
  try {
    const normEmail = (email || '').toLowerCase().trim();
    const otp = generateOTP();
    const mailOptions = {
      from: formatFromAddress("CareerFast"),
      to: normEmail,
      subject: "CareerFast - Work Email Verification OTP",
      text: `Your OTP for work email verification is: ${otp}`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
          <h2 style="color: #1e3a8a; margin-top: 0; font-size: 20px;">Verify Your Work Email</h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.5;">Use the 6-digit One-Time Password (OTP) below to verify your work email address for your recruiter account:</p>
          <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0;">
            <span style="font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #1d4ed8;">${otp}</span>
          </div>
          <p style="color: #64748b; font-size: 13px; margin-bottom: 0;">This OTP is valid for 5 minutes. If you did not request this, please ignore this email.</p>
        </div>
      `,
    };

    // Store OTP with expiration (5 minutes)
    otpStorage.set(normEmail, {
      otp,
      attempts: 0,
      expiresAt: Date.now() + 300000, // 5 minutes
    });

    try {
      await transporter.sendMail(mailOptions);
    } catch (mailErr) {
      console.warn("Notice: SMTP could not deliver work email OTP:", mailErr.message);
    }

    return { 
      success: true, 
      message: "Verification code sent to your work email address", 

    };
  } catch (error) {
    throw new Error(error.message);
  }
};

// Send application status email to candidate
const sendApplicationStatusEmail = async (candidateEmail, candidateName, jobTitle, companyName, status) => {
  try {
    let subject = "";
    let htmlContent = "";

    if (status === "Shortlisted") {
      subject = `Congratulations! You've been shortlisted for ${jobTitle}`;
      htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
            .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
            .button { display: inline-block; padding: 12px 30px; background: #52c41a; color: white; text-decoration: none; border-radius: 5px; margin-top: 20px; }
            .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>🎉 Congratulations!</h1>
            </div>
            <div class="content">
              <p>Dear ${candidateName},</p>
              <p>We are pleased to inform you that you have been <strong>shortlisted</strong> for the position of <strong>${jobTitle}</strong> at <strong>${companyName}</strong>.</p>
              <p>Your profile has impressed our recruitment team, and we would like to move forward with the next steps in the hiring process.</p>
              <p>Please check your CareerFast dashboard for further details and next steps.</p>
              <a href="https://careerfast.in/candidate-profile/applied" class="button">View Application Status</a>
              <p style="margin-top: 30px;">Best regards,<br><strong>${companyName}</strong></p>
            </div>
            <div class="footer">
              <p>This is an automated email from CareerFast. Please do not reply to this email.</p>
            </div>
          </div>
        </body>
        </html>
      `;
    } else if (status === "Rejected") {
      subject = `Update on your application for ${jobTitle}`;
      htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
            .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
            .button { display: inline-block; padding: 12px 30px; background: #1890ff; color: white; text-decoration: none; border-radius: 5px; margin-top: 20px; }
            .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Application Update</h1>
            </div>
            <div class="content">
              <p>Dear ${candidateName},</p>
              <p>Thank you for your interest in the <strong>${jobTitle}</strong> position at <strong>${companyName}</strong>.</p>
              <p>After careful consideration, we regret to inform you that we have decided to move forward with other candidates whose qualifications more closely match our current needs.</p>
              <p>We appreciate the time and effort you invested in the application process. We encourage you to continue exploring other opportunities on CareerFast that align with your skills and experience.</p>
              <a href="https://careerfast.in/job-portal" class="button">Explore More Opportunities</a>
              <p style="margin-top: 30px;">We wish you all the best in your job search.<br><strong>${companyName}</strong></p>
            </div>
            <div class="footer">
              <p>This is an automated email from CareerFast. Please do not reply to this email.</p>
            </div>
          </div>
        </body>
        </html>
      `;
    } else if (status === "Mail Sent") {
      subject = `Important update regarding your application for ${jobTitle}`;
      htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
            .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
            .button { display: inline-block; padding: 12px 30px; background: #0958d9; color: white; text-decoration: none; border-radius: 5px; margin-top: 20px; }
            .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>📧 Application Update</h1>
            </div>
            <div class="content">
              <p>Dear ${candidateName},</p>
              <p>We wanted to reach out regarding your application for the <strong>${jobTitle}</strong> position at <strong>${companyName}</strong>.</p>
              <p>We have reviewed your application and would like to provide you with an update. Please check your CareerFast dashboard for detailed information.</p>
              <a href="https://careerfast.in/candidate-profile/applied" class="button">Check Your Dashboard</a>
              <p style="margin-top: 30px;">Thank you for your patience.<br><strong>${companyName}</strong></p>
            </div>
            <div class="footer">
              <p>This is an automated email from CareerFast. Please do not reply to this email.</p>
            </div>
          </div>
        </body>
        </html>
      `;
    }

    const mailOptions = {
      from: formatFromAddress("CareerFast"),
      to: candidateEmail,
      subject: subject,
      html: htmlContent,
    };

    await transporter.sendMail(mailOptions);
    return { success: true, message: "Email sent successfully" };
  } catch (error) {
    console.error("Error sending application status email:", error);
    throw new Error(error.message);
  }
};

// Send competition registration notification to admin
const sendCompetitionRegistrationEmail = async (registrationData) => {
  try {
    const fullName = escapeHtml(registrationData.fullName);
    const email = escapeHtml(registrationData.email);
    const phoneNumber = escapeHtml(registrationData.phoneNumber);
    const skillLevel = escapeHtml(registrationData.skillLevel);
    const competitionTitle = escapeHtml(registrationData.competitionTitle);
    const competitionOrganizer = escapeHtml(registrationData.competitionOrganizer);

    const subject = `New Competition Registration - ${competitionTitle}`;
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .info-row { display: flex; padding: 10px 0; border-bottom: 1px solid #e0e0e0; }
          .info-label { font-weight: bold; width: 150px; color: #666; }
          .info-value { flex: 1; color: #333; }
          .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🏆 New Competition Registration</h1>
          </div>
          <div class="content">
            <p>A new participant has registered for a competition on CareerFast.</p>
            
            <h3 style="color: #7f5af0; margin-top: 30px;">Registration Details:</h3>
            
            <div class="info-row">
              <div class="info-label">Competition:</div>
              <div class="info-value">${competitionTitle}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Organizer:</div>
              <div class="info-value">${competitionOrganizer}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Participant Name:</div>
              <div class="info-value">${fullName}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Email:</div>
              <div class="info-value">${email}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Phone Number:</div>
              <div class="info-value">${phoneNumber || 'Not provided'}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Skill Level:</div>
              <div class="info-value">${skillLevel || 'Not specified'}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Registration Date:</div>
              <div class="info-value">${new Date().toLocaleString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })}</div>
            </div>
            
            <p style="margin-top: 30px; color: #666;">
              Please follow up with the participant if needed.
            </p>
          </div>
          <div class="footer">
            <p>This is an automated notification from CareerFast Competition Portal.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast Competitions"),
      to: "careerfastcontact@gmail.com",
      subject: subject,
      html: htmlContent,
    };

    await transporter.sendMail(mailOptions);
    return { success: true, message: "Registration notification sent successfully" };
  } catch (error) {
    console.error("Error sending competition registration email:", error);
    throw new Error(error.message);
  }
};

// Send mentor query notification to admin
const sendMentorQueryEmail = async (queryData) => {
  try {
    const userName = escapeHtml(queryData.userName);
    const userEmail = escapeHtml(queryData.userEmail);
    const phoneNumber = escapeHtml(queryData.phoneNumber);
    const message = escapeHtml(queryData.message);
    const mentorName = escapeHtml(queryData.mentorName);
    const mentorTitle = escapeHtml(queryData.mentorTitle);
    const mentorCompany = escapeHtml(queryData.mentorCompany);

    const subject = `New Mentor Query - ${mentorName}`;
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .info-row { display: flex; padding: 10px 0; border-bottom: 1px solid #e0e0e0; }
          .info-label { font-weight: bold; width: 150px; color: #666; }
          .info-value { flex: 1; color: #333; }
          .message-box { background: #fff; padding: 15px; border-left: 4px solid #7f5af0; margin: 20px 0; border-radius: 5px; }
          .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>💬 New Mentor Query</h1>
          </div>
          <div class="content">
            <p>A user has sent a query regarding a mentor on CareerFast.</p>
            
            <h3 style="color: #7f5af0; margin-top: 30px;">Mentor Details:</h3>
            
            <div class="info-row">
              <div class="info-label">Mentor Name:</div>
              <div class="info-value">${mentorName}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Mentor Title:</div>
              <div class="info-value">${mentorTitle}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Company:</div>
              <div class="info-value">${mentorCompany}</div>
            </div>
            
            <h3 style="color: #7f5af0; margin-top: 30px;">User Details:</h3>
            
            <div class="info-row">
              <div class="info-label">User Name:</div>
              <div class="info-value">${userName}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Email:</div>
              <div class="info-value">${userEmail}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Phone Number:</div>
              <div class="info-value">${phoneNumber || 'Not provided'}</div>
            </div>
            
            <div class="info-row">
              <div class="info-label">Query Date:</div>
              <div class="info-value">${new Date().toLocaleString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })}</div>
            </div>
            
            <h3 style="color: #7f5af0; margin-top: 30px;">Message:</h3>
            <div class="message-box">
              <p style="margin: 0; white-space: pre-wrap;">${message}</p>
            </div>
            
            <p style="margin-top: 30px; color: #666;">
              Please follow up with the user if needed.
            </p>
          </div>
          <div class="footer">
            <p>This is an automated notification from CareerFast Mentor Portal.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast Mentors"),
      to: "careerfastcontact@gmail.com",
      subject: subject,
      html: htmlContent,
    };

    await transporter.sendMail(mailOptions);
    return { success: true, message: "Query notification sent successfully" };
  } catch (error) {
    console.error("Error sending mentor query email:", error);
    throw new Error(error.message);
  }
};

const sendTeamMemberInviteEmail = async (email, password, recruiterName) => {
  try {
    const subject = `You've been invited to CareerFast as a Recruiter`;
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #7f5af0 0%, #5f2eea 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #52c41a; color: white; text-decoration: none; border-radius: 5px; margin-top: 20px; }
          .credentials { background: #fff; padding: 15px; border: 1px solid #eee; border-radius: 5px; margin-top: 20px; }
          .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🤝 Welcome to CareerFast!</h1>
          </div>
          <div class="content">
            <p>Hello,</p>
            <p><strong>${recruiterName}</strong> has invited you to join their team as a Recruiter on CareerFast.</p>
            <p>You can now log in to the Recruiter Dashboard using the following credentials:</p>
            
            <div class="credentials">
              <p><strong>Email:</strong> ${email}</p>
              <p><strong>Password:</strong> ${password}</p>
            </div>
            
            <p>For your security, we recommend changing your password after your first login.</p>
            
            <a href="${process.env.FRONTEND_URL || 'https://careerfast.in'}/auth/login" class="button">Log in to Dashboard</a>
            
            <p style="margin-top: 30px;">Best regards,<br><strong>CareerFast Team</strong></p>
          </div>
          <div class="footer">
            <p>This is an automated email from CareerFast. Please do not reply to this email.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast Notifications"),
      to: email,
      subject: subject,
      html: htmlContent,
    };


    await transporter.sendMail(mailOptions);
    return { success: true, message: "Team member invite email sent successfully" };
  } catch (error) {
    console.error("Error sending team member invite email:", error);
    throw new Error(error.message);
  }
};

// Send candidate registration welcome email with neat professional UI & brand logo
const sendCandidateWelcomeEmail = async ({ email, first_name, last_name, password = null }) => {
  try {
    const rawCandidateName = `${first_name || ""} ${last_name || ""}`.trim() || "Candidate";
    const candidateName = escapeHtml(rawCandidateName);
    const safeEmail = escapeHtml(email);
    const safeFirstName = escapeHtml(first_name || "Candidate");
    const safePassword = password ? escapeHtml(password) : "";
    const frontendUrl = process.env.FRONTEND_URL || "https://careerfast.in";
    const currentYear = new Date().getFullYear();

    // Check for local logo file to attach as CID
    const primaryLogoPath = path.resolve(__dirname, "../assets/careerfastlogofinal.png");
    const fallbackLogoPath = path.resolve(__dirname, "../../careerfast-frontend/src/images/careerfastlogofinal.png");

    let logoAttachment = null;
    let logoSrc = "https://careerfast.in/_next/static/media/careerfastlogofinal.0nplzw.k4hsr8.png";

    if (fs.existsSync(primaryLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: primaryLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(fallbackLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: fallbackLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    }

    const subject = `Welcome to CareerFast, ${first_name || "Candidate"}! 🎉 Your Registration is Confirmed`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Welcome to CareerFast</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155; -webkit-font-smoothing: antialiased;">
  <div style="width: 100%; background-color: #f1f5f9; padding: 36px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>
        <td align="center">
          <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
            <!-- Top Gradient Accent -->
            <div style="height: 6px; background: linear-gradient(90deg, #6366f1 0%, #8b5cf6 50%, #ec4899 100%);"></div>

            <!-- Header with Logo -->
            <div style="padding: 32px 24px 20px 24px; text-align: center; background-color: #ffffff; border-bottom: 1px solid #f8fafc;">
              <img src="${logoSrc}" alt="CareerFast Logo" style="max-height: 46px; max-width: 200px; height: auto; width: auto; display: inline-block; object-fit: contain;" />
            </div>

            <!-- Body -->
            <div style="padding: 24px 32px 32px 32px;">
              <!-- Badge -->
              <div style="text-align: center; margin-bottom: 16px;">
                <span style="display: inline-block; background-color: #ecfdf5; color: #047857; font-size: 12px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; padding: 5px 14px; border-radius: 9999px; border: 1px solid #a7f3d0;">
                  ✓ Registration Confirmed
                </span>
              </div>

              <!-- Greeting -->
              <div style="text-align: center; margin-bottom: 24px;">
                <h1 style="font-size: 24px; font-weight: 800; color: #0f172a; margin: 0 0 10px 0; line-height: 1.3;">
                  Welcome to CareerFast, ${safeFirstName}!
                </h1>
                <p style="font-size: 15px; line-height: 1.6; color: #475569; margin: 0;">
                  Your candidate profile has been created successfully. You're now connected to a smarter, AI-driven way to discover jobs and accelerate your career.
                </p>
              </div>

              <!-- Account Overview Card -->
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
                <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.8px; color: #64748b; margin-bottom: 12px;">
                  Candidate Profile Details
                </div>
                <table width="100%" cellspacing="0" cellpadding="6" style="font-size: 14px; border-collapse: collapse;">
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 6px 0;">Full Name</td>
                    <td align="right" style="color: #0f172a; font-weight: 600; padding: 6px 0;">${candidateName}</td>
                  </tr>
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 6px 0;">Registered Email</td>
                    <td align="right" style="color: #0f172a; font-weight: 600; padding: 6px 0;">${safeEmail}</td>
                  </tr>
                  ${safePassword ? `
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 6px 0;">Temporary Password</td>
                    <td align="right" style="padding: 6px 0;">
                      <span style="display: inline-block; background: #ede9fe; color: #4c1d95; font-family: monospace; font-size: 13px; font-weight: 700; padding: 3px 10px; border-radius: 6px; letter-spacing: 0.4px;">${safePassword}</span>
                    </td>
                  </tr>` : ""}
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 6px 0;">Account Role</td>
                    <td align="right" style="color: #6366f1; font-weight: 600; padding: 6px 0;">Candidate / Job Seeker</td>
                  </tr>
                  <tr>
                    <td style="color: #64748b; font-weight: 500; padding: 6px 0;">Account Status</td>
                    <td align="right" style="color: #059669; font-weight: 600; padding: 6px 0;">Active ✓</td>
                  </tr>
                </table>
                ${safePassword ? `<p style="margin: 12px 0 0; font-size: 12px; color: #64748b; line-height: 1.4;">For your security, please change this temporary password after signing in. You can use it anytime to sign in with email &amp; password.</p>` : ""}
              </div>

              <!-- 3 Steps Section -->
              <div style="margin-bottom: 28px;">
                <div style="font-size: 13px; font-weight: 700; color: #1e293b; margin-bottom: 14px; text-transform: uppercase; letter-spacing: 0.5px;">
                  3 Steps to Fast-Track Your Dream Job
                </div>
                
                <!-- Step 1 -->
                <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 12px; background: #ffffff; border: 1px solid #f1f5f9; padding: 12px; border-radius: 10px;">
                  <tr>
                    <td width="36" valign="top">
                      <div style="width: 28px; height: 28px; border-radius: 50%; background: #ede9fe; color: #6366f1; font-weight: 700; font-size: 13px; text-align: center; line-height: 28px;">1</div>
                    </td>
                    <td style="padding-left: 10px;">
                      <div style="font-size: 14px; font-weight: 600; color: #1e293b;">Complete Your Profile</div>
                      <div style="font-size: 13px; color: #64748b; line-height: 1.4; margin-top: 2px;">Add your resume, skills, and experience to get up to 3x more recruiter views.</div>
                    </td>
                  </tr>
                </table>

                <!-- Step 2 -->
                <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 12px; background: #ffffff; border: 1px solid #f1f5f9; padding: 12px; border-radius: 10px;">
                  <tr>
                    <td width="36" valign="top">
                      <div style="width: 28px; height: 28px; border-radius: 50%; background: #ede9fe; color: #6366f1; font-weight: 700; font-size: 13px; text-align: center; line-height: 28px;">2</div>
                    </td>
                    <td style="padding-left: 10px;">
                      <div style="font-size: 14px; font-weight: 600; color: #1e293b;">AI-Powered Job Matching</div>
                      <div style="font-size: 13px; color: #64748b; line-height: 1.4; margin-top: 2px;">Discover personalized jobs from 500+ top companies matched to your profile.</div>
                    </td>
                  </tr>
                </table>

                <!-- Step 3 -->
                <table width="100%" cellspacing="0" cellpadding="0" style="background: #ffffff; border: 1px solid #f1f5f9; padding: 12px; border-radius: 10px;">
                  <tr>
                    <td width="36" valign="top">
                      <div style="width: 28px; height: 28px; border-radius: 50%; background: #ede9fe; color: #6366f1; font-weight: 700; font-size: 13px; text-align: center; line-height: 28px;">3</div>
                    </td>
                    <td style="padding-left: 10px;">
                      <div style="font-size: 14px; font-weight: 600; color: #1e293b;">Apply in 1-Click</div>
                      <div style="font-size: 13px; color: #64748b; line-height: 1.4; margin-top: 2px;">Send direct applications to recruiters and track your application status live.</div>
                    </td>
                  </tr>
                </table>
              </div>

              <!-- CTA Button -->
              <div style="text-align: center; margin: 30px 0 18px 0;">
                <a href="${frontendUrl}/login" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #4f46e5 100%); color: #ffffff !important; text-decoration: none; font-size: 15px; font-weight: 700; padding: 14px 34px; border-radius: 10px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.35);">
                  Complete Your Profile Now &rarr;
                </a>
              </div>

              <!-- Support Note -->
              <div style="font-size: 13px; color: #64748b; line-height: 1.5; text-align: center; margin-top: 22px; padding-top: 18px; border-top: 1px solid #f1f5f9;">
                Need assistance? We're here to help! Reach us anytime at
                <a href="mailto:careerfastcontact@gmail.com
" style="color: #6366f1; font-weight: 600; text-decoration: none;">careerfastcontact@gmail.com
</a>.
              </div>
            </div>

            <!-- Footer -->
            <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 24px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
              <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">CareerFast &bull; The Future of Hiring</p>
              <p style="margin: 0 0 6px 0;">Empowering top candidates & fast-growing employers worldwide.</p>
              <p style="margin: 0; font-size: 11px; color: #94a3b8;">
                &copy; ${currentYear} CareerFast Inc. All rights reserved. &bull;
                <a href="${frontendUrl}" target="_blank" style="color: #6366f1; text-decoration: none;">careerfast.in</a>
              </p>
            </div>
          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast"),
      to: email,
      subject: subject,
      html: htmlContent,
      attachments: logoAttachment ? [logoAttachment] : [],
    };

    const info = await transporter.sendMail(mailOptions);
    console.log("Candidate welcome email sent successfully:", info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error("Error sending candidate welcome email:", error);
    // Non-blocking: return status instead of throwing
    return { success: false, error: error.message };
  }
};

// Send direct message from recruiter to candidate
const sendCandidateDirectEmail = async ({
  candidateEmail,
  candidateName,
  recruiterName,
  recruiterEmail,
  companyName,
  subject,
  messageContent,
}) => {
  try {
    const formattedSubject = subject?.trim() || `Career Opportunity from ${companyName || recruiterName || 'CareerFast'}`;
    const frontendUrl = process.env.FRONTEND_URL || "https://careerfast.in";
    const currentYear = new Date().getFullYear();

    // Check for local logo file to attach as CID
    const primaryLogoPath = path.resolve(__dirname, "../assets/careerfastlogofinal.png");
    const fallbackLogoPath = path.resolve(__dirname, "../../careerfast-frontend/src/images/careerfastlogofinal.png");
    const hrLogoPath = path.resolve(__dirname, "../../careerfastHR/src/images/careerfastlogofinal.png");

    let logoAttachment = null;
    let logoSrc = "https://careerfast.in/_next/static/media/careerfastlogofinal.0nplzw.k4hsr8.png";

    if (fs.existsSync(primaryLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: primaryLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(fallbackLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: fallbackLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(hrLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: hrLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    }

    // Compute initials for recruiter avatar
    const recruiterInitials = (recruiterName || companyName || "CF")
      .split(" ")
      .filter(Boolean)
      .map((part) => part[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "CF";

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${formattedSubject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b; -webkit-font-smoothing: antialiased;">
  <div style="width: 100%; background-color: #f1f5f9; padding: 36px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>
        <td align="center">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.06);">
            <!-- Top Gradient Accent Bar -->
            <div style="height: 5px; background: linear-gradient(90deg, #1d4ed8 0%, #3b82f6 50%, #6366f1 100%);"></div>

            <!-- Header with Official Logo -->
            <div style="padding: 24px 32px 20px 32px; background-color: #ffffff; border-bottom: 1px solid #f1f5f9;">
              <table width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td valign="middle" align="left">
                    <a href="${frontendUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                      <img src="${logoSrc}" alt="CareerFast Logo" style="max-height: 42px; height: 38px; width: auto; display: block; border: 0; object-fit: contain;" />
                    </a>
                  </td>
                  <td valign="middle" align="right">
                    <div style="display: inline-block; background-color: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; font-size: 11px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; padding: 5px 12px; border-radius: 9999px;">
                      ⚡ Direct Outreach
                    </div>
                  </td>
                </tr>
              </table>
            </div>

            <!-- Main Content Container -->
            <div style="padding: 28px 32px 12px 32px;">
              <!-- Candidate Greeting -->
              <div style="margin-bottom: 20px;">
                <h1 style="font-size: 20px; font-weight: 800; color: #0f172a; margin: 0 0 6px 0; line-height: 1.3;">
                  Hello ${candidateName || "Candidate"},
                </h1>
                <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0;">
                  A verified recruiter has reviewed your profile and sent you a direct message regarding an exciting career opportunity.
                </p>
              </div>

              <!-- Message Card -->
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #2563eb; border-radius: 12px; padding: 20px 22px; margin-bottom: 24px; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);">
                <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.8px; color: #2563eb; margin-bottom: 10px;">
                  💬 Message From Recruiter
                </div>
                <div style="font-size: 15px; line-height: 1.7; color: #1e293b; white-space: pre-wrap; word-break: break-word; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">${messageContent}</div>
              </div>

              <!-- Recruiter Details Profile Card -->
              <div style="background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%); border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px 20px; margin-bottom: 26px;">
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="52" valign="middle" align="left">
                      <div style="width: 46px; height: 46px; border-radius: 50%; background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%); color: #ffffff; font-size: 16px; font-weight: 700; text-align: center; line-height: 46px; display: inline-block;">
                        ${recruiterInitials}
                      </div>
                    </td>
                    <td valign="middle" style="padding-left: 14px;">
                      <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; color: #64748b; margin-bottom: 2px;">
                        Sender Profile
                      </div>
                      <div style="font-size: 15.5px; font-weight: 700; color: #0f172a; line-height: 1.3;">
                        ${recruiterName || 'Hiring Manager'}
                        <span style="display: inline-block; background-color: #dbeafe; color: #1d4ed8; font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 9999px; vertical-align: middle; margin-left: 4px;">
                          ✓ Verified
                        </span>
                      </div>
                      ${companyName ? `
                      <div style="font-size: 13.5px; color: #475569; margin-top: 3px; font-weight: 500;">
                        🏢 ${companyName}
                      </div>` : ''}
                      ${recruiterEmail ? `
                      <div style="font-size: 13px; color: #2563eb; margin-top: 3px;">
                        <a href="mailto:${recruiterEmail}" style="color: #2563eb; text-decoration: none; font-weight: 500;">
                          ✉ ${recruiterEmail}
                        </a>
                      </div>` : ''}
                    </td>
                  </tr>
                </table>
              </div>

              <!-- Call To Action Button -->
              ${recruiterEmail ? `
              <div style="text-align: center; margin: 10px 0 24px 0;">
                <a href="mailto:${recruiterEmail}?subject=Re: ${encodeURIComponent(formattedSubject)}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); color: #ffffff !important; text-decoration: none; font-size: 15px; font-weight: 700; padding: 14px 36px; border-radius: 10px; box-shadow: 0 4px 14px rgba(37, 99, 235, 0.35); letter-spacing: 0.2px;">
                  Reply to Recruiter &rarr;
                </a>
                <div style="font-size: 12px; color: #94a3b8; margin-top: 10px;">
                  Or reply directly to this email to contact the hiring team.
                </div>
              </div>
              ` : ''}

              <!-- Trust & Security Banner -->
              <div style="background-color: #f8fafc; border-radius: 10px; padding: 12px 16px; border: 1px solid #e2e8f0; margin-bottom: 16px;">
                <table cellpadding="0" cellspacing="0" border="0" width="100%">
                  <tr>
                    <td width="22" valign="top" style="font-size: 14px;">🛡️</td>
                    <td style="font-size: 12px; color: #64748b; line-height: 1.5; padding-left: 8px;">
                      <strong style="color: #334155;">CareerFast Trust & Safety:</strong> This direct message was sent via the verified recruiter platform. Always verify job offers and never share bank details or passwords.
                    </td>
                  </tr>
                </table>
              </div>
            </div>

            <!-- Footer -->
            <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
              <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">CareerFast &bull; The Modern Recruitment Platform</p>
              <p style="margin: 0 0 6px 0; font-size: 11.5px; color: #94a3b8;">
                This email was sent to ${candidateEmail} on behalf of a verified employer on CareerFast.
              </p>
              <p style="margin: 0; font-size: 11px; color: #94a3b8;">
                &copy; ${currentYear} CareerFast Inc. All rights reserved. &bull;
                <a href="${frontendUrl}" target="_blank" style="color: #2563eb; text-decoration: none;">careerfast.in</a>
              </p>
            </div>
          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>
    `;

    const mailOptions = {
      from: formatFromAddress(companyName || recruiterName || "CareerFast"),
      replyTo: recruiterEmail || undefined,
      to: candidateEmail,
      subject: formattedSubject,
      html: htmlContent,
      attachments: logoAttachment ? [logoAttachment] : [],
    };

    const info = await transporter.sendMail(mailOptions);
    console.log("Candidate direct email sent successfully:", info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error("Error sending candidate direct email:", error);
    throw error;
  }
};

/**
 * Send branded welcome email with login credentials and Careerfast logo
 * @param {Object} params
 * @param {string} params.email - Recipient email
 * @param {string} params.password - Plain text password provided during creation
 * @param {string} [params.name] - Full name of recipient
 * @param {string} [params.companyName] - Company name
 * @param {string} [params.roleType] - 'recruiter' | 'master_recruiter' | 'sub_recruiter'
 * @param {string} [params.designation] - e.g. 'Senior Recruiter', 'Master Recruiter'
 * @param {string} [params.inviterName] - Name of recruiter who invited (for sub-recruiter)
 * @param {number} [params.seatQuota] - Sub-recruiter seats allocated to this master
 * @param {string} [params.portalUrl] - Custom portal login URL
 */
const sendRecruiterWelcomeEmail = async ({
  email,
  password,
  name = "Recruiter",
  companyName = "CareerFast Partner",
  roleType = "recruiter",
  designation = "",
  inviterName = "",
  seatQuota = null,
  portalUrl = null,
}) => {
  try {
    const isProduction = process.env.NODE_ENV === "production";
    const defaultHrUrl = isProduction ? "https://recruit.careerfast.in" : "http://localhost:3001";
    const baseHrUrl = portalUrl || process.env.HR_PORTAL_URL || defaultHrUrl;
    const loginUrl = `${baseHrUrl.replace(/\/+$/, '')}/login`;
    const currentYear = new Date().getFullYear();

    // Check for local logo file to attach as CID
    const primaryLogoPath = path.resolve(__dirname, "../assets/careerfastlogofinal.png");
    const fallbackLogoPath = path.resolve(__dirname, "../../careerfast-frontend/src/images/careerfastlogofinal.png");

    let logoAttachment = null;
    let logoSrc = "https://careerfast.in/_next/static/media/careerfastlogofinal.0nplzw.k4hsr8.png";

    if (fs.existsSync(primaryLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: primaryLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(fallbackLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: fallbackLogoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    }

    // Role-specific badge, subject & descriptions
    let roleBadge = "🏢 Company Recruiter";
    let roleLabel = "Primary Recruiter (Master Login)";
    let subject = `Welcome to CareerFast! Your Recruiter Account for ${companyName} is Ready`;
    let greetingText = `Your primary recruiter account for <strong>${companyName}</strong> has been created. You can now access the CareerFast Recruiter Portal to manage job postings, discover top candidates, and build your hiring team.`;

    if (roleType === "master_recruiter") {
      roleBadge = "⭐ Master Recruiter";
      roleLabel = designation || "Master Recruiter";
      subject = `Welcome to CareerFast! Your Master Recruiter Account is Ready`;
      greetingText = `A Master Recruiter login has been configured for you at <strong>${companyName}</strong>. You have independent access to create job postings, search talent, and manage your assigned sub-recruiter team seats.`;
    } else if (roleType === "sub_recruiter") {
      roleBadge = "🤝 Team Recruiter";
      roleLabel = designation || "Team Recruiter";
      subject = `You've been invited to join ${companyName} on CareerFast`;
      greetingText = `${inviterName ? `<strong>${inviterName}</strong> has` : `Your hiring lead has`} invited you to join the recruitment team for <strong>${companyName}</strong> on CareerFast as <strong>${designation || "Recruiter"}</strong>.`;
    }

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155; -webkit-font-smoothing: antialiased;">
  <div style="width: 100%; background-color: #f1f5f9; padding: 36px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>
        <td align="center">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);">
            <!-- Top Gradient Accent -->
            <div style="height: 6px; background: linear-gradient(90deg, #4f46e5 0%, #7c3aed 50%, #2563eb 100%);"></div>

            <!-- Header with Careerfast Logo -->
            <div style="padding: 28px 24px 20px 24px; text-align: center; background-color: #ffffff; border-bottom: 1px solid #f1f5f9;">
              <img src="${logoSrc}" alt="CareerFast Logo" style="max-height: 48px; max-width: 220px; height: auto; width: auto; display: inline-block; object-fit: contain;" />
            </div>

            <!-- Main Content Area -->
            <div style="padding: 28px 32px 32px 32px;">
              <!-- Role Badge -->
              <div style="text-align: center; margin-bottom: 16px;">
                <span style="display: inline-block; background-color: #ede9fe; color: #6d28d9; font-size: 12px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; padding: 6px 16px; border-radius: 9999px; border: 1px solid #ddd6fe;">
                  ${roleBadge}
                </span>
              </div>

              <!-- Greeting Heading -->
              <div style="text-align: center; margin-bottom: 24px;">
                <h1 style="font-size: 24px; font-weight: 800; color: #0f172a; margin: 0 0 10px 0; line-height: 1.3;">
                  Welcome to CareerFast, ${name}!
                </h1>
                <p style="font-size: 15px; line-height: 1.6; color: #475569; margin: 0;">
                  ${greetingText}
                </p>
              </div>

              <!-- Login Credentials Card -->
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 22px; margin-bottom: 26px;">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid #e2e8f0;">
                  <span style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; color: #475569;">
                    🔑 Your Login Credentials
                  </span>
                  <span style="font-size: 11px; color: #059669; font-weight: 700; background: #d1fae5; padding: 2px 8px; border-radius: 6px;">
                    Active Account
                  </span>
                </div>
                
                <table width="100%" cellspacing="0" cellpadding="8" style="font-size: 14px; border-collapse: collapse;">
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0; width: 38%;">Portal URL</td>
                    <td align="right" style="color: #2563eb; font-weight: 600; padding: 8px 0;">
                      <a href="${loginUrl}" target="_blank" style="color: #2563eb; text-decoration: none;">${loginUrl}</a>
                    </td>
                  </tr>
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0;">Company</td>
                    <td align="right" style="color: #0f172a; font-weight: 600; padding: 8px 0;">${companyName}</td>
                  </tr>
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0;">Account Role</td>
                    <td align="right" style="color: #6d28d9; font-weight: 600; padding: 8px 0;">${roleLabel}</td>
                  </tr>
                  ${seatQuota !== null && seatQuota !== undefined ? `
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0;">Team Seat Quota</td>
                    <td align="right" style="color: #0f172a; font-weight: 700; padding: 8px 0;">${seatQuota} Sub-Recruiter ${Number(seatQuota) === 1 ? 'Seat' : 'Seats'}</td>
                  </tr>
                  ` : ''}
                  <tr style="border-bottom: 1px dashed #e2e8f0;">
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0;">Login Email</td>
                    <td align="right" style="color: #0f172a; font-weight: 700; padding: 8px 0; word-break: break-all;">
                      ${email}
                    </td>
                  </tr>
                  <tr>
                    <td style="color: #64748b; font-weight: 500; padding: 8px 0;">Password</td>
                    <td align="right" style="padding: 8px 0;">
                      <span style="display: inline-block; background-color: #e2e8f0; color: #0f172a; font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: 15px; font-weight: 700; padding: 4px 10px; border-radius: 6px; letter-spacing: 0.5px;">
                        ${password}
                      </span>
                    </td>
                  </tr>
                </table>
              </div>

              <!-- Call to Action Button -->
              <div style="text-align: center; margin-bottom: 28px;">
                <a href="${loginUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #4f46e5 0%, #6366f1 100%); color: #ffffff; font-weight: 700; font-size: 15px; padding: 14px 34px; border-radius: 10px; text-decoration: none; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.35); text-align: center;">
                  Log In to Recruiter Portal &rarr;
                </a>
              </div>

              <!-- Security Notice -->
              <div style="background-color: #fffbeb; border: 1px solid #fef3c7; border-radius: 10px; padding: 14px 16px; margin-bottom: 20px;">
                <table cellpadding="0" cellspacing="0" border="0" width="100%">
                  <tr>
                    <td width="24" valign="top" style="font-size: 16px;">🔐</td>
                    <td style="font-size: 12.5px; color: #92400e; line-height: 1.5; padding-left: 8px;">
                      <strong>Security Advisory:</strong> This email contains login credentials. For your security, please change your password after logging in for the first time via Profile Settings. Never share your password with anyone.
                    </td>
                  </tr>
                </table>
              </div>

              <!-- Assistance -->
              <div style="text-align: center; font-size: 13px; color: #64748b; margin-top: 20px; line-height: 1.6;">
                Have questions or need assistance? Reply directly to this email or reach us at 
                <a href="mailto:careerfastcontact@gmail.com
" style="color: #4f46e5; text-decoration: none; font-weight: 600;">careerfastcontact@gmail.com
</a>.
              </div>
            </div>

            <!-- Footer -->
            <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
              <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">CareerFast &bull; Next-Gen Recruitment Platform</p>
              <p style="margin: 0 0 6px 0; font-size: 11.5px; color: #94a3b8;">
                This notification was sent to ${email} regarding your authorized CareerFast recruiter account.
              </p>
              <p style="margin: 0; font-size: 11px; color: #94a3b8;">
                &copy; ${currentYear} CareerFast. All rights reserved. &bull;
                <a href="${baseHrUrl}" target="_blank" style="color: #4f46e5; text-decoration: none;">careerfast.in</a>
              </p>
            </div>
          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast Recruiter Portal"),
      to: email,
      subject: subject,
      html: htmlContent,
      attachments: logoAttachment ? [logoAttachment] : [],
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[EmailModel] Recruiter welcome email (${roleType}) sent to ${email}:`, info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error(`[EmailModel] Error sending recruiter welcome email to ${email}:`, error);
    // Return failure status rather than throwing so account creation doesn't fail
    return { success: false, error: error.message };
  }
};

/**
 * Send polished application confirmation email to candidate with rich neat UI
 * @param {Object} params
 * @param {string} params.candidateEmail - Recipient email
 * @param {string} [params.candidateName] - Candidate full name
 * @param {string} [params.jobTitle] - Job title
 * @param {string} [params.companyName] - Company name
 * @param {string} [params.companyLogo] - Company logo URL or path
 * @param {string} [params.jobNature] - Job nature (e.g. Full Time, Internship)
 * @param {string} [params.workplaceType] - Workplace type (e.g. Remote, Hybrid, On-site)
 * @param {string} [params.workLocation] - Formatted location
 * @param {string} [params.salaryText] - Formatted compensation / stipend
 * @param {string} [params.experienceRequired] - Experience required
 * @param {string} [params.appliedDate] - Formatted application date
 * @param {string} [params.applicationRef] - Application tracking reference
 * @param {Array<{question: string, answer: string}>} [params.screeningAnswers] - Pre-screening questions/answers
 * @param {number|string} [params.jobId] - Job post ID
 */
const sendApplicationConfirmationEmail = async ({
  candidateEmail,
  candidateName = "Candidate",
  jobTitle = "Job Application",
  companyName = "CareerFast Partner",
  companyLogo = null,
  jobNature = "Job",
  workplaceType = "In Office",
  workLocation = "Not Specified",
  salaryText = "Competitive",
  experienceRequired = "Not Specified",
  appliedDate = null,
  applicationRef = null,
  screeningAnswers = [],
  jobId = null,
}) => {
  if (!candidateEmail) {
    console.warn("[EmailModel] sendApplicationConfirmationEmail skipped: candidateEmail is missing.");
    return { success: false, error: "Missing candidateEmail" };
  }

  try {
    const frontendUrl = (process.env.FRONTEND_URL || "https://careerfast.in").replace(/\/+$/, "");
    const currentYear = new Date().getFullYear();
    const dashboardUrl = `${frontendUrl}/candidate-profile/applied`;
    const jobPortalUrl = `${frontendUrl}/job-portal`;

    // Check for local logo file to attach as CID
    const primaryLogoPath = path.resolve(__dirname, "../assets/careerfastlogofinal.png");
    const fallbackLogoPath = path.resolve(__dirname, "../../careerfast-frontend/src/images/careerfastlogofinal.png");
    const hrLogoPath = path.resolve(__dirname, "../../careerfastHR/src/images/careerfastlogofinal.png");

    let logoAttachment = null;
    let logoSrc = "https://careerfast.in/_next/static/media/careerfastlogofinal.0nplzw.k4hsr8.png";

    if (fs.existsSync(primaryLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: primaryLogoPath,
        cid: "careerfastlogo",
        contentType: "image/png",
        contentDisposition: "inline",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(fallbackLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: fallbackLogoPath,
        cid: "careerfastlogo",
        contentType: "image/png",
        contentDisposition: "inline",
      };
      logoSrc = "cid:careerfastlogo";
    } else if (fs.existsSync(hrLogoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: hrLogoPath,
        cid: "careerfastlogo",
        contentType: "image/png",
        contentDisposition: "inline",
      };
      logoSrc = "cid:careerfastlogo";
    }

    const cleanJobTitle = (jobTitle || "Job Opportunity").trim();
    const cleanCompanyName = (companyName || "CareerFast Partner").trim();
    const subject = `Application Confirmed: ${cleanJobTitle} at ${cleanCompanyName}`;

    const formattedDate = appliedDate || new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Kolkata",
    }).format(new Date());

    const refCode = applicationRef || (jobId ? `CF-APP-${jobId}` : `CF-APP-${Date.now().toString(36).toUpperCase()}`);

    const escapeHtml = (str) => {
      if (!str) return "";
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    };

    const companyInitials = (cleanCompanyName || "CF")
      .split(" ")
      .filter(Boolean)
      .map(w => w[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "CF";

    // Resolve company logo (support base64 data URIs via inline CID attachment, web URLs, and upload paths)
    let companyLogoSrc = null;
    let companyLogoAttachment = null;

    if (companyLogo && typeof companyLogo === "string") {
      const trimmedLogo = companyLogo.trim();
      if (trimmedLogo.startsWith("data:image/")) {
        const match = trimmedLogo.match(/^data:(image\/[a-zA-Z0-9\+\-\.]+);base64,(.+)$/s);
        if (match) {
          const mimeType = match[1].toLowerCase();
          const base64Data = match[2].trim();
          let ext = "png";
          if (mimeType.includes("jpeg") || mimeType.includes("jpg")) ext = "jpg";
          else if (mimeType.includes("gif")) ext = "gif";
          else if (mimeType.includes("webp")) ext = "webp";
          else if (mimeType.includes("svg")) ext = "svg";

          try {
            const buf = Buffer.from(base64Data, "base64");
            if (buf.length > 0) {
              companyLogoAttachment = {
                filename: `company-logo.${ext}`,
                content: buf,
                cid: "companylogo",
                contentType: mimeType,
                contentDisposition: "inline",
              };
              companyLogoSrc = "cid:companylogo";
            }
          } catch (e) {
            console.warn("[EmailModel] Error parsing company logo data URI buffer:", e.message);
          }
        }
      } else if (trimmedLogo.startsWith("http://") || trimmedLogo.startsWith("https://")) {
        if (!trimmedLogo.includes("dummy")) {
          companyLogoSrc = trimmedLogo;
        }
      } else if (trimmedLogo.startsWith("/uploads/") || trimmedLogo.startsWith("uploads/")) {
        companyLogoSrc = `https://careerfast.in/${trimmedLogo.replace(/^\/+/, "")}`;
      } else if (trimmedLogo.length > 50 && (trimmedLogo.startsWith("iVBORw0KGgo") || trimmedLogo.startsWith("/9j/") || trimmedLogo.startsWith("R0lGOD") || trimmedLogo.startsWith("UklGR"))) {
        let mimeType = "image/png";
        let ext = "png";
        if (trimmedLogo.startsWith("/9j/")) { mimeType = "image/jpeg"; ext = "jpg"; }
        else if (trimmedLogo.startsWith("R0lGOD")) { mimeType = "image/gif"; ext = "gif"; }
        else if (trimmedLogo.startsWith("UklGR")) { mimeType = "image/webp"; ext = "webp"; }
        try {
          const buf = Buffer.from(trimmedLogo, "base64");
          if (buf.length > 0) {
            companyLogoAttachment = {
              filename: `company-logo.${ext}`,
              content: buf,
              cid: "companylogo",
              contentType: mimeType,
              contentDisposition: "inline",
            };
            companyLogoSrc = "cid:companylogo";
          }
        } catch (e) {
          console.warn("[EmailModel] Error parsing raw base64 company logo buffer:", e.message);
        }
      }
    }

    const logoElement = companyLogoSrc ? `
      <table cellpadding="0" cellspacing="0" border="0" style="width: 52px; height: 52px; min-width: 52px; max-width: 52px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);">
        <tr>
          <td align="center" valign="middle" style="width: 52px; height: 52px; padding: 4px;">
            <img src="${companyLogoSrc}" alt="${escapeHtml(cleanCompanyName)}" width="44" height="44" border="0" style="max-width: 44px; max-height: 44px; width: auto; height: auto; object-fit: contain; display: block; margin: 0 auto; border: 0;" />
          </td>
        </tr>
      </table>
    ` : `
      <table cellpadding="0" cellspacing="0" border="0" style="width: 52px; height: 52px; min-width: 52px; max-width: 52px; background-color: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 8px;">
        <tr>
          <td align="center" valign="middle" style="width: 52px; height: 52px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 16px; font-weight: 600; color: #4338ca; letter-spacing: 0.5px;">
            ${escapeHtml(companyInitials)}
          </td>
        </tr>
      </table>
    `;

    // Workplace formatting
    let roleType = jobNature === "Job" ? "Full Time" : (jobNature || "Full Time");
    let wpText = workplaceType || "On-site";
    if (wpText.toLowerCase() === "in office") wpText = "On-site";
    const roleAndWorkplace = `${escapeHtml(roleType)} &bull; ${escapeHtml(wpText)}`;

    // Screening responses block if candidate provided answers
    let screeningSection = "";
    if (Array.isArray(screeningAnswers) && screeningAnswers.length > 0) {
      const itemsHtml = screeningAnswers
        .map(
          (qa, idx) => `
          <div style="background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 12px; margin-bottom: 6px;">
            <div style="font-size: 12px; font-weight: 500; color: #4b5563; margin-bottom: 2px;">
              Q${idx + 1}: ${escapeHtml(qa.question || "Screening Question")}
            </div>
            <div style="font-size: 13px; color: #111827; font-weight: 500;">
              ${escapeHtml(qa.answer || "Answer provided")}
            </div>
          </div>
        `
        )
        .join("");

      screeningSection = `
        <div style="margin: 16px 0; padding: 14px 16px; background-color: #fafafa; border-radius: 8px; border: 1px solid #e5e7eb;">
          <div style="font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 8px;">
            Screening Responses
          </div>
          ${itemsHtml}
        </div>
      `;
    }

    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #374151; -webkit-font-smoothing: antialiased; line-height: 1.5;">

  <!-- Preheader text -->
  <div style="display: none; max-height: 0px; overflow: hidden; mso-hide: all; font-size: 1px; line-height: 1px; color: #f8fafc; opacity: 0;">
    Your application for ${escapeHtml(cleanJobTitle)} at ${escapeHtml(cleanCompanyName)} has been received.
    &nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <div style="width: 100%; background-color: #f8fafc; padding: 32px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
      <tr>
        <td align="center">
          <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e5e7eb; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);">
            
            <!-- Top Subtle Indigo Accent -->
            <div style="height: 3px; background-color: #4f46e5;"></div>

            <!-- Header with Logo and Status -->
            <div style="padding: 20px 28px; background-color: #ffffff; border-bottom: 1px solid #f3f4f6;">
              <table width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td valign="middle" align="left">
                    <a href="${frontendUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                      <img src="${logoSrc}" alt="CareerFast" width="150" height="32" border="0" style="max-width: 160px; max-height: 34px; width: 150px; height: 32px; display: block; border: 0; object-fit: contain;" />
                    </a>
                  </td>
                  <td valign="middle" align="right">
                    <div style="display: inline-block; background-color: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; font-size: 11px; font-weight: 500; letter-spacing: 0.3px; padding: 4px 10px; border-radius: 9999px;">
                      Application Received
                    </div>
                  </td>
                </tr>
              </table>
            </div>

            <!-- Main Content Area -->
            <div style="padding: 26px 28px 24px 28px;">

              <!-- Clean Elegant Greeting -->
              <div style="margin-bottom: 20px;">
                <h1 style="font-size: 19px; font-weight: 600; color: #111827; margin: 0 0 6px 0; letter-spacing: -0.2px;">
                  Application Submitted
                </h1>
                <p style="font-size: 13.5px; line-height: 1.6; color: #4b5563; margin: 0;">
                  Hi ${escapeHtml(candidateName)}, thank you for applying. Your application for <span style="color: #111827; font-weight: 500;">${escapeHtml(cleanJobTitle)}</span> has been delivered to the recruitment team at <span style="color: #111827; font-weight: 500;">${escapeHtml(cleanCompanyName)}</span>.
                </p>
              </div>

              <!-- Professional Job Summary Card -->
              <div style="background-color: #fafafa; border: 1px solid #e5e7eb; border-radius: 10px; padding: 18px 20px; margin-bottom: 20px;">
                
                <!-- Company & Title Header Row -->
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="52" valign="middle" align="left">
                      ${logoElement}
                    </td>
                    <td valign="middle" style="padding-left: 12px;">
                      <div style="font-size: 16px; font-weight: 600; color: #111827; line-height: 1.35; margin-bottom: 2px;">
                        ${escapeHtml(cleanJobTitle)}
                      </div>
                      <div style="font-size: 13px; color: #6b7280; font-weight: 400;">
                        ${escapeHtml(cleanCompanyName)}
                        <span style="display: inline-block; background-color: #eff6ff; color: #2563eb; font-size: 10px; font-weight: 500; padding: 1px 6px; border-radius: 4px; margin-left: 4px; vertical-align: middle;">
                          Verified Employer
                        </span>
                      </div>
                    </td>
                  </tr>
                </table>

                <!-- Subtle Card Divider -->
                <div style="height: 1px; background-color: #e5e7eb; margin: 16px 0 14px 0;"></div>

                <!-- 2-Column Meta Table (Restrained & Balanced) -->
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="50%" valign="top" style="padding-right: 10px; padding-bottom: 12px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Location
                      </div>
                      <div style="font-size: 13px; font-weight: 500; color: #1f2937;">
                        ${escapeHtml(workLocation)}
                      </div>
                    </td>
                    <td width="50%" valign="top" style="padding-left: 10px; padding-bottom: 12px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Role &amp; Workplace
                      </div>
                      <div style="font-size: 13px; font-weight: 500; color: #1f2937;">
                        ${roleAndWorkplace}
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <td width="50%" valign="top" style="padding-right: 10px; padding-bottom: 12px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Compensation
                      </div>
                      <div style="font-size: 13px; font-weight: 500; color: #047857;">
                        ${escapeHtml(salaryText)}
                      </div>
                    </td>
                    <td width="50%" valign="top" style="padding-left: 10px; padding-bottom: 12px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Experience
                      </div>
                      <div style="font-size: 13px; font-weight: 500; color: #1f2937;">
                        ${escapeHtml(experienceRequired)}
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <td width="50%" valign="top" style="padding-right: 10px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Reference ID
                      </div>
                      <div style="font-size: 12px; font-family: -apple-system, monospace; font-weight: 500; color: #4f46e5;">
                        ${escapeHtml(refCode)}
                      </div>
                    </td>
                    <td width="50%" valign="top" style="padding-left: 10px;">
                      <div style="font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 2px;">
                        Date Submitted
                      </div>
                      <div style="font-size: 12.5px; font-weight: 400; color: #4b5563;">
                        ${escapeHtml(formattedDate)}
                      </div>
                    </td>
                  </tr>
                </table>
              </div>

              <!-- Screening Responses if any -->
              ${screeningSection}

              <!-- Application Progress Timeline -->
              <div style="background-color: #fafafa; border: 1px solid #e5e7eb; border-radius: 10px; padding: 18px 20px; margin-bottom: 24px;">
                <div style="font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: #6b7280; margin-bottom: 14px;">
                  What to Expect Next
                </div>

                <!-- Step 1 (Completed) -->
                <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 12px;">
                  <tr>
                    <td width="28" valign="top">
                      <div style="width: 20px; height: 20px; border-radius: 50%; background-color: #dcfce7; color: #15803d; font-size: 11px; font-weight: 700; text-align: center; line-height: 20px;">✓</div>
                    </td>
                    <td style="padding-left: 8px;">
                      <div style="font-size: 13px; font-weight: 500; color: #111827;">Application Received</div>
                      <div style="font-size: 12px; color: #6b7280; line-height: 1.4; margin-top: 2px;">Your profile and resume are in the employer's dashboard for review.</div>
                    </td>
                  </tr>
                </table>

                <!-- Step 2 (In Progress) -->
                <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 12px;">
                  <tr>
                    <td width="28" valign="top">
                      <div style="width: 20px; height: 20px; border-radius: 50%; background-color: #f3f4f6; color: #6b7280; font-size: 11px; font-weight: 600; text-align: center; line-height: 20px;">2</div>
                    </td>
                    <td style="padding-left: 8px;">
                      <div style="font-size: 13px; font-weight: 500; color: #374151;">Employer Review</div>
                      <div style="font-size: 12px; color: #6b7280; line-height: 1.4; margin-top: 2px;">The recruitment team at ${escapeHtml(cleanCompanyName)} will review your qualifications.</div>
                    </td>
                  </tr>
                </table>

                <!-- Step 3 (Upcoming) -->
                <table width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td width="28" valign="top">
                      <div style="width: 20px; height: 20px; border-radius: 50%; background-color: #f3f4f6; color: #6b7280; font-size: 11px; font-weight: 600; text-align: center; line-height: 20px;">3</div>
                    </td>
                    <td style="padding-left: 8px;">
                      <div style="font-size: 13px; font-weight: 500; color: #374151;">Shortlisting &amp; Interview</div>
                      <div style="font-size: 12px; color: #6b7280; line-height: 1.4; margin-top: 2px;">If shortlisted, you will be contacted directly through CareerFast and email.</div>
                    </td>
                  </tr>
                </table>
              </div>

              <!-- Sleek Modern CTA Button -->
              <div style="text-align: center; margin: 24px 0 18px 0;">
                <a href="${dashboardUrl}" target="_blank" style="display: inline-block; background-color: #2563eb; color: #ffffff !important; text-decoration: none; font-size: 13.5px; font-weight: 500; padding: 11px 28px; border-radius: 6px; letter-spacing: 0.1px;">
                  View Application Status &rarr;
                </a>
                <div style="margin-top: 10px;">
                  <a href="${jobPortalUrl}" target="_blank" style="color: #2563eb; text-decoration: none; font-size: 12.5px; font-weight: 400;">
                    Explore more opportunities &rarr;
                  </a>
                </div>
              </div>

              <!-- Quiet Subtle Pro-Tip -->
              <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 14px; margin-top: 20px;">
                <div style="font-size: 12px; color: #6b7280; line-height: 1.5;">
                  <span style="font-weight: 500; color: #374151;">Tip:</span> Keeping your profile headline, portfolio, and skills updated helps recruiters evaluate your background faster.
                </div>
              </div>

            </div>

            <!-- Footer -->
            <div style="background-color: #ffffff; border-top: 1px solid #f3f4f6; padding: 20px 28px; text-align: center; font-size: 11.5px; color: #9ca3af; line-height: 1.6;">
              <p style="margin: 0 0 4px 0; color: #6b7280; font-weight: 500;">CareerFast &bull; Modern Recruitment Platform</p>
              <p style="margin: 0 0 6px 0;">
                This notification was sent to ${escapeHtml(candidateEmail)} regarding your job application.
              </p>
              <p style="margin: 0; font-size: 11px;">
                &copy; ${currentYear} CareerFast Inc. All rights reserved. &bull;
                <a href="${frontendUrl}" target="_blank" style="color: #6b7280; text-decoration: none;">careerfast.in</a>
              </p>
            </div>

          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>`;

    const attachments = [];
    if (logoAttachment) attachments.push(logoAttachment);
    if (companyLogoAttachment) attachments.push(companyLogoAttachment);

    const mailOptions = {
      from: formatFromAddress(cleanCompanyName ? `${cleanCompanyName} via CareerFast` : "CareerFast Applications"),
      to: candidateEmail,
      subject: subject,
      html: htmlContent,
      attachments: attachments,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[EmailModel] Application confirmation email sent to ${candidateEmail}:`, info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error(`[EmailModel] Error sending application confirmation email to ${candidateEmail}:`, error);
    // Non-blocking return so applicant response is never interrupted
    return { success: false, error: error.message };
  }
};


/**
 * ⚡ Send Naukri-style Job Nvite (Invitation to Apply) to Candidate
 */
const sendJobNviteEmail = async ({
  candidateEmail,
  candidateName = "Candidate",
  recruiterName = "Hiring Lead",
  recruiterEmail = "",
  recruiterPhone = "",
  companyName = "Hiring Partner",
  companyLogo = "",
  jobTitle = "Open Position",
  jobNature = "Full Time",
  location = "Not Specified",
  workplaceType = "Onsite",
  minSalary = "",
  maxSalary = "",
  currency = "₹",
  salaryType = "Per Annum",
  experienceRequired = "",
  skills = [],
  customMessage = "",
  validityDays = 14,
  nviteId = null,
  jobId = null
}) => {
  try {
    const frontendUrl = process.env.FRONTEND_URL || "https://careerfast.in";
    const currentYear = new Date().getFullYear();
    const invitesUrl = `${frontendUrl}/candidate-profile/invites?nviteId=${nviteId || ""}`;
    const jobUrl = jobId ? `${frontendUrl}/job-details/${jobId}` : `${frontendUrl}/jobs`;

    // Format salary display
    let salaryText = "";
    if (minSalary && maxSalary) {
      salaryText = `${currency}${minSalary} - ${currency}${maxSalary} ${salaryType || ""}`.trim();
    } else if (minSalary) {
      salaryText = `${currency}${minSalary}+ ${salaryType || ""}`.trim();
    }

    // Parse skills into array
    let skillsList = [];
    if (Array.isArray(skills)) {
      skillsList = skills;
    } else if (typeof skills === "string") {
      try {
        const parsed = JSON.parse(skills);
        skillsList = Array.isArray(parsed) ? parsed : skills.split(",");
      } catch (e) {
        skillsList = skills.split(",");
      }
    }
    skillsList = skillsList.map((s) => String(s).trim()).filter(Boolean).slice(0, 5);

    // Compute initials for recruiter avatar
    const recruiterInitials = (recruiterName || companyName || "HR")
      .split(" ")
      .filter(Boolean)
      .map((part) => part[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "HR";

    // Assets setup
    const logoPath = path.join(__dirname, "../assets/careerfast-logo.png");
    let logoAttachment = null;
    let logoSrc = "https://careerfast.in/favicon.png";

    if (fs.existsSync(logoPath)) {
      logoAttachment = {
        filename: "careerfast-logo.png",
        path: logoPath,
        cid: "careerfastlogo",
      };
      logoSrc = "cid:careerfastlogo";
    }

    const emailSubject = `⚡ Job C-fast: ${jobTitle} at ${companyName || "Top Employer"}`;

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${emailSubject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b; -webkit-font-smoothing: antialiased;">
  <div style="width: 100%; background-color: #f1f5f9; padding: 32px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>
        <td align="center">
          <div style="max-width: 620px; margin: 0 auto; background-color: #ffffff; border-radius: 20px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 16px 36px -8px rgba(15, 23, 42, 0.08);">
            
            <div style="height: 6px; background: linear-gradient(90deg, #7c3aed 0%, #4f46e5 50%, #2563eb 100%);"></div>

            <div style="padding: 24px 32px 20px 32px; background-color: #ffffff; border-bottom: 1px solid #f1f5f9;">
              <table width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td valign="middle" align="left">
                    <a href="${frontendUrl}" target="_blank" style="text-decoration: none; display: inline-block;">
                      <img src="${logoSrc}" alt="CareerFast Logo" style="max-height: 40px; height: 36px; width: auto; display: block; border: 0; object-fit: contain;" />
                    </a>
                  </td>
                  <td valign="middle" align="right">
                    <div style="display: inline-block; background: linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%); color: #ffffff; font-size: 11px; font-weight: 800; letter-spacing: 0.6px; text-transform: uppercase; padding: 6px 14px; border-radius: 9999px; box-shadow: 0 2px 8px rgba(124, 58, 237, 0.25);">
                      ⚡ JOB C-FAST
                    </div>
                  </td>
                </tr>
              </table>
            </div>

            <div style="background: linear-gradient(180deg, #faf5ff 0%, #ffffff 100%); padding: 28px 32px 20px 32px; border-bottom: 1px solid #f3e8ff;">
              <div style="font-size: 13px; font-weight: 700; color: #7c3aed; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 6px;">
                Direct Recruiter Invitation
              </div>
              <h1 style="font-size: 22px; font-weight: 800; color: #0f172a; margin: 0 0 10px 0; line-height: 1.35;">
                Hello ${candidateName}, you've received a Job C-fast!
              </h1>
              <p style="font-size: 14.5px; line-height: 1.6; color: #475569; margin: 0;">
                <strong>${recruiterName}</strong> from <strong>${companyName}</strong> reviewed your CareerFast profile and found your background to be a strong match for an open role.
              </p>
            </div>

            <div style="padding: 24px 32px;">
              <div style="background: #ffffff; border: 2px solid #e0e7ff; border-radius: 16px; padding: 22px; box-shadow: 0 8px 20px -4px rgba(79, 70, 229, 0.08); margin-bottom: 22px;">
                
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                  <span style="font-size: 12px; font-weight: 700; color: #4f46e5; text-transform: uppercase; letter-spacing: 0.5px;">
                    🎯 Opportunity Overview
                  </span>
                  <span style="font-size: 12px; font-weight: 600; color: #64748b; background: #f1f5f9; padding: 3px 8px; border-radius: 6px;">
                    ${jobNature}
                  </span>
                </div>

                <h2 style="font-size: 20px; font-weight: 800; color: #1e1b4b; margin: 0 0 4px 0;">
                  ${jobTitle}
                </h2>
                <div style="font-size: 15px; font-weight: 600; color: #475569; margin-bottom: 14px;">
                  🏢 ${companyName}
                </div>

                <table width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 14px; font-size: 13.5px; color: #334155;">
                  <tr>
                    <td style="padding: 6px 0; width: 50%;">
                      <strong>📍 Location:</strong> ${location} ${workplaceType ? "(" + workplaceType + ")" : ""}
                    </td>
                    <td style="padding: 6px 0; width: 50%;">
                      <strong>💼 Experience:</strong> ${experienceRequired || "Any Experience"}
                    </td>
                  </tr>
                  ${salaryText ? `
                  <tr>
                    <td colspan="2" style="padding: 6px 0;">
                      <strong>💰 Compensation:</strong> <span style="color: #059669; font-weight: 700;">${salaryText}</span>
                    </td>
                  </tr>` : ""}
                </table>

                ${skillsList.length > 0 ? `
                <div style="padding-top: 10px; border-top: 1px dashed #e2e8f0;">
                  <div style="font-size: 12px; font-weight: 700; color: #64748b; margin-bottom: 6px; text-transform: uppercase;">
                    Key Required Skills:
                  </div>
                  <div>
                    ${skillsList.map((skill) => `
                      <span style="display: inline-block; background-color: #ede9fe; color: #6d28d9; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 6px; margin: 2px 4px 2px 0;">
                        ${skill}
                      </span>
                    `).join("")}
                  </div>
                </div>` : ""}

              </div>

              ${customMessage ? `
              <div style="background-color: #f8fafc; border-left: 4px solid #7c3aed; border-radius: 0 12px 12px 0; padding: 16px 20px; margin-bottom: 24px;">
                <div style="font-size: 12px; font-weight: 700; color: #7c3aed; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px;">
                  Personal Message from ${recruiterName}:
                </div>
                <div style="font-size: 14.5px; line-height: 1.65; color: #1e293b; white-space: pre-wrap; font-style: italic;">
                  "${customMessage}"
                </div>
              </div>` : ""}

              <div style="background-color: #fffbeb; border: 1px solid #fef3c7; border-radius: 10px; padding: 12px 16px; margin-bottom: 24px;">
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="24" valign="top" style="font-size: 16px;">⏳</td>
                    <td style="font-size: 13px; color: #92400e; line-height: 1.5; padding-left: 8px;">
                      <strong>Invitation Validity:</strong> This C-fast invite is valid for <strong>${validityDays} days</strong>. Please accept or decline to notify the recruiter of your interest.
                    </td>
                  </tr>
                </table>
              </div>

              <div style="text-align: center; margin: 16px 0 28px 0;">
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center">
                      <a href="${invitesUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%); color: #ffffff !important; text-decoration: none; font-size: 15.5px; font-weight: 700; padding: 15px 38px; border-radius: 12px; box-shadow: 0 6px 18px rgba(124, 58, 237, 0.35); letter-spacing: 0.3px;">
                        ⚡ Review & Accept C-fast &rarr;
                      </a>
                    </td>
                  </tr>
                  ${jobId ? `
                  <tr>
                    <td align="center" style="padding-top: 12px;">
                      <a href="${jobUrl}" target="_blank" style="font-size: 13px; color: #6366f1; text-decoration: underline; font-weight: 600;">
                        Or view complete job posting & requirements
                      </a>
                    </td>
                  </tr>` : ""}
                </table>
              </div>

              <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px 20px; margin-bottom: 20px;">
                <table width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="48" valign="middle" align="left">
                      <div style="width: 44px; height: 44px; border-radius: 50%; background: linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-align: center; line-height: 44px; display: inline-block;">
                        ${recruiterInitials}
                      </div>
                    </td>
                    <td valign="middle" style="padding-left: 14px;">
                      <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: #64748b;">
                        Sent By Recruiter
                      </div>
                      <div style="font-size: 15px; font-weight: 700; color: #0f172a;">
                        ${recruiterName}
                        <span style="display: inline-block; background-color: #dcfce7; color: #15803d; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 9999px; margin-left: 4px;">
                          ✓ Verified
                        </span>
                      </div>
                      <div style="font-size: 13px; color: #64748b;">
                        ${companyName}
                        ${recruiterEmail ? ` &bull; <a href="mailto:${recruiterEmail}" style="color: #4f46e5; text-decoration: none;">${recruiterEmail}</a>` : ""}
                        ${recruiterPhone ? ` &bull; <span>${recruiterPhone}</span>` : ""}
                      </div>
                    </td>
                  </tr>
                </table>
              </div>

              <div style="background-color: #f8fafc; border-radius: 10px; padding: 12px 16px; border: 1px solid #e2e8f0; margin-bottom: 12px;">
                <table cellpadding="0" cellspacing="0" border="0" width="100%">
                  <tr>
                    <td width="20" valign="top" style="font-size: 13px;">🛡️</td>
                    <td style="font-size: 12px; color: #64748b; line-height: 1.5; padding-left: 8px;">
                      <strong style="color: #334155;">CareerFast C-fast Guarantee:</strong> This job invitation was generated directly through the verified CareerFast Recruiter Portal. No recruiter will ever ask for payment or sensitive banking credentials.
                    </td>
                  </tr>
                </table>
              </div>

            </div>

            <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.6;">
              <p style="margin: 0 0 4px 0; font-weight: 600; color: #64748b;">CareerFast &bull; The Modern Recruitment Platform</p>
              <p style="margin: 0 0 6px 0; font-size: 11.5px; color: #94a3b8;">
                This C-fast invite was delivered to ${candidateEmail}. To manage your job invitation preferences, visit your CareerFast Candidate Dashboard.
              </p>
              <p style="margin: 0; font-size: 11px; color: #94a3b8;">
                &copy; ${currentYear} CareerFast Inc. All rights reserved. &bull;
                <a href="${frontendUrl}" target="_blank" style="color: #7c3aed; text-decoration: none;">careerfast.in</a>
              </p>
            </div>

          </div>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>
    `;

    const mailOptions = {
      from: formatFromAddress(`${companyName || recruiterName || "CareerFast"} (via CareerFast C-fast)`),
      replyTo: recruiterEmail || undefined,
      to: candidateEmail,
      subject: emailSubject,
      html: htmlContent,
      attachments: logoAttachment ? [logoAttachment] : [],
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[EmailModel] Job Nvite email sent to ${candidateEmail}:`, info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error(`[EmailModel] Error sending Job Nvite email to ${candidateEmail}:`, error);
    return { success: false, error: error.message };
  }
};

const getCareerFastLogo = () => {
  const primaryLogoPath = path.resolve(__dirname, "../assets/careerfastlogofinal.png");
  const fallbackLogoPath = path.resolve(__dirname, "../../careerfast-frontend/src/images/careerfastlogofinal.png");

  if (fs.existsSync(primaryLogoPath)) {
    return {
      logoAttachment: {
        filename: "careerfast-logo.png",
        path: primaryLogoPath,
        cid: "careerfastlogo",
      },
      logoSrc: "cid:careerfastlogo",
    };
  }
  if (fs.existsSync(fallbackLogoPath)) {
    return {
      logoAttachment: {
        filename: "careerfast-logo.png",
        path: fallbackLogoPath,
        cid: "careerfastlogo",
      },
      logoSrc: "cid:careerfastlogo",
    };
  }
  return {
    logoAttachment: null,
    logoSrc: "https://careerfast.in/_next/static/media/careerfastlogofinal.0nplzw.k4hsr8.png",
  };
};

/**
 * Send a branded welcome / profile onboarding email to bulk-uploaded job seekers
 * with login credentials (for new accounts), profile snapshot, and CareerFast CTA.
 */
const sendBulkCandidateWelcomeEmail = async ({
  email,
  first_name = "",
  last_name = "",
  password = null,
  headline = "",
  location = "",
  experience = "",
  education = "",
  skills = [],
  profileCompletion = null,
  isUpdate = false,
  mode = null,
}) => {
  try {
    if (!email || String(email).endsWith("@careerfast.local")) {
      return { success: false, skipped: true, error: "Invalid or placeholder email" };
    }

    const emailMode = mode || (isUpdate ? "updated" : "new");
    const isNewAccount = emailMode === "new";
    const isExistingOnly = emailMode === "existing";

    const firstName = String(first_name || "").trim() || "Candidate";
    const fullName = `${first_name || ""} ${last_name || ""}`.trim() || "Candidate";
    const frontendUrl = (process.env.FRONTEND_URL || "https://www.careerfast.in").replace(/\/+$/, "");
    const loginUrl = `${frontendUrl}/login`;
    const jobsUrl = `${frontendUrl}/jobs`;
    const currentYear = new Date().getFullYear();
    const { logoAttachment, logoSrc } = getCareerFastLogo();

    const safeFullName = escapeHtml(fullName);
    const safeFirstName = escapeHtml(firstName);
    const safeEmail = escapeHtml(email);
    const safeHeadline = escapeHtml(headline);
    const safeLocation = escapeHtml(location);
    const safeExperience = escapeHtml(experience);
    const safeEducation = escapeHtml(education);
    const safePassword = password ? escapeHtml(password) : "";
    const skillList = Array.isArray(skills)
      ? skills.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 6)
      : [];

    const hasNumericCompletion =
      profileCompletion !== null &&
      profileCompletion !== undefined &&
      !Number.isNaN(Number(profileCompletion));
    const completionPct = hasNumericCompletion
      ? Math.min(100, Math.max(10, Math.round(Number(profileCompletion))))
      : 65;
    const isProfileFull = completionPct >= 100;
    const remainingPct = Math.max(0, 100 - completionPct);
    const brandPurple = "#6800ad";
    const brandOrange = "#fe7300";
    const barColor = isProfileFull ? "#059669" : brandPurple;

    const subject = isExistingOnly
      ? `${firstName}, Complete Your Profile 100% to Get More Job Opportunities on CareerFast`
      : isNewAccount
        ? `Welcome to CareerFast, ${firstName}! Complete Your Profile 100% for Top Job Vacancies`
        : `${firstName}, Reach 100% Profile Completion to Unlock More Job Vacancies on CareerFast`;

    const eyebrowText = isNewAccount
      ? "CANDIDATE ACCOUNT ACTIVATED"
      : "JOB VACANCIES • PROFILE STRENGTH";

    const headingText = isNewAccount
      ? `Welcome to CareerFast, ${safeFirstName}`
      : `Get more interview calls, ${safeFirstName}`;

    const introText = isExistingOnly
      ? `Recruiters are actively hiring for new job vacancies matching your background on <strong>CareerFast</strong>. Completing your profile to <strong>100%</strong> places you higher in recruiter searches and unlocks more job opportunities.`
      : isNewAccount
        ? `Your candidate account is live on <strong>CareerFast</strong>. Hiring teams are actively reviewing candidates for new job vacancies—complete your profile to <strong>100%</strong> to get shortlisted faster.`
        : `Your <strong>CareerFast</strong> profile has been updated for active job vacancies. Bring your profile to <strong>100% completion</strong> to maximize recruiter visibility and interview calls.`;

    const profileRows = [
      safeHeadline ? { label: "Profile Headline", value: safeHeadline } : null,
      safeExperience ? { label: "Experience", value: safeExperience } : null,
      safeEducation ? { label: "Education", value: safeEducation } : null,
      safeLocation ? { label: "Location", value: safeLocation } : null,
    ].filter(Boolean);

    const profileSnapshotHtml =
      profileRows.length > 0 || skillList.length > 0
        ? `
              <!-- Candidate Summary Table -->
              <tr>
                <td style="padding: 0 32px 24px 32px;">
                  <div style="border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #f9fafb; padding: 11px 18px; border-bottom: 1px solid #e5e7eb; font-size: 12px; font-weight: 700; color: #374151; text-transform: uppercase; letter-spacing: 0.6px;">
                      Your Profile Summary
                    </div>
                    <div style="padding: 6px 18px 14px 18px;">
                      ${
                        profileRows.length > 0
                          ? `<table width="100%" cellspacing="0" cellpadding="0" style="font-size: 13.5px; border-collapse: collapse;">
                        ${profileRows
                          .map(
                            (row, idx) => `
                        <tr>
                          <td style="color: #6b7280; padding: 9px 0; width: 34%; vertical-align: top; ${idx < profileRows.length - 1 || skillList.length > 0 ? "border-bottom: 1px solid #f3f4f6;" : ""}">${row.label}</td>
                          <td align="right" style="color: #111827; font-weight: 600; padding: 9px 0; vertical-align: top; ${idx < profileRows.length - 1 || skillList.length > 0 ? "border-bottom: 1px solid #f3f4f6;" : ""}">${row.value}</td>
                        </tr>`
                          )
                          .join("")}
                      </table>`
                          : ""
                      }
                      ${
                        skillList.length > 0
                          ? `<div style="padding-top: 10px;">
                        <div style="font-size: 12px; color: #6b7280; font-weight: 600; margin-bottom: 8px;">Key Skills</div>
                        <div>
                          ${skillList
                            .map(
                              (sk) =>
                                `<span style="display: inline-block; background-color: #f3f4f6; color: #1f2937; border: 1px solid #e5e7eb; font-size: 12px; font-weight: 500; padding: 3px 10px; border-radius: 4px; margin: 0 6px 6px 0;">${escapeHtml(sk)}</span>`
                            )
                            .join("")}
                        </div>
                      </div>`
                          : ""
                      }
                    </div>
                  </div>
                </td>
              </tr>`
        : "";

    const credentialsHtml =
      isNewAccount && safePassword
        ? `
              <!-- Account Sign-In Details -->
              <tr>
                <td style="padding: 0 32px 24px 32px;">
                  <div style="border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #f9fafb; padding: 11px 18px; border-bottom: 1px solid #e5e7eb; font-size: 12px; font-weight: 700; color: #374151; text-transform: uppercase; letter-spacing: 0.6px;">
                      Account Sign-In Credentials
                    </div>
                    <div style="padding: 8px 18px 14px 18px;">
                      <table width="100%" cellspacing="0" cellpadding="0" style="font-size: 13.5px; border-collapse: collapse;">
                        <tr>
                          <td style="color: #6b7280; padding: 8px 0; width: 38%; border-bottom: 1px solid #f3f4f6;">Candidate Name</td>
                          <td align="right" style="color: #111827; font-weight: 600; padding: 8px 0; border-bottom: 1px solid #f3f4f6;">${safeFullName}</td>
                        </tr>
                        <tr>
                          <td style="color: #6b7280; padding: 8px 0; border-bottom: 1px solid #f3f4f6;">Login Email</td>
                          <td align="right" style="color: #111827; font-weight: 600; padding: 8px 0; border-bottom: 1px solid #f3f4f6; word-break: break-all;">${safeEmail}</td>
                        </tr>
                        <tr>
                          <td style="color: #6b7280; padding: 8px 0; border-bottom: 1px solid #f3f4f6;">Temporary Password</td>
                          <td align="right" style="padding: 8px 0; border-bottom: 1px solid #f3f4f6;">
                            <span style="display: inline-block; background-color: #f3f4f6; color: #111827; border: 1px solid #d1d5db; font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: 13px; font-weight: 700; padding: 3px 9px; border-radius: 4px;">${safePassword}</span>
                          </td>
                        </tr>
                        <tr>
                          <td style="color: #6b7280; padding: 8px 0;">Sign-In URL</td>
                          <td align="right" style="padding: 8px 0;">
                            <a href="${loginUrl}" target="_blank" style="color: ${brandPurple}; font-weight: 600; text-decoration: none;">${loginUrl}</a>
                          </td>
                        </tr>
                      </table>
                      <div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid #f3f4f6; font-size: 12px; color: #6b7280; line-height: 1.5;">
                        For account security, please change your temporary password after signing in.
                      </div>
                    </div>
                  </div>
                </td>
              </tr>`
        : "";

    const emailFontFamily = "'Inter', 'Roboto', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
    body, table, td, p, a, h1, div {
      font-family: ${emailFontFamily};
    }
  </style>
  <!--[if mso]>
  <style type="text/css">
    body, table, td, p, a, h1, div {
      font-family: 'Segoe UI', Arial, sans-serif !important;
    }
  </style>
  <![endif]-->
</head>
<body style="margin: 0; padding: 0; background-color: #f3f4f6; font-family: ${emailFontFamily}; color: #111827; -webkit-font-smoothing: antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f3f4f6; padding: 28px 12px; font-family: ${emailFontFamily};">
    <tr>
      <td align="center" style="font-family: ${emailFontFamily};">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; font-family: ${emailFontFamily};">
          <!-- Top Brand Accent -->
          <tr>
            <td style="height: 4px; background-color: ${brandPurple}; background: linear-gradient(90deg, ${brandPurple} 0%, ${brandPurple} 62%, ${brandOrange} 100%); font-size: 0; line-height: 0;">&nbsp;</td>
          </tr>

          <!-- Header Bar -->
          <tr>
            <td style="padding: 18px 32px; border-bottom: 1px solid #e5e7eb; background-color: #ffffff;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="left" valign="middle">
                    <img src="${logoSrc}" alt="CareerFast" style="max-height: 36px; max-width: 170px; height: auto; width: auto; display: block;" />
                  </td>
                  <td align="right" valign="middle">
                    <a href="${jobsUrl}" target="_blank" style="font-size: 13px; font-weight: 600; color: ${brandPurple}; text-decoration: none;">
                      Explore Jobs &rarr;
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Hero Section (Left-Aligned, Immediate CTA) -->
          <tr>
            <td style="padding: 28px 32px 24px 32px; text-align: left; font-family: ${emailFontFamily};">
              <div style="font-size: 11px; font-weight: 700; color: ${brandOrange}; text-transform: uppercase; letter-spacing: 0.9px; margin-bottom: 8px;">
                ${eyebrowText}
              </div>
              <h1 style="font-size: 22px; font-weight: 700; color: #111827; margin: 0 0 12px 0; line-height: 1.3;">
                ${headingText}
              </h1>
              <p style="font-size: 14.5px; line-height: 1.6; color: #374151; margin: 0 0 22px 0;">
                ${introText}
              </p>

              <!-- Primary & Secondary CTA Buttons -->
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="padding-right: 12px; padding-bottom: 6px;">
                    <a href="${loginUrl}" target="_blank" style="display: inline-block; background-color: ${brandPurple}; color: #ffffff !important; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 22px; border-radius: 6px;">
                      Complete Profile to 100%
                    </a>
                  </td>
                  <td style="padding-bottom: 6px;">
                    <a href="${jobsUrl}" target="_blank" style="display: inline-block; background-color: #ffffff; color: ${brandPurple} !important; text-decoration: none; font-size: 14px; font-weight: 600; padding: 11px 18px; border-radius: 6px; border: 1px solid #d8b4fe;">
                      View Job Vacancies
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Profile Strength Meter Card -->
          <tr>
            <td style="padding: 0 32px 24px 32px; font-family: ${emailFontFamily};">
              <div style="background-color: #faf5ff; border: 1px solid #e9d5ff; border-radius: 8px; padding: 18px 20px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom: 10px;">
                  <tr>
                    <td style="font-size: 14px; font-weight: 700; color: #111827;">
                      Your Profile Strength
                    </td>
                    <td align="right" style="font-size: 14px; font-weight: 700; color: ${barColor};">
                      ${completionPct}% Complete
                    </td>
                  </tr>
                </table>

                <!-- Proportional Progress Bar -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #e9d5ff; border-radius: 9999px; height: 8px; overflow: hidden; margin-bottom: 12px;">
                  <tr>
                    <td width="${completionPct}%" style="background-color: ${barColor}; height: 8px; font-size: 0; line-height: 0;">&nbsp;</td>
                    ${remainingPct > 0 ? `<td width="${remainingPct}%" style="height: 8px; font-size: 0; line-height: 0;">&nbsp;</td>` : ""}
                  </tr>
                </table>

                <p style="font-size: 13px; color: #4b5563; line-height: 1.55; margin: 0 0 12px 0;">
                  ${
                    isProfileFull
                      ? `Your profile is at <strong>100%</strong>. Keep your resume and skills updated to continue ranking at the top of recruiter searches.`
                      : `You are <strong>${remainingPct}% away from a 100% complete profile</strong>. Complete the sections below to match with more job vacancies:`
                  }
                </p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 12.5px; color: #1f2937;">
                  <tr>
                    <td width="50%" style="padding: 4px 8px 4px 0;">&bull; Upload Latest Resume</td>
                    <td width="50%" style="padding: 4px 0;">&bull; Verify Key Skills &amp; Headline</td>
                  </tr>
                  <tr>
                    <td width="50%" style="padding: 4px 8px 4px 0;">&bull; Add Preferred Role &amp; Salary</td>
                    <td width="50%" style="padding: 4px 0;">&bull; Set Location &amp; Notice Period</td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>

          <!-- Impact Metrics Strip -->
          <tr>
            <td style="padding: 0 32px 24px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border: 1px solid #e5e7eb; border-radius: 8px; border-collapse: separate;">
                <tr>
                  <td width="33%" align="center" style="padding: 14px 10px; border-right: 1px solid #e5e7eb; vertical-align: top;">
                    <div style="font-size: 16px; font-weight: 700; color: ${brandPurple}; margin-bottom: 3px;">3x More Views</div>
                    <div style="font-size: 12px; color: #6b7280; line-height: 1.4;">Higher visibility in recruiter searches</div>
                  </td>
                  <td width="34%" align="center" style="padding: 14px 10px; border-right: 1px solid #e5e7eb; vertical-align: top;">
                    <div style="font-size: 16px; font-weight: 700; color: ${brandOrange}; margin-bottom: 3px;">Priority Match</div>
                    <div style="font-size: 12px; color: #6b7280; line-height: 1.4;">Matched first for new job vacancies</div>
                  </td>
                  <td width="33%" align="center" style="padding: 14px 10px; vertical-align: top;">
                    <div style="font-size: 16px; font-weight: 700; color: ${brandPurple}; margin-bottom: 3px;">1-Click Apply</div>
                    <div style="font-size: 12px; color: #6b7280; line-height: 1.4;">Fast applications &amp; live status tracking</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${credentialsHtml}
          ${profileSnapshotHtml}

          <!-- Footer -->
          <tr>
            <td style="background-color: #f9fafb; border-top: 1px solid #e5e7eb; padding: 20px 32px; text-align: left; font-size: 12px; color: #6b7280; line-height: 1.6; font-family: ${emailFontFamily};">
              <p style="margin: 0 0 6px 0; color: #374151; font-weight: 600;">
                CareerFast &bull; Hiring &amp; Career Discovery Platform
              </p>
              <p style="margin: 0 0 6px 0;">
                This email was sent to <span style="color: #111827;">${safeEmail}</span> because your candidate profile is active on CareerFast. Need help? Write to
                <a href="mailto:careerfastcontact@gmail.com" style="color: ${brandPurple}; text-decoration: none;">careerfastcontact@gmail.com</a>.
              </p>
              <p style="margin: 0; font-size: 11.5px; color: #9ca3af;">
                &copy; ${currentYear} CareerFast Inc. All rights reserved. &nbsp;|&nbsp;
                <a href="${jobsUrl}" target="_blank" style="color: ${brandPurple}; text-decoration: none;">Browse Vacancies</a> &nbsp;|&nbsp;
                <a href="${loginUrl}" target="_blank" style="color: ${brandPurple}; text-decoration: none;">Sign In</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast"),
      to: email,
      subject,
      html: htmlContent,
      attachments: logoAttachment ? [logoAttachment] : [],
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[EmailModel] Bulk candidate welcome email sent to ${email}:`, info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    const errMsg = error?.message || "";
    const quotaExceeded = /550.*5\.4\.5|daily.*quota|sending.*limit|421.*4\.7\.0|throttling.*failure|maximum sending rate|daily message quota/i.test(errMsg);
    console.error(`[EmailModel] Error sending bulk candidate welcome email to ${email}:`, errMsg);
    return { success: false, quotaExceeded, error: errMsg };
  }
};

const sendWebsiteLeadEmail = async (leadData = {}) => {
  try {
    const {
      name = "",
      phone = "",
      email = "",
      course = "",
      comments = "",
      location = "",
      training = "",
      domain_origin = "careerfast.in",
      corporate_training = "No",
    } = leadData;

    const recipient = process.env.LEAD_NOTIFY_EMAIL || "careerfastcontact@gmail.com";
    const safeCourse = escapeHtml(course || "Course Counselling Enquiry");
    const safeName = escapeHtml(name || "Not provided");
    const safePhone = escapeHtml(phone || "Not provided");
    const safeEmail = escapeHtml(email || "Not provided");
    const safeTraining = escapeHtml(training || "Not specified");
    const safeLocation = escapeHtml(location || "Not specified");
    const safeCorporate = escapeHtml(corporate_training || "No");
    const safeDomain = escapeHtml(domain_origin || "careerfast.in");
    const safeComments = escapeHtml(comments || "No message provided");
    const submittedAt = new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });

    const subject = `New Website Lead (${domain_origin || "careerfast.in"}) - ${course || name || "Course Enquiry"}`;
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #1e293b; background: #f8fafc; margin: 0; padding: 20px; }
          .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0; }
          .header { background: linear-gradient(135deg, #f97316 0%, #ea580c 100%); color: #ffffff; padding: 22px 24px; }
          .header h2 { margin: 0; font-size: 20px; }
          .content { padding: 24px; }
          table { width: 100%; border-collapse: collapse; margin-top: 10px; }
          td { padding: 10px 8px; border-bottom: 1px solid #e2e8f0; font-size: 14px; vertical-align: top; }
          td.label { width: 170px; font-weight: 700; color: #475569; }
          .message-box { background: #fff7ed; border-left: 4px solid #f97316; padding: 12px 14px; border-radius: 4px; margin-top: 16px; white-space: pre-wrap; font-size: 14px; }
          .footer { background: #f8fafc; padding: 14px 24px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h2>New Course Counselling / Callback Lead</h2>
          </div>
          <div class="content">
            <p style="margin-top: 0;">A new enquiry was submitted on <strong>${safeDomain}</strong>.</p>
            <table>
              <tr><td class="label">Name</td><td>${safeName}</td></tr>
              <tr><td class="label">Phone</td><td>${safePhone}</td></tr>
              <tr><td class="label">Email</td><td>${safeEmail}</td></tr>
              <tr><td class="label">Course</td><td>${safeCourse}</td></tr>
              <tr><td class="label">Training Mode</td><td>${safeTraining}</td></tr>
              <tr><td class="label">Location</td><td>${safeLocation}</td></tr>
              <tr><td class="label">Corporate Training</td><td>${safeCorporate}</td></tr>
              <tr><td class="label">Domain Origin</td><td>${safeDomain}</td></tr>
              <tr><td class="label">Submitted At</td><td>${escapeHtml(submittedAt)} IST</td></tr>
            </table>
            <div class="message-box"><strong>Comments / Message:</strong><br/>${safeComments}</div>
          </div>
          <div class="footer">
            CareerFast Lead Notification &bull; Sent to ${escapeHtml(recipient)}
          </div>
        </div>
      </body>
      </html>
    `;

    const mailOptions = {
      from: formatFromAddress("CareerFast Leads"),
      replyTo: email && email.includes("@") ? email : undefined,
      to: recipient,
      subject,
      html: htmlContent,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[EmailModel] Website lead email sent to ${recipient}:`, info?.messageId);
    return { success: true, messageId: info?.messageId };
  } catch (error) {
    console.error("[EmailModel] Error sending website lead email:", error);
    return { success: false, error: error.message };
  }
};

const buildOtpEmailHtml = ({ heading, intro, otp, accentColor = "#5f2eea", firstName = "" }) => {
  const greetingName = firstName && String(firstName).trim() ? String(firstName).trim() : "Candidate";
  return `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
        <h2 style="color: ${accentColor}; margin-top: 0;">${heading}</h2>
        <p style="font-size: 15px; color: #334155;">Hello <strong>${greetingName}</strong>,</p>
        <p style="font-size: 14px; color: #475569;">${intro}</p>
        <div style="margin: 24px 0; text-align: center;">
          <span style="display: inline-block; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: ${accentColor}; background: #f5f3ff; border: 1px solid #c7d2fe; padding: 12px 28px; border-radius: 10px;">
            ${otp}
          </span>
        </div>
        <p style="font-size: 13px; color: #64748b; margin-bottom: 0;">This code is valid for 5 minutes. If you did not request this, please ignore this email.</p>
      </div>
    `;
};

const sendApplyOtpEmail = async ({ email, otp, firstName = "" }) => {
  const mailOptions = {
    from: formatFromAddress("CareerFast Security"),
    to: email,
    subject: "Your CareerFast Verification OTP",
    text: `Your CareerFast verification OTP is ${otp}. Valid for 5 minutes.`,
    html: buildOtpEmailHtml({
      heading: "CareerFast Email Verification",
      intro: "Use the following 6-digit One-Time Password (OTP) to continue to CareerFast:",
      otp,
      accentColor: "#5f2eea",
      firstName,
    }),
  };
  return transporter.sendMail(mailOptions);
};

const sendLoginOtpEmail = async ({ email, otp, firstName = "" }) => {
  const mailOptions = {
    from: formatFromAddress("CareerFast Security"),
    to: email,
    subject: "Your CareerFast Login OTP",
    text: `Your CareerFast login OTP is ${otp}. Valid for 5 minutes.`,
    html: buildOtpEmailHtml({
      heading: "CareerFast Login Verification",
      intro: "Use the following 6-digit One-Time Password (OTP) to securely sign in to your CareerFast account:",
      otp,
      accentColor: "#4f46e5",
      firstName,
    }),
  };
  return transporter.sendMail(mailOptions);
};

const sendTestEmail = async (toEmail) => {
  const mailOptions = {
    from: formatFromAddress("CareerFast"),
    to: toEmail,
    subject: "CareerFast Amazon SES SMTP Test",
    text: `CareerFast SMTP test succeeded via ${smtpHost}:${smtpPort} at ${new Date().toISOString()}.`,
    html: `<p>CareerFast SMTP test succeeded via <strong>${smtpHost}:${smtpPort}</strong> at ${new Date().toISOString()}.</p>`,
  };
  return transporter.sendMail(mailOptions);
};

const closeEmailTransport = () => {
  if (typeof transporter.close === "function") {
    transporter.close();
  }
};

module.exports = {
  verifyEmailTransport,
  closeEmailTransport,
  getSenderEmail,
  sendTestEmail,
  sendApplyOtpEmail,
  sendLoginOtpEmail,
  sendJobNviteEmail,
  sendVerificationEmail,
  verifyOTP,
  VerifyEmail,
  sendApplicationStatusEmail,
  sendApplicationConfirmationEmail,
  sendCompetitionRegistrationEmail,
  sendMentorQueryEmail,
  sendWebsiteLeadEmail,
  sendTeamMemberInviteEmail,
  sendCandidateWelcomeEmail,
  sendBulkCandidateWelcomeEmail,
  sendCandidateDirectEmail,
  sendRecruiterWelcomeEmail,
  isResetAuthorized,
  consumeResetAuthorization,
};

