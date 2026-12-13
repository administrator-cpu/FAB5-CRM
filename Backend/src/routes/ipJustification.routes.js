const express = require("express");
const upload = require("../middlewares/uploadMiddleware");
const { protect, authorize } = require("../middlewares/authMiddleware");
const ROLES = require("../constants/roles");
const {
  exportIpAddresses, deleteIpJustificationForm, createIpJustificationForm, listCustomerIpJustificationForms, getIpJustificationForm,
  updateIpJustificationForm, sendIpJustificationForEsign, uploadSignedIpJustification,
} = require("../controllers/ipJustification.controller");

// Customer IP Address Justification Forms (per customer, not per connection). Admins and the employee
// managing the customer fill them in and send them; owners can view them.
const router = express.Router();
const editors = [ROLES.EMPLOYEE, ROLES.ADMIN];
const viewers = [ROLES.EMPLOYEE, ROLES.ADMIN, ROLES.OWNER];

// Excel of all customers' IP addresses, admins only (before "/:id" so "export" isn't read as a form id).
router.get("/export", protect, authorize(ROLES.ADMIN), exportIpAddresses);
router.post("/customer/:customerId", protect, authorize(...editors), upload.single("networkDiagram"), createIpJustificationForm);
router.get("/customer/:customerId", protect, authorize(...viewers), listCustomerIpJustificationForms);
router.get("/:id", protect, authorize(...viewers), getIpJustificationForm);
router.put("/:id", protect, authorize(...editors), upload.single("networkDiagram"), updateIpJustificationForm);
router.delete("/:id", protect, authorize(...editors), deleteIpJustificationForm);
router.post("/:id/esign", protect, authorize(...editors), sendIpJustificationForEsign);
router.patch("/:id/signed", protect, authorize(...editors), upload.single("signedForm"), uploadSignedIpJustification);

module.exports = router;
