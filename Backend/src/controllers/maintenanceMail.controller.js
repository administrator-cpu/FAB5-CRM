const mongoose = require("mongoose");
const Connection = require("../models/connectionModel");
const MaintenanceMail = require("../models/maintenanceMail.model");
const User = require("../models/userModel");
const PoCounter = require("../models/poCounter.model");
const ROLES = require("../constants/roles");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const logger = require("../utils/logger");
const { escapeRegex } = require("../utils/security");
const { sendViaEmailJS, buildHtmlTemplate } = require("../services/sendEmail");
const { FOLLOW_UP_TYPES, followUpDeadline, buildFollowUpMail, formatChangeId, MAINTENANCE_MAIL_FROM, maintenanceCc, parseMaintenance, parseDraft, buildMaintenanceMail } = require("../services/maintenanceMail.service");

// Planned-maintenance mails (admins, and users an admin gave access): the user enters the telco LSIs the vendor says are affected, sees whose
// circuits they are, and sends each customer one mail listing their affected FAB circuits.

const MAX_LSIS = 300;
// Connections that no longer carry service aren't mailed.
const NOT_MAILED = ["Deleted", "Disconnected"];
// Gap between two mails, to stay within the mail provider's rate limit.
const SEND_GAP_MS = 600;

const CONNECTION_FIELDS = "opportunityId fabCircuitId telecoCircuitId technicalDetails.telcoProvider status customer";
const CUSTOMER_FIELDS = "name email managedBy";

// Change IDs count up in the shared counters collection (the one PO numbers use), under their own key.
const CHANGE_ID_COUNTER = "maintenanceChangeId";
const nextChangeId = async () => {
  const counter = await PoCounter.findById(CHANGE_ID_COUNTER).lean();
  return formatChangeId((counter?.sequenceValue || 0) + 1);
};
const takeChangeId = async () => {
  const counter = await PoCounter.findByIdAndUpdate(CHANGE_ID_COUNTER, { $inc: { sequenceValue: 1 } }, { new: true, upsert: true });
  return formatChangeId(counter.sequenceValue);
};

const summarize = (connection) => ({
  _id: connection._id,
  opportunityId: connection.opportunityId,
  fabCircuitId: connection.fabCircuitId,
  telecoCircuitId: connection.telecoCircuitId,
  provider: connection.technicalDetails?.telcoProvider,
  status: connection.status,
  customer: connection.customer && { _id: connection.customer._id, name: connection.customer.name, email: connection.customer.email },
});

// Why a connection can't be mailed, or null.
const problemOf = (connection) => {
  if (!connection.customer) return "No customer";
  if (NOT_MAILED.includes(connection.status)) return `Connection is ${connection.status}`;
  if (!connection.fabCircuitId) return "No FAB circuit ID";
  if (!connection.customer.email) return "Customer has no email";
  return null;
};

// POST /api/maintenance-mails/lookup  { lsis: ["..."] }
// For each LSI, the connections with that telco circuit ID (case ignored) and whether they can be mailed.
const lookup = asyncHandler(async (req, res) => {
  // The same LSI typed twice, in any letter case, counts once.
  const lsis = [...new Map((Array.isArray(req.body.lsis) ? req.body.lsis : [])
    .map((lsi) => String(lsi).trim()).filter(Boolean)
    .map((lsi) => [lsi.toLowerCase(), lsi])).values()];
  if (!lsis.length) throw new AppError("Enter at least one LSI", 400);
  if (lsis.length > MAX_LSIS) throw new AppError(`Enter at most ${MAX_LSIS} LSIs at a time`, 400);

  const connections = await Connection.find({
    telecoCircuitId: { $in: lsis.map((lsi) => new RegExp(`^${escapeRegex(lsi)}$`, "i")) },
    status: { $ne: "Deleted" },
  }).select(CONNECTION_FIELDS).populate("customer", CUSTOMER_FIELDS).lean();

  const results = lsis.map((lsi) => {
    const matches = connections.filter((c) => c.telecoCircuitId.toLowerCase() === lsi.toLowerCase());
    // Anyone with access mails every affected customer, whoever manages them.
    return { lsi, connections: matches.map((c) => ({ ...summarize(c), problem: problemOf(c) })) };
  });
  res.status(200).json({ success: true, results });
});

