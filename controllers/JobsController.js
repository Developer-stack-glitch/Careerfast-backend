const JobsModel = require("../models/JobsModel");
const { response, request } = require("express");
const cities = require("cities");
const admin = require("../config/firebase");
const pool = require("../config/dbConfig");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const UserModel = require("../models/UserModel");
const EmailModel = require("../models/EmailModel");
const SubRecruiterModel = require("../models/SubRecruiterModel");

const createJobPreviewToken = (jobId) => {
  if (!jobId || !process.env.JWT_SECRET) return "";
  const key = crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`job_preview_${jobId}`)
    .digest("hex");
  return Buffer.from(JSON.stringify({ id: Number(jobId), key })).toString("base64url");
};

const verifyJobPreviewToken = (jobId, token, authHeader) => {
  if (!jobId || !process.env.JWT_SECRET) return false;

  const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;
  const candidates = [];
  if (token) candidates.push(token);
  if (bearerToken && bearerToken !== token) candidates.push(bearerToken);

  for (const tokenToVerify of candidates) {
    // 1. Check if token is a valid admin/recruiter JWT
    try {
      const decoded = jwt.verify(tokenToVerify, process.env.JWT_SECRET, { algorithms: ["HS256"] });
      if (decoded && decoded.id) {
        return true;
      }
    } catch (_) { }

    // 2. Check if token is an HMAC-SHA256 signed preview token
    try {
      let decodedStr = '';
      try {
        decodedStr = Buffer.from(tokenToVerify, 'base64url').toString('utf8');
      } catch (_) {
        try {
          decodedStr = Buffer.from(tokenToVerify, 'base64').toString('utf8');
        } catch (_) { }
      }

      if (decodedStr) {
        const parsed = JSON.parse(decodedStr);
        if (parsed && Number(parsed.id) === Number(jobId) && typeof parsed.key === 'string') {
          const expectedHex = crypto
            .createHmac('sha256', process.env.JWT_SECRET)
            .update(`job_preview_${jobId}`)
            .digest('hex');
          const a = Buffer.from(parsed.key, 'utf8');
          const b = Buffer.from(expectedHex, 'utf8');
          if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
            return true;
          }
        }
      }
    } catch (_) { }
  }

  return false;
};

const cleanExpReqItem = (item) => {
  if (!item) return "";
  const str = String(item).trim();
  if (/^0\s*[-–—to]\s*0(\s*(?:yrs|years?))?$/i.test(str) || str === "0" || str.toLowerCase() === "0 years" || str.toLowerCase() === "0 year") {
    return "Fresher";
  }
  const sameMatch = str.match(/^(\d+)\s*[-–—to]\s*\1\s*(?:yrs|years?)?$/i);
  if (sameMatch) {
    const n = Number(sameMatch[1]);
    if (n === 0) return "Fresher";
    return `${n} Year${n !== 1 ? 's' : ''}`;
  }
  const rangeMatch = str.match(/^(\d+)\s*[-–—to]\s*(\d+)\s*(?:yrs|years?)?$/i);
  if (rangeMatch) {
    const min = Number(rangeMatch[1]);
    const max = Number(rangeMatch[2]);
    if (min === 0 && max === 0) return "Fresher";
    if (min === max) return `${min} Year${min !== 1 ? 's' : ''}`;
    return `${min}-${max} Years`;
  }
  const singleMatch = str.match(/^(\d+)\s*(?:yrs|years?)?$/i);
  if (singleMatch) {
    const n = Number(singleMatch[1]);
    if (n === 0) return "Fresher";
    return `${n} Year${n !== 1 ? 's' : ''}`;
  }
  return str;
};

const insertJobNature = async (request, response) => {
  const { nature_name } = request.body;
  try {
    const result = await JobsModel.insertJobNature(nature_name);
    response.status(201).send({
      message: "Job nature inserted successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error inserting job nature",
      details: error.message,
    });
  }
};

const getJobNature = async (request, response) => {
  try {
    const natures = await JobsModel.getJobNature();
    response.status(200).send({
      message: "Job natures fetched successfully",
      data: natures,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching job nature",
      details: error.message,
    });
  }
};

const insertWorkPlaceType = async (request, response) => {
  const { workplace } = request.body;
  try {
    const result = await JobsModel.insertWorkPlaceType(workplace);
    response.status(201).send({
      message: "Workplace inserted successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error inserting workplace",
      details: error.message,
    });
  }
};

const getWorkplaceType = async (request, response) => {
  try {
    const workplaces = await JobsModel.getWorkplaceType();
    response.status(200).send({
      message: "Workplaces fetched successfully",
      data: workplaces,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching workplace",
      details: error.message,
    });
  }
};

const getWorklocation = async (request, response) => {
  try {
    const workLocation = await JobsModel.getWorklocation();
    response.status(200).send({
      message: "work location fetched successfully",
      data: workLocation,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching work location",
      details: error.message,
    });
  }
};

const getInternshipDuration = async (request, response) => {
  try {
    const durationTypes = await JobsModel.getInternshipDuration();
    response.status(200).send({
      message: "Internship duration type fetched successfully",
      data: durationTypes,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching internship duration type",
      details: error.message,
    });
  }
};

const getDurationPeriod = async (request, response) => {
  const { duration_type_id } = request.query;
  try {
    const durationPeriod = await JobsModel.getDurationPeriod(duration_type_id);
    response.status(200).send({
      message: "Duration fetched successfully",
      data: durationPeriod,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching duration",
      details: error.message,
    });
  }
};

const getBenefits = async (request, response) => {
  try {
    const benefits = await JobsModel.getBenefits();
    response.status(200).send({
      message: "Benefits fetched successfully",
      data: benefits,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching benefits",
      details: error.message,
    });
  }
};

const getGender = async (request, response) => {
  try {
    const genders = await JobsModel.getGender();
    response.status(200).send({
      message: "Gender fetched successfully",
      data: genders,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching gender",
      details: error.message,
    });
  }
};

const getEligibility = async (request, response) => {
  try {
    const eligibility = await JobsModel.getEligibility();
    response.status(200).send({
      message: "Eligibility fetched successfully",
      data: eligibility,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching eligibility",
      details: error.message,
    });
  }
};

const getSalaryType = async (request, response) => {
  try {
    const salaryType = await JobsModel.getSalaryType();
    response.status(200).send({
      message: "Salary type fetched successfully",
      data: salaryType,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching salary type",
      details: error.message,
    });
  }
};

const isTruthyFlag = (val) => {
  if (val === 1 || val === true || val === '1') return true;
  if (val && typeof val === 'object' && val.data && val.data[0] === 1) return true;
  if (Buffer.isBuffer(val) && val[0] === 1) return true;
  return false;
};

const checkUserAutoApprove = async (userId, effectiveRecruiterId = null) => {
  const targetId = userId || effectiveRecruiterId;
  if (!targetId) return false;

  try {
    const [userRows] = await pool.query(
      `SELECT u.id, u.auto_approve, u.role_id, u.company_id, u.organization, u.master_recruiter_id,
              c.auto_approve AS company_auto_approve,
              mu.auto_approve AS master_auto_approve
       FROM users u
       LEFT JOIN companies c ON (u.company_id = c.id OR (u.organization IS NOT NULL AND u.organization != '' AND c.name = u.organization))
       LEFT JOIN users mu ON u.master_recruiter_id = mu.id
       WHERE u.id = ?`,
      [targetId]
    );

    const u = userRows[0] || {};
    if (u.role_id === 1) return true;
    if (isTruthyFlag(u.auto_approve)) return true;
    if (isTruthyFlag(u.company_auto_approve)) return true;
    if (isTruthyFlag(u.master_auto_approve)) return true;

    if (effectiveRecruiterId && effectiveRecruiterId !== targetId) {
      const [effRows] = await pool.query(`SELECT auto_approve, role_id FROM users WHERE id = ?`, [effectiveRecruiterId]);
      if (effRows[0]?.role_id === 1 || isTruthyFlag(effRows[0]?.auto_approve)) return true;
    }

    const companyId = u.company_id;
    const organization = u.organization;
    if (companyId || organization) {
      const [compRecruiters] = await pool.query(
        `SELECT auto_approve FROM users 
         WHERE role_id = 3 
           AND (
             (company_id = ? AND ? IS NOT NULL AND ? > 0) OR 
             (organization = ? AND ? IS NOT NULL AND organization != '')
           )`,
        [companyId, companyId, companyId, organization, organization]
      );
      for (const cr of compRecruiters) {
        if (isTruthyFlag(cr.auto_approve)) return true;
      }

      try {
        const [compRows] = await pool.query(
          `SELECT auto_approve FROM companies 
           WHERE (id = ? AND ? IS NOT NULL AND ? > 0) OR (name = ? AND ? IS NOT NULL AND name != '')`,
          [companyId, companyId, companyId, organization, organization]
        );
        if (compRows[0] && isTruthyFlag(compRows[0].auto_approve)) return true;
      } catch (e) { }
    }

    return false;
  } catch (err) {
    console.error("Error checking auto approve:", err);
    return false;
  }
};

const syncPendingAutoApproveJobs = async () => {
  try {
    const [rows] = await pool.query(
      `SELECT DISTINCT u.id 
       FROM users u
       LEFT JOIN companies c ON (u.company_id = c.id OR (u.organization IS NOT NULL AND u.organization != '' AND c.name = u.organization))
       LEFT JOIN users pu ON (
         pu.role_id = 3 AND (
           (pu.company_id = u.company_id AND u.company_id IS NOT NULL AND u.company_id > 0) OR 
           (pu.organization = u.organization AND u.organization IS NOT NULL AND u.organization != '')
         )
       )
       WHERE u.role_id = 1
          OR u.auto_approve = 1 OR u.auto_approve = '1'
          OR c.auto_approve = 1 OR c.auto_approve = '1'
          OR pu.auto_approve = 1 OR pu.auto_approve = '1'`
    );

    const userIds = (rows || []).map(r => r.id).filter(Boolean);
    if (userIds.length > 0) {
      const [updateResult] = await pool.query(
        `UPDATE job_post 
         SET approval_status = 'approved', approved_at = NOW() 
         WHERE user_id IN (?) 
           AND (approval_status = 'pending' OR approval_status IS NULL) 
           AND (is_closed = 0 OR is_closed IS NULL)`,
        [userIds]
      );
      if (updateResult.affectedRows > 0) {
        console.log(`✅ [Auto-Approve Sync] Automatically approved ${updateResult.affectedRows} pending jobs for auto-approved accounts.`);
      }
      return updateResult.affectedRows || 0;
    }
    return 0;
  } catch (err) {
    console.error("⚠️ [Auto-Approve Sync Error]:", err.message);
    return 0;
  }
};

