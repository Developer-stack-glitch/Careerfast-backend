const express = require("express");
const path = require("path");
const router = express.Router();
const multer = require("multer");

const ALLOWED_UPLOAD_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".gif",
  ".pdf", ".doc", ".docx",
  ".xlsx", ".xls", ".csv",
]);
const ALLOWED_UPLOAD_MIMES = new Set([
  "image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "application/csv",
  "text/plain",
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max upload
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (!ALLOWED_UPLOAD_EXTS.has(ext) || !ALLOWED_UPLOAD_MIMES.has(file.mimetype)) {
      return cb(new Error("Invalid file type. Only allowed images, PDF, DOC/DOCX, CSV, and Excel files are permitted."));
    }
    cb(null, true);
  },
});

const userController = require("../controllers/UserController");
const LoginController = require("../controllers/LoginController");
const RoleController = require("../controllers/RoleController");
const OrganizationController = require("../controllers/OrganizationController");
const IndustryController = require("../controllers/IndustryController");
const { verifyToken, verifySuperAdmin, verifyRecruiterOrAdmin } = require("../Validation/Validation");
const { authLimiter, otpLimiter, publicFormLimiter } = require("../middlewares/rateLimiter");
const JobsController = require("../controllers/JobsController");
const EmailController = require("../controllers/EmailController");
const WebsiteLeadController = require("../controllers/WebsiteLeadController");
const NotificationController = require("../controllers/NotificationController");
const BillingPlanController = require("../controllers/BillingPlanController");
const SettingsController = require("../controllers/SettingsController");
const { applyJob } = require("../controllers/ApplyController");
const CandidateSearchController = require("../controllers/CandidateSearchController");
const SubscriptionPlanController = require("../controllers/SubscriptionPlanController");
const RecruiterManagementController = require("../controllers/RecruiterManagementController");
const RecruiterSubscriptionController = require("../controllers/RecruiterSubscriptionController");
const SubRecruiterController = require("../controllers/SubRecruiterController");
const LocationController = require("../controllers/LocationController");
const NvitesController = require("../controllers/NvitesController");
const BulkCandidateUploadController = require("../controllers/BulkCandidateUploadController");
const authRoutes = require("./auth");
const tokenRoutes = require("./tokenRoutes");
const eventRoutes = require("./eventRoutes");
const eventRegistrationRoutes = require("./eventRegistrationRoutes");
const workshopRoutes = require("./workshopRoutes");
const workshopRegistrationRoutes = require("./workshopRegistrationRoutes");
const courseRoutes = require("./courseRoutes");
const blogRoutes = require("./blogRoutes");

// Login module APIs (with strict rate limiting)
router.post("/login", authLimiter, LoginController.login);
router.post("/sendLoginOTP", otpLimiter, LoginController.sendLoginOTP);
router.post("/verifyLoginOTP", otpLimiter, LoginController.verifyLoginOTP);
router.post("/sendApplyEmailOTP", otpLimiter, LoginController.sendApplyEmailOTP);
router.post("/verifyApplyEmailOTP", otpLimiter, LoginController.verifyApplyEmailOTP);
router.get("/auth/verify-session", verifyToken, (req, res) => {
  res.status(200).json({ success: true, user: req.user });
});

// ==========================================
// 👑 Super Admin Subscription Plan Routes
// ==========================================
router.get("/admin/plans", verifyToken, SubscriptionPlanController.getAllPlans);
router.get("/admin/plans/:id", verifyToken, SubscriptionPlanController.getPlanById);
router.post("/admin/plans", verifyToken, verifySuperAdmin, SubscriptionPlanController.createPlan);
router.put("/admin/plans/:id", verifyToken, verifySuperAdmin, SubscriptionPlanController.updatePlan);
router.post("/admin/plans/:id/duplicate", verifyToken, verifySuperAdmin, SubscriptionPlanController.duplicatePlan);
router.put("/admin/plans/:id/status", verifyToken, verifySuperAdmin, SubscriptionPlanController.togglePlanStatus);
router.delete("/admin/plans/:id", verifyToken, verifySuperAdmin, SubscriptionPlanController.deletePlan);
router.get("/admin/plans/:id/subscribers", verifyToken, verifySuperAdmin, SubscriptionPlanController.getPlanSubscribers);

