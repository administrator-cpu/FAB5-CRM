const mongoose = require("mongoose");

// A planned-maintenance notice sent to customers: what was sent, by whom, and the outcome for each customer.
const RecipientSchema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer" },
  customerName: String,
  email: String,
  circuits: [{
    connection: { type: mongoose.Schema.Types.ObjectId, ref: "Connection" },
    fabCircuitId: String,
    telecoCircuitId: String,
  }],
  status: { type: String, enum: ["Sent", "Failed"] },
  error: String,
}, { _id: false });

const MaintenanceMailSchema = new mongoose.Schema({
  // FAB001, FAB002, …: one per send, the same in every customer's mail (older sends have none).
  changeId: { type: String, unique: true, sparse: true },
  subject: { type: String, required: true },
  details: { type: Object, required: true },
  // Our own addresses copied on every mail (MAINTENANCE_EMAIL_CC at the time).
  cc: [String],
  sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  recipients: [RecipientSchema],
  // The later Cancelled / Completed mail to the same customers, at most one per send.
  followUp: {
    // ("kind", since mongoose reads a "type" key here as the field's own type.)
    kind: { type: String, enum: ["Cancelled", "Completed"] },
    // "Sending" while the mails go out, then "Done".
    state: { type: String, enum: ["Sending", "Done"] },
    subject: String,
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    sentAt: Date,
    recipients: [{
      customerName: String,
      email: String,
      status: { type: String, enum: ["Sent", "Failed"] },
      error: String,
      _id: false,
    }],
  },
}, { timestamps: true });

MaintenanceMailSchema.index({ createdAt: -1 });

module.exports = mongoose.model("MaintenanceMail", MaintenanceMailSchema);
