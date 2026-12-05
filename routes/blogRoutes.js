const express = require("express");
const {
    addBlog,
    updateBlog,
    getBlogs,
    getBlogById,
    deleteBlog,
    getBlogImage
} = require("../controllers/blogController");
const { verifyToken, verifyRecruiterOrAdmin } = require("../Validation/Validation");

const router = express.Router();

// Create (HR Portal Recruiters & Admins - unlimited access)
router.post("/add", verifyToken, verifyRecruiterOrAdmin, addBlog);

// Update (Blog author in HR Portal or Admin)
router.put("/update/:id", verifyToken, verifyRecruiterOrAdmin, updateBlog);

// Read (Public)
router.get("/all-blogs", getBlogs);
router.get("/image/:id", getBlogImage);
router.get("/:id", getBlogById);

// Delete (Blog author in HR Portal or Admin)
router.delete("/delete/:id", verifyToken, verifyRecruiterOrAdmin, deleteBlog);

module.exports = router;
