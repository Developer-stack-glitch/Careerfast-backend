const userModel = require("../models/UserModel");
const admin = require("../config/firebase");
const { sendApplicationStatusEmail, sendCandidateWelcomeEmail, isResetAuthorized, consumeResetAuthorization } = require("../models/EmailModel");
const pool = require("../config/dbConfig");

const getUsers = async (request, response) => {
  try {
    const { page, limit, search, status, role, start_date, end_date, startDate, endDate, timeFilter, sortBy, sortOrder, sort_by, sort_order } = request.query;
    const finalStartDate = start_date || startDate || null;
    const finalEndDate = end_date || endDate || null;
    const finalSortBy = sortBy || sort_by || null;
    const finalSortOrder = sortOrder || sort_order || null;
    const excludeDeactivated = Number(request.user?.role_id) === 3;
    const usersData = await userModel.getUsers(page, limit, search, status, role, finalStartDate, finalEndDate, timeFilter, finalSortBy, finalSortOrder, excludeDeactivated);
    
    response.status(200).json({
      message: "Users data fetched successfully",
      data: usersData, // Could be the array, or the paginated object { users, total, totalPages, currentPage }
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while fetching users",
      details: error.message,
    });
  }
};

const createUser = async (request, response) => {
  const {
    first_name,
    last_name,
    phone_code,
    phone,
    email,
    password,
    organization,
    organization_type_id,
    role_id,
  } = request.body;

  if (
    !first_name ||
    !last_name ||
    !phone_code ||
    !phone ||
    !email ||
    !password ||
    !role_id
  ) {
    return response.status(400).json({
      message: "Missing required fields",
      required: [
        "first_name",
        "last_name",
        "phone_code",
        "phone",
        "email",
        "password",
        "role_id",
      ],
    });
  }

  // Security: enforce minimum password length
  if (String(password).length < 8) {
    return response.status(400).json({
      success: false,
      message: "Password must be at least 8 characters long.",
    });
  }

  // Security: Restrict public registration strictly to Candidate (2) or Recruiter (3)
  if (Number(role_id) === 1) {
    return response.status(403).json({
      success: false,
      message: "Administrative accounts cannot be created via public registration.",
    });
  }
  const effectiveRoleId = Number(role_id) === 3 ? 3 : 2;

  // Recruiter role strictly requires an official corporate work email
  if (effectiveRoleId === 3) {
    const domain = (email || "").split("@")[1]?.toLowerCase();
    const blockedPersonalDomains = [
      "gmail.com",
      "googlemail.com",
      "yahoo.com",
      "yahoo.co.in",
      "yahoo.co.uk",
      "outlook.com",
      "hotmail.com",
      "live.com",
      "msn.com",
      "icloud.com",
      "me.com",
      "mac.com",
      "aol.com",
      "zoho.com",
      "protonmail.com",
      "proton.me",
      "mail.com",
      "gmx.com",
      "yandex.com",
      "rediffmail.com",
    ];
    if (blockedPersonalDomains.includes(domain)) {
      return response.status(400).json({
        message:
          "Personal email addresses (@gmail, @yahoo, @outlook, etc.) are not allowed for recruiters. Please enter your official company work email.",
      });
    }
  }
  try {
    const extraData = {
      ...request.body,
      designation: request.body.designation,
      location: request.body.location,
      profile_image: request.body.profile_image,
      address1: request.body.address1,
      address2: request.body.address2,
      city: request.body.city,
      state: request.body.state,
      country: request.body.country,
      pincode: request.body.pincode,
      experience_from: request.body.experience_from,
      experience_to: request.body.experience_to,
      hiring_experience: request.body.hiring_experience,
      hiring_levels: request.body.hiring_levels,
      referral_code: request.body.referral_code,
      industries: request.body.industries,
      functions: request.body.functions,
      skills: request.body.skills,
      previous_companies: request.body.previous_companies,
    };

    const result = await userModel.createUser(
      first_name,
      last_name,
      phone_code,
      phone,
      email,
      password,
      organization,
      organization_type_id,
      effectiveRoleId,
      extraData
    );

    // If candidate registered (role_id 2 or not 3), trigger welcome email notification with professional UI
    if (effectiveRoleId == 2) {
      sendCandidateWelcomeEmail({
        email,
        first_name,
        last_name,
      }).catch((emailErr) => {
        console.error("Async candidate welcome email error:", emailErr);
      });
    }

    response.status(201).json({
      success: true,
      message: "User created successfully",
      data: result,
    });
  } catch (error) {
    console.error("❌ Error in createUser:", error?.message || error);
    const isConflict = error.message && (
      error.message.toLowerCase().includes("already exists") ||
      error.message.toLowerCase().includes("duplicate") ||
      error.message.toLowerCase().includes("not allowed")
    );
    response.status(isConflict ? 400 : 500).json({
      success: false,
      message: error.message || "Error creating user",
      details: error.message,
    });
  }
};