// ==========================================
// 🏢 Super Admin Recruiter Management Routes
// ==========================================
router.get("/admin/recruiters", verifyToken, verifySuperAdmin, RecruiterManagementController.getAllRecruiters);
router.get("/admin/recruiters/:id", verifyToken, verifySuperAdmin, RecruiterManagementController.getRecruiterDetails);
router.post("/admin/recruiters", verifyToken, verifySuperAdmin, RecruiterManagementController.createRecruiter);
router.post("/admin/recruiters/:id/change-plan", verifyToken, verifySuperAdmin, RecruiterManagementController.changeRecruiterPlan);
router.post("/admin/recruiters/:id/extend-subscription", verifyToken, verifySuperAdmin, RecruiterManagementController.extendSubscription);
router.post("/admin/recruiters/:id/custom-plan", verifyToken, verifySuperAdmin, RecruiterManagementController.updateCustomPlan);
router.put("/admin/recruiters/:id/status", verifyToken, verifySuperAdmin, RecruiterManagementController.updateRecruiterStatus);
router.post("/admin/recruiters/:id/reset-password", verifyToken, verifySuperAdmin, RecruiterManagementController.resetPassword);
router.put("/admin/recruiters/:id/auto-approve", verifyToken, verifySuperAdmin, RecruiterManagementController.toggleAutoApprove);
router.post("/admin/recruiters/:id/login-as", verifyToken, verifySuperAdmin, RecruiterManagementController.loginAsRecruiter);
router.delete("/admin/recruiters/:id", verifyToken, verifySuperAdmin, RecruiterManagementController.deleteRecruiter);
router.get("/admin/recruiters/:id/master-recruiters", verifyToken, verifySuperAdmin, RecruiterManagementController.getMasterRecruiters);
router.post("/admin/recruiters/:id/master-recruiters", verifyToken, verifySuperAdmin, RecruiterManagementController.addMasterRecruiter);
router.put("/admin/recruiters/master-recruiters/:id/seats", verifyToken, verifySuperAdmin, RecruiterManagementController.updateMasterRecruiterSeats);
router.get("/admin/subscriptions", verifyToken, verifySuperAdmin, RecruiterManagementController.getAllSubscriptions);
router.get("/admin/audit-logs", verifyToken, verifySuperAdmin, RecruiterManagementController.getAuditLogs);

// ==========================================
// 🛡️ Super Admin User & Role Management Routes
// ==========================================
const AdminUserController = require("../controllers/AdminUserController");
const AdminRoleController = require("../controllers/AdminRoleController");

// Admin Users
router.get("/admin/users", verifyToken, verifySuperAdmin, AdminUserController.getAllAdminUsers);
router.get("/admin/users/:id", verifyToken, verifySuperAdmin, AdminUserController.getAdminUserById);
router.post("/admin/users", verifyToken, verifySuperAdmin, AdminUserController.createAdminUser);
router.put("/admin/users/:id", verifyToken, verifySuperAdmin, AdminUserController.updateAdminUser);
router.put("/admin/users/:id/status", verifyToken, verifySuperAdmin, AdminUserController.toggleAdminStatus);
router.post("/admin/users/:id/reset-password", verifyToken, verifySuperAdmin, AdminUserController.resetAdminPassword);
router.delete("/admin/users/:id", verifyToken, verifySuperAdmin, AdminUserController.deleteAdminUser);

