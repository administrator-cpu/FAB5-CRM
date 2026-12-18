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
}, { timestamps: true });

MaintenanceMailSchema.index({ createdAt: -1 });

module.exports = mongoose.model("MaintenanceMail", MaintenanceMailSchema);
