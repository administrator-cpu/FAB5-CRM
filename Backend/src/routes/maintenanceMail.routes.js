const express = require("express");
const { protect, authorize } = require("../middlewares/authMiddleware");
const ROLES = require("../constants/roles");
const {
  lookup, preview, send, history, followUpPreview, followUpSend, requireMaintenanceAccess, listAccess, setAccess,
} = require("../controllers/maintenanceMail.controller");

// Planned-maintenance mails to customers: admins, and users an admin has given access.
const router = express.Router();
router.use(protect);

// Who has access: admins only.
router.get("/access", authorize(ROLES.ADMIN), listAccess);
router.patch("/access/:userId", authorize(ROLES.ADMIN), setAccess);

router.use(requireMaintenanceAccess);
router.post("/lookup", lookup);
router.post("/preview", preview);
router.post("/send", send);
router.get("/history", history);
// Cancelled / Completed mail to the customers of one sent maintenance mail.
router.post("/:id/follow-up/preview", followUpPreview);
router.post("/:id/follow-up/send", followUpSend);

module.exports = router;