// Dynamic Admin Roles & Permissions
router.get("/admin/roles", verifyToken, verifySuperAdmin, AdminRoleController.getAllRoles);
router.get("/admin/roles/:id", verifyToken, verifySuperAdmin, AdminRoleController.getRoleById);
router.post("/admin/roles", verifyToken, verifySuperAdmin, AdminRoleController.createRole);
router.put("/admin/roles/:id", verifyToken, verifySuperAdmin, AdminRoleController.updateRole);
router.delete("/admin/roles/:id", verifyToken, verifySuperAdmin, AdminRoleController.deleteRole);

// ==========================================
// 🚀 Super Admin Bulk Candidate Upload Routes
// ==========================================
router.post(
  "/admin/bulk-upload-candidates/preview",
  verifyToken,
  verifySuperAdmin,
  upload.single("file"),
  BulkCandidateUploadController.previewCandidates
);
router.post(
  "/admin/bulk-upload-candidates",
  verifyToken,
  verifySuperAdmin,
  upload.single("file"),
  BulkCandidateUploadController.uploadCandidates
);
router.get(
  "/admin/bulk-upload-candidates/email-status/:jobId",
  verifyToken,
  verifySuperAdmin,
  BulkCandidateUploadController.getEmailJobStatus
);
router.get(
  "/admin/bulk-upload-candidates/sample-template",
  verifyToken,
  verifySuperAdmin,
  BulkCandidateUploadController.downloadSampleTemplate
);

// ==========================================
// 👥 Recruiter Team & Sub-Recruiter Routes
// ==========================================
router.get("/recruiter/team", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.getTeam);
router.post("/recruiter/team", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.createSubRecruiter);
router.put("/recruiter/team/:id/permissions", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.updatePermissions);
router.patch("/recruiter/team/:id/status", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.toggleStatus);
router.put("/recruiter/team/:id/status", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.toggleStatus);
router.delete("/recruiter/team/:id", verifyToken, verifyRecruiterOrAdmin, SubRecruiterController.deleteSubRecruiter);

// Super Admin Team Oversight
router.get("/admin/recruiters/:id/team", verifyToken, verifySuperAdmin, SubRecruiterController.getAdminRecruiterTeam);
router.post("/admin/recruiters/:id/team", verifyToken, verifySuperAdmin, SubRecruiterController.createAdminSubRecruiter);
router.patch("/admin/recruiters/team/:id/status", verifyToken, verifySuperAdmin, SubRecruiterController.toggleStatus);
router.put("/admin/recruiters/team/:id/status", verifyToken, verifySuperAdmin, SubRecruiterController.toggleStatus);
router.delete("/admin/recruiters/team/:id", verifyToken, verifySuperAdmin, SubRecruiterController.deleteSubRecruiter);

// ==========================================
// 💼 Recruiter Dynamic Access Endpoint
// ==========================================
router.get("/recruiter/my-subscription", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.getMySubscription);
router.post("/recruiter/subscription/consume-view", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.consumeResumeView);
router.post("/recruiter/subscription/consume-download", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.consumeResumeDownload);
router.post("/recruiter/subscription/consume-excel-download", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.consumeExcelDownload);
router.post("/recruiter/candidates/send-email", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.sendCandidateEmail);
router.post("/recruiter/candidates/record-whatsapp", verifyToken, verifyRecruiterOrAdmin, RecruiterSubscriptionController.recordCandidateWhatsApp);

// ==========================================
// ⚡ Naukri-style Nvites (Job Invitations) APIs
// ==========================================
router.post("/nvites/send", verifyToken, verifyRecruiterOrAdmin, NvitesController.sendNvites);
router.get("/nvites/recruiter", verifyToken, verifyRecruiterOrAdmin, NvitesController.getRecruiterNvites);
router.get("/nvites/candidate", verifyToken, NvitesController.getCandidateNvites);
router.post("/nvites/:id/view", verifyToken, NvitesController.markNviteViewed);
router.post("/nvites/:id/accept", verifyToken, NvitesController.acceptNvite);
router.post("/nvites/:id/decline", verifyToken, NvitesController.declineNvite);
router.post("/nvites/:id/resend", verifyToken, verifyRecruiterOrAdmin, NvitesController.resendNvite);