// Loads the chosen connections again and groups the mailable ones by customer.
const loadRecipients = async (user, ids) => {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!unique.length) throw new AppError("Choose at least one circuit", 400);
  if (unique.length > MAX_LSIS) throw new AppError(`Choose at most ${MAX_LSIS} circuits at a time`, 400);
  if (!unique.every((id) => mongoose.isValidObjectId(id))) throw new AppError("Invalid circuit", 400);

  const connections = await Connection.find({ _id: { $in: unique } })
    .select(CONNECTION_FIELDS).populate("customer", CUSTOMER_FIELDS).lean();
  const byCustomer = new Map();
  const skipped = [];
  for (const connection of connections) {
    const problem = problemOf(connection);
    if (problem) { skipped.push({ _id: connection._id, telecoCircuitId: connection.telecoCircuitId, problem }); continue; }
    const key = String(connection.customer._id);
    if (!byCustomer.has(key)) byCustomer.set(key, { customer: connection.customer, circuits: [] });
    byCustomer.get(key).circuits.push(connection);
  }
  const recipients = [...byCustomer.values()].map(({ customer, circuits }) => ({
    customer: customer._id,
    customerName: customer.name,
    email: customer.email,
    circuits: circuits
      .sort((a, b) => a.fabCircuitId.localeCompare(b.fabCircuitId))
      .map((c) => ({ connection: c._id, fabCircuitId: c.fabCircuitId, telecoCircuitId: c.telecoCircuitId })),
  }));
  if (!recipients.length) throw new AppError("None of the chosen circuits can be mailed", 400);
  return { recipients, skipped };
};

