const express = require("express");
const router = express.Router();
const EventRegistrationController = require("../controllers/EventRegistrationController");
const { verifyToken } = require("../Validation/Validation");

// ✅ Register user for an event
router.post("/register", verifyToken, EventRegistrationController.registerForEvent);

// ✅ Get all registered events for a user
router.get("/user/:userId", verifyToken, EventRegistrationController.getUserRegistrations);

// ✅ Check if a user is already registered
router.get("/check", verifyToken, EventRegistrationController.checkIsRegistered);

module.exports = router;