// User module APIs
router.get("/getUsers", verifyToken, verifyRecruiterOrAdmin, userController.getUsers);
router.post("/createUser", authLimiter, userController.createUser);
router.put("/updateUser/:id", verifyToken, userController.updateUser);
router.put("/user/status/:id", verifyToken, verifySuperAdmin, userController.updateUserStatus);
router.put("/candidate/profile-status", verifyToken, userController.updateCandidateProfileStatus);
router.delete("/candidate/profile", verifyToken, userController.deleteCandidateProfile);
router.post("/candidate/delete-profile", verifyToken, userController.deleteCandidateProfile);
router.delete("/deleteUser/:id", verifyToken, verifySuperAdmin, userController.deleteUser);
router.post("/deleteUser/:id", verifyToken, verifySuperAdmin, userController.deleteUser);

// Role module APIs
router.get("/getRoles", RoleController.getRoles);

//Organization module APIs
router.get(
  "/organization/type/get",
  OrganizationController.getOrganizationTypes
);

// Industry module APIs
router.get("/industry/type/get", IndustryController.getIndustryTypes);
router.get("/industry-types", IndustryController.getIndustryTypes);

// Billing Plan APIs
router.get("/getBillingPlans", BillingPlanController.getBillingPlans);
router.get("/pricing/plans", BillingPlanController.getBillingPlans);
router.put("/updateBillingPlan", verifyToken, verifySuperAdmin, BillingPlanController.updateBillingPlan);

// Settings APIs
router.get("/settings/get", SettingsController.getSettings);
router.put("/settings/update", verifyToken, verifySuperAdmin, SettingsController.updateSettings);

// Integrations APIs
const IntegrationsController = require("../controllers/IntegrationsController");
router.get("/integrations/get", verifyToken, verifySuperAdmin, IntegrationsController.getIntegrations);
router.put("/integrations/update", verifyToken, verifySuperAdmin, IntegrationsController.updateIntegrations);

//Job module APIs
router.post("/job/nature/add", verifyToken, JobsController.insertJobNature);
router.get("/job/getJobNature", verifyToken, JobsController.getJobNature);
router.get("/venue/get", verifyToken, JobsController.getVenues);
router.post("/venue/create", verifyToken, JobsController.createVenue);
router.get("/team-member/get", verifyToken, JobsController.getTeamMembers);
router.post("/team-member/create", verifyToken, JobsController.createTeamMember);
router.delete("/team-member/delete/:id", verifyToken, JobsController.deleteTeamMember);

router.post(
  "/job/workplace-type/add",
  verifyToken,
  JobsController.insertWorkPlaceType
);
router.get(
  "/job/workplace-type/get",
  verifyToken,
  JobsController.getWorkplaceType
);

router.get(
  "/job/workLocation/get",
  verifyToken,
  JobsController.getWorklocation
);

// Worldwide Location Search / Autocomplete & Reverse Geocode API
router.get("/location/search", LocationController.searchLocations);
router.get("/locations/search", LocationController.searchLocations);
router.get("/location/reverse", LocationController.reverseGeocode);
router.get("/locations/reverse", LocationController.reverseGeocode);

router.get(
  "/job/durationTypes/get",
  verifyToken,
  JobsController.getInternshipDuration
);

router.get("/getDuration", verifyToken, JobsController.getDurationPeriod);
router.get("/getBenefits", verifyToken, JobsController.getBenefits);
router.get("/getGender", verifyToken, JobsController.getGender);
router.get("/getEligibility", verifyToken, JobsController.getEligibility);
router.get("/getSalaryType", verifyToken, JobsController.getSalaryType);

// Job posting module start