const updateUser = async (request, response) => {
  const targetId = request.params.id;
  const isSuperAdmin = request.user?.role_id === 1;
  const isSelf = Number(request.user?.id) === Number(targetId);
  if (!isSuperAdmin && !isSelf) {
    return response.status(403).json({ message: "Access denied. You can only update your own profile." });
  }

  const { id, name, email, gender } = request.body;
  try {
    const result = await userModel.updateUser(
      targetId,
      name,
      email,
      gender
    );
    response.status(200).json({
      message: "User updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error updating user",
      details: error.message,
    });
  }
};

const deleteUser = async (request, response) => {
  const targetId = request.params.id;
  const isSuperAdmin = request.user?.role_id === 1;
  const isSelf = Number(request.user?.id) === Number(targetId);
  if (!isSuperAdmin && !isSelf) {
    return response.status(403).json({ message: "Access denied. Admin authorization required." });
  }

  try {
    const result = await userModel.deleteUser(targetId);
    response.status(200).json({
      message: "User has been deleted",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error deleting user",
      details: error.message,
    });
  }
};

const forgotPassword = async (request, response) => {
  const { email, password, newPassword, role_id, reset_token } = request.body;
  const targetPassword = password || newPassword;

  if (!email || !targetPassword) {
    return response.status(400).json({
      message: "Email and new password are required",
    });
  }

  if (String(targetPassword).length < 8) {
    return response.status(400).json({
      message: "New password must be at least 8 characters long.",
    });
  }

  // Security Check: Verify user is either authenticated with matching email,
  // or has recently verified OTP for this email.
  const isAuthenticatedUser = request.user && request.user.email && request.user.email.toLowerCase() === email.toLowerCase();
  const hasValidOtpReset = isResetAuthorized(email, reset_token);

  if (!isAuthenticatedUser && !hasValidOtpReset) {
    return response.status(403).json({
      message: "Password reset authorization required. Please verify OTP first.",
    });
  }

  try {
    const result = await userModel.forgotPassword(email, targetPassword, role_id);
    consumeResetAuthorization(email);
    response.status(200).json({
      message: "Password changed successfully",
      data: result,
    });
  } catch (error) {
    response.status(400).json({
      message: "Error while changing password",
      details: error.message,
    });
  }
};

const insertProfile = async (request, response) => {
  const {
    profile_image,
    user_id,
    country,
    state,
    city,
    pincode,
    address,
    professional,
    is_email_verified,
    user_type,
    experince_type,
    total_years,
    total_months,
    classes,
    course,
    start_year,
    end_year,
    gender,
    resume,
    languages,
    visa_status,
    preferred_job_type,
    dob,
    company_headcount,
  } = request.body;

  console.log("Received profile data:", request.body);

  const isSuperAdmin = Number(request.user?.role_id) === 1;
  const effectiveUserId = (isSuperAdmin && user_id) ? user_id : request.user?.id;
  if (!effectiveUserId) {
    return response.status(401).json({ message: "Authentication required" });
  }

  const missingFields = [];
  if (!profile_image) missingFields.push("profile_image");
  if (effectiveUserId === undefined || effectiveUserId === null) missingFields.push("user_id");
  if (!country) missingFields.push("country");
  if (!state) missingFields.push("state");
  if (!city) missingFields.push("city");
  if (!pincode) missingFields.push("pincode");
  if (!address) missingFields.push("address");
  if (!user_type) missingFields.push("user_type");
  if (!experince_type) missingFields.push("experince_type");
  if (!gender) missingFields.push("gender");
  if (!resume) missingFields.push("resume");

  if (missingFields.length > 0) {
    return response.status(400).json({
      message: "Missing required fields",
      required: missingFields,
    });
  }
  const formattedProfessional = Array.isArray(professional)
    ? professional
    : [professional];

  try {
    const result = await userModel.insertProfile(
      profile_image,
      effectiveUserId,
      country,
      state,
      city,
      pincode,
      address,
      formattedProfessional,
      is_email_verified,
      user_type,
      experince_type,
      total_years,
      total_months,
      classes,
      course,
      start_year,
      end_year,
      gender,
      resume,
      languages,
      visa_status,
      preferred_job_type,
      dob,
      company_headcount
    );

    response.status(201).json({
      message: "Profile inserted successfully!",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while inserting profile",
      details: error.message,
    });
  }
};

