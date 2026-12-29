// controllers/ApplyController.js
const admin = require("../config/firebase");
const pool = require("../config/dbConfig.js");
const JobsModel = require("../models/JobsModel");

const applyJob = async (req, res) => {
    const { postId, answers } = req.body;
    const userId = req.user?.id;

    if (!postId || !userId) {
        return res.status(userId ? 400 : 401).json({
            success: false,
            error: userId ? "postId is required" : "Authentication required",
        });
    }

    try {
        console.log(`📝 Application received: User ${userId} applying for Job ${postId}`);

        // 0️⃣ Validate job & fetch recruiter info first (avoid orphan inserts on invalid job IDs)
        const [rows] = await pool.query(
            `SELECT jp.job_title, jp.job_nature, u.fcm_token, u.id as recruiterId, u.first_name, u.last_name
             FROM job_post jp
             INNER JOIN users u ON jp.user_id = u.id
             WHERE jp.id = ?
             LIMIT 1`,
            [postId]
        );

        if (!rows.length) {
            console.error(`❌ Job ${postId} not found`);
            return res.status(404).json({
                success: false,
                error: "Job or recruiter not found",
            });
        }

        // 1️⃣ Save application to applied_jobs table and trigger confirmation email asynchronously
        const formattedQuestions = Array.isArray(answers) ? answers : (answers ? [answers] : []);
        const applyResult = await JobsModel.applyForJob(postId, userId, formattedQuestions);

        if (!applyResult?.alreadyApplied) {
            const { handleCandidateApplicationConfirmation } = require("./JobsController");
            setImmediate(() => {
                handleCandidateApplicationConfirmation(postId, userId, formattedQuestions, applyResult).catch(err => {
                    console.error("Async confirmation email error in ApplyController:", err);
                });
            });
        }

        const jobTitle = rows[0].job_title;
        const jobNature = rows[0].job_nature;
        const recruiterId = rows[0].recruiterId;
        const recruiterToken = rows[0].fcm_token;
        const recruiterName = `${rows[0].first_name} ${rows[0].last_name}`;

        console.log(`👤 Recruiter: ${recruiterName} (ID: ${recruiterId})`);
        console.log(`📋 Job: ${jobTitle} (${jobNature})`);

        // 2️⃣ Skip notification on self-application
        if (parseInt(userId) === parseInt(recruiterId)) {
            console.log("⚠️ User is applying to their own job - skipping notification");
            return res.json({
                success: true,
                message: "Application submitted (self-application, no notification sent).",
            });
        }

        // 3️⃣ Send push notification asynchronously so HTTP response isn't blocked on Firebase latency
        if (recruiterToken && !applyResult?.alreadyApplied) {
            setImmediate(async () => {
                try {
                    const [cand] = await pool.query(
                        `SELECT first_name, last_name FROM users WHERE id = ? LIMIT 1`,
                        [userId]
                    );
                    const candidateName = cand[0]
                        ? `${cand[0].first_name} ${cand[0].last_name}`
                        : "A candidate";

                    const message = {
                        notification: {
                            title: "New Job Application! 🎯",
                            body: `${candidateName} just applied for ${jobTitle}. Review their profile now!`,
                        },
                        webpush: {
                            notification: {
                                icon: "/favicon.png",
                                requireInteraction: true,
                            },
                            fcm_options: {
                                link: "https://careerfast.in/candidate-profile/applied",
                            },
                        },
                        token: recruiterToken,
                    };

                    const response = await admin.messaging().send(message);
                    console.log("✅ Recruiter notified successfully! Firebase response:", response);
                } catch (err) {
                    console.error("❌ Recruiter notification failed:", err.message);
                }
            });
        }

        // 4️⃣ Respond immediately to candidate
        res.json({
            success: true,
            message: recruiterToken
                ? "Application submitted. Recruiter notified."
                : "Application submitted successfully.",
        });
    } catch (error) {
        console.error("❌ Error in applyJob notification:", error);
        res.status(500).json({ success: false, error: error.message });
    }
};

module.exports = { applyJob };