router.get("/userAppliedJobs", verifyToken, userController.getUserAppliedJobs);
router.put(
  "/updateUserAppliedJobStatus",
  verifyToken,
  verifyRecruiterOrAdmin,
  userController.updateUserAppliedJobStatus
);
router.get("/getUserJobPostStatus", verifyToken, userController.getUserJobPostStatus);
router.post("/jobPosting", verifyToken, verifyRecruiterOrAdmin, JobsController.jobPosting);
router.put("/updateJobPosting", verifyToken, verifyRecruiterOrAdmin, JobsController.updateJobPosting);
router.post("/applyforjob", verifyToken, JobsController.applyForJob);
router.post("/applyForJob", verifyToken, JobsController.applyForJob);
router.post("/applyJob", verifyToken, applyJob);
router.get(
  "/getJobAppliedCandidates",
  verifyToken,
  verifyRecruiterOrAdmin,
  JobsController.getJobAppliedCandidates
);
router.get(
  "/getAllAppliedCandidates",
  verifyToken,
  verifySuperAdmin,
  JobsController.getAllAppliedCandidates
);
router.get(
  "/getJobPostByUserId",
  verifyToken,
  verifyRecruiterOrAdmin,
  JobsController.getJobPostByUserId
);
router.delete("/deleteJobPost", verifyToken, verifyRecruiterOrAdmin, JobsController.deleteJobPost);
router.post("/getJobPosts", JobsController.getJobPosts);
router.get("/job/logo/:id", JobsController.getCompanyLogo);
router.put("/registrationClose", verifyToken, verifyRecruiterOrAdmin, JobsController.registrationClose);
router.put("/makeJobActive", verifyToken, verifyRecruiterOrAdmin, JobsController.makeJobActive);

// Job Approval Endpoints
router.get("/getPendingJobs", verifyToken, verifySuperAdmin, JobsController.getPendingJobs);
router.put("/approveJob/:id", verifyToken, verifySuperAdmin, JobsController.approveJob);
router.put("/approveAllJobs", verifyToken, verifySuperAdmin, JobsController.approveAllJobs);
router.put("/rejectJob/:id", verifyToken, verifySuperAdmin, JobsController.rejectJob);

// Job posting module end

router.get("/getYears", JobsController.getYears);
router.get("/getSkills", JobsController.getSkills);
router.get("/getJobCategories", JobsController.getJobCategories);
router.get("/getSalaryRanges", JobsController.getSalaryRanges);
router.get("/getLocationCounts", JobsController.getLocationCounts);

// Email verification
router.post("/sendOTP", otpLimiter, EmailController.sendVerificationEmail);
router.post("/verifyOTP", otpLimiter, EmailController.verifyOTP);
router.put("/forgotPassword", authLimiter, userController.forgotPassword);
router.post("/insertProfile", verifyToken, userController.insertProfile);
router.post("/insertHrProfile", verifyToken, verifyRecruiterOrAdmin, userController.insertHrProfile);
router.get("/getHrProfile/:userId", verifyToken, userController.getHrProfile);
router.get("/getExperienceRange", JobsController.getExperienceRange);
router.put("/updateSocialLinks", verifyToken, userController.updateSocialLinks);
router.post("/insertProjects", verifyToken, JobsController.insertProjects);
router.put("/updateProject", verifyToken, JobsController.updateProject);
router.post("/VerifyEmail", otpLimiter, EmailController.VerifyEmail);
router.post("/competitionRegistration", publicFormLimiter, EmailController.sendCompetitionRegistration);
router.post("/mentorQuery", publicFormLimiter, EmailController.sendMentorQuery);
router.post("/websiteLead", publicFormLimiter, WebsiteLeadController.submitWebsiteLead);
router.put("/updateResume", verifyToken, upload.single("resume"), JobsController.updateResume);
router.put("/updateSkills", verifyToken, JobsController.updateSkills);
router.put("/updateVisibility", verifyToken, JobsController.updateVisibility);
router.put("/updateAbout", verifyToken, JobsController.updateAbout);
router.get("/getUserType", userController.getUserType);

