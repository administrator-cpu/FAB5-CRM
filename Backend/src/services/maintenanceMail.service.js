// Planned-maintenance notice to customers, one mail per customer listing their affected circuits.
const AppError = require("../utils/AppError");

const MAINTENANCE_MAIL_FROM = "crm@fab5network.com";
const EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

// Our own addresses copied on every maintenance mail, as proof it was sent. Comma-separated, e.g.
//   MAINTENANCE_EMAIL_CC=helpdesk@fab5network.com,noc@fab5network.com
// Returns { cc: [...] }, or { cc: [], error } when an address is invalid (nothing can be sent then).
const maintenanceCc = () => {
  const cc = [...new Set((process.env.MAINTENANCE_EMAIL_CC || "").split(/[,;]/).map((e) => e.trim()).filter(Boolean))];
  const invalid = cc.filter((email) => !EMAIL_PATTERN.test(email));
  return invalid.length ? { cc: [], error: `MAINTENANCE_EMAIL_CC has an invalid email address: ${invalid.join(", ")}` } : { cc };
};

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// 16-DEC-2026 00:00:00 IST (GMT + 5:30)
const formatIst = (date) => {
  const ist = new Date(new Date(date).getTime() + 330 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(ist.getUTCDate())}-${MONTHS[ist.getUTCMonth()]}-${ist.getUTCFullYear()} `
    + `${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:00 IST (GMT + 5:30)`;
};

// Our own change ID for each maintenance: FAB001, FAB002, … (FAB1000 after FAB999).
const formatChangeId = (n) => `FAB${String(n).padStart(3, "0")}`;

const hoursAndMinutes = (minutes) => `${Math.floor(minutes / 60)} hrs ${minutes % 60} minutes`;

const TEXT_FIELDS = { activity: "Activity", benefit: "Benefit of Change", impact: "Impact" };
const MAX_TEXT = 500;

// Checks and tidies what the user filled in; throws a 400 naming the first problem.
const parseMaintenance = (body) => {
  const subject = String(body.subject || "").trim();
  if (!subject) throw new AppError("Subject is required", 400);
  if (subject.length > 200) throw new AppError("Subject can be at most 200 characters", 400);

  const input = body.details || {};
  const details = {};
  for (const [key, label] of Object.entries(TEXT_FIELDS)) {
    details[key] = String(input[key] || "").trim();
    if (!details[key]) throw new AppError(`${label} is required`, 400);
    if (details[key].length > MAX_TEXT) throw new AppError(`${label} can be at most ${MAX_TEXT} characters`, 400);
  }

  for (const [key, label] of [["scheduledDate", "Scheduled date"], ["windowStart", "Maintenance window start"], ["windowEnd", "Maintenance window end"]]) {
    const date = new Date(input[key]);
    if (!input[key] || Number.isNaN(date.getTime())) throw new AppError(`${label} is required`, 400);
    details[key] = date;
  }
  if (details.windowEnd <= details.windowStart) throw new AppError("The maintenance window must end after it starts", 400);

  // How long the circuits are actually down, in minutes: the whole window or less (e.g. 3 hours of a 6-hour window).
  const rawDowntime = input.downtimeMinutes;
  if (rawDowntime === undefined || rawDowntime === null || String(rawDowntime).trim() === "") throw new AppError("Downtime is required", 400);
  const downtimeMinutes = Number(rawDowntime);
  if (!Number.isInteger(downtimeMinutes) || downtimeMinutes < 1) throw new AppError("Downtime must be a whole number of minutes, at least 1", 400);
  const windowMinutes = Math.round((details.windowEnd - details.windowStart) / 60000);
  if (downtimeMinutes > windowMinutes) throw new AppError(`Downtime can't be longer than the maintenance window (${hoursAndMinutes(windowMinutes)})`, 400);
  details.downtimeMinutes = downtimeMinutes;
  return { subject, details };
};

// While the form is still being filled in, the live preview shows a grey placeholder for a missing value.
const placeholder = (text) => `<span style="color:#a39fb8;">${text}</span>`;
const text = (value, label) => (value ? escapeHtml(value) : placeholder(label));
const when = (value, label) => (value && !Number.isNaN(new Date(value).getTime()) ? formatIst(value) : placeholder(label));

// Same fields as parseMaintenance, without the checks, for the live preview of an unfinished form.
const parseDraft = (body) => {
  const input = body.details || {};
  const clip = (value, max) => String(value || "").trim().slice(0, max);
  const details = {};
  for (const key of Object.keys(TEXT_FIELDS)) details[key] = clip(input[key], MAX_TEXT);
  for (const key of ["scheduledDate", "windowStart", "windowEnd"]) details[key] = input[key] || null;
  const downtimeMinutes = Number(input.downtimeMinutes);
  details.downtimeMinutes = input.downtimeMinutes !== null && input.downtimeMinutes !== undefined && String(input.downtimeMinutes).trim() !== ""
    && Number.isInteger(downtimeMinutes) && downtimeMinutes > 0 ? downtimeMinutes : null;
  return { subject: clip(body.subject, 200), details };
};

// The downtime the user gave (it starts as the whole window in the form); a placeholder until there is one.
const downtime = ({ downtimeMinutes }) => (Number.isInteger(downtimeMinutes) && downtimeMinutes > 0
  ? hoursAndMinutes(downtimeMinutes)
  : `${placeholder("0")} hrs ${placeholder("0")} minutes`);

const row = (label, value) => `
  <tr>
    <td style="border:1px solid #555;padding:6px 10px;width:170px;vertical-align:middle;">${label}</td>
    <td style="border:1px solid #555;padding:6px 10px;vertical-align:middle;">${value}</td>
  </tr>`;

// circuits: [{ fabCircuitId }] of one customer.
const buildMaintenanceMail = (details, circuits) => `
  <p>Hi All,</p>
  <p>With respect to the <strong>planned</strong> maintenance activity, please find the details below:</p>
  <p><strong><u>Details of Maintenance:</u></strong></p>
  <table style="border-collapse:collapse;font-size:14px;max-width:640px;width:100%;">
    ${details.changeId ? row("Change ID", escapeHtml(details.changeId)) : ""}
    ${row("Scheduled Date", when(details.scheduledDate, "Scheduled date"))}
    ${row("Maintenance Window", `${when(details.windowStart, "Start")} to ${when(details.windowEnd, "End")}`)}
    ${row("Activity", text(details.activity, "Activity"))}
    ${row("Benefit of Change", text(details.benefit, "Benefit of change"))}
    ${row("Impact", text(details.impact, "Impact"))}
    ${row("Duration of Impact", `Circuit will go down for ${downtime(details)} during the maintenance window`)}
  </table>
  <p>--------------------------------------------------</p>
  <p><strong>Circuit Details:</strong> The following ${circuits.length > 1 ? "circuits" : "circuit"} will be affected by this activity:</p>
  <ul>${circuits.length
    ? circuits.map((circuit) => `<li><strong>${escapeHtml(circuit.fabCircuitId)}</strong></li>`).join("")
    : `<li>${placeholder("FAB LSI")}</li>`}</ul>
  <p>We request you to kindly take the necessary steps or reschedule sensitive operations at your end to ensure minimal impact on your services. We apologise for any inconvenience caused by this activity.</p>
  <p>We look forward to your cooperation and a long-term association.</p>
  <br/>
  <p>Regards,<br/>Customer Relationship Manager<br/>Fab Five Network Private Limited</p>
`;

// Follow-up to a sent maintenance mail: the activity was cancelled (postponed) or completed.
// Sent to the same customers, with the original mail quoted below.
const FOLLOW_UP_TYPES = ["Cancelled", "Completed"];
// Follow-ups can be sent until this long after the maintenance window ends.
const FOLLOW_UP_HOURS = 12;
const followUpDeadline = (details) => {
  const end = new Date(details?.windowEnd);
  return Number.isNaN(end.getTime()) ? null : new Date(end.getTime() + FOLLOW_UP_HOURS * 60 * 60 * 1000);
};

const FOLLOW_UP_TEXT = {
  Cancelled: [
    "With respect to the maintenance activity, detailed in the below mail, we wish to inform you that the same has been <strong>Postponed till further notice</strong>. We apologize for any inconvenience due to this event. We look forward to your co-operation and a long term synergic association.",
  ],
  Completed: [
    "With respect to the maintenance activity, detailed in the below mail, we wish to inform you that the same has been <strong>Completed successfully</strong>.",
    "If you are still facing any problem with your circuit(s), our 24/7 Samadhan Portal/App would be glad to assist you. We thank you for your cooperation.",
  ],
};

// original: { subject, details, sentAt }; circuits: [{ fabCircuitId }] of one customer.
const buildFollowUpMail = (type, original, circuits) => `
  <p>Hi All,</p>
  ${FOLLOW_UP_TEXT[type].map((paragraph) => `<p>${paragraph}</p>`).join("")}
  <br/>
  <p>Regards,<br/>Customer Relationship Manager<br/>Fab Five Network Private Limited</p>
  <hr style="border:none;border-top:1px solid #ccc;margin:20px 0;"/>
  <p style="color:#555;font-size:13px;">
    <strong>From:</strong> ${MAINTENANCE_MAIL_FROM}<br/>
    <strong>Sent:</strong> ${formatIst(original.sentAt)}<br/>
    <strong>Subject:</strong> ${escapeHtml(original.subject)}
  </p>
  <div style="border-left:3px solid #ccc;padding-left:14px;">
    ${buildMaintenanceMail(original.details, circuits)}
  </div>
`;

module.exports = { FOLLOW_UP_TYPES, followUpDeadline, buildFollowUpMail, formatChangeId, MAINTENANCE_MAIL_FROM, maintenanceCc, parseMaintenance, parseDraft, buildMaintenanceMail, formatIst };
