const express = require("express");
const { protect, authorize } = require("../middlewares/authMiddleware");
const ROLES = require("../constants/roles");
const { lookup, preview, send } = require("../controllers/maintenanceMail.controller");

// Planned-maintenance mails to customers: admins only.
const router = express.Router();
router.use(protect, authorize(ROLES.ADMIN));

router.post("/lookup", lookup);
router.post("/preview", preview);
router.post("/send", send);

module.exports = router;