// POST /api/maintenance-mails/preview  { subject, details, connectionIds, customer?, draft? }
// The mail one customer would get (the given one, else the first), and who all would get one.
// With draft: true the form may be unfinished: nothing is checked and missing values show as placeholders.
const preview = asyncHandler(async (req, res) => {
  const draft = req.body.draft === true;
  const { subject, details } = draft ? parseDraft(req.body) : parseMaintenance(req.body);
  const { recipients, skipped } = draft && !(req.body.connectionIds || []).length
    ? { recipients: [], skipped: [] }
    : await loadRecipients(req.user, req.body.connectionIds);
  const shown = recipients.find((r) => String(r.customer) === String(req.body.customer)) || recipients[0];
  const { cc, error: ccError } = maintenanceCc();
  // The ID the next send will get; it is only taken when the mail is sent.
  details.changeId = await nextChangeId();
  res.status(200).json({
    success: true,
    changeId: details.changeId,
    subject,
    cc,
    ccError,
    // Wrapped as sendViaEmailJS wraps it, so the preview is the mail as received.
    html: buildHtmlTemplate(buildMaintenanceMail(details, shown?.circuits || [])),
    recipients: recipients.map(({ customer, customerName, email, circuits }) => ({ customer, customerName, email, circuits })),
    skipped,
  });
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// POST /api/maintenance-mails/send  { subject, details, connectionIds }
// Sends each customer their own mail, one after another, and keeps a record of the outcome.
const send = asyncHandler(async (req, res) => {
  const { subject, details } = parseMaintenance(req.body);
  const { recipients, skipped } = await loadRecipients(req.user, req.body.connectionIds);

  const { cc, error: ccError } = maintenanceCc();
  if (ccError) throw new AppError(ccError, 500);

  const changeId = await takeChangeId();
  details.changeId = changeId;
  const record = await MaintenanceMail.create({ changeId, subject, details, cc, sentBy: req.user._id, recipients });
  for (const [index, recipient] of recipients.entries()) {
    if (index) await wait(SEND_GAP_MS);
    try {
      await sendViaEmailJS(subject, buildMaintenanceMail(details, recipient.circuits), recipient.email,
        cc.filter((email) => email.toLowerCase() !== recipient.email.toLowerCase()), undefined, MAINTENANCE_MAIL_FROM);
      recipient.status = "Sent";
    } catch (error) {
      recipient.status = "Failed";
      recipient.error = error.message;
    }
  }
  record.recipients = recipients;
  await record.save();

  const failed = recipients.filter((r) => r.status === "Failed").length;
  logger.info("Maintenance mail sent", { id: record._id, changeId, subject, sent: recipients.length - failed, failed, by: req.user._id });
  res.status(200).json({
    success: true,
    cc,
    changeId,
    message: `${changeId}: ${failed ? `Sent ${recipients.length - failed} of ${recipients.length} mails; ${failed} failed` : `Sent ${recipients.length} ${recipients.length > 1 ? "mails" : "mail"}`}`,
    recipients: recipients.map(({ customerName, email, circuits, status, error }) => ({ customerName, email, circuits, status, error })),
    skipped,
  });
});

// Why no follow-up can be sent for this send now, or null.
const followUpProblem = ({ details, recipients, followUp }) => {
  if (followUp?.state === "Sending") return "A follow-up mail is being sent";
  if (followUp?.state === "Done" && followUp.recipients.some((r) => r.status === "Sent")) return `The ${followUp.kind.toLowerCase()} mail was already sent`;
  if (!recipients.some((r) => r.status === "Sent")) return "No customer got the maintenance mail";
  const deadline = followUpDeadline(details);
  if (!deadline || Date.now() > deadline.getTime()) return "Follow-up mails can only be sent until 12 hours after the window ends";
  return null;
};

// The send a follow-up is for, with the customers who got its mail; throws when no follow-up can be sent.
const loadForFollowUp = async (id, type) => {
  if (!FOLLOW_UP_TYPES.includes(type)) throw new AppError("Choose Cancelled or Completed", 400);
  if (!mongoose.isValidObjectId(id)) throw new AppError("Maintenance mail not found", 404);
  const record = await MaintenanceMail.findById(id).lean();
  if (!record) throw new AppError("Maintenance mail not found", 404);
  const problem = followUpProblem(record);
  if (problem) throw new AppError(problem, 400);
  return { record, recipients: record.recipients.filter((r) => r.status === "Sent") };
};

const parseFollowUpSubject = (value, required) => {
  const subject = String(value || "").trim();
  if (required && !subject) throw new AppError("Subject is required", 400);
  if (subject.length > 200) throw new AppError("Subject can be at most 200 characters", 400);
  return subject;
};
const originalOf = (record) => ({ subject: record.subject, details: record.details, sentAt: record.createdAt });

// POST /api/maintenance-mails/:id/follow-up/preview  { type, subject, customer? }
// The follow-up one customer would get (the given one, else the first), and who all would get one.
const followUpPreview = asyncHandler(async (req, res) => {
  const { type } = req.body;
  const { record, recipients } = await loadForFollowUp(req.params.id, type);
  const shown = recipients.find((r) => String(r.customer) === String(req.body.customer)) || recipients[0];
  const { cc, error: ccError } = maintenanceCc();
  res.status(200).json({
    success: true,
    subject: parseFollowUpSubject(req.body.subject, false),
    cc,
    ccError,
    followUpUntil: followUpDeadline(record.details),
    html: buildHtmlTemplate(buildFollowUpMail(type, originalOf(record), shown.circuits)),
    recipients: recipients.map(({ customer, customerName, email, circuits }) => ({ customer, customerName, email, circuits })),
  });
});

// POST /api/maintenance-mails/:id/follow-up/send  { type, subject }
// Sends the Cancelled / Completed mail to every customer who got the maintenance mail.
const followUpSend = asyncHandler(async (req, res) => {
  const { type } = req.body;
  const subject = parseFollowUpSubject(req.body.subject, true);
  const { record, recipients } = await loadForFollowUp(req.params.id, type);
  const { cc, error: ccError } = maintenanceCc();
  if (ccError) throw new AppError(ccError, 500);

  // Claim the follow-up, so two people clicking at once can't both send it.
  const claimed = await MaintenanceMail.findOneAndUpdate(
    { _id: record._id, $or: [{ "followUp.state": { $exists: false } }, { "followUp.state": "Done", "followUp.recipients.status": { $ne: "Sent" } }] },
    { $set: { followUp: { kind: type, state: "Sending", subject, sentBy: req.user._id, sentAt: new Date(), recipients: [] } } },
    { new: true },
  );
  if (!claimed) throw new AppError("A follow-up mail was already sent for this maintenance", 409);

  const outcomes = [];
  for (const [index, recipient] of recipients.entries()) {
    if (index) await wait(SEND_GAP_MS);
    const outcome = { customerName: recipient.customerName, email: recipient.email };
    try {
      await sendViaEmailJS(subject, buildFollowUpMail(type, originalOf(record), recipient.circuits), recipient.email,
        cc.filter((email) => email.toLowerCase() !== recipient.email.toLowerCase()), undefined, MAINTENANCE_MAIL_FROM);
      outcome.status = "Sent";
    } catch (error) {
      outcome.status = "Failed";
      outcome.error = error.message;
    }
    outcomes.push(outcome);
  }
  await MaintenanceMail.updateOne({ _id: record._id }, { $set: { "followUp.state": "Done", "followUp.recipients": outcomes } });

  const failed = outcomes.filter((r) => r.status === "Failed").length;
  logger.info("Maintenance follow-up sent", { id: record._id, changeId: record.changeId, type, sent: outcomes.length - failed, failed, by: req.user._id });
  res.status(200).json({
    success: true,
    message: `${type} mail: ${failed ? `sent ${outcomes.length - failed} of ${outcomes.length}; ${failed} failed` : `sent to ${outcomes.length} ${outcomes.length > 1 ? "customers" : "customer"}`}`,
    recipients: outcomes,
  });
});

const HISTORY_PAGE_SIZE = 20;

// GET /api/maintenance-mails/history?page=1: sent maintenance mails, newest first.
const history = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const now = new Date();
  const [total, records, customersMailed, underway, awaitingFollowUp, followUpsSent] = await Promise.all([
    MaintenanceMail.countDocuments(),
    MaintenanceMail.find()
      .sort({ createdAt: -1 })
      .skip((page - 1) * HISTORY_PAGE_SIZE)
      .limit(HISTORY_PAGE_SIZE)
      .populate("sentBy", "name")
      .populate("followUp.sentBy", "name")
      .lean(),
    // Totals over every send, for the summary above the list.
    MaintenanceMail.aggregate([{ $unwind: "$recipients" }, { $match: { "recipients.status": "Sent" } }, { $count: "n" }]),
    MaintenanceMail.countDocuments({ "details.windowStart": { $lte: now }, "details.windowEnd": { $gte: now } }),
    MaintenanceMail.countDocuments({
      "details.windowEnd": { $gte: new Date(now.getTime() - 12 * 60 * 60 * 1000) },
      "followUp.state": { $exists: false },
      "recipients.status": "Sent",
    }),
    MaintenanceMail.countDocuments({ "followUp.state": "Done", "followUp.recipients.status": "Sent" }),
  ]);
  res.status(200).json({
    success: true,
    page,
    pages: Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE)),
    total,
    stats: { sends: total, customersMailed: customersMailed[0]?.n || 0, underway, awaitingFollowUp, followUpsSent },
    sends: records.map(({ _id, changeId, subject, details, cc, sentBy, recipients, createdAt, followUp }) => ({
      _id, changeId, subject, cc: cc || [], sentAt: createdAt, sentBy: sentBy?.name || "Unknown",
      followUpUntil: followUpDeadline(details),
      followUpBlocked: followUpProblem({ details, recipients, followUp }),
      followUp: followUp?.kind ? {
        type: followUp.kind, state: followUp.state, subject: followUp.subject, sentAt: followUp.sentAt,
        sentBy: followUp.sentBy?.name || "Unknown",
        recipients: (followUp.recipients || []).map(({ customerName, email, status, error }) => ({ customerName, email, status, error })),
      } : null,
      windowStart: details?.windowStart, windowEnd: details?.windowEnd, downtimeMinutes: details?.downtimeMinutes, activity: details?.activity,
      recipients: recipients.map(({ customerName, email, circuits, status, error }) => ({
        customerName, email, status: status || "Not sent", error,
        circuits: circuits.map((c) => ({ fabCircuitId: c.fabCircuitId, telecoCircuitId: c.telecoCircuitId })),
      })),
    })),
  });
});

