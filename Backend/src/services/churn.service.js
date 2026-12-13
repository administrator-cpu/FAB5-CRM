// The three churn actions (termination, extension, retention): the checks each one needs and the change
// it makes to the connection. Checks run when the request is raised and again when an admin approves it.
const AppError = require("../utils/AppError");
const { DISCONNECTION_REASONS, DETAILS_REQUIRED } = require("../constants/disconnectionReasons");

const NOTICE_DAYS = 30;
// Longest single notice-period extension (the app offers 30 days; one spare day covers time zones).
const MAX_EXTENSION_DAYS = 31;
const MAX_EXTENSIONS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

const isoDate = (value) => new Date(value).toISOString().split("T")[0];

const buildHistorySnapshot = (connection) => ({
  serviceType: connection.serviceType,
  bandwidth: connection.bandwidth,
  telecoCircuitId: connection.telecoCircuitId || undefined,
  technicalDetails: connection.technicalDetails,
  commercials: connection.commercials,
  ips: connection.ips,
  terminationDetails: connection.terminationDetails || {},
});

const countExtensions = (connection) => {
  let count = 0;
  for (let i = connection.history.length - 1; i >= 0; i--) {
    const { action } = connection.history[i];
    if (action === "EXTENDED") count++;
    else if (["DISCONNECT_INITIATED", "ACTIVATED", "RETAINED"].includes(action)) break;
  }
  return count;
};

const ACTIONS = {
  Termination: {
    emailType: "DISCONNECTION",
    // reasonCategory: one of DISCONNECTION_REASONS; details: optional notes (required for "Miscellaneous").
    parse: (body) => {
      const reasonCategory = String(body.reasonCategory || "").trim();
      const details = String(body.details || "").trim();
      if (!DISCONNECTION_REASONS.includes(reasonCategory)) {
        throw new AppError(`Choose the reason for disconnection: ${DISCONNECTION_REASONS.join(", ")}`, 400);
      }
      if (DETAILS_REQUIRED.includes(reasonCategory) && !details) {
        throw new AppError(`Describe the reason when choosing "${reasonCategory}"`, 400);
      }
      if (details.length > 1000) {
        throw new AppError("Disconnection details can be at most 1000 characters", 400);
      }
      return { reasonCategory, reason: details ? `${reasonCategory}: ${details}` : reasonCategory };
    },
    check: (connection) => {
      if (connection.status !== "Active") {
        throw new AppError(`Cannot disconnect a connection with status: ${connection.status}`, 400);
      }
    },
    // The notice period starts when the termination takes effect, i.e. at approval.
    apply: (connection, { reason, reasonCategory }, performedBy) => {
      const raiseDate = new Date();
      const finalDate = new Date();
      finalDate.setDate(raiseDate.getDate() + NOTICE_DAYS);
      connection.terminationDetails = { reason, reasonCategory, raiseDate, finalDate };
      connection.status = "Notice Period";
      connection.history.push({
        action: "DISCONNECT_INITIATED", performedBy, note: reason, ...buildHistorySnapshot(connection),
      });
      return { message: "Disconnection initiated successfully" };
    },
  },

  Extension: {
    emailType: "EXTENSION",
    parse: (body) => {
      if (!body.newDate) throw new AppError("New extension date is required", 400);
      return { newDate: new Date(body.newDate) };
    },
    check: (connection, { newDate }) => {
      if (isNaN(newDate) || newDate <= new Date()) {
        throw new AppError("Extension date must be a valid future date", 400);
      }
      if (connection.status !== "Notice Period") {
        throw new AppError("Can only extend connections in Notice Period", 400);
      }
      // Each extension moves the disconnection date by at most MAX_EXTENSION_DAYS.
      const currentFinalDate = new Date(connection.terminationDetails?.finalDate);
      const extendFrom = Math.max(isNaN(currentFinalDate) ? 0 : currentFinalDate.getTime(), Date.now());
      if (newDate.getTime() > extendFrom + MAX_EXTENSION_DAYS * DAY_MS) {
        throw new AppError(`An extension can move the disconnection date by at most ${MAX_EXTENSION_DAYS} days`, 400);
      }
      if (countExtensions(connection) >= MAX_EXTENSIONS) {
        throw new AppError(`Client Policy: A connection can only be extended a maximum of ${MAX_EXTENSIONS} times during a notice period.`, 403);
      }
    },
    apply: (connection, { newDate }, performedBy) => {
      const used = countExtensions(connection) + 1;
      const previousDate = connection.terminationDetails?.finalDate;
      connection.terminationDetails.raiseDate = new Date();
      connection.terminationDetails.finalDate = newDate;
      connection.history.push({
        action: "EXTENDED", performedBy, note: `Extended to ${isoDate(newDate)}`, ...buildHistorySnapshot(connection),
      });
      return {
        message: `Extended successfully. (Extension ${used} of ${MAX_EXTENSIONS} used)`,
        emailData: {
          previousDisconnectionDate: previousDate ? isoDate(previousDate) : "N/A",
          disconnectionDate: isoDate(newDate),
        },
      };
    },
  },

  Retention: {
    emailType: "RETENTION",
    parse: () => ({}),
    check: (connection) => {
      if (connection.status !== "Notice Period") {
        throw new AppError("Can only retain connections in Notice Period", 400);
      }
    },
    apply: (connection, _details, performedBy) => {
      connection.terminationDetails = { raiseDate: null, finalDate: null, reason: null, reasonCategory: null };
      connection.status = "Active";
      connection.history.push({
        action: "RETAINED",
        performedBy,
        note: "Disconnection cancelled — connection retained",
        ...buildHistorySnapshot(connection),
      });
      return { message: "Customer successfully retained! Disconnection cancelled." };
    },
  },
};

const pendingChurnRequest = (connection) =>
  (connection.churnRequests || []).find((request) => request.status === "Pending") || null;

// Other changes wait while a termination, extension or retention is with the admin.
const assertNoPendingChurn = (connection) => {
  const pending = pendingChurnRequest(connection);
  if (pending) {
    throw new AppError(`This connection has a ${pending.type.toLowerCase()} request waiting for admin approval`, 409);
  }
};

module.exports = { ACTIONS, pendingChurnRequest, assertNoPendingChurn };
