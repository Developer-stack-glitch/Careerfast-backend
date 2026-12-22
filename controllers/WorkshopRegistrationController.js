const WorkshopRegistrationModel = require("../models/WorkshopRegistrationModel");

const WorkshopRegistrationController = {
    // ✅ Register for a workshop
    registerForWorkshop: async (req, res) => {
        try {
            const userId = req.user?.id;
            const { workshopId, userDetails } = req.body;

            if (!userId || !workshopId || !userDetails) {
                return res.status(userId ? 400 : 401).json({
                    success: false,
                    message: "User ID, Workshop ID, and User Details are required",
                });
            }

            const registration = await WorkshopRegistrationModel.registerForWorkshop({
                userId,
                workshopId,
                userDetails,
            });

            res.status(201).json({
                success: true,
                message: "Successfully registered for the workshop 🎉",
                data: registration,
            });
        } catch (error) {
            res.status(400).json({
                success: false,
                message: error.message || "Failed to register for workshop",
            });
        }
    },

    // ✅ Get all registered workshops for a user
    getUserRegisteredWorkshops: async (req, res) => {
        try {
            const { userId } = req.params;
            if (Number(req.user?.role_id) !== 1 && Number(req.user?.id) !== Number(userId)) {
                return res.status(403).json({
                    success: false,
                    message: "Access denied. You can only view your own registrations.",
                });
            }
            const data = await WorkshopRegistrationModel.getUserRegisteredWorkshops(userId);
            res.status(200).json({ success: true, data });
        } catch (error) {
            res.status(500).json({
                success: false,
                message: error.message || "Error fetching registered workshops",
            });
        }
    },

    // ✅ Check if already registered
    checkIsRegisteredWorkshop: async (req, res) => {
        try {
            const { userId, workshopId } = req.query;
            const effectiveUserId = Number(req.user?.role_id) === 1 && userId ? userId : req.user?.id;

            if (!effectiveUserId || !workshopId) {
                return res.status(400).json({
                    success: false,
                    message: "User ID and Workshop ID are required",
                });
            }

            const isRegistered = await WorkshopRegistrationModel.checkIsRegisteredWorkshop(
                effectiveUserId,
                workshopId
            );

            res.status(200).json({
                success: true,
                registered: isRegistered,
            });
        } catch (error) {
            res.status(500).json({
                success: false,
                message: error.message || "Error checking workshop registration",
            });
        }
    },
};

module.exports = WorkshopRegistrationController;
