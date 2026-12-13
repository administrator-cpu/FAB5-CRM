const Connection = require("../models/connectionModel");
const Customer = require("../models/customerModel");
const ROLES = require("../constants/roles");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const logger = require("../utils/logger");
const ioHelper = require("../utils/ioHelper");
const { canAccessConnection } = require("../utils/access");
const { sendTransactionEmail } = require("../services/sendEmail");
const { planVendorMail, sendVendorMail } = require("../services/vendorMail.service");
const { ACTIONS, assertNoPendingChurn } = require("../services/churn.service");

// Termination, extension and retention. Raised by anyone but an admin they wait on the connection as a
// Pending churn request; an admin's approval then makes the change, mails the CRM user as before, and
// mails the vendor. Raised by an admin they are approved on the spot.

// A mail left in "Sending" this long (e.g. the server restarted) can be sent again.
const STUCK_SENDING_MS = 5 * 60 * 1000;

const detailsOf = (request) => ({
  reason: request.reason, reasonCategory: request.reasonCategory, newDate: request.newDate,
});

// Fails if someone else changed the connection since it was read, so two admins can't both decide a
// request and two requests can't be raised at once.
const saveExclusively = async (connection) => {
  connection.increment();
  try {
    await connection.save();
  } catch (error) {
    if (error.name === "VersionError") {
      throw new AppError("This connection was just changed by someone else. Refresh and try again.", 409);
    }
    throw error;
  }
};

const broadcast = (connection) =>
  ioHelper.broadcastChange("connections_mutated", { action: "UPDATE", id: connection._id });

const notifyCrmUser = async (connection, request, emailData, employee) => {
  const { emailType } = ACTIONS[request.type];
  try {
    const populated = await Connection.findById(connection._id)
      .select("opportunityId createdBy").populate("createdBy", "name email").lean();
    await sendTransactionEmail(emailType, { ...populated, ...emailData }, employee);
  } catch (error) {
    logger.error(`Failed to send ${emailType} email`, { opportunityId: connection.opportunityId, error: error.message });
  }
};

const mailVendor = async (connection, request) => {
  const vendorMail = await sendVendorMail(connection, request);
  await Connection.updateOne(
    { _id: connection._id, "churnRequests._id": request._id },
    { $set: { "churnRequests.$.vendorMail": vendorMail } },
  );
  const log = { opportunityId: connection.opportunityId, request: request.type, to: vendorMail.to, cc: vendorMail.cc, error: vendorMail.error };
  if (vendorMail.status === "Sent") logger.info("✓ Vendor mail sent", log);
  else logger.warn(`Vendor mail ${vendorMail.status.toLowerCase()}`, log);
  return vendorMail;
};

// Makes the requested change. performedBy in the history is whoever asked for it; the approver is kept
// on the request.
const approve = async (connection, request, admin) => {
  const action = ACTIONS[request.type];
  action.check(connection, detailsOf(request));
  const { message, emailData } = action.apply(connection, detailsOf(request), request.requestedBy);
  request.status = "Approved";
  request.decidedBy = admin._id;
  request.decidedAt = new Date();
  request.vendorMail = { status: "Sending", attemptedAt: new Date() };
  await saveExclusively(connection);
  broadcast(connection);
  logger.info(`${request.type} approved`, {
    opportunityId: connection.opportunityId, requestedBy: request.requestedBy, approvedBy: admin._id,
  });

  const [vendorMail] = await Promise.all([
    mailVendor(connection, request),
    notifyCrmUser(connection, request, emailData, admin),
  ]);
  return { message, vendorMail };
};

const VENDOR_MAIL_TEXT = {
  Sent: () => "The vendor has been emailed.",
  Skipped: (mail) => `No vendor mail: ${mail.error}.`,
  Failed: (mail) => `The vendor mail could not be sent: ${mail.error}.`,
};
const withMailOutcome = (message, mail) => `${message.replace(/\.?$/, ".")} ${VENDOR_MAIL_TEXT[mail.status](mail)}`;

// POST /api/customers/:id/disconnect, PUT /api/customers/:id/extend and /retain (:id = connection)
const raiseChurnRequest = (type) => asyncHandler(async (req, res, next) => {
  const action = ACTIONS[type];
  const details = action.parse(req.body);

  const connection = await Connection.findById(req.params.id);
  if (!connection || connection.status === "Deleted") return next(new AppError("Connection not found", 404));
  if (!(await canAccessConnection(req.user, connection))) {
    return next(new AppError("You can only change your own customers' connections", 403));
  }
  assertNoPendingChurn(connection);
  action.check(connection, details);

  connection.churnRequests.push({ type, ...details, requestedBy: req.user._id });
  const request = connection.churnRequests[connection.churnRequests.length - 1];

  if (req.user.role === ROLES.ADMIN) {
    const { message, vendorMail } = await approve(connection, request, req.user);
    return res.status(200).json({ success: true, pending: false, message: withMailOutcome(message, vendorMail), vendorMail });
  }

  await saveExclusively(connection);
  broadcast(connection);
  logger.info(`${type} requested`, {
    opportunityId: connection.opportunityId, reason: details.reasonCategory, by: req.user._id,
  });
  res.status(200).json({ success: true, pending: true, message: `${type} request sent to the admin for approval` });
});

