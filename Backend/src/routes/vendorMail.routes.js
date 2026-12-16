const express = require("express");
const ROLES = require("../constants/roles");
const { protect, authorize } = require("../middlewares/authMiddleware");
const { listVendorMails, previewVendorMail, sendMail, declineMail } = require("../controllers/vendorMail.controller");

// Vendor mails queued by terminations, extensions and retentions: only admins send or decline them.
const router = express.Router();
router.use(protect, authorize(ROLES.ADMIN));

router.get("/", listVendorMails);
router.get("/:connectionId/:mailId", previewVendorMail);
router.post("/:connectionId/:mailId/send", sendMail);
router.post("/:connectionId/:mailId/decline", declineMail);

module.exports = router;