const getUserEffectivePlanLimit = async (userId) => {
  if (!userId) return { planName: 'Basic', activeLimit: 3, isSuperAdmin: false };

  const [uRows] = await pool.query(
    `SELECT u.id, u.role_id, u.company_id, u.organization, u.master_recruiter_id
     FROM users u WHERE u.id = ?`,
    [userId]
  );
  const u = uRows[0] || {};
  if (u.role_id === 1) return { planName: 'Unlimited (Admin)', activeLimit: 0, isSuperAdmin: true };

  // 1. Direct subscription
  let [subRows] = await pool.query(
    `SELECT sp.name AS plan_name, sp.active_job_limit
     FROM recruiter_subscriptions rs
     JOIN subscription_plans sp ON rs.plan_id = sp.id
     WHERE rs.recruiter_id = ? AND rs.status = 'Active'
     ORDER BY rs.id DESC LIMIT 1`,
    [userId]
  );

  // 2. Company ID subscription
  if ((!subRows || subRows.length === 0) && u.company_id) {
    [subRows] = await pool.query(
      `SELECT sp.name AS plan_name, sp.active_job_limit
       FROM recruiter_subscriptions rs
       JOIN subscription_plans sp ON rs.plan_id = sp.id
       WHERE rs.company_id = ? AND rs.status = 'Active'
       ORDER BY rs.id DESC LIMIT 1`,
      [u.company_id]
    );
  }

  // 3. Primary / Master recruiter subscription under same company
  if ((!subRows || subRows.length === 0) && (u.company_id || u.organization)) {
    [subRows] = await pool.query(
      `SELECT sp.name AS plan_name, sp.active_job_limit
       FROM recruiter_subscriptions rs
       JOIN subscription_plans sp ON rs.plan_id = sp.id
       JOIN users pu ON rs.recruiter_id = pu.id
       WHERE pu.role_id = 3
         AND rs.status = 'Active'
         AND (
           (pu.company_id = ? AND ? IS NOT NULL AND ? > 0) OR
           (pu.organization = ? AND ? IS NOT NULL AND pu.organization != '')
         )
       ORDER BY rs.id DESC LIMIT 1`,
      [u.company_id, u.company_id, u.company_id, u.organization, u.organization]
    );
  }

  // 4. Master recruiter subscription (if sub-recruiter)
  if ((!subRows || subRows.length === 0) && u.master_recruiter_id) {
    [subRows] = await pool.query(
      `SELECT sp.name AS plan_name, sp.active_job_limit
       FROM recruiter_subscriptions rs
       JOIN subscription_plans sp ON rs.plan_id = sp.id
       WHERE rs.recruiter_id = ? AND rs.status = 'Active'
       ORDER BY rs.id DESC LIMIT 1`,
      [u.master_recruiter_id]
    );
  }

  const planName = subRows[0]?.plan_name || 'Basic';
  const activeLimit = subRows[0]?.active_job_limit !== undefined ? Number(subRows[0].active_job_limit) : 3;
  return { planName, activeLimit, isSuperAdmin: false };
};

