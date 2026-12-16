const Connection = require("../models/connectionModel");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const logger = require("../utils/logger");
const ioHelper = require("../utils/ioHelper");
const { planVendorMail, sendVendorMail } = require("../services/vendorMail.service");

// Admin decisions on the vendor mails queued by terminations, extensions and retentions.

// A mail left in "Sending" this long (e.g. the server restarted) can be sent again.
const STUCK_SENDING_MS = 5 * 60 * 1000;

const broadcast = (connectionId) =>
  ioHelper.broadcastChange("connections_mutated", { action: "UPDATE", id: connectionId });

const loadMail = async (req) => {
  const connection = await Connection.findById(req.params.connectionId);
  if (!connection) throw new AppError("Connection not found", 404);
  const mail = connection.vendorMails.id(req.params.mailId);
  if (!mail) throw new AppError("Vendor mail not found", 404);
  return { connection, mail };
};

// Moves the mail from one of the given states to a new one in a single step, so two admins (or a double
// click) can't both send it or one send what the other declined. Returns false if it wasn't in those states.
const claim = async (connectionId, mailId, from, set) => {
  const { modifiedCount } = await Connection.updateOne(
    { _id: connectionId, vendorMails: { $elemMatch: { _id: mailId, $or: from } } },
    { $set: Object.fromEntries(Object.entries(set).map(([key, value]) => [`vendorMails.$.${key}`, value])) },
  );
  return modifiedCount > 0;
};

const alreadyHandled = async (connectionId, mailId) => {
  const connection = await Connection.findById(connectionId).select("vendorMails").lean();
  const status = connection?.vendorMails.find((mail) => String(mail._id) === String(mailId))?.status;
  const text = { Sending: "is being sent right now", Sent: "was already sent", Declined: "was marked as not to be sent" }[status] || "was already handled";
  return new AppError(`This vendor mail ${text}`, 409);
};

// GET /api/vendor-mails: mails waiting for an admin (Pending, or Failed and to be tried again), oldest first.
const listVendorMails = asyncHandler(async (req, res) => {
  const connections = await Connection.find({ "vendorMails.status": { $in: ["Pending", "Failed"] } })
    .select("opportunityId fabCircuitId telecoCircuitId technicalDetails.telcoProvider status terminationDetails.finalDate customer vendorMails")
    .populate("customer", "name")
    .populate("vendorMails.raisedBy", "name")
    .lean();

  const mails = connections.flatMap(({ vendorMails, ...connection }) => vendorMails
    .filter((mail) => ["Pending", "Failed"].includes(mail.status))
    .map((mail) => ({ ...mail, connection })));
  mails.sort((a, b) => new Date(a.raisedAt) - new Date(b.raisedAt));
  res.status(200).json({ success: true, count: mails.length, mails });
});

// GET /api/vendor-mails/:connectionId/:mailId: who sending it would email, or why it can't be sent.
const previewVendorMail = asyncHandler(async (req, res) => {
  const { connection } = await loadMail(req);
  const { status, to, cc, error } = planVendorMail(connection);
  res.status(200).json({ success: true, status, to, cc, error });
});

// POST /api/vendor-mails/:connectionId/:mailId/send
const sendMail = asyncHandler(async (req, res) => {
  const { connection, mail } = await loadMail(req);
  const claimed = await claim(connection._id, mail._id,
    [
      { status: { $in: ["Pending", "Failed"] } },
      { status: "Sending", attemptedAt: { $lt: new Date(Date.now() - STUCK_SENDING_MS) } },
    ],
    { status: "Sending", attemptedAt: new Date(), decidedBy: req.user._id, decidedAt: new Date() });
  if (!claimed) throw await alreadyHandled(connection._id, mail._id);

  const outcome = await sendVendorMail(connection, mail);
  // Skipped means the link is no longer the vendor's; there is nothing to send, so it counts as failed.
  const result = outcome.status === "Sent"
    ? { status: "Sent", sentAt: outcome.sentAt, to: outcome.to, cc: outcome.cc, error: null }
    : { status: "Failed", error: outcome.error };
  await claim(connection._id, mail._id, [{ status: "Sending" }], result);
  broadcast(connection._id);

  const log = { opportunityId: connection.opportunityId, type: mail.type, to: outcome.to, cc: outcome.cc, error: outcome.error, by: req.user._id };
  if (result.status === "Sent") {
    logger.info("✓ Vendor mail sent", log);
    return res.status(200).json({ success: true, message: "Mail sent to the vendor", mail: result });
  }
  logger.warn("Vendor mail failed", log);
  throw new AppError(`The vendor mail could not be sent: ${outcome.error}`, 502);
});

// POST /api/vendor-mails/:connectionId/:mailId/decline: the admin chose not to mail the vendor.
const declineMail = asyncHandler(async (req, res) => {
  const { connection, mail } = await loadMail(req);
  const declined = await claim(connection._id, mail._id, [{ status: { $in: ["Pending", "Failed"] } }],
    { status: "Declined", decidedBy: req.user._id, decidedAt: new Date() });
  if (!declined) throw await alreadyHandled(connection._id, mail._id);
  broadcast(connection._id);
  logger.info("Vendor mail declined", { opportunityId: connection.opportunityId, type: mail.type, by: req.user._id });
  res.status(200).json({ success: true, message: "The vendor won't be mailed" });
});

module.exports = { listVendorMails, previewVendorMail, sendMail, declineMail };
