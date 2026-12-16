// Mail to the telco vendor (Airtel) about a termination, retention or extension. Queued on the connection
// when the change is made; sent only when an admin chooses to.
// Recipients come from the environment, each a comma-separated list:
//   VENDOR_EMAIL_TO=someone@vendor.com
//   VENDOR_EMAIL_CC=a@vendor.com,b@vendor.com,helpdesk@example.com
const { sendViaEmailJS } = require("./sendEmail");

const VENDOR_PROVIDER = "Airtel";
const VENDOR_MAIL_FROM = "crm@fab5network.com";
const EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const readRecipients = (name) => {
  const emails = [...new Set((process.env[name] || "").split(/[,;]/).map((email) => email.trim()).filter(Boolean))];
  const invalid = emails.filter((email) => !EMAIL_PATTERN.test(email));
  if (invalid.length) throw new Error(`${name} has an invalid email address: ${invalid.join(", ")}`);
  return emails;
};

const TEMPLATES = {
  Termination: {
    subject: (lsi) => `FAB5 || Termination Request - ${lsi}`,
    body: "Please raise a termination request for the following link:",
  },
  Retention: {
    subject: (lsi) => `FAB5 || Retention Request - ${lsi}`,
    body: "Please retain the following link, as we want to continue the services.",
  },
  Extension: {
    subject: (lsi) => `FAB5 || Extension Request - ${lsi}`,
    body: "Please extend the services of the following link for one more month.",
  },
};

const buildVendorMail = (type, { lsi, reason }) => {
  const template = TEMPLATES[type];
  return {
    subject: template.subject(lsi),
    htmlContent: `
      <p>Dear Team,</p>
      <p>${template.body}</p>
      ${type === "Termination" ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ""}
      <p><strong>LSI:</strong> ${escapeHtml(lsi)}</p>
      <br/>
      <p>Regards,<br/>Customer Relationship Manager<br/>Fab Five Network Private Limited</p>
    `,
  };
};

// Who the mail for this connection goes to, or why there is none: { status: "Ready", lsi, to, cc },
// { status: "Skipped", error } or { status: "Failed", error }. Also shown to the admin before sending.
const planVendorMail = (connection) => {
  const provider = connection.technicalDetails?.telcoProvider;
  if (provider !== VENDOR_PROVIDER) {
    return { status: "Skipped", error: `Only ${VENDOR_PROVIDER} links are mailed (this one is ${provider || "without a provider"})` };
  }
  try {
    const lsi = connection.telecoCircuitId?.trim();
    if (!lsi) throw new Error("The connection has no Telco Circuit ID (LSI)");
    const to = readRecipients("VENDOR_EMAIL_TO");
    if (!to.length) throw new Error("VENDOR_EMAIL_TO is not set on the server");
    const cc = readRecipients("VENDOR_EMAIL_CC").filter((email) => !to.includes(email));
    return { status: "Ready", lsi, to, cc };
  } catch (error) {
    return { status: "Failed", error: error.message };
  }
};

// Adds a Pending vendor mail to the connection (saved with it) when its provider is the vendor.
const queueVendorMail = (connection, type, user, reasonCategory) => {
  if (connection.technicalDetails?.telcoProvider !== VENDOR_PROVIDER) return;
  connection.vendorMails.push({ type, reasonCategory, raisedBy: user._id });
};

// Never throws: returns the outcome to keep on the mail.
const sendVendorMail = async (connection, request) => {
  const attemptedAt = new Date();
  const { lsi, to, cc, ...plan } = planVendorMail(connection);
  if (plan.status !== "Ready") return { ...plan, attemptedAt };
  try {
    const { subject, htmlContent } = buildVendorMail(request.type, { lsi, reason: request.reasonCategory });
    await sendViaEmailJS(subject, htmlContent, to, cc, undefined, VENDOR_MAIL_FROM);
    return { status: "Sent", attemptedAt, sentAt: new Date(), to, cc };
  } catch (error) {
    return { status: "Failed", attemptedAt, error: error.message };
  }
};

module.exports = { planVendorMail, queueVendorMail, sendVendorMail };