router.get("/getClasses", JobsController.getClasses);
router.put(
  "/updateBasicDetails",
  verifyToken,
  userController.updateBasicDetails
);

router.put("/updateEducation", verifyToken, userController.updateEducation);
router.delete("/deleteEducation", verifyToken, userController.deleteEducation);
router.post("/insertEducation", verifyToken, userController.insertEducation);

router.put("/updateExperience", verifyToken, JobsController.updateExperience);
router.post("/insertExperience", verifyToken, JobsController.insertExperience);
router.delete(
  "/deleteExperience",
  verifyToken,
  JobsController.deleteExperience
);
router.get("/getUserProfile", verifyToken, userController.getUserProfile);
router.get("/getQualification", JobsController.getQualification);
router.get("/getCourses", JobsController.getCourses);
router.get("/getSpecialization", JobsController.getSpecialization);
router.get("/getColleges", JobsController.getColleges);
router.get("/getCourseType", JobsController.getCourseType);

// router.post("/insertCollege", RoleController.insertCollege);

router.delete("/deleteProject", verifyToken, JobsController.deleteProject);
router.post("/saveJobPost", verifyToken, JobsController.saveJobPost);
router.post("/createJobAlert", publicFormLimiter, JobsController.createJobAlert);
router.get("/getSavedJobs", verifyToken, JobsController.getSavedJobs);
router.delete("/removeSavedJobs", verifyToken, JobsController.removeSavedJobs);
router.get("/isProfileUpdated", verifyToken, userController.isProfileUpdated);

router.get("/checkIsJobApplied", verifyToken, JobsController.checkIsJobApplied);
router.get("/checkIsJobSaved", verifyToken, JobsController.checkIsJobSaved);

// HR Saved Candidates API
router.post("/job/saveCandidateHR", verifyToken, verifyRecruiterOrAdmin, JobsController.saveCandidateHR);
router.get("/job/getSavedCandidatesHR", verifyToken, verifyRecruiterOrAdmin, JobsController.getSavedCandidatesHR);
router.delete("/job/removeSavedCandidateHR", verifyToken, verifyRecruiterOrAdmin, JobsController.removeSavedCandidateHR);
router.put(
  "/updateProfileImage",
  verifyToken,
  upload.single('profile_image'),
  userController.updateProfileImage
);

router.put(
  "/updateBanner",
  verifyToken,
  userController.updateBanner
);

router.put(
  "/updateJobDescription",
  verifyToken,
  verifyRecruiterOrAdmin,
  JobsController.updateJobDescription
);
router.put("/updateEligibility", verifyToken, verifyRecruiterOrAdmin, JobsController.updateEligibility);
router.post("/updateJobStatus", verifyToken, verifyRecruiterOrAdmin, JobsController.updateJobStatus);
router.get("/searchByKeyword", JobsController.searchByKeyword);
router.put("/updateJobNature", verifyToken, verifyRecruiterOrAdmin, JobsController.updateJobNature);
router.put(
  "/updateJobBasicDetails",
  verifyToken,
  verifyRecruiterOrAdmin,
  JobsController.updateJobBasicDetails
);
router.post("/dailyStreak", verifyToken, LoginController.dailyStreak);
router.get("/getDailyStreak", verifyToken, LoginController.getDailyStreak);
router.put("/changePassword", verifyToken, authLimiter, LoginController.changePassword);
router.get("/getAppliedCandidatesCount", verifyToken, verifyRecruiterOrAdmin, JobsController.getAppliedCandidatesCount);
router.get("/getHomePageStats", JobsController.getHomePageStats);
router.get("/getTrendingSearches", JobsController.getTrendingSearches);
router.get("/getSearchSuggestions", JobsController.getSearchSuggestions);
router.get("/getUniqueCompanies", JobsController.getUniqueCompanies);
router.get("/getTopCompanies", JobsController.getTopCompanies);
router.get("/superadmin/dashboard-stats", verifyToken, verifySuperAdmin, JobsController.getSuperAdminDashboardData);
router.get("/StatsOfPost", verifyToken, verifySuperAdmin, JobsController.StatsOfPost);
router.get("/getLocations", JobsController.getLocations);
router.get(
  "/getAllCandidateByRecruiter",
  verifyToken,
  verifyRecruiterOrAdmin,
  JobsController.getAllCandidateByRecruiter
);