// GET /api/churn-requests: requests waiting for an admin, oldest first.
const listPendingChurnRequests = asyncHandler(async (req, res) => {
  const connections = await Connection.find({ "churnRequests.status": "Pending", status: { $ne: "Deleted" } })
    .select("opportunityId fabCircuitId telecoCircuitId technicalDetails.telcoProvider status terminationDetails.finalDate customer churnRequests")
    .populate("customer", "name")
    .populate("churnRequests.requestedBy", "name")
    .lean();

  const requests = connections.flatMap(({ churnRequests, ...connection }) =>
    churnRequests.filter((request) => request.status === "Pending").map((request) => ({ ...request, connection })));
  requests.sort((a, b) => new Date(a.requestedAt) - new Date(b.requestedAt));
  res.status(200).json({ success: true, count: requests.length, requests });
});

const loadRequest = async (req) => {
  const connection = await Connection.findById(req.params.connectionId);
  if (!connection || connection.status === "Deleted") throw new AppError("Connection not found", 404);
  const request = connection.churnRequests.id(req.params.requestId);
  if (!request) throw new AppError("Request not found", 404);
  return { connection, request };
};

const assertPending = (request) => {
  if (request.status !== "Pending") {
    throw new AppError(`This ${request.type.toLowerCase()} request is already ${request.status.toLowerCase()}`, 409);
  }
};

// PATCH /api/churn-requests/:connectionId/:requestId/approve
const approveChurnRequest = asyncHandler(async (req, res) => {
  const { connection, request } = await loadRequest(req);
  assertPending(request);
  const { message, vendorMail } = await approve(connection, request, req.user);
  res.status(200).json({ success: true, message: withMailOutcome(message, vendorMail), vendorMail });
});

// PATCH /api/churn-requests/:connectionId/:requestId/reject  { reason }
// The connection stays exactly as it was and the vendor isn't mailed.
const rejectChurnRequest = asyncHandler(async (req, res) => {
  const reason = String(req.body.reason || "").trim();
  if (!reason) throw new AppError("Rejection reason is required", 400);
  const { connection, request } = await loadRequest(req);
  assertPending(request);

  request.status = "Rejected";
  request.decidedBy = req.user._id;
  request.decidedAt = new Date();
  request.rejectionReason = reason;
  await saveExclusively(connection);
  broadcast(connection);
  logger.info(`${request.type} rejected`, { opportunityId: connection.opportunityId, by: req.user._id, reason });
  res.status(200).json({ success: true, message: `${request.type} request rejected` });
});

// GET /api/churn-requests/:connectionId/:requestId/vendor-mail: who approving this request would mail.
const previewVendorMail = asyncHandler(async (req, res) => {
  const { connection } = await loadRequest(req);
  const { status, to, cc, error } = planVendorMail(connection);
  res.status(200).json({ success: true, status, to, cc, error });
});

// POST /api/churn-requests/:connectionId/:requestId/vendor-mail: sends a vendor mail that failed.
const resendVendorMail = asyncHandler(async (req, res) => {
  const { connection, request } = await loadRequest(req);
  // Claimed in one step, so a double click can't mail the vendor twice.
  const claimed = await Connection.updateOne(
    {
      _id: connection._id,
      churnRequests: {
        $elemMatch: {
          _id: request._id,
          status: "Approved",
          $or: [
            { "vendorMail.status": "Failed" },
            { "vendorMail.status": "Sending", "vendorMail.attemptedAt": { $lt: new Date(Date.now() - STUCK_SENDING_MS) } },
          ],
        },
      },
    },
    { $set: { "churnRequests.$.vendorMail": { status: "Sending", attemptedAt: new Date() } } },
  );
  if (!claimed.modifiedCount) throw new AppError("There is no failed vendor mail to send for this request", 409);

  const vendorMail = await mailVendor(connection, request);
  if (vendorMail.status === "Failed") throw new AppError(VENDOR_MAIL_TEXT.Failed(vendorMail), 502);
  res.status(200).json({ success: true, message: VENDOR_MAIL_TEXT[vendorMail.status](vendorMail), vendorMail });
});

module.exports = {
  disconnection: raiseChurnRequest("Termination"),
  extension: raiseChurnRequest("Extension"),
  retention: raiseChurnRequest("Retention"),
  listPendingChurnRequests,
  approveChurnRequest,
  rejectChurnRequest,
  previewVendorMail,
  resendVendorMail,
};
