const express = require("express");
const { addCourse, getCourses, getCourseBySlug, updateCourse, deleteCourse } = require("../controllers/CourseController");
const { verifyToken, verifyRecruiterOrAdmin } = require("../Validation/Validation");

const router = express.Router();

// POST new course (strictly requires authenticated recruiter or admin)
router.post("/", verifyToken, verifyRecruiterOrAdmin, addCourse);

// GET all courses (public)
router.get("/", getCourses);

// GET single course by slug (public)
router.get("/:slug", getCourseBySlug);

// PUT update course (strictly requires authenticated recruiter or admin)
router.put("/:id", verifyToken, verifyRecruiterOrAdmin, updateCourse);

// DELETE course (strictly requires authenticated recruiter or admin)
router.delete("/:id", verifyToken, verifyRecruiterOrAdmin, deleteCourse);

module.exports = router;