router.post(
  "/sendAppliedNotification",
  verifyToken,
  verifyRecruiterOrAdmin,
  NotificationController.sendAppliedNotification
);
router.post("/subscribe-topic", verifyToken, NotificationController.subscribeToTopic);
router.post(
  "/broadcast-notification",
  verifyToken,
  verifySuperAdmin,
  NotificationController.sendTopicNotification
);

// Token management routes
const SeoController = require("../controllers/SeoController");
router.get("/seo/sitemap-data", SeoController.getSitemapData);
router.use("/token", tokenRoutes);
router.use("/blogs", blogRoutes);

// group auth under /api/auth
router.use("/auth", authRoutes);
router.use("/events", eventRoutes);
router.use("/event-registration", eventRegistrationRoutes);
router.use("/workshops", workshopRoutes);
router.use("/workshop-registration", workshopRegistrationRoutes);
router.use("/courses", courseRoutes);

// Candidate Search Routes (strictly Recruiter/Admin)
router.get("/candidates/search", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.searchCandidates);
router.get("/candidates/filter-options", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.getFilterOptions);
router.get("/candidates/companies-lookup", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.lookupCompanies);
router.get("/users/profile-image/:id", userController.getProfileImage);
router.get("/users/resume/:id", verifyToken, userController.getResume);
// Candidate Folders
router.get("/candidates/folders", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.getFolders);
router.post("/candidates/folders", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.createFolder);
router.post("/candidates/folders/add-candidates", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.addCandidatesToFolder);
router.put("/candidates/folders/:id", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.updateFolder);
router.delete("/candidates/folders/:id", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.deleteFolder);
router.get("/candidates/folders/:id/candidates", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.getFolderCandidates);
router.put("/candidates/folders/:id/candidates/stage", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.updateCandidateStageInFolder);
router.delete("/candidates/folders/:id/candidates/:candidateId", verifyToken, verifyRecruiterOrAdmin, CandidateSearchController.removeCandidateFromFolder);

// HR Dashboard APIs
const HrDashboardController = require("../controllers/HrDashboardController");
router.get("/hr/dashboard/summary", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.getDashboardSummary);
router.post("/hr/dashboard/searches", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.saveSearch);
router.delete("/hr/dashboard/searches/clear", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.clearSearches);
router.delete("/hr/dashboard/searches/:id", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.deleteSearch);
router.get("/hr/dashboard/campaigns", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.getCampaigns);
router.get("/hr/dashboard/credits", verifyToken, verifyRecruiterOrAdmin, HrDashboardController.getCredits);

// ==========================================
// 🎫 Support Ticket Routes
// ==========================================
const SupportTicketController = require("../controllers/SupportTicketController");
router.post("/support/tickets", publicFormLimiter, SupportTicketController.createTicket);
router.get("/support/tickets", verifyToken, verifySuperAdmin, SupportTicketController.getAllTickets);
router.get("/support/tickets/stats", verifyToken, verifySuperAdmin, SupportTicketController.getStats);
router.get("/support/tickets/:id", verifyToken, SupportTicketController.getTicketById);
router.put("/support/tickets/:id/status", verifyToken, verifySuperAdmin, SupportTicketController.updateStatus);
router.post("/support/tickets/:id/messages", verifyToken, SupportTicketController.addMessage);
router.delete("/support/tickets/:id", verifyToken, verifySuperAdmin, SupportTicketController.deleteTicket);

module.exports = router;



