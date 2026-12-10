// Reasons a customer gives for disconnecting a connection (chosen when the disconnection is raised).
// Keep in step with DISCONNECTION_REASONS in Frontend/src/Components/Dashboard/Disconnect.jsx.
const DISCONNECTION_REASONS = [
  "Service issue",
  "Better commercial from competition",
  "Customer closed its business",
  "Inter state shifting not allowed",
  "Miscellaneous",
];

// Details are optional, except for "Miscellaneous" where they are the reason.
const DETAILS_REQUIRED = ["Miscellaneous"];

module.exports = { DISCONNECTION_REASONS, DETAILS_REQUIRED };