// Admins always have the maintenance mail page; anyone else only when an admin gave them access.
const canSendMaintenanceMail = (user) => user.role === ROLES.ADMIN || Boolean(user.canSendMaintenanceMail);
const requireMaintenanceAccess = (req, res, next) => (canSendMaintenanceMail(req.user)
  ? next()
  : next(new AppError("You don't have access to maintenance mails. Ask an admin for it.", 403)));

// GET /api/maintenance-mails/access (admins): every user but admins, with whether they have access.
const listAccess = asyncHandler(async (req, res) => {
  const users = await User.find({ role: { $ne: ROLES.ADMIN } })
    .select("name email role isActive canSendMaintenanceMail").sort({ name: 1 }).lean();
  res.status(200).json({
    success: true,
    users: users.map(({ _id, name, email, role, isActive, canSendMaintenanceMail: allowed }) => ({
      _id, name, email, role, isActive, allowed: Boolean(allowed),
    })),
  });
});

// PATCH /api/maintenance-mails/access/:userId  { allowed: true | false } (admins)
const setAccess = asyncHandler(async (req, res) => {
  if (typeof req.body.allowed !== "boolean") throw new AppError("allowed must be true or false", 400);
  if (!mongoose.isValidObjectId(req.params.userId)) throw new AppError("User not found", 404);
  const user = await User.findById(req.params.userId).select("name role canSendMaintenanceMail");
  if (!user) throw new AppError("User not found", 404);
  if (user.role === ROLES.ADMIN) throw new AppError("Admins always have access", 400);
  user.canSendMaintenanceMail = req.body.allowed;
  await user.save({ validateModifiedOnly: true });
  logger.info("Maintenance mail access changed", { user: user._id, allowed: req.body.allowed, by: req.user._id });
  res.status(200).json({
    success: true,
    message: req.body.allowed ? `${user.name} can now send maintenance mails` : `${user.name} can no longer send maintenance mails`,
  });
});

module.exports = { followUpPreview, followUpSend, lookup, preview, send, history, requireMaintenanceAccess, listAccess, setAccess };
