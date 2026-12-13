const express = require("express");
const ROLES = require("../constants/roles");
const { protect, authorize } = require("../middlewares/authMiddleware");
const { updateDashboardMetricsPostResponse } = require("../middlewares/realtimeMiddleware");
const {
  listPendingChurnRequests, approveChurnRequest, rejectChurnRequest, previewVendorMail, resendVendorMail,
} = require("../controllers/churn.controller");

// Admin decisions on termination, extension and retention requests. They are raised through
// /api/customers/:id/disconnect, /extend and /retain.
const router = express.Router();
router.use(protect, authorize(ROLES.ADMIN));

router.get("/", listPendingChurnRequests);
router.patch("/:connectionId/:requestId/approve", updateDashboardMetricsPostResponse, approveChurnRequest);
router.patch("/:connectionId/:requestId/reject", updateDashboardMetricsPostResponse, rejectChurnRequest);
router.get("/:connectionId/:requestId/vendor-mail", previewVendorMail);
router.post("/:connectionId/:requestId/vendor-mail", resendVendorMail);

module.exports = router;