const jobPosting = async (request, response) => {
  // 🔍 Validate request body exists
  if (!request.body || Object.keys(request.body).length === 0) {
    return response.status(400).send({
      message: "Error posting job",
      details: "Request body is empty or invalid JSON",
    });
  }

  let {
    user_id,
    company_name,
    company_logo,
    about_company,
    job_title,
    job_nature,
    duration_period,
    workplace_type,
    work_location,
    job_category,
    skills,
    experience_type,
    experience_required,
    salary_type,
    currency,
    min_salary,
    max_salary,
    diversity_hiring,
    benefits,
    job_description,
    seo_description,
    openings,
    working_days,
    questions,
    salary_duration,
    role,
    industry,
    employment_type,
    willing_to_relocate,
    hybrid_policy,
    educational_qualification,
    candidate_industry,
    hide_salary,
    languages,
    is_walk_in,
    walk_in_start_date,
    walk_in_end_date,
    walk_in_start_time,
    walk_in_end_time,
    recruiter_name,
    mobile_number,
    venue_address,
    google_maps_url,
    team_members,
    apply_link,
    stipend_type,
    stipend_amount,
    internship_start_type,
    internship_start_date,
    last_date_to_apply, locality, internship_perks,
    expire_in_months,
  } = request.body;

  const validExpireMonths = [0.5, 1, 2, 3, 4, 5, 6].includes(Number(expire_in_months))
    ? Number(expire_in_months)
    : 1;

  // 🧹 Clean the openings field
  openings = openings && !isNaN(openings) ? parseInt(openings, 10) : null;

  // 🖼️ Handle Next.js image objects for company_logo
  if (company_logo && typeof company_logo === "object") {
    company_logo = company_logo.src || (company_logo.default && company_logo.default.src) || JSON.stringify(company_logo);
  }

  const formattedDuration = Array.isArray(duration_period)
    ? duration_period
    : [duration_period];
  const formattedJobCategory = Array.isArray(job_category)
    ? job_category
    : [job_category];
  const formattedSkills = Array.isArray(skills) ? skills : [skills];
  const rawExpReq = Array.isArray(experience_required)
    ? experience_required.filter(x => x !== null && x !== undefined && String(x).trim() !== "")
    : (experience_required && String(experience_required).trim() !== "" ? [experience_required] : []);
  const formattedExpReq = rawExpReq.map(cleanExpReqItem);
  if (formattedExpReq.length === 1 && formattedExpReq[0] === "Fresher") {
    experience_type = "Fresher";
  }
  const formattedDiversity = Array.isArray(diversity_hiring)
    ? diversity_hiring
    : [diversity_hiring];
  const formattedBenefits = Array.isArray(benefits) ? benefits : [benefits];
  const formatQuestions = Array.isArray(questions) ? questions : [questions];
  const formattedWorkLocation = Array.isArray(work_location) ? work_location : [work_location];
  const formattedLanguages = Array.isArray(languages) ? languages : [languages].filter(Boolean);

  try {
    // 🛡️ Plan Limit Enforcement for Recruiters
    const recruiterUserId = user_id || request.user?.id;
    let activeUsageRecordId = null;
    let subRecruiterRecord = null;
    let effectiveRecruiterId = recruiterUserId || user_id;

    if (recruiterUserId) {
      // 🛡️ Check if this user is a Sub-Recruiter
      subRecruiterRecord = await SubRecruiterModel.getSubRecruiterByUserId(recruiterUserId);
      if (subRecruiterRecord) {
        effectiveRecruiterId = subRecruiterRecord.main_recruiter_id;
        const perms = subRecruiterRecord.permissions || {};

        if (perms.can_post_jobs === false) {
          return response.status(403).send({
            message: "Permission Denied",
            details: "Your sub-recruiter account does not have permission to post jobs. Please contact your company administrator."
          });
        }

        // Check if sub-recruiter has a dedicated split quota for jobs
        if (perms.quota_mode === 'split' && perms.allocated_job_posts !== null && perms.allocated_job_posts !== undefined) {
          const subAllocated = Number(perms.allocated_job_posts);
          const subUsed = Number(perms.used_job_posts || 0);
          if (subUsed >= subAllocated) {
            return response.status(403).send({
              message: "Sub-Recruiter Quota Limit Reached",
              details: `You have reached your allocated job posting limit (${subUsed} of ${subAllocated} jobs). Please contact your primary recruiter.`
            });
          }
        }
      }

      let [subRows] = await pool.query(`
        SELECT rs.*, sp.job_post_limit, sp.active_job_limit, sp.name AS plan_name,
               COALESCE(su.job_posts_used, 0) AS job_posts_used, su.id AS usage_id
        FROM recruiter_subscriptions rs
        INNER JOIN subscription_plans sp ON rs.plan_id = sp.id
        LEFT JOIN subscription_usage su ON rs.id = su.subscription_id
        WHERE rs.recruiter_id = ?
        ORDER BY rs.id DESC LIMIT 1
      `, [effectiveRecruiterId]);

      // 🛡️ Company Validity Fallback: If subscription is expired or missing, check if company has active subscription
      if (subRows.length === 0 || (subRows[0].expiry_date && new Date(subRows[0].expiry_date) < new Date()) || subRows[0].status === 'Expired') {
        const [compMasterSub] = await pool.query(`
          SELECT rs.*, sp.job_post_limit, sp.active_job_limit, sp.name AS plan_name,
                 COALESCE(su.job_posts_used, 0) AS job_posts_used, su.id AS usage_id
          FROM recruiter_subscriptions rs
          INNER JOIN subscription_plans sp ON rs.plan_id = sp.id
          LEFT JOIN subscription_usage su ON rs.id = su.subscription_id
          JOIN users u ON rs.recruiter_id = u.id
          WHERE (u.company_id = (SELECT company_id FROM users WHERE id = ?) 
                 OR (u.organization IS NOT NULL AND u.organization != '' AND u.organization = (SELECT organization FROM users WHERE id = ?)))
            AND rs.status = 'Active' AND rs.expiry_date >= NOW()
          ORDER BY rs.expiry_date DESC, rs.id DESC LIMIT 1
        `, [effectiveRecruiterId, effectiveRecruiterId]);
        if (compMasterSub.length > 0) {
          subRows = compMasterSub;
        }
      }

      if (subRows.length > 0) {
        const sub = subRows[0];
        activeUsageRecordId = sub.usage_id;
        const now = new Date();

        if (new Date(sub.expiry_date) < now || sub.status === 'Expired') {
          return response.status(403).send({
            message: "Subscription Expired",
            details: "Your subscription plan has expired. Please upgrade or renew your plan to post jobs."
          });
        }

        if (sub.status === 'Suspended') {
          return response.status(403).send({
            message: "Account Suspended",
            details: "Your recruiter account is currently suspended. Please contact the administrator."
          });
        }

        // Get all recruiter IDs in this company workspace
        const [teamSubs] = await pool.query(
          `SELECT sub_recruiter_id FROM sub_recruiters WHERE main_recruiter_id = ?`,
          [effectiveRecruiterId]
        );
        const companyUids = [effectiveRecruiterId, ...teamSubs.map(t => t.sub_recruiter_id)];

        // Check real total jobs used across company vs plan limit
        const [totalJobRows] = await pool.query(
          `SELECT COUNT(*) as count FROM job_post WHERE user_id IN (?)`,
          [companyUids]
        );
        const companyTotalJobs = Math.max(Number(sub.job_posts_used || 0), Number(totalJobRows[0]?.count || 0));

        // 1. Total job posting limit check (e.g. 40 total jobs on Free Plan)
        if (sub.job_post_limit && companyTotalJobs >= sub.job_post_limit) {
          return response.status(403).send({
            message: "Total Job Posting Limit Reached",
            details: `Total job posting limit reached. Your company has used ${companyTotalJobs} of ${sub.job_post_limit} total available job posts under your ${sub.plan_name || 'subscription'} plan. Please upgrade your plan to post more jobs.`
          });
        }

        // 2. Monthly job posting limit check (20 jobs per month / 30-day billing period)
        const [monthlyJobRows] = await pool.query(
          `SELECT COUNT(*) as count FROM job_post WHERE user_id IN (?) AND created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)`,
          [companyUids]
        );
        const companyMonthlyJobs = Number(monthlyJobRows[0]?.count || 0);
        if (sub.active_job_limit && companyMonthlyJobs >= sub.active_job_limit) {
          return response.status(403).send({
            message: "Monthly Job Posting Limit Reached",
            details: `Monthly job posting limit reached (${companyMonthlyJobs} of ${sub.active_job_limit} jobs posted in the last 30 days). You can post again in your next monthly cycle or upgrade your plan for higher limits.`
          });
        }

        // 3. Maximum active jobs limit check (company-wide live active slots)
        const [activeCountRows] = await pool.query(
          `SELECT COUNT(*) AS count FROM job_post WHERE user_id IN (?) AND (is_closed = 0 OR is_closed IS NULL) AND (approval_status = 'approved' OR approval_status = 'pending' OR approval_status IS NULL)`,
          [companyUids]
        );
        const companyActiveJobs = Number(activeCountRows[0]?.count || 0);
        if (sub.active_job_limit && companyActiveJobs >= sub.active_job_limit) {
          return response.status(403).send({
            message: "Maximum Active Job Limit Reached",
            details: `Your company has reached its maximum active job limit (${companyActiveJobs} of ${sub.active_job_limit} active slots). Close an existing active job or upgrade your plan before posting a new job.`
          });
        }
      }
    }

    const result = await JobsModel.jobPosting(
      user_id,
      company_name,
      company_logo,
      about_company,
      job_title,
      job_nature,
      formattedDuration,
      workplace_type,
      formattedWorkLocation,
      formattedJobCategory,
      formattedSkills,
      experience_type,
      formattedExpReq,
      salary_type,
      currency,
      min_salary,
      max_salary,
      formattedDiversity,
      formattedBenefits,
      job_description,
      seo_description,
      openings,
      working_days,
      formatQuestions,
      salary_duration,
      role,
      industry,
      employment_type,
      willing_to_relocate,
      hybrid_policy,
      educational_qualification,
      candidate_industry,
      hide_salary,
      formattedLanguages,
      is_walk_in,
      walk_in_start_date,
      walk_in_end_date,
      walk_in_start_time,
      walk_in_end_time,
      recruiter_name,
      mobile_number,
      venue_address,
      google_maps_url,
      team_members,
      apply_link,
      stipend_type,
      stipend_amount,
      internship_start_type,
      internship_start_date,
      last_date_to_apply,
      validExpireMonths
    );

    // Increment monthly job posts used upon successful posting
    if (activeUsageRecordId) {
      await pool.query(
        `UPDATE subscription_usage SET job_posts_used = job_posts_used + 1 WHERE id = ?`,
        [activeUsageRecordId]
      ).catch(err => console.error("⚠️ Failed to increment job_posts_used:", err.message));
    }

    // Increment sub-recruiter job posts used if applicable
    if (subRecruiterRecord) {
      await SubRecruiterModel.incrementSubRecruiterUsage(recruiterUserId, 'job_post');
    }

    // Auto Approve Logic (Checks user, master recruiter, peer masters, and parent company)
    const postingUserId = recruiterUserId || user_id;
    const isAutoApprove = await checkUserAutoApprove(postingUserId, effectiveRecruiterId);

    const insertedJobId = result?.insertId || (typeof result === 'number' ? result : null);
    if (isAutoApprove) {
      if (insertedJobId) {
        await pool.query(`UPDATE job_post SET approval_status = 'approved', approved_at = NOW() WHERE id = ?`, [insertedJobId]);
      }
      // Also ensure any pending jobs by this recruiter/company are automatically approved
      await syncPendingAutoApproveJobs();
    }

    return response.status(201).send({
      message: isAutoApprove ? "Job posted and auto-approved successfully." : "Job posted successfully. Waiting for admin approval.",
      data: result,
    });
  } catch (error) {
    console.error("❌ Error posting job:", error);
    response.status(500).send({
      message: "Error posting job",
      details: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};


const handleCandidateApplicationConfirmation = async (postId, userId, formattedQuestions, applicationResult) => {
  try {
    // 1. Fetch candidate information
    const [userRows] = await pool.query(
      "SELECT id, first_name, last_name, email, phone FROM users WHERE id = ?",
      [userId]
    );

    if (!userRows || userRows.length === 0 || !userRows[0].email) {
      console.warn(`[handleCandidateApplicationConfirmation] Candidate user ${userId} not found or has no email.`);
      return;
    }

    const candidate = userRows[0];
    const candidateName = [candidate.first_name, candidate.last_name].filter(Boolean).join(" ").trim() || "Candidate";
    const candidateEmail = candidate.email;

    // 2. Fetch job posting details
    const [jobRows] = await pool.query(
      `SELECT 
        id, user_id, job_title, company_name, company_logo, job_nature, 
        duration_period, workplace_type, work_location, salary_type, 
        min_salary, max_salary, currency, salary_duration, fixed_format, 
        stipend_type, stipend_amount, experience_type, experience_required, 
        hide_salary, recruiter_name 
       FROM job_post WHERE id = ?`,
      [postId]
    );

    if (!jobRows || jobRows.length === 0) {
      console.warn(`[handleCandidateApplicationConfirmation] Job post ${postId} not found.`);
      return;
    }

    const job = jobRows[0];
    const jobTitle = job.job_title || "Job Application";
    const companyName = job.company_name || "CareerFast Partner";
    const jobNature = job.job_nature || "Job";
    const workplaceType = job.workplace_type || "In Office";

    // Clean company logo (support base64 data URIs, web URLs, and upload paths; exclude dummy/empty)
    let companyLogo = null;
    if (job.company_logo && typeof job.company_logo === "string") {
      const rawLogo = job.company_logo.trim();
      if (!rawLogo.includes("dummy") && rawLogo.length > 5) {
        if (rawLogo.startsWith("/uploads/") || rawLogo.startsWith("uploads/")) {
          companyLogo = `https://careerfast.in/${rawLogo.replace(/^\/+/, '')}`;
        } else {
          companyLogo = rawLogo;
        }
      }
    }

    // Format location cleanly
    let workLocation = "Not Specified";
    if (job.work_location) {
      try {
        const parsedLoc = JSON.parse(job.work_location);
        if (Array.isArray(parsedLoc)) {
          workLocation = parsedLoc.filter(Boolean).join(", ");
        } else if (typeof parsedLoc === "string") {
          workLocation = parsedLoc;
        } else {
          workLocation = String(job.work_location);
        }
      } catch (_) {
        workLocation = String(job.work_location).replace(/[\[\]"]/g, "").trim();
      }
    }

    // Format salary/stipend cleanly with locale number formatting
    let salaryText = "Competitive";
    const isSalaryHidden = job.hide_salary == 1 || job.hide_salary === true || job.hide_salary === "1";
    if (!isSalaryHidden) {
      const cur = job.currency === "USD" || job.currency === "$" ? "$" : (job.currency === "EUR" ? "€" : "₹");
      if (job.job_nature === "Internship" || job.stipend_type) {
        if (job.stipend_type === "Unpaid") {
          salaryText = "Unpaid Internship";
        } else if (job.stipend_type === "Performance Based") {
          salaryText = "Performance Based";
        } else if (job.stipend_amount && String(job.stipend_amount) !== "0") {
          const num = Number(job.stipend_amount);
          const amt = !isNaN(num) ? num.toLocaleString('en-IN') : job.stipend_amount;
          salaryText = `${cur}${amt} / month`;
        }
      } else {
        const duration = job.salary_duration?.toLowerCase() === "monthly" ? "month" : "year";
        const formatNum = (val) => {
          if (!val || String(val) === "0") return null;
          const num = Number(val);
          return !isNaN(num) ? num.toLocaleString('en-IN') : val;
        };
        const minFormatted = formatNum(job.min_salary);
        const maxFormatted = formatNum(job.max_salary);
        if (minFormatted && maxFormatted) {
          salaryText = `${cur}${minFormatted} - ${cur}${maxFormatted} / ${duration}`;
        } else if (minFormatted) {
          salaryText = `${cur}${minFormatted} / ${duration}`;
        } else if (maxFormatted) {
          salaryText = `Up to ${cur}${maxFormatted} / ${duration}`;
        }
      }
    } else {
      salaryText = "Not Disclosed";
    }

    // Parse experience cleanly (strip any JSON [""] and fallback to experience_type)
    let experienceRequired = "";
    if (job.experience_required) {
      try {
        const parsedExp = JSON.parse(job.experience_required);
        if (Array.isArray(parsedExp)) {
          experienceRequired = parsedExp
            .filter(Boolean)
            .filter(s => typeof s === "string" && s.trim().length > 0)
            .map(cleanExpReqItem)
            .join(", ");
        } else if (typeof parsedExp === "string") {
          experienceRequired = cleanExpReqItem(parsedExp.trim());
        }
      } catch (_) {
        experienceRequired = cleanExpReqItem(String(job.experience_required).replace(/[\[\]"]/g, "").trim());
      }
    }
    if (!experienceRequired || experienceRequired === '""' || /^experience[d]?$/i.test(experienceRequired)) {
      if (job.apply_link) {
        const linkMatch = job.apply_link.match(/(\d+)[-\s]*(?:to|–|-)[-\s]*(\d+)[-\s]*(?:years?|yrs?)/i);
        if (linkMatch) {
          experienceRequired = `${linkMatch[1]}-${linkMatch[2]} Years`;
        }
      }
      if (!experienceRequired || /^experience[d]?$/i.test(experienceRequired)) {
        experienceRequired = String(job.experience_type || "").toLowerCase() === "fresher" ? "Fresher" : "1-3 Years";
      }
    }

    const applicationRef = `CF-APP-${postId}-${userId}`;

    // 3. Fetch screening questions and answers if candidate submitted any
    let screeningAnswers = [];
    if (Array.isArray(formattedQuestions) && formattedQuestions.length > 0) {
      const qIds = formattedQuestions.map(q => q && q.questionId).filter(Boolean);
      if (qIds.length > 0) {
        try {
          const [qRows] = await pool.query(
            "SELECT id, question FROM job_post_questions WHERE id IN (?)",
            [qIds]
          );
          const qMap = {};
          qRows.forEach(q => { qMap[q.id] = q.question; });
          screeningAnswers = formattedQuestions
            .filter(q => q && q.questionId && q.answer)
            .map(q => ({
              question: qMap[q.questionId] || "Screening Question",
              answer: q.answer
            }));
        } catch (qErr) {
          console.warn("[handleCandidateApplicationConfirmation] Error fetching screening questions:", qErr.message);
        }
      }
    }

    // 4. Send Confirmation Email to Candidate
    if (EmailModel.sendApplicationConfirmationEmail) {
      await EmailModel.sendApplicationConfirmationEmail({
        candidateEmail,
        candidateName,
        jobTitle,
        companyName,
        companyLogo,
        jobNature,
        workplaceType,
        workLocation,
        salaryText,
        experienceRequired,
        applicationRef,
        screeningAnswers,
        jobId: postId,
      });
      console.log(`[handleCandidateApplicationConfirmation] Application confirmation email sent to ${candidateEmail} for ${jobTitle} (${postId})`);
    }

    // 5. Notify recruiter via Firebase push notification if FCM token available
    if (job.user_id && String(job.user_id) !== String(userId)) {
      try {
        const [recruiterRows] = await pool.query(
          "SELECT id, fcm_token FROM users WHERE id = ?",
          [job.user_id]
        );
        if (recruiterRows.length > 0 && recruiterRows[0].fcm_token) {
          const message = {
            notification: {
              title: "New Job Application! 🎯",
              body: `${candidateName} just applied for ${jobTitle}. Review their profile now!`,
            },
            webpush: {
              notification: { icon: "/favicon.png", requireInteraction: true },
              fcm_options: { link: "https://careerfast.in/candidate-profile/applied" },
            },
            token: recruiterRows[0].fcm_token,
          };
          admin.messaging().send(message)
            .then(() => console.log(`[handleCandidateApplicationConfirmation] Recruiter push notification sent for job ${postId}`))
            .catch(err => console.warn(`[handleCandidateApplicationConfirmation] Recruiter push notification error:`, err?.message));
        }
      } catch (pushErr) {
        console.warn("[handleCandidateApplicationConfirmation] Push notification setup warning:", pushErr.message);
      }
    }
  } catch (err) {
    console.error("[handleCandidateApplicationConfirmation] Unexpected error:", err);
  }
};

const applyForJob = async (request, response) => {
  const { postId, answers } = request.body;
  const userId = Number(request.user?.role_id) === 1 && request.body?.userId ? request.body.userId : request.user?.id;
  if (!userId) {
    return response.status(401).send({ message: "Authentication required" });
  }
  const formattedQuestions = Array.isArray(answers) ? answers : [answers];
  try {
    const result = await JobsModel.applyForJob(
      postId,
      userId,
      formattedQuestions
    );

    // Send confirmation email asynchronously (does not block client response)
    if (!result?.alreadyApplied) {
      setImmediate(() => {
        handleCandidateApplicationConfirmation(postId, userId, formattedQuestions, result).catch(err => {
          console.error("Async application confirmation email error:", err);
        });
      });
    }

    return response.status(200).send({
      message: "Job applied successfully",
      appliedJob: {
        postId,
        userId,
        created_at: new Date().toISOString(),
      },
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while applying",
      details: error.message,
    });
  }
};

const getJobAppliedCandidates = async (request, response) => {
  const { post_id } = request.query;

  try {
    if (Number(request.user?.role_id) !== 1) {
      const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ? LIMIT 1`, [post_id]);
      if (!jobRows.length) {
        return response.status(404).send({ message: "Job post not found" });
      }
      if (Number(jobRows[0].user_id) !== Number(request.user?.id)) {
        // Also allow parent recruiter / sub-recruiter within same team
        const [teamCheck] = await pool.query(
          `SELECT id FROM sub_recruiters WHERE ((main_recruiter_id = ? AND sub_recruiter_id = ?) OR (main_recruiter_id = ? AND sub_recruiter_id = ?)) AND status = 'active' LIMIT 1`,
          [request.user.id, jobRows[0].user_id, jobRows[0].user_id, request.user.id]
        );
        if (!teamCheck.length) {
          return response.status(403).send({ message: "Access denied. You do not own this job post." });
        }
      }
    }

    const result = await JobsModel.getJobAppliedCandidates(post_id);
    return response.status(200).send({
      message: "job applied candidates fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while getting applied candidates",
      details: error.message,
    });
  }
};

const getJobPostByUserId = async (request, response) => {
  const { user_id, limit, page, job_nature, search, statuses, categories, sort } = request.query;
  const effectiveUserId = Number(request.user?.role_id) === 1 && user_id ? user_id : request.user?.id;

  try {
    let parsedStatuses = [];
    if (statuses) {
      try { parsedStatuses = JSON.parse(statuses); } catch (e) { parsedStatuses = statuses; }
    }

    let parsedCategories = [];
    if (categories) {
      try { parsedCategories = JSON.parse(categories); } catch (e) { parsedCategories = categories; }
    }

    const result = await JobsModel.getJobPostByUserId(effectiveUserId, limit, page, job_nature, search, parsedStatuses, parsedCategories, sort);

    return response.status(200).send({
      message: "job post fetched successfully",
      data: result.data,
      total: result.total,
      page: result.page,
      limit: result.limit,
      stats: result.stats
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching job posts",
      details: error.message,
    });
  }
};

const getYears = async (request, response) => {
  try {
    const years = await JobsModel.getYears();
    response.status(200).send({
      message: "Years fetched successfully",
      data: years,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching years",
      details: error.message,
    });
  }
};

const getSkills = async (request, response) => {
  try {
    const skills = await JobsModel.getSkills();
    response.setHeader("Cache-Control", "public, max-age=600, stale-while-revalidate=1200");
    response.status(200).send({
      message: "Skills fetched successfully",
      data: skills,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching skills",
      details: error.message,
    });
  }
};

const getJobCategories = async (request, response) => {
  try {
    const categories = await JobsModel.getJobCategories(request.query);
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    response.status(200).send({
      message: "Job categories fetched successfully",
      data: categories,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching job categories",
      details: error.message,
    });
  }
};

const getSalaryRanges = async (request, response) => {
  try {
    const data = await JobsModel.getSalaryRangeCounts();
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    response.status(200).send({
      message: "Salary ranges fetched successfully",
      data: data,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching salary ranges",
      details: error.message,
    });
  }
};

const getJobPosts = async (request, response) => {
  const body = request.body;
  const filters = {
    limit: body.limit ? parseInt(body.limit) : 20,
    page: body.page ? parseInt(body.page) : 1,
  };

  // Only include filters that have actual values
  if (body.id) filters.id = body.id;
  if (body.job_nature) filters.job_nature = body.job_nature;
  if (body.status) filters.status = body.status;
  if (body.working_days) filters.working_days = body.working_days;
  if (body.salary_sort) filters.salary_sort = body.salary_sort;
  if (Array.isArray(body.salary_ranges) && body.salary_ranges.length > 0) {
    filters.salary_ranges = body.salary_ranges;
  } else if (body.salary_ranges) {
    filters.salary_ranges = [body.salary_ranges];
  }
  if (body.start_date) filters.start_date = body.start_date;
  if (body.end_date) filters.end_date = body.end_date;
  if (body.freshness) filters.freshness = body.freshness;
  if (Array.isArray(body.workplace_type) && body.workplace_type.length > 0) filters.workplace_type = body.workplace_type;
  if (Array.isArray(body.work_location) && body.work_location.length > 0) filters.work_location = body.work_location;
  if (Array.isArray(body.job_categories) && body.job_categories.length > 0) filters.job_categories = body.job_categories;
  if (Array.isArray(body.diversity_hiring) && body.diversity_hiring.length > 0) filters.diversity_hiring = body.diversity_hiring;
  else if (Array.isArray(body.gender) && body.gender.length > 0) filters.diversity_hiring = body.gender;
  else if (body.diversity_hiring) filters.diversity_hiring = [body.diversity_hiring];
  else if (body.gender) filters.diversity_hiring = [body.gender];
  if (body.experience_type) filters.experience_type = body.experience_type;
  if (body.experience !== undefined && body.experience !== null && String(body.experience).trim() !== "") {
    filters.experience = String(body.experience).trim();
  }
  if (body.duration_period) filters.duration_period = String(body.duration_period).trim();
  else if (body.duration) filters.duration_period = String(body.duration).trim();
  if (body.searchTerm) filters.searchTerm = body.searchTerm;
  if (Array.isArray(body.searchTerms) && body.searchTerms.length > 0) filters.searchTerms = body.searchTerms;
  if (Array.isArray(body.companies) && body.companies.length > 0) filters.companies = body.companies;
  if (body.is_closed !== undefined) filters.is_closed = body.is_closed;
  if (body.include_stats !== undefined) filters.include_stats = body.include_stats;
  if (body.admin_user_id) filters.admin_user_id = body.admin_user_id;

  // By default, public API should only return approved jobs
  // Check if this is an authorized admin/recruiter preview with valid token
  const hasValidPreview = (body.preview === true || body.preview_token) && body.id && verifyJobPreviewToken(body.id, body.preview_token, request.headers["authorization"]);

  if (hasValidPreview) {
    // Authorized preview: bypass approval_status filter
    delete filters.approval_status;
  } else if (body.approval_status === 'all') {
    delete filters.approval_status;
  } else if (body.approval_status) {
    filters.approval_status = body.approval_status;
  } else if (body.include_stats || body.admin_user_id) {
    delete filters.approval_status;
  } else {
    filters.approval_status = "approved";
  }

  // Sorting
  if (body.sort_by) filters.sort_by = body.sort_by;
  if (body.sort_key) filters.sort_key = body.sort_key;
  if (body.sort_direction) filters.sort_direction = body.sort_direction;

  const isAdminOrInternal = Boolean(
    body.include_stats ||
    body.admin_user_id ||
    body.user_id ||
    body.approval_status === 'all' ||
    body.approval_status === 'pending' ||
    hasValidPreview
  );

  try {
    const posts = await JobsModel.getJobPosts(filters);
    if (isAdminOrInternal) {
      if (posts && Array.isArray(posts.data)) {
        const enrichedData = await batchEnrichJobsWithRecruiterInfo(posts.data);
        return response.status(200).send({
          message: "Job posts fetched successfully",
          data: { ...posts, data: enrichedData },
        });
      } else if (Array.isArray(posts)) {
        const enriched = await batchEnrichJobsWithRecruiterInfo(posts);
        return response.status(200).send({
          message: "Job posts fetched successfully",
          data: enriched,
        });
      }
    }

    response.status(200).send({
      message: "Job posts fetched successfully",
      data: posts,
    });
  } catch (error) {
    console.error("❌ Error in getJobPosts:", error);
    response.status(500).send({
      message: "Error fetching job posts",
      details: error.message,
    });
  }
};

const registrationClose = async (request, response) => {
  const id = request.body?.id || request.query?.id || request.params?.id;
  try {
    const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ?`, [id]);
    if (!jobRows || jobRows.length === 0) {
      return response.status(404).send({ message: "Job post not found" });
    }
    const isOwner = Number(jobRows[0]?.user_id) === Number(request.user?.id);
    const isSuperAdmin = request.user?.role_id === 1;
    if (!isOwner && !isSuperAdmin) {
      return response.status(403).send({ message: "Access denied. You do not have permission to close this job post." });
    }

    const result = await JobsModel.registrationClose(id);
    response.status(200).send({
      message: "Registration closed successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error closing registration",
      details: error.message,
    });
  }
};





const getExperienceRange = async (request, response) => {
  try {
    const range = await JobsModel.getExperienceRange();
    response.status(200).send({
      message: "Experience range get successfully",
      data: range,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching experience range",
      details: error.message,
    });
  }
};

const insertProjects = async (request, response) => {
  const {
    company_name,
    project_title,
    project_type,
    start_date,
    end_date,
    description,
  } = request.body;
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  try {
    await JobsModel.insertProjects(
      user_id,
      company_name,
      project_title,
      project_type,
      start_date,
      end_date,
      description
    );
    response.status(201).json({
      message: "Projects inserted successfully!",
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while inserting projects",
      details: error.message,
    });
  }
};

const updateProject = async (request, response) => {
  const {
    company_name,
    project_title,
    project_type,
    start_date,
    end_date,
    description,
    id,
  } = request.body;
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [projRows] = await pool.query(`SELECT user_id FROM user_projects WHERE id = ? LIMIT 1`, [id]);
      if (projRows.length === 0 || Number(projRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You can only modify your own projects." });
      }
    }
    const result = await JobsModel.updateProject(
      company_name,
      project_title,
      project_type,
      start_date,
      end_date,
      description,
      id
    );
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const updateResume = async (request, response) => {
  let id = (request.user?.role_id !== 1 && request.user?.id)
    ? request.user.id
    : (request.body?.id || request.body?.user_id || request.user?.id);
  let resume = request.body?.resume;

  if (request.file) {
    const allowedResumeMimes = new Set([
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]);
    if (!allowedResumeMimes.has(request.file.mimetype)) {
      return response.status(400).json({ message: "Invalid resume file type. Only PDF, DOC, and DOCX files are allowed." });
    }
    resume = `data:${request.file.mimetype};base64,${request.file.buffer.toString("base64")}`;
  } else if (typeof resume === "string" && resume.startsWith("data:")) {
    const match = resume.match(/^data:([a-zA-Z0-9.+\/-]+);base64,/);
    const allowedResumeMimes = new Set([
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]);
    if (!match || !allowedResumeMimes.has(match[1].toLowerCase())) {
      return response.status(400).json({ message: "Invalid resume file type. Only PDF, DOC, and DOCX files are allowed." });
    }
  }

  if (!id || !resume) {
    return response.status(400).json({
      message: "Bad Request: Missing user id or resume file",
    });
  }

  try {
    const result = await JobsModel.updateResume(resume, id);
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const updateSkills = async (request, response) => {
  const { skills } = request.body;
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  const formattedSkills = Array.isArray(skills) ? skills : [skills];
  try {
    const result = await JobsModel.updateSkills(formattedSkills, user_id);
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const updateVisibility = async (request, response) => {
  const { visibility_mode, hidden_companies, allow_contact, show_in_search } = request.body;
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  try {
    const result = await JobsModel.updateVisibility({
      visibility_mode,
      hidden_companies,
      allow_contact,
      show_in_search,
      user_id
    });
    response.status(200).send({
      message: "Visibility updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating visibility",
      details: error.message,
    });
  }
};

const updateAbout = async (request, response) => {
  const id = Number(request.user?.role_id) === 1 && (request.body?.id || request.body?.user_id)
    ? (request.body.id || request.body.user_id)
    : request.user?.id;
  const { about } = request.body;
  if (!id) {
    return response.status(400).json({
      message: "Bad Request: Missing user id",
    });
  }
  try {
    const result = await JobsModel.updateAbout(about, id);
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const getClasses = async (request, response) => {
  try {
    const classes = await JobsModel.getClasses();
    response.status(200).send({
      message: "Classes fetched successfully",
      data: classes,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error fetching classes",
      details: error.message,
    });
  }
};

const updateExperience = async (request, response) => {
  const {
    job_title,
    company_name,
    designation,
    start_date,
    end_date,
    currently_working,
    skills,
    location,
    description,
    id,
    industry,
  } = request.body;
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  const formattedSkills = Array.isArray(skills) ? skills : [skills];
  try {
    if (Number(request.user?.role_id) !== 1 && id) {
      const [expRows] = await pool.query(`SELECT user_id FROM user_professional WHERE id = ? LIMIT 1`, [id]);
      if (expRows.length === 0 || Number(expRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You can only modify your own experience records." });
      }
    }
    const result = await JobsModel.updateExperience(
      job_title,
      company_name,
      designation,
      start_date,
      end_date,
      currently_working,
      formattedSkills,
      location,
      description,
      id,
      user_id,
      industry
    );
    response.status(200).send({
      message: "Experience updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating experience",
      details: error.message,
    });
  }
};

const insertExperience = async (request, response) => {
  const { experiences } = request.body;
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  if (!Array.isArray(experiences) || experiences.length === 0) {
    return response.status(400).json({ message: "Experience should not be empty" });
  }
  try {
    const ids = await JobsModel.insertExperience(user_id, experiences);
    response.status(200).send({
      message: "Experience inserted successfully",
      id: ids[0],
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while inserting experience",
      details: error.message,
    });
  }
};

const deleteExperience = async (request, response) => {
  const { id } = request.query;
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [expRows] = await pool.query(`SELECT user_id FROM user_professional WHERE id = ? LIMIT 1`, [id]);
      if (expRows.length === 0) {
        return response.status(404).json({ message: "Experience record not found" });
      }
      if (Number(expRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You can only delete your own experience records." });
      }
    }
    const result = await JobsModel.deleteExperience(id);
    response.status(200).send({
      message: "Experience has been deleted",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while deleting experience",
      details: error.message,
    });
  }
};

const getQualification = async (request, response) => {
  try {
    const qualifications = await JobsModel.getQualification();
    response.status(200).send({
      message: "Qualifications fetched successfully",
      data: qualifications,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching qualifications",
      details: error.message,
    });
  }
};

const getCourses = async (request, response) => {
  try {
    const courses = await JobsModel.getCourses();
    response.status(200).send({
      message: "Courses fetched successfully",
      data: courses,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching courses",
      details: error.message,
    });
  }
};

const getSpecialization = async (request, response) => {
  try {
    const specializations = await JobsModel.getSpecialization();
    response.status(200).send({
      message: "Specialization fetched successfully",
      data: specializations,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching specialization",
      details: error.message,
    });
  }
};

const getColleges = async (request, response) => {
  try {
    const colleges = await JobsModel.getColleges();
    response.status(200).send({
      message: "Colleges fetched successfully",
      data: colleges,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching colleges",
      details: error.message,
    });
  }
};

const getCourseType = async (request, response) => {
  const types = await JobsModel.getCourseType();
  response.status(200).send({
    message: "Course types fetched successfully",
    data: types,
  });
};

const deleteProject = async (request, response) => {
  const { id } = request.query;
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [projRows] = await pool.query(`SELECT user_id FROM user_projects WHERE id = ? LIMIT 1`, [id]);
      if (projRows.length === 0) {
        return response.status(404).json({ message: "Project not found" });
      }
      if (Number(projRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You can only delete your own projects." });
      }
    }
    const result = await JobsModel.deleteProject(id);
    response.status(200).send({
      message: "Projects has been deleted",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while deleting project",
      details: error.message,
    });
  }
};

const saveJobPost = async (request, response) => {
  const user_id = Number(request.user?.role_id) === 1 && request.body?.user_id ? request.body.user_id : request.user?.id;
  const job_post_id = request.body.job_post_id || request.body.jobId;
  if (!user_id || !job_post_id) {
    return response.status(400).json({ message: "Missing user_id or job_post_id" });
  }
  try {
    const result = await JobsModel.saveJobPost(user_id, job_post_id);
    response.status(201).send({
      message: "This job has been added to your watchlist",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while adding this job to your watchlist",
      details: error.message,
    });
  }
};

const createJobAlert = async (request, response) => {
  const { user_id, email, phone, job_id, job_title, location, experience, category, skills, frequency } = request.body;
  const effectiveUserId = user_id || request.user?.id || null;
  if (!email || !job_title) {
    return response.status(400).json({ success: false, message: "Email and job title are required" });
  }
  try {
    const result = await JobsModel.createJobAlert({
      user_id: effectiveUserId,
      email,
      phone,
      job_id,
      job_title,
      location,
      experience,
      category,
      skills,
      frequency
    });
    return response.status(201).json({
      success: true,
      message: "Job alert created successfully! We will send you similar jobs.",
      data: result
    });
  } catch (error) {
    console.error("Error creating job alert:", error);
    return response.status(500).json({
      success: false,
      message: "Error while creating job alert",
      details: error.message
    });
  }
};

const getSavedJobs = async (request, response) => {
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  if (!user_id) {
    return response.status(200).send({
      message: "No user id provided",
      data: [],
    });
  }
  try {
    const savedJobs = await JobsModel.getSavedJobs(user_id);
    response.status(200).send({
      message: "Saved jobs fetched successfully",
      data: savedJobs,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching saved jobs",
      details: error.message,
    });
  }
};

const removeSavedJobs = async (request, response) => {
  const id = request.query.id || request.body?.id;
  const requestedUserId = request.query.user_id || request.body?.user_id;
  const user_id = Number(request.user?.role_id) === 1 && requestedUserId ? requestedUserId : request.user?.id;
  const job_post_id = request.query.job_post_id || request.body?.job_post_id || request.query.jobId || request.body?.jobId;
  try {
    if (id && Number(request.user?.role_id) !== 1) {
      const [savedRows] = await pool.query(`SELECT user_id FROM user_saved_jobs WHERE id = ? LIMIT 1`, [id]);
      if (savedRows.length > 0 && Number(savedRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied." });
      }
    }
    const result = await JobsModel.removeSavedJobs(id, user_id, job_post_id);
    response.status(200).send({
      message: "This job has been removed from your watchlist",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while removing this job from your watchlist",
      details: error.message,
    });
  }
};

const checkIsJobApplied = async (request, response) => {
  const { job_post_id } = request.query;
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  try {
    const result = await JobsModel.checkIsJobApplied(user_id, job_post_id);
    response.status(200).send({
      message: "Data fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching data",
      details: error.message,
    });
  }
};

const checkIsJobSaved = async (request, response) => {
  const { job_post_id } = request.query;
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  try {
    const isSaved = await JobsModel.checkIsJobSaved(user_id, job_post_id);
    response.status(200).send({
      message: "Data fetched successfully",
      data: isSaved,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching data",
      details: error.message,
    });
  }
};

const updateJobDescription = async (request, response) => {
  const { job_post_id, description, benefits } = request.body;
  const formattedBenefits = Array.isArray(benefits) ? benefits : [benefits];
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ? LIMIT 1`, [job_post_id]);
      if (!jobRows.length || Number(jobRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You do not own this job post." });
      }
    }
    const result = await JobsModel.updateJobDescription(
      job_post_id,
      description,
      formattedBenefits
    );
    response.status(200).send({
      message: "Job description updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating job description",
      details: error.message,
    });
  }
};

const updateEligibility = async (request, response) => {
  let {
    job_post_id,
    experience_type,
    experience_required,
    salary_type,
    min_salary,
    max_salary,
    diversity_hiring,
    currency_code,
    salary_duration,
    role,
    fixed_format,
    variable_amount,
    variable_format,
    bonus_amount,
    bonus_format,
  } = request.body;
  const rawExpReq = Array.isArray(experience_required)
    ? experience_required.filter(x => x !== null && x !== undefined && String(x).trim() !== "")
    : (experience_required && String(experience_required).trim() !== "" ? [experience_required] : []);
  const formattedExpReq = rawExpReq.map(cleanExpReqItem);
  if (formattedExpReq.length === 1 && formattedExpReq[0] === "Fresher") {
    experience_type = "Fresher";
  }
  const formattedDiversity = Array.isArray(diversity_hiring)
    ? diversity_hiring
    : [diversity_hiring];
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ? LIMIT 1`, [job_post_id]);
      if (!jobRows.length || Number(jobRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You do not own this job post." });
      }
    }
    const result = await JobsModel.updateEligibility(
      job_post_id,
      experience_type,
      formattedExpReq,
      salary_type,
      min_salary,
      max_salary,
      formattedDiversity,
      currency_code,
      salary_duration,
      fixed_format,
      variable_amount,
      variable_format,
      bonus_amount,
      bonus_format
    );
    response.status(200).send({
      message: "Job updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating job",
      details: error.message,
    });
  }
};

const updateJobNature = async (request, response) => {
  const {
    job_post_id,
    job_nature,
    duration_period,
    workplace_type,
    work_location,
  } = request.body;
  const formattedDuration = Array.isArray(duration_period)
    ? duration_period
    : [duration_period];
  const formattedWorkLocation = Array.isArray(work_location)
    ? work_location
    : [work_location];
  try {
    if (Number(request.user?.role_id) !== 1) {
      const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ? LIMIT 1`, [job_post_id]);
      if (!jobRows.length || Number(jobRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You do not own this job post." });
      }
    }
    const result = await JobsModel.updateJobNature(
      job_post_id,
      job_nature,
      formattedDuration,
      workplace_type,
      formattedWorkLocation
    );
    response.status(200).send({
      message: "Job post updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating job post",
      details: error.message,
    });
  }
};

const updateJobBasicDetails = async (request, response) => {
  let {
    job_post_id,
    company_name,
    company_logo,
    about_company,
    job_title,
    job_categories,
    skills,
    openings,
    working_days,
  } = request.body;
  const formattedJobCategory = Array.isArray(job_categories)
    ? job_categories
    : [job_categories];
  const formattedSkills = Array.isArray(skills) ? skills : [skills];

  // 🖼️ Handle Next.js image objects for company_logo
  if (company_logo && typeof company_logo === "object") {
    company_logo = company_logo.src || (company_logo.default && company_logo.default.src) || JSON.stringify(company_logo);
  }

  try {
    if (Number(request.user?.role_id) !== 1) {
      const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ? LIMIT 1`, [job_post_id]);
      if (!jobRows.length || Number(jobRows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).json({ message: "Access denied. You do not own this job post." });
      }
    }
    const result = await JobsModel.updateJobBasicDetails(
      job_post_id,
      company_name,
      company_logo,
      about_company,
      job_title,
      formattedJobCategory,
      formattedSkills,
      openings,
      working_days
    );
    response.status(200).send({
      message: "Job post updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating job post",
      details: error.message,
    });
  }
};

const searchByKeyword = async (request, response) => {
  const { searchTerm, category } = request.query;
  try {
    const result = await JobsModel.searchByKeyword(searchTerm, category);
    response.status(200).send({
      message: "Search results fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching search results",
      details: error.message,
    });
  }
};

const getAppliedCandidatesCount = async (request, response) => {
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  try {
    const appliedCandidates = await JobsModel.getAppliedCandidatesCount(
      user_id
    );
    response.status(200).send({
      message: "Applied candidates count fetched successfully",
      data: appliedCandidates,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching applied candidates count",
      details: error.message,
    });
  }
};

const getLocations = async (request, response) => {
  try {
    const searchTerm = request.query.q || "";
    const results = cities
      .filter((city) =>
        [city.name, city.state, city.country].some((field) =>
          field.toLowerCase().includes(searchTerm.toLowerCase())
        )
      )
      .slice(0, 20); // Limit to 20 results
    response.status(200).send({
      message: "Location fetched successfully",
      data: results,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching location",
      details: error.message,
    });
  }
};

const getLocationCounts = async (request, response) => {
  try {
    const counts = await JobsModel.getLocationCounts();
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    response.status(200).send({
      message: "Location counts fetched successfully",
      data: counts,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching location counts",
      details: error.message,
    });
  }
};

const StatsOfPost = async (request, response) => {
  const { user_id, job_post_id } = request.query;
  try {
    const appliedCandidates = await JobsModel.StatsOfPost(user_id, job_post_id);
    response.status(200).send({
      message: "Applied candidates count of post fetched successfully",
      data: appliedCandidates,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching applied candidates count",
      details: error.message,
    });
  }
};

const getAllCandidateByRecruiter = async (request, response) => {
  const { limit, page } = request.query;
  const user_id = Number(request.user?.role_id) === 1 && request.query?.user_id ? request.query.user_id : request.user?.id;
  try {
    const result = await JobsModel.getAllCandidateByRecruiter(
      user_id,
      limit ? Number(limit) : undefined,
      page ? Number(page) : undefined
    );
    const hasPagination = limit !== undefined && page !== undefined;
    const data = hasPagination ? result.candidates : (result.candidates || result);
    const total = hasPagination ? result.total : (result.total !== undefined ? result.total : data.length);

    response.status(200).send({
      message: "Candidates fetched successfully",
      data: data,
      total: total,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching candidates",
      details: error.message,
    });
  }
};

const getAllAppliedCandidates = async (request, response) => {
  const { limit, page } = request.query;
  try {
    const result = await JobsModel.getAllAppliedCandidates(
      limit ? Number(limit) : undefined,
      page ? Number(page) : undefined
    );
    const hasPagination = limit !== undefined && page !== undefined;
    const data = hasPagination ? result.candidates : (result.candidates || result);
    const total = hasPagination ? result.total : (result.total !== undefined ? result.total : data.length);

    response.status(200).send({
      message: "Data fetched successfully",
      data: data,
      total: total,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error fetching candidates",
      details: error.message,
    });
  }
};

const getHomePageStats = async (request, response) => {
  try {
    const stats = await JobsModel.getHomePageStats();
    response.setHeader("Cache-Control", "public, max-age=180, stale-while-revalidate=600");
    response.status(200).send({
      message: "Home page stats fetched successfully",
      data: stats,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching home page stats",
      details: error.message,
    });
  }
};

const getTrendingSearches = async (request, response) => {
  try {
    const trending = await JobsModel.getTrendingSearches();
    response.setHeader("Cache-Control", "public, max-age=180, stale-while-revalidate=600");
    response.status(200).send({
      message: "Trending searches fetched successfully",
      data: trending,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching trending searches",
      details: error.message,
    });
  }
};

const getSearchSuggestions = async (request, response) => {
  try {
    const { q, type } = request.query;
    const suggestions = await JobsModel.getSearchSuggestions(q, type);
    response.setHeader("Cache-Control", "public, max-age=120, stale-while-revalidate=300");
    response.status(200).send({
      message: "Suggestions fetched successfully",
      data: suggestions,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching suggestions",
      details: error.message,
    });
  }
};

const getUniqueCompanies = async (request, response) => {
  try {
    const companies = await JobsModel.getUniqueCompanies();
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    response.status(200).send({
      message: "Companies fetched successfully",
      data: companies,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching companies",
      details: error.message,
    });
  }
};

const getTopCompanies = async (request, response) => {
  try {
    const limit = parseInt(request.query.limit) || 12;
    const companies = await JobsModel.getTopCompanies(limit);
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    response.status(200).send({
      message: "Top companies fetched successfully",
      data: companies,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching top companies",
      details: error.message,
    });
  }
};

const getSuperAdminDashboardData = async (request, response) => {
  try {
    const { timeFilter, start_date, end_date, startDate, endDate } = request.query;
    const sDate = start_date || startDate || null;
    const eDate = end_date || endDate || null;
    const stats = await JobsModel.getSuperAdminDashboardData(timeFilter, sDate, eDate);
    response.status(200).send({
      message: "Superadmin dashboard stats fetched successfully",
      data: stats,
    });
  } catch (error) {
    console.error("❌ Error in getSuperAdminDashboardData:", error);
    response.status(500).send({
      message: "Error fetching superadmin dashboard stats",
      details: error.message,
    });
  }
};

const getCompanyLogo = async (request, response) => {
  try {
    const { id } = request.params;
    const [rows] = await pool.query(
      `SELECT 
          CASE 
              WHEN job_post.company_logo IS NULL OR job_post.company_logo = '' OR job_post.company_logo LIKE '%dummy_img%' THEN hr_profiles.profile_image
              ELSE job_post.company_logo
          END AS company_logo
       FROM job_post 
       LEFT JOIN hr_profiles ON job_post.user_id = hr_profiles.user_id 
       WHERE job_post.id = ?`,
      [id]
    );
    if (rows.length === 0 || !rows[0].company_logo) {
      return response.status(404).send("Not Found");
    }
    const img = rows[0].company_logo;
    if (img.startsWith("data:")) {
      const matches = img.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.*)$/);
      if (matches && matches.length === 3) {
        const contentType = matches[1];
        const buffer = Buffer.from(matches[2], 'base64');
        response.setHeader('Content-Type', contentType);
        response.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day cache
        return response.send(buffer);
      }
    }
    if (img.startsWith("http") || img.startsWith("/")) {
      if (img.includes("/api/job/logo/")) {
        return response.status(404).send("Not Found");
      }
      return response.redirect(img);
    }
    return response.status(400).send("Invalid logo format");
  } catch (error) {
    console.error("Error fetching company logo:", error);
    return response.status(500).send("Internal server error");
  }
};


const getVenues = async (req, res) => {
  try {
    const data = await JobsModel.getVenues(req.user.id);
    res.send({ success: true, data: data });
  } catch (e) {
    res.status(500).send({ success: false, message: e.message });
  }
};

const createVenue = async (req, res) => {
  try {
    await JobsModel.insertVenue(req.user.id, req.body.address, req.body.url);
    res.send({ success: true, message: 'Venue added' });
  } catch (e) {
    res.status(500).send({ success: false, message: e.message });
  }
};

const getTeamMembers = async (req, res) => {
  try {
    const data = await JobsModel.getTeamMembers(req.user.id);
    res.send({ success: true, data: data });
  } catch (e) {
    res.status(500).send({ success: false, message: e.message });
  }
};

const createTeamMember = async (req, res) => {
  try {
    const { name, email } = req.body;
    if (!name || !email) {
      return res.status(400).send({ success: false, message: "Name and email are required" });
    }

    const officialEmailRegex = /^[a-zA-Z0-9._%+-]+@(?!(gmail\.com|yahoo\.com|hotmail\.com|outlook\.com)$)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/i;
    if (!officialEmailRegex.test(email)) {
      return res.status(400).send({ success: false, message: "Please enter a valid official email." });
    }

    const nameParts = name.trim().split(" ");
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(" ") || " ";

    // Get parent recruiter details
    const [parentRows] = await pool.query(
      "SELECT organization, organization_type_id, phone_code, phone, first_name, last_name FROM users WHERE id = ?",
      [req.user.id]
    );

    let org = null;
    let orgTypeId = null;
    let pCode = "+91";
    // Generate a unique 10-digit phone number to avoid "Phone number already exists!" error
    let pPhone = Math.floor(1000000000 + Math.random() * 9000000000).toString();
    let recruiterName = "A Recruiter";

    if (parentRows.length > 0) {
      org = parentRows[0].organization;
      orgTypeId = parentRows[0].organization_type_id;
      pCode = parentRows[0].phone_code || pCode;
      // Do NOT copy parent's phone, as it must be unique for each user
      recruiterName = `${parentRows[0].first_name} ${parentRows[0].last_name}`.trim();
    }

    // Generate password
    const password = crypto.randomBytes(4).toString("hex");

    // Create user in users table (role_id 3 is Recruiter)
    await UserModel.createUser(
      firstName,
      lastName,
      pCode,
      pPhone,
      email,
      password,
      org,
      orgTypeId,
      3
    );

    // Insert into hr_team_members
    await JobsModel.insertTeamMember(req.user.id, email);

    // Send email with credentials
    await EmailModel.sendTeamMemberInviteEmail(email, password, recruiterName);

    res.send({ success: true, message: "Team member added and email sent" });
  } catch (e) {
    console.error("Error creating team member:", e);
    // If it's a known error from createUser (like email exists) send 400
    if (e.message && e.message.includes("exists")) {
      return res.status(400).send({ success: false, message: e.message });
    }
    res.status(500).send({ success: false, message: e.message });
  }
};

const deleteTeamMember = async (req, res) => {
  try {
    const memberId = req.params.id;
    const parentUserId = req.user.id;

    if (!memberId) {
      return res.status(400).send({ success: false, message: "Member ID is required" });
    }

    const email = await JobsModel.deleteTeamMember(memberId, parentUserId);

    if (email) {
      await JobsModel.deleteSubRecruiterUser(email);
      res.send({ success: true, message: "Team member deleted successfully" });
    } else {
      res.status(404).send({ success: false, message: "Team member not found or unauthorized" });
    }
  } catch (e) {
    console.error("Error deleting team member:", e);
    res.status(500).send({ success: false, message: e.message });
  }
};



const updateJobPosting = async (request, response) => {
  let {
    job_post_id,
    user_id,
    company_name,
    company_logo,
    about_company,
    job_title,
    job_nature,
    duration_period,
    workplace_type,
    work_location,
    job_category,
    skills,
    experience_type,
    experience_required,
    salary_type,
    currency,
    min_salary,
    max_salary,
    diversity_hiring,
    benefits,
    job_description,
    seo_description,
    openings,
    working_days,
    questions,
    salary_duration,
    role,
    industry,
    employment_type,
    willing_to_relocate,
    hybrid_policy,
    educational_qualification,
    candidate_industry,
    hide_salary,
    languages,
    is_walk_in,
    walk_in_start_date,
    walk_in_end_date,
    walk_in_start_time,
    walk_in_end_time,
    recruiter_name,
    mobile_number,
    venue_address,
    google_maps_url,
    team_members,
    apply_link,
    stipend_type,
    stipend_amount,
    internship_start_type,
    internship_start_date,
    last_date_to_apply,
    expire_in_months,
  } = request.body;

  const validExpireMonths = [0.5, 1, 2, 3, 4, 5, 6].includes(Number(expire_in_months))
    ? Number(expire_in_months)
    : null;

  openings = openings && !isNaN(openings) ? parseInt(openings, 10) : null;

  if (company_logo && typeof company_logo === "object") {
    company_logo = company_logo.src || (company_logo.default && company_logo.default.src) || JSON.stringify(company_logo);
  }

  const formattedDuration = Array.isArray(duration_period) ? duration_period : (duration_period ? [duration_period] : ["Permanent"]);
  const formattedJobCategory = Array.isArray(job_category) ? job_category : (job_category ? [job_category] : []);
  const formattedSkills = Array.isArray(skills) ? skills : (skills ? [skills] : []);
  const rawExpReq = Array.isArray(experience_required)
    ? experience_required.filter(x => x !== null && x !== undefined && String(x).trim() !== "")
    : (experience_required && String(experience_required).trim() !== "" ? [experience_required] : []);
  const formattedExpReq = rawExpReq.map(cleanExpReqItem);
  if (formattedExpReq.length === 1 && formattedExpReq[0] === "Fresher") {
    experience_type = "Fresher";
  }
  const formattedDiversity = Array.isArray(diversity_hiring) ? diversity_hiring : (diversity_hiring ? [diversity_hiring] : []);
  const formattedBenefits = Array.isArray(benefits) ? benefits : (benefits ? [benefits] : []);
  const formatQuestions = Array.isArray(questions)
    ? questions.filter(q => q && typeof q === 'object' && q.question)
    : (questions && typeof questions === 'object' && questions.question ? [questions] : []);
  const formattedWorkLocation = Array.isArray(work_location) ? work_location : (work_location ? [work_location] : ["Pan India"]);
  const formattedLanguages = Array.isArray(languages) ? languages : (languages ? [languages] : []);

  try {
    const targetJobId = job_post_id || request.body.id;
    if (!targetJobId) {
      return response.status(400).send({
        success: false,
        message: "Job post ID is required.",
      });
    }

    const [existingJobs] = await pool.query(
      "SELECT id, user_id FROM job_post WHERE id = ?",
      [targetJobId]
    );

    if (!existingJobs || existingJobs.length === 0) {
      return response.status(404).send({
        success: false,
        message: "Job post not found.",
      });
    }

    const currentJob = existingJobs[0];
    const requestingUserId = request.user?.id || user_id;
    const isSuperAdmin = request.user?.role_id === 1 || request.user?.role_name === 'SUPER-ADMIN' || request.user?.role_name === 'SUPERADMIN';
    let isAuthorized = isSuperAdmin || (Number(currentJob.user_id) === Number(requestingUserId));

    if (!isAuthorized && requestingUserId) {
      const [userRows] = await pool.query(
        "SELECT id, company_id, master_recruiter_id FROM users WHERE id IN (?, ?)",
        [currentJob.user_id, requestingUserId]
      );
      if (userRows.length >= 1) {
        const jobOwner = userRows.find(u => Number(u.id) === Number(currentJob.user_id));
        const requestingUser = userRows.find(u => Number(u.id) === Number(requestingUserId));
        if (
          (jobOwner?.company_id && requestingUser?.company_id && Number(jobOwner.company_id) === Number(requestingUser.company_id)) ||
          (requestingUser?.master_recruiter_id && Number(requestingUser.master_recruiter_id) === Number(jobOwner?.id)) ||
          (jobOwner?.master_recruiter_id && Number(jobOwner.master_recruiter_id) === Number(requestingUser?.id)) ||
          (jobOwner?.master_recruiter_id && requestingUser?.master_recruiter_id && Number(jobOwner.master_recruiter_id) === Number(requestingUser.master_recruiter_id))
        ) {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized) {
      return response.status(403).send({
        success: false,
        message: "You are not authorized to edit this job post.",
      });
    }

    await JobsModel.updateJobPosting(
      targetJobId,
      currentJob.user_id,
      company_name,
      company_logo,
      about_company,
      job_title,
      job_nature,
      formattedDuration,
      workplace_type,
      formattedWorkLocation,
      formattedJobCategory,
      formattedSkills,
      experience_type,
      formattedExpReq,
      salary_type,
      currency,
      min_salary,
      max_salary,
      formattedDiversity,
      formattedBenefits,
      job_description,
      seo_description,
      openings,
      working_days,
      formatQuestions,
      salary_duration,
      role,
      industry,
      employment_type,
      willing_to_relocate,
      hybrid_policy,
      educational_qualification,
      candidate_industry,
      hide_salary,
      formattedLanguages,
      is_walk_in,
      walk_in_start_date,
      walk_in_end_date,
      walk_in_start_time,
      walk_in_end_time,
      recruiter_name,
      mobile_number,
      venue_address,
      google_maps_url,
      team_members,
      apply_link,
      validExpireMonths
    );

    return response.status(200).send({
      message: "Job updated successfully",
      success: true
    });
  } catch (error) {
    console.error("Error in updateJobPosting:", error);
    response.status(500).send({
      message: "Internal Server Error",
      details: error.message,
    });
  }
};

const deleteJobPost = async (req, res) => {
  const id = req.body?.id || req.query?.id || req.params?.id;
  try {
    const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ?`, [id]);
    if (!jobRows || jobRows.length === 0) {
      return res.status(404).json({ success: false, message: "Job post not found" });
    }
    const recruiterUserId = jobRows[0]?.user_id;
    const isOwner = Number(recruiterUserId) === Number(req.user?.id);
    const isSuperAdmin = req.user?.role_id === 1;
    if (!isOwner && !isSuperAdmin) {
      return res.status(403).json({ success: false, message: "Access denied. You do not have permission to delete this job post." });
    }

    const result = await JobsModel.deleteJobPost(id);

    if (recruiterUserId) {
      await pool.query(
        `UPDATE subscription_usage su
         JOIN recruiter_subscriptions rs ON su.subscription_id = rs.id
         SET su.job_posts_used = GREATEST(0, su.job_posts_used - 1)
         WHERE rs.recruiter_id = ?`,
        [recruiterUserId]
      ).catch(err => console.error("⚠️ Failed to decrement job_posts_used:", err.message));
    }

    res.status(200).send({
      success: true,
      message: "Job post deleted successfully",
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error while deleting job post",
      details: error.message,
    });
  }
};
const makeJobActive = async (request, response) => {
  const { id } = request.body;
  try {
    const [jobRows] = await pool.query(`SELECT user_id FROM job_post WHERE id = ?`, [id]);
    if (!jobRows || jobRows.length === 0) {
      return response.status(404).json({ message: "Job post not found" });
    }
    const isOwner = Number(jobRows[0]?.user_id) === Number(request.user?.id);
    const isSuperAdmin = request.user?.role_id === 1;
    if (!isOwner && !isSuperAdmin) {
      return response.status(403).json({ message: "Access denied. You do not have permission to modify this job post." });
    }

    // 🛡️ Enforce active jobs limit from subscription plan
    if (jobRows.length > 0) {
      const recruiterUserId = jobRows[0].user_id;
      const [subRows] = await pool.query(`
        SELECT sp.active_job_limit 
        FROM recruiter_subscriptions rs
        INNER JOIN subscription_plans sp ON rs.plan_id = sp.id
        WHERE rs.recruiter_id = ? AND rs.status = 'Active'
        ORDER BY rs.id DESC LIMIT 1
      `, [recruiterUserId]);

      if (subRows.length > 0) {
        const activeLimit = subRows[0].active_job_limit;
        const [activeCountRows] = await pool.query(
          `SELECT COUNT(*) AS count FROM job_post WHERE user_id = ? AND (is_closed = 0 OR is_closed IS NULL) AND approval_status = 'approved'`,
          [recruiterUserId]
        );
        if (activeCountRows[0].count >= activeLimit) {
          return response.status(403).json({
            message: "Maximum Active Job Limit Reached",
            details: `You have reached your maximum active job limit (${activeLimit}). Close an existing job or upgrade your plan.`
          });
        }
      }
    }

    const result = await JobsModel.makeJobActive(id);
    response.status(200).send({
      message: "Job registration has been made active successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while activating job registration",
      details: error.message,
    });
  }
};
const saveCandidateHR = async (req, res) => {
  try {
    const recruiter_id = req.user.id;
    const { candidate_id, applied_jobs_id } = req.body;
    await JobsModel.saveCandidateToDB(recruiter_id, candidate_id, applied_jobs_id);
    res.send({ success: true, message: "Candidate saved successfully" });
  } catch (error) {
    res.status(500).send({ success: false, message: error.message });
  }
};

const getSavedCandidatesHR = async (req, res) => {
  try {
    const recruiter_id = req.user.id;
    const candidates = await JobsModel.getSavedCandidatesFromDB(recruiter_id);
    res.send({ success: true, data: candidates });
  } catch (error) {
    res.status(500).send({ success: false, message: error.message });
  }
};

const removeSavedCandidateHR = async (req, res) => {
  try {
    const recruiter_id = req.user.id;
    const { candidate_id } = req.query;
    await JobsModel.removeSavedCandidateFromDB(recruiter_id, candidate_id);
    res.send({ success: true, message: "Candidate removed successfully" });
  } catch (error) {
    res.status(500).send({ success: false, message: error.message });
  }
};
const updateJobStatus = async (req, res) => {
  try {
    let { applied_jobs_id, applied_job_id, id, post_id, candidate_id, user_id, status } = req.body;
    let targetId = applied_jobs_id || applied_job_id || id;
    const targetUserId = candidate_id || user_id;

    // Resolve by (postId, userId) when available for 100% accuracy
    if (post_id && targetUserId) {
      const [rows] = await pool.query(
        'SELECT id FROM applied_jobs WHERE postId = ? AND userId = ?',
        [post_id, targetUserId]
      );
      if (rows && rows.length > 0) {
        targetId = rows[0].id;
      }
    }

    // If still not resolved and targetId given, verify it exists in applied_jobs
    if (!targetId && id) {
      const [byAppId] = await pool.query('SELECT id FROM applied_jobs WHERE id = ?', [id]);
      if (byAppId && byAppId.length > 0) {
        targetId = byAppId[0].id;
      }
    }

    if (!targetId && (!post_id || !targetUserId)) {
      return res.status(400).send({ success: false, message: "applied_jobs_id or (post_id and user_id) are required" });
    }

    if (!status) {
      return res.status(400).send({ success: false, message: "status is required" });
    }

    // Authorization: verify recruiter owns the job post associated with this application (or is Super Admin)
    if (Number(req.user?.role_id) !== 1) {
      const [ownerRows] = await pool.query(
        `SELECT jp.user_id AS recruiter_id
         FROM applied_jobs aj
         INNER JOIN job_post jp ON aj.postId = jp.id
         WHERE aj.id = ? OR (aj.postId = ? AND aj.userId = ?)
         LIMIT 1`,
        [targetId || 0, post_id || 0, targetUserId || 0]
      );
      if (!ownerRows.length) {
        return res.status(404).send({ success: false, message: "Application not found" });
      }
      if (Number(ownerRows[0].recruiter_id) !== Number(req.user?.id)) {
        const [teamCheck] = await pool.query(
          `SELECT id FROM sub_recruiters WHERE ((main_recruiter_id = ? AND sub_recruiter_id = ?) OR (main_recruiter_id = ? AND sub_recruiter_id = ?)) AND status = 'active' LIMIT 1`,
          [req.user.id, ownerRows[0].recruiter_id, ownerRows[0].recruiter_id, req.user.id]
        );
        if (!teamCheck.length) {
          return res.status(403).send({ success: false, message: "Access denied. You do not have permission to update this application status." });
        }
      }
    }

    // Update applied_jobs table
    if (targetId) {
      await pool.query('UPDATE applied_jobs SET status = ? WHERE id = ?', [status, targetId]);
    }
    if (post_id && targetUserId) {
      await pool.query('UPDATE applied_jobs SET status = ? WHERE postId = ? AND userId = ?', [status, post_id, targetUserId]);
    }

    // Record in applied_job_status_history for consistent status history tracking
    try {
      const [jobRow] = await pool.query(
        'SELECT id, userId FROM applied_jobs WHERE id = ? OR (postId = ? AND userId = ?) LIMIT 1',
        [targetId || 0, post_id || 0, targetUserId || 0]
      );
      if (jobRow && jobRow.length > 0) {
        await pool.query(
          'INSERT INTO applied_job_status_history (applied_job_id, status, user_id) VALUES (?, ?, ?)',
          [jobRow[0].id, status, jobRow[0].userId]
        );
      }
    } catch (historyErr) {
      console.warn("Could not insert into applied_job_status_history:", historyErr.message);
    }

    res.send({ success: true, message: "Status updated successfully" });
  } catch (error) {
    console.error("updateJobStatus error:", error);
    res.status(500).send({ success: false, message: error.message });
  }
};


const batchEnrichJobsWithRecruiterInfo = async (rawList) => {
  if (!Array.isArray(rawList) || rawList.length === 0) return rawList;
  const userIds = [...new Set(rawList.map(j => j.user_id).filter(Boolean))];
  if (userIds.length === 0) return rawList;

  try {
    const [[userRows], [subRows], [activeCountRows]] = await Promise.all([
      pool.query(
        "SELECT id, role_id, first_name, last_name, email FROM users WHERE id IN (?)",
        [userIds]
      ),
      pool.query(
        `SELECT rs.recruiter_id, sp.name AS plan_name, sp.active_job_limit
         FROM recruiter_subscriptions rs
         JOIN subscription_plans sp ON rs.plan_id = sp.id
         WHERE rs.recruiter_id IN (?)
         ORDER BY rs.id ASC`,
        [userIds]
      ),
      pool.query(
        `SELECT user_id, COUNT(*) AS count
         FROM job_post
         WHERE user_id IN (?) AND (is_closed = 0 OR is_closed IS NULL) AND approval_status = 'approved'
         GROUP BY user_id`,
        [userIds]
      ),
    ]);
    const userMap = new Map(userRows.map(u => [u.id, u]));
    const subMap = new Map(subRows.map(s => [s.recruiter_id, s]));
    const countMap = new Map(activeCountRows.map(c => [c.user_id, c.count]));

    return rawList.map(job => {
      const previewToken = createJobPreviewToken(job.id);
      const withPreview = previewToken ? { ...job, preview_token: previewToken } : job;
      if (!job.user_id) return withPreview;
      const user = userMap.get(job.user_id);
      const isSuperAdmin = user?.role_id === 1;
      const fullName = user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() : '';

      if (isSuperAdmin) {
        return {
          ...withPreview,
          recruiter_name: (job.recruiter_name && job.recruiter_name.trim()) ? job.recruiter_name : (fullName || job.recruiter_name),
          posted_by_name: fullName || job.recruiter_name,
          recruiter_email: user?.email,
          recruiter_plan_name: 'Admin',
          recruiter_active_limit: 0,
          recruiter_active_count: 0,
          recruiter_can_approve: true
        };
      }

      const sub = subMap.get(job.user_id);
      const planName = sub?.plan_name || 'Basic';
      const activeLimit = sub?.active_job_limit !== undefined ? sub.active_job_limit : 3;
      const activeCount = countMap.get(job.user_id) || 0;
      const canApprove = activeLimit === 0 || activeCount < activeLimit;

      return {
        ...withPreview,
        recruiter_name: (job.recruiter_name && job.recruiter_name.trim()) ? job.recruiter_name : (fullName || job.recruiter_name),
        posted_by_name: fullName || job.recruiter_name,
        recruiter_email: user?.email,
        recruiter_plan_name: planName,
        recruiter_active_limit: activeLimit,
        recruiter_active_count: activeCount,
        recruiter_can_approve: canApprove
      };
    });
  } catch (err) {
    console.error("Error in batchEnrichJobsWithRecruiterInfo:", err);
    return rawList;
  }
};

const getPendingJobs = async (request, response) => {
  const { limit, page, search, start_date, end_date } = request.query;

  // 1. Auto-approve any pending jobs whose recruiter, company, or peer master has auto_approve enabled
  await syncPendingAutoApproveJobs();

  const filters = {
    limit: limit ? parseInt(limit) : 20,
    page: page ? parseInt(page) : 1,
    approval_status: 'pending'
  };
  if (search) filters.searchTerm = search;
  if (start_date) filters.start_date = start_date;
  if (end_date) filters.end_date = end_date;

  try {
    const postsResult = await JobsModel.getJobPosts(filters);
    const rawList = postsResult?.data || (Array.isArray(postsResult) ? postsResult : []);

    const enrichedList = await batchEnrichJobsWithRecruiterInfo(rawList);

    if (postsResult && postsResult.data) {
      postsResult.data = enrichedList;
    }

    response.status(200).send({
      message: "Pending job posts fetched successfully",
      data: postsResult && postsResult.data ? postsResult : enrichedList,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error fetching pending job posts",
      details: error.message,
    });
  }
};

const approveJob = async (request, response) => {
  const { id } = request.params;
  try {
    // 1. Get job and recruiter info
    const [jobRows] = await pool.query(
      "SELECT id, user_id, job_title, company_name, approval_status FROM job_post WHERE id = ?",
      [id]
    );
    if (!jobRows || jobRows.length === 0) {
      return response.status(404).send({ message: "Job post not found" });
    }
    const job = jobRows[0];
    const recruiterUserId = job.user_id;

    // 2. Enforce active job limit for recruiter using company-aware resolver
    if (recruiterUserId) {
      const planInfo = await getUserEffectivePlanLimit(recruiterUserId);

      if (!planInfo.isSuperAdmin && planInfo.activeLimit > 0) {
        const [activeCountRows] = await pool.query(
          `SELECT COUNT(*) AS count FROM job_post WHERE user_id = ? AND (is_closed = 0 OR is_closed IS NULL) AND approval_status = 'approved'`,
          [recruiterUserId]
        );
        const activeJobsCount = activeCountRows[0]?.count || 0;

        if (activeJobsCount >= planInfo.activeLimit) {
          return response.status(400).send({
            message: "Active Job Limit Reached",
            details: `Cannot approve job: Recruiter "${job.company_name || 'Recruiter'}" has reached their ${planInfo.planName} Plan active limit (${activeJobsCount}/${planInfo.activeLimit} active slots used). The recruiter must upgrade their plan or close an existing active job before this job can be approved.`
          });
        }
      }
    }

    const result = await JobsModel.updateApprovalStatus(id, 'approved');

    // Fetch the job details to send notification
    const filters = { id: id };
    const posts = await JobsModel.getJobPosts(filters);

    if (posts && posts.length > 0) {
      const job = posts[0];
      const notificationIcon = (job.company_logo && typeof job.company_logo === 'string' && !job.company_logo.startsWith('data:'))
        ? job.company_logo
        : "/favicon.png";

      let notificationTitle = "";
      let notificationBody = "";

      if (job.job_nature === "Job") {
        notificationTitle = "New Job Alert! 💼";
        notificationBody = `${job.job_title} at ${job.company_name} - Apply now and kickstart your career!`;
      } else if (job.job_nature === "Internship") {
        notificationTitle = "New Internship Alert! 🚀";
        notificationBody = `${job.job_title} at ${job.company_name} - Gain hands-on experience and grow your skills!`;
      } else if (job.job_nature === "Scholarship") {
        notificationTitle = "New Scholarship Opportunity! 🎓";
        notificationBody = `${job.job_title} at ${job.company_name} - Apply now and fund your education!`;
      } else {
        notificationTitle = "New Opportunity! 🌟";
        notificationBody = `${job.job_title} at ${job.company_name} - Check it out now!`;
      }

      const message = {
        notification: {
          title: notificationTitle,
          body: notificationBody,
        },
        webpush: {
          notification: {
            icon: notificationIcon,
            requireInteraction: true,
          },
          fcm_options: {
            link: "https://careerfast.com/job-portal",
          },
        },
        topic: "allUsers",
      };

      try {
        await admin.messaging().send(message);
        console.log("✅ Notification sent successfully for approved job");
      } catch (err) {
        console.error("❌ Error sending broadcast:", err.message);
      }
    }

    response.status(200).send({
      message: "Job approved successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error approving job",
      details: error.message,
    });
  }
};

const rejectJob = async (request, response) => {
  const { id } = request.params;
  const { reason } = request.body;
  try {
    const result = await JobsModel.updateApprovalStatus(id, 'rejected', reason);
    response.status(200).send({
      message: "Job rejected successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error rejecting job",
      details: error.message,
    });
  }
};

const approveAllJobs = async (request, response) => {
  try {
    // 1. First sync any pending jobs for auto-approved accounts
    await syncPendingAutoApproveJobs();

    const [pendingJobs] = await pool.query(
      `SELECT id, user_id, job_title, company_name FROM job_post WHERE approval_status = 'pending' AND (is_closed = 0 OR is_closed IS NULL)`
    );

    if (!pendingJobs || pendingJobs.length === 0) {
      return response.status(200).send({
        message: "All eligible pending jobs approved successfully",
        approvedCount: 0,
        skippedCount: 0
      });
    }

    let approvedCount = 0;
    let skippedCount = 0;
    const skippedJobs = [];
    const recruiterActiveCounts = {};

    for (const job of pendingJobs) {
      const recruiterUserId = job.user_id;

      if (recruiterUserId) {
        const planInfo = await getUserEffectivePlanLimit(recruiterUserId);

        if (!planInfo.isSuperAdmin && planInfo.activeLimit > 0) {
          if (recruiterActiveCounts[recruiterUserId] === undefined) {
            const [activeCountRows] = await pool.query(
              `SELECT COUNT(*) AS count FROM job_post WHERE user_id = ? AND (is_closed = 0 OR is_closed IS NULL) AND approval_status = 'approved'`,
              [recruiterUserId]
            );
            recruiterActiveCounts[recruiterUserId] = activeCountRows[0]?.count || 0;
          }

          if (recruiterActiveCounts[recruiterUserId] >= planInfo.activeLimit) {
            skippedCount++;
            skippedJobs.push({
              id: job.id,
              title: job.job_title,
              company: job.company_name,
              reason: `Limit reached (${recruiterActiveCounts[recruiterUserId]}/${planInfo.activeLimit})`
            });
            continue;
          }

          recruiterActiveCounts[recruiterUserId]++;
        }
      }

      await JobsModel.updateApprovalStatus(job.id, 'approved');
      approvedCount++;
    }

    response.status(200).send({
      message: `Approved ${approvedCount} job(s).${skippedCount > 0 ? ` Skipped ${skippedCount} job(s) because recruiter reached their plan active limit.` : ''}`,
      approvedCount,
      skippedCount,
      skippedJobs
    });
  } catch (error) {
    response.status(500).send({
      message: "Error approving all pending jobs",
      details: error.message,
    });
  }
};

module.exports = {
  deleteJobPost, makeJobActive, saveCandidateHR, getSavedCandidatesHR, removeSavedCandidateHR, updateJobStatus,
  getVenues, createVenue, getTeamMembers, createTeamMember,
  getCompanyLogo,
  insertJobNature,
  getJobNature,
  insertWorkPlaceType,
  getWorkplaceType,
  getWorklocation,
  getInternshipDuration,
  getDurationPeriod,
  getBenefits,
  getGender,
  getEligibility,
  getSalaryType,
  jobPosting,
  updateJobPosting,
  applyForJob,
  getJobAppliedCandidates,
  getYears,
  getSkills,
  getJobCategories,
  getSalaryRanges,
  getJobPosts,
  registrationClose,
  getExperienceRange,
  insertProjects,
  updateProject,
  updateResume,
  updateSkills,
  updateVisibility,
  updateAbout,
  getJobPostByUserId,
  getClasses,
  updateExperience,
  insertExperience,
  deleteExperience,
  getQualification,
  getCourses,
  getSpecialization,
  getColleges,
  getCourseType,
  deleteProject,
  saveJobPost,
  createJobAlert,
  getSavedJobs,
  removeSavedJobs,
  checkIsJobApplied,
  checkIsJobSaved,
  updateJobDescription,
  searchByKeyword,
  updateEligibility,
  updateJobNature,
  updateJobBasicDetails,
  getAppliedCandidatesCount,
  getLocations,
  StatsOfPost,
  getAllCandidateByRecruiter,
  getAllAppliedCandidates,
  getHomePageStats,
  getTrendingSearches,
  getSearchSuggestions,
  getUniqueCompanies,
  getTopCompanies,
  getSuperAdminDashboardData,
  deleteTeamMember,
  getPendingJobs,
  approveJob,
  rejectJob,
  approveAllJobs,
  makeJobActive,
  deleteJobPost,
  handleCandidateApplicationConfirmation,
  getLocationCounts,
};