const getHrProfile = async (request, response) => {
  const { userId } = request.params;
  try {
    const profile = await userModel.getHrProfile(userId);
    if (profile) {
      response.status(200).json({ message: "HR Profile retrieved successfully", data: profile });
    } else {
      response.status(200).json({ message: "HR Profile not found", data: null });
    }
  } catch (error) {
    response.status(500).json({ message: "Error fetching HR Profile", details: error.message });
  }
};

const insertHrProfile = async (request, response) => {
  const isSuperAdmin = Number(request.user?.role_id) === 1;
  const user_id = (isSuperAdmin && request.body?.user_id) ? request.body.user_id : request.user?.id;
  if (!user_id) {
    return response.status(401).json({ message: "Authentication required" });
  }

  const {
    profile_image,
    banner_image,
    company_name,
    about_us,
    organization_type,
    industry_type,
    team_size,
    year_established,
    website_url,
    vision,
    social_links,
    map_location,
    contact_phone,
    contact_email,
    first_name,
    last_name,
    headline,
    address1,
    address2,
    city,
    state,
    country,
    pincode,
    skills,
    total_years,
    preferred_roles,
    career_level,
  } = request.body;

  try {
    await userModel.insertHrProfile({
      user_id,
      profile_image,
      banner_image,
      company_name,
      about_us,
      organization_type,
      industry_type,
      team_size,
      year_established,
      website_url,
      vision,
      social_links,
      map_location,
      contact_phone,
      contact_email,
      first_name,
      last_name,
      headline,
      address1,
      address2,
      city,
      state,
      country,
      pincode,
      skills,
      total_years,
      preferred_roles,
      career_level,
    });

    response.status(200).json({
      message: "HR Profile updated successfully!",
    });
  } catch (error) {
    console.error("Error inserting/updating HR Profile:", error);
    response.status(500).json({
      message: "Error while updating HR profile",
      details: error.message,
    });
  }
};

const updateSocialLinks = async (request, response) => {
  try {
    const isSuperAdmin = Number(request.user?.role_id) === 1;
    const payload = { ...request.body };
    if (!isSuperAdmin) {
      payload.user_id = request.user.id;
    } else if (!payload.user_id) {
      payload.user_id = request.user.id;
    }
    const result = await userModel.updateSocialLinks(payload);
    response.status(200).json({
      message: "Social links updated successfully!",
      data: result,
    });
  } catch (error) {
    response.status(500).json({
      message: "Error while updating social links",
      details: error.message,
    });
  }
};

// Get applied job list for candidate
const getUserAppliedJobs = async (request, response) => {
  const targetUserId = (request.user?.role_id !== 1 && request.user?.id) 
    ? request.user.id 
    : (request.query.userId || request.user?.id);

  if (!targetUserId) {
    return response.status(400).send({ message: "User ID required" });
  }

  try {
    const result = await userModel.getUserAppliedJobs(targetUserId);

    const safeParse = (val, fallback = []) => {
      if (!val) return fallback;
      if (typeof val === 'object') return val;
      try {
        return JSON.parse(val);
      } catch (e) {
        return typeof val === 'string' && val.includes(',') ? val.split(',').map(s => s.trim()) : val;
      }
    };

    const formattedResult = result.map(({ id, applied_job_id, ...item }) => {
      return {
        ...item,
        id: applied_job_id,
        duration_period: safeParse(item.duration_period, item.duration_period),
        skills: safeParse(item.skills, []),
        experience_required: safeParse(item.experience_required, item.experience_required),
        diversity_hiring: safeParse(item.diversity_hiring, []),
        job_category: safeParse(item.job_category, []),
        benefits: safeParse(item.benefits, []),
      };
    });

    return response.status(200).send({
      message: "applied jobs fetched successfully",
      data: formattedResult,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while get applied job post",
      details: error.message,
    });
  }
};

