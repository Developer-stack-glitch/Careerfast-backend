const express = require("express");
const router = express.Router();
const WorkshopRegistrationController = require("../controllers/WorkshopRegistrationController");
const { verifyToken } = require("../Validation/Validation");

// ✅ Register user for a workshop
router.post("/register", verifyToken, WorkshopRegistrationController.registerForWorkshop);

// ✅ Get all workshops registered by a user
router.get("/user/:userId", verifyToken, WorkshopRegistrationController.getUserRegisteredWorkshops);

// ✅ Check if already registered
router.get("/check", verifyToken, WorkshopRegistrationController.checkIsRegisteredWorkshop);

module.exports = router;