const updateUserAppliedJobStatus = async (request, response) => {
  const { post_id, user_id, status } = request.body;

  try {
    // Authorization: Verify recruiter owns this job post or is super admin
    const [jobRowsCheck] = await pool.query(
      `SELECT user_id, job_title, company_name FROM job_post WHERE id = ?`,
      [post_id]
    );
    if (!jobRowsCheck || jobRowsCheck.length === 0) {
      return response.status(404).json({ message: "Job post not found" });
    }
    const isOwner = Number(jobRowsCheck[0].user_id) === Number(request.user?.id);
    const isSuperAdmin = request.user?.role_id === 1;
    if (!isOwner && !isSuperAdmin) {
      return response.status(403).json({ message: "Access denied. Only the recruiter who posted this job or an administrator can update candidate statuses." });
    }

    const result = await userModel.updateUserAppliedJobStatus(
      post_id,
      user_id,
      status
    );

    // ✅ Get candidate and job details for email
    let candidateEmail = "";
    let candidateName = "";
    let jobTitle = "";
    let companyName = "";

    try {
      // Fetch candidate details
      const [candidateRows] = await pool.query(
        `SELECT first_name, last_name, email FROM users WHERE id = ?`,
        [user_id]
      );

      if (candidateRows.length > 0) {
        candidateEmail = candidateRows[0].email;
        candidateName = `${candidateRows[0].first_name} ${candidateRows[0].last_name}`;
      }

      // Fetch job details
      const [jobRows] = await pool.query(
        `SELECT job_title, company_name FROM job_post WHERE id = ?`,
        [post_id]
      );

      if (jobRows.length > 0) {
        jobTitle = jobRows[0].job_title;
        companyName = jobRows[0].company_name;
      }
    } catch (fetchErr) {
      console.error("⚠️ Failed to fetch candidate/job details:", fetchErr.message);
    }

    // ✅ Send Email Notification
    if (candidateEmail && candidateName && jobTitle && companyName) {
      try {
        await sendApplicationStatusEmail(
          candidateEmail,
          candidateName,
          jobTitle,
          companyName,
          status
        );
        console.log(`✅ Email sent to ${candidateEmail} for status: ${status}`);
      } catch (emailErr) {
        console.error("⚠️ Failed to send email:", emailErr.message);
      }
    }

    // ✅ Send Push Notification
    try {
      const candidateToken = await userModel.getFcmToken(user_id);
      if (candidateToken) {
        let title = "Application Update";
        let body = `Your application status has been updated to: ${status}`;

        if (status === "Shortlisted") {
          title = "Congratulations! You are Shortlisted 🎉";
          body = "You have been shortlisted for the job. Check your dashboard for next steps.";
        } else if (status === "Rejected") {
          title = "Application Update";
          body = "Thank you for your interest. Unfortunately, you were not selected at this time.";
        }

        const message = {
          notification: { title, body },
          token: candidateToken,
          webpush: {
            fcm_options: {
              link: "https://careerfast.in/admin-profile"
            }
          }
        };

        await admin.messaging().send(message);
        console.log(`✅ Push notification sent to user ${user_id}`);
      }
    } catch (notifyErr) {
      console.error("⚠️ Failed to send push notification:", notifyErr.message);
    }

    return response
      .status(200)
      .send({ message: "Status changed and notifications sent", data: result });
  } catch (error) {
    response.status(500).send({
      message: "Error while update applied job status",
      details: error.message,
    });
  }
};

const getUserJobPostStatus = async (request, response) => {
  const { applied_job_id } = request.query;

  try {
    // Authorization: only applicant, job owner recruiter, or super admin
    const isSuperAdmin = Number(request.user?.role_id) === 1;
    if (!isSuperAdmin) {
      const [appRows] = await pool.query(
        `SELECT aj.userId AS candidate_id, jp.user_id AS recruiter_id
         FROM applied_jobs aj
         LEFT JOIN job_post jp ON aj.postId = jp.id
         WHERE aj.id = ? LIMIT 1`,
        [applied_job_id]
      );
      if (appRows.length === 0) {
        return response.status(404).send({ message: "Application not found" });
      }
      const isApplicant = Number(appRows[0].candidate_id) === Number(request.user?.id);
      const isRecruiter = Number(appRows[0].recruiter_id) === Number(request.user?.id);
      if (!isApplicant && !isRecruiter) {
        return response.status(403).send({ message: "Access denied." });
      }
    }

    const result = await userModel.getUserJobPostStatus(applied_job_id);
    return response
      .status(200)
      .send({ message: "job status get successfully", data: result });
  } catch (error) {
    response.status(500).send({
      message: "Error while get applied job status",
      details: error.message,
    });
  }
};

const getUserType = async (request, response) => {
  try {
    const result = await userModel.getUserType();
    response.status(200).send({
      message: "User types fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while fetching user types",
      details: error.message,
    });
  }
};

const updateBasicDetails = async (request, response) => {
  try {
    const payload = { ...request.body };
    if (request.user && request.user.id) {
      if (request.user.role_id !== 1) {
        payload.user_id = request.user.id;
      }
      if (!payload._currentEmail && Number(payload.user_id || request.user.id) === Number(request.user.id)) {
        payload._currentEmail = request.user.email || "";
      }
    }
    const result = await userModel.updateBasicDetails(payload);
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    const isEmailExists =
      error?.statusCode === 409 ||
      error?.code === "EMAIL_EXISTS" ||
      (error?.code === "ER_DUP_ENTRY" && /email/i.test(error?.message || ""));
    if (isEmailExists) {
      return response.status(409).send({
        success: false,
        field: "email",
        code: "EMAIL_EXISTS",
        message: "This email address already exists. Please use a different email address.",
      });
    }
    response.status(500).send({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const updateEducation = async (request, response) => {
  const user_id = (request.user?.role_id !== 1 && request.user?.id) ? request.user.id : request.body.user_id;
  const id = request.body.id;
  const qualification = request.body.qualification || request.body.education_level;
  const course = request.body.course || request.body.degree_name || request.body.degree;
  const specialization = request.body.specialization || "";
  const college = request.body.college || request.body.institute_name || request.body.institution;
  const start_date = request.body.start_date || request.body.start_year;
  const end_date = request.body.end_date || request.body.end_year;
  const course_type = request.body.course_type || "Full Time";
  const percentage = request.body.percentage !== undefined ? request.body.percentage : request.body.percentage_cgpa;
  const cgpa = request.body.cgpa;
  const roll_number = request.body.roll_number;
  const lateral_entry = request.body.lateral_entry ? 1 : 0;
  const is_pursuing = request.body.is_pursuing ? 1 : 0;
  const end_month = request.body.end_month || null;
  const school_medium = request.body.school_medium || null;

  try {
    const result = await userModel.updateEducation(
      qualification,
      course,
      specialization,
      college,
      start_date,
      end_date,
      course_type,
      percentage,
      cgpa,
      roll_number,
      lateral_entry,
      user_id,
      id,
      is_pursuing,
      end_month,
      school_medium
    );
    response.status(200).send({
      message: "Updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while updating",
      details: error.message,
    });
  }
};

const deleteEducation = async (request, response) => {
  const { id } = request.query;
  try {
    const isSuperAdmin = Number(request.user?.role_id) === 1;
    if (!isSuperAdmin) {
      const [rows] = await pool.query(`SELECT user_id FROM user_education WHERE id = ? LIMIT 1`, [id]);
      if (rows.length === 0) {
        return response.status(404).send({ message: "Education record not found" });
      }
      if (Number(rows[0].user_id) !== Number(request.user?.id)) {
        return response.status(403).send({ message: "Access denied. You can only delete your own education records." });
      }
    }
    const result = await userModel.deleteEducation(id);
    response.status(200).send({
      message: "Education has been deleted",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while deleting",
      details: error.message,
    });
  }
};

const insertEducation = async (request, response) => {
  const user_id = (request.user?.role_id !== 1 && request.user?.id) ? request.user.id : request.body.user_id;
  const qualification = request.body.qualification || request.body.education_level;
  const course = request.body.course || request.body.degree_name || request.body.degree;
  const specialization = request.body.specialization || "";
  const college = request.body.college || request.body.institute_name || request.body.institution;
  const start_date = request.body.start_date || request.body.start_year;
  const end_date = request.body.end_date || request.body.end_year;
  const course_type = request.body.course_type || "Full Time";
  const percentage = request.body.percentage !== undefined ? request.body.percentage : request.body.percentage_cgpa;
  const cgpa = request.body.cgpa;
  const roll_number = request.body.roll_number;
  const lateral_entry = request.body.lateral_entry ? 1 : 0;
  const is_pursuing = request.body.is_pursuing ? 1 : 0;
  const end_month = request.body.end_month || null;
  const school_medium = request.body.school_medium || null;

  try {
    const result = await userModel.insertEducation(
      user_id,
      qualification,
      course,
      specialization,
      college,
      start_date,
      end_date,
      course_type,
      percentage,
      cgpa,
      roll_number,
      lateral_entry,
      is_pursuing,
      end_month,
      school_medium
    );
    response.status(201).send({
      message: "Education inserted successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while inserting education",
      details: error.message,
    });
  }
};

const getUserProfile = async (request, response) => {
  const { user_id } = request.query;
  const requesterRole = Number(request.user?.role_id);
  const isPrivileged = requesterRole === 1 || requesterRole === 3;
  const effectiveUserId = user_id || request.user?.id;
  if (!isPrivileged && Number(effectiveUserId) !== Number(request.user?.id)) {
    return response.status(403).send({ message: "Access denied. You can only view your own profile." });
  }
  try {
    const result = await userModel.getUserProfile(effectiveUserId);
    response.status(200).send({
      message: "User profile fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while fetching user profile",
      details: error.message,
    });
  }
};

const isProfileUpdated = async (request, response) => {
  const { email, user_id } = request.query;
  const isSuperAdmin = Number(request.user?.role_id) === 1;
  const effectiveUserId = isSuperAdmin && user_id ? user_id : request.user?.id;
  const effectiveEmail = isSuperAdmin ? email : request.user?.email;
  try {
    const result = await userModel.isProfileUpdated(effectiveEmail, effectiveUserId);
    response.status(200).send({
      message: "Data fetched successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while fetching data",
      details: error.message,
    });
  }
};

const updateProfileImage = async (request, response) => {
  let user_id = (request.user?.role_id !== 1 && request.user?.id)
    ? request.user.id
    : (request.body?.user_id || request.user?.id);
  const isRemove =
    request.body?.remove === true ||
    request.body?.remove === "true" ||
    request.body?.profile_image === null ||
    request.body?.profile_image === "";
  let profile_image = isRemove ? null : request.body?.profile_image;

  if (!isRemove) {
    if (request.file) {
      const allowedImgMimes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);
      if (!allowedImgMimes.has(request.file.mimetype)) {
        return response.status(400).json({ message: "Invalid image format. Only JPEG, PNG, WebP, and GIF are allowed." });
      }
      profile_image = `data:${request.file.mimetype};base64,${request.file.buffer.toString("base64")}`;
    } else if (typeof profile_image === "string" && profile_image.startsWith("data:")) {
      const match = profile_image.match(/^data:([a-zA-Z0-9.+\/-]+);base64,/);
      const allowedImgMimes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);
      if (!match || !allowedImgMimes.has(match[1].toLowerCase())) {
        return response.status(400).json({ message: "Invalid image format. Only JPEG, PNG, WebP, and GIF are allowed." });
      }
    }
  }

  if (!user_id || (!isRemove && !profile_image)) {
    return response.status(400).json({ message: "Bad Request: Missing user_id or profile_image" });
  }

  try {
    const result = await userModel.updateProfileImage(user_id, profile_image);
    response.status(200).send({
      message: isRemove ? "Profile image removed successfully" : "Profile image updated successfully",
      result: result,
    });
  } catch (error) {
    console.error("Error updating profile image in DB:", error);
    response.status(500).send({
      message: "Error while updating profile image",
      details: error.message,
    });
  }
};

const updateBanner = async (request, response) => {
  const user_id = (request.user?.role_id !== 1 && request.user?.id)
    ? request.user.id
    : (request.body?.user_id || request.user?.id);
  const { banner_color, banner_image } = request.body;
  try {
    const result = await userModel.updateBanner(user_id, banner_color, banner_image);
    response.status(200).send({
      message: "Banner updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while updating banner",
      details: error.message,
    });
  }
};

const updateUserStatus = async (request, response) => {
  const { id } = request.params;
  const { is_active } = request.body;
  try {
    const result = await userModel.updateUserStatus(id, is_active);
    response.status(200).send({
      message: "User status updated successfully",
      data: result,
    });
  } catch (error) {
    response.status(500).send({
      message: "Error while updating user status",
      details: error.message,
    });
  }
};

const updateCandidateProfileStatus = async (request, response) => {
  const userId = request.user?.id;
  if (!userId) {
    return response.status(401).json({ success: false, message: "Authentication required" });
  }
  if (Number(request.user?.role_id) === 1) {
    return response.status(403).json({ success: false, message: "Admins cannot modify candidate profile status via this endpoint." });
  }

  const { is_profile_active, reason } = request.body || {};
  if (is_profile_active === undefined || is_profile_active === null) {
    return response.status(400).json({ success: false, message: "is_profile_active is required" });
  }

  const normalizedActive =
    is_profile_active === true ||
    is_profile_active === 1 ||
    is_profile_active === "1" ||
    String(is_profile_active).toLowerCase() === "true";

  try {
    const updated = await userModel.updateCandidateProfileStatus(userId, {
      is_profile_active: normalizedActive,
      reason: reason || null,
    });

    try {
      const CandidateSearchModel = require("../models/CandidateSearchModel");
      if (CandidateSearchModel?.invalidateSearchCache) {
        CandidateSearchModel.invalidateSearchCache();
      }
    } catch (_) {}

    return response.status(200).json({
      success: true,
      message: normalizedActive
        ? "Profile activated successfully. Recruiters can now discover your profile."
        : "Profile temporarily deactivated. Your profile is now hidden from recruiters.",
      data: updated,
    });
  } catch (error) {
    return response.status(500).json({
      success: false,
      message: "Error while updating profile status",
      details: error.message,
    });
  }
};

const deleteCandidateProfile = async (request, response) => {
  const userId = request.user?.id;
  if (!userId) {
    return response.status(401).json({ success: false, message: "Authentication required" });
  }
  if (Number(request.user?.role_id) === 1) {
    return response.status(403).json({
      success: false,
      message: "Superadmin accounts cannot be deleted via candidate self-service.",
    });
  }

  try {
    const affected = await userModel.deleteUser(userId);

    try {
      const CandidateSearchModel = require("../models/CandidateSearchModel");
      if (CandidateSearchModel?.invalidateSearchCache) {
        CandidateSearchModel.invalidateSearchCache();
      }
    } catch (_) {}

    return response.status(200).json({
      success: true,
      message: "Your profile and account have been permanently deleted.",
      data: { deleted: affected },
    });
  } catch (error) {
    return response.status(500).json({
      success: false,
      message: "Error deleting candidate profile",
      details: error.message,
    });
  }
};

const getProfileImage = async (request, response) => {
  try {
    const userId = request.params.id;
    if (!userId) return response.status(400).send("User ID required");

    const [rows] = await pool.query(
      "SELECT profile_image FROM users WHERE id = ? LIMIT 1",
      [userId]
    );

    if (rows.length === 0 || !rows[0].profile_image) {
      return response.status(404).send("Image not found");
    }

    const imgData = rows[0].profile_image.trim();
    const allowedImgMimes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);
    if (imgData.startsWith("data:")) {
      const matches = imgData.match(/^data:([A-Za-z0-9.+\/-]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        const mimeType = matches[1].toLowerCase();
        if (!allowedImgMimes.has(mimeType)) {
          return response.status(400).send("Unsupported image format");
        }
        const buffer = Buffer.from(matches[2], "base64");
        response.set({
          "Content-Type": mimeType,
          "Content-Length": buffer.length,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=86400, immutable",
        });
        return response.send(buffer);
      }
    } else if (/^https?:\/\//i.test(imgData) || (imgData.startsWith("/") && !imgData.startsWith("//"))) {
      return response.redirect(imgData);
    }

    try {
      const buffer = Buffer.from(imgData, "base64");
      response.set({
        "Content-Type": "image/jpeg",
        "Content-Length": buffer.length,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=86400, immutable",
      });
      return response.send(buffer);
    } catch {
      return response.status(404).send("Invalid image format");
    }
  } catch (error) {
    console.error("Error in getProfileImage:", error);
    return response.status(500).send("Error fetching profile image");
  }
};

const getResume = async (request, response) => {
  try {
    const userId = request.params.id;
    if (!userId) return response.status(400).send("User ID required");

    // Authorization check: Candidate themselves, Recruiter (role 3), or Admin (role 1)
    const requestingUser = request.user;
    if (requestingUser) {
      const isOwner = Number(requestingUser.id) === Number(userId);
      const isRecruiterOrAdmin = Number(requestingUser.role_id) === 1 || Number(requestingUser.role_id) === 3;
      if (!isOwner && !isRecruiterOrAdmin) {
        return response.status(403).send("Access denied. You are not authorized to view this resume.");
      }
    }

    const [rows] = await pool.query(
      "SELECT resume, first_name, last_name FROM users WHERE id = ? LIMIT 1",
      [userId]
    );

    if (rows.length === 0 || !rows[0].resume) {
      return response.status(404).send("Resume not found");
    }

    const resumeData = rows[0].resume.trim();
    const candidateName = `${rows[0].first_name || "Candidate"}_${rows[0].last_name || ""}`
      .trim()
      .replace(/[^a-zA-Z0-9_\-]/g, "_");

    const allowedResumeMimes = new Set([
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]);
    if (resumeData.startsWith("data:")) {
      const matches = resumeData.match(/^data:([A-Za-z0-9.+\/-]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        const mimeType = (matches[1] || "application/pdf").toLowerCase();
        if (!allowedResumeMimes.has(mimeType)) {
          return response.status(400).send("Unsupported resume format");
        }
        const buffer = Buffer.from(matches[2], "base64");
        const isPdf = mimeType === "application/pdf";
        response.set({
          "Content-Type": mimeType,
          "Content-Length": buffer.length,
          "Content-Disposition": `${isPdf ? "inline" : "attachment"}; filename="${candidateName}_Resume${isPdf ? ".pdf" : ".docx"}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=3600",
        });
        return response.send(buffer);
      }
    } else if (/^https?:\/\//i.test(resumeData) || (resumeData.startsWith("/") && !resumeData.startsWith("//"))) {
      return response.redirect(resumeData);
    }

    try {
      const buffer = Buffer.from(resumeData, "base64");
      response.set({
        "Content-Type": "application/pdf",
        "Content-Length": buffer.length,
        "Content-Disposition": `inline; filename="${candidateName}_Resume.pdf"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      });
      return response.send(buffer);
    } catch {
      return response.status(404).send("Invalid resume format");
    }
  } catch (error) {
    console.error("Error in getResume:", error);
    return response.status(500).send("Error fetching resume");
  }
};

module.exports = {
  getUsers,
  createUser,
  updateUser,
  deleteUser,
  forgotPassword,
  insertProfile,
  getHrProfile,
  insertHrProfile,
  getUserAppliedJobs,
  updateUserAppliedJobStatus,
  getUserJobPostStatus,
  updateSocialLinks,
  getUserType,
  updateBasicDetails,
  updateEducation,
  deleteEducation,
  insertEducation,
  getUserProfile,
  isProfileUpdated,
  updateProfileImage,
  updateBanner,
  updateUserStatus,
  updateCandidateProfileStatus,
  deleteCandidateProfile,
  getProfileImage,
  getResume,
};
