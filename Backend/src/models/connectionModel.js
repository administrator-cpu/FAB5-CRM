const mongoose = require("mongoose");
const { DISCONNECTION_REASONS } = require("../constants/disconnectionReasons");
const generateOpportunityId = require("../services/opportunityId.service");
const { SignatureBoxSchema, EsignRequestSchema } = require("./esignRequest.schema");

const HistoryEntrySchema = new mongoose.Schema({
  action: {
    type: String,
    enum: [
      "CREATED",
      "APPROVED",
      "REJECTED",
      "GENERATION",
      "ACTIVATED",
      "CANCELLED",
      "UPGRADE",
      "DOWNGRADE",
      "RATE_REVISION",
      "RATE_REVISION_APPROVED",
      "SHIFTING",
      "IP_ADDITION",
      "EDITED",
      "DISCONNECT_INITIATED",
      "EXTENDED",
      "RETAINED",
      "TERMINATED",
      "TRANSFERRED",
      "DELETED",
      "SIGNED_DOCUMENT_UPLOADED",
      "ESIGN_SENT",
      "ESIGN_COMPLETED",
      "ESIGN_UPDATED",
    ],
    required: true,
  },
  performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  note: { type: String, trim: true },
  date: { type: Date, default: Date.now },

  serviceType: { type: String, enum: ["DNC", "Mix", "ILL", "Peering", "IP"], },
  bandwidth: { type: String },
  // The Telco Circuit ID at the time of the entry, so a later change doesn't lose the old one.
  telecoCircuitId: { type: String, trim: true },
  technicalDetails: {
    aEnd: {
      btsId: { type: String, trim: true },
      address: { type: String, trim: true },
      latitude: { type: String, trim: true },
      longitude: { type: String, trim: true },
    },
    bEnd: {
      btsId: { type: String, trim: true },
      address: { type: String, trim: true },
      latitude: { type: String, trim: true },
      longitude: { type: String, trim: true },
    },
    telcoProvider: {
      type: String,
      enum: ["Airtel", "TCL", "Vodafone", "Jio", "Other"],
    },
  },
  commercials: {
    mrc: { type: Number, default: 0 },
    ratePerMb: { type: Number, default: 0 },
    otc: { type: Number, default: 0 },
    advance: { type: Number, default: 0 },
  },
  ips: {
    count: { type: Number, default: 0 },
    cost: { type: Number, default: 0 },
    perIpCost: { type: Number },
  },
  providerCost: {
    mrc: { type: Number },
    ratePerMb: { type: Number },
  },
  terminationDetails: {
    raiseDate: { type: Date },
    finalDate: { type: Date },
    reason: { type: String, trim: true },
    reasonCategory: { type: String },
  },
});

// A termination, extension or retention asked for on this connection. It changes nothing until an admin
// approves it. vendorMail is the outcome of the mail sent to the telco after approval.
const ChurnRequestSchema = new mongoose.Schema({
  type: { type: String, enum: ["Termination", "Extension", "Retention"], required: true },
  status: { type: String, enum: ["Pending", "Approved", "Rejected", "Expired"], default: "Pending" },
  reason: { type: String, trim: true },
  reasonCategory: { type: String },
  newDate: { type: Date },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  requestedAt: { type: Date, default: Date.now },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  decidedAt: { type: Date },
  rejectionReason: { type: String, trim: true, maxlength: 500 },
  vendorMail: {
    status: { type: String, enum: ["Sending", "Sent", "Failed", "Skipped"] },
    to: { type: [String], default: undefined },
    cc: { type: [String], default: undefined },
    attemptedAt: { type: Date },
    sentAt: { type: Date },
    error: { type: String },
  },
});

// 3. THE MAIN CONNECTION SCHEMA
const ConnectionSchema = new mongoose.Schema(
  {
    opportunityId: {
      type: String,
      trim: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: [true, "Customer is required"],
    },
    // The customer's billing profile (GSTIN / billing address) this connection bills to.
    billingProfileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    bulkBatch: { type: mongoose.Schema.Types.ObjectId, ref: "BulkBatch", default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Creator is required"],
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    activatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    // --- SERVICE DETAILS ---
    serviceType: {
      type: String,
      enum: ["DNC", "Mix", "ILL", "Peering", "IP"],
      required: [true, "Service Type is required"],
    },
    bandwidth: { type: String },

    // --- TECHNICAL DETAILS ---
    technicalDetails: {
      aEnd: {
        btsId: { type: String, trim: true },
        address: { type: String, trim: true },
        latitude: { type: String, trim: true },
        longitude: { type: String, trim: true },
      },
      bEnd: {
        btsId: { type: String, trim: true },
        address: { type: String, trim: true },
        latitude: { type: String, trim: true },
        longitude: { type: String, trim: true },
      },
      telcoProvider: {
        type: String,
        enum: ["Airtel", "TCL", "Vodafone", "Jio", "Other"],
      },
    },

    // --- COMMERCIALS ---
    commercials: {
      mrc: { type: Number, default: 0 }, // Monthly Recurring Charge
      ratePerMb: { type: Number, default: 0 },
      otc: { type: Number, default: 0 }, // One Time Charge
      advance: { type: Number, default: 0 }, // Advance Payment
    },
    providerCost: {
      mrc: { type: Number, default: 0 },
      ratePerMb: { type: Number, default: 0 },
      updatedAt: { type: Date },
    },
    isIpAdditionRequest: {
      type: Boolean,
      default: false
    },
    // ips.count = number of IPs, ips.cost = TOTAL charge for all IPs, ips.perIpCost = charge per IP.
    ips: {
      count: { type: Number, default: 0 },
      cost: { type: Number, default: 0 },
      perIpCost: { type: Number, default: 0 },
    },
    purchaseOrder: {
      fileName: String,
      url: String,
      publicId: String,
      storage: { type: String, enum: ["cloudinary", "local"] }, // absent = cloudinary (legacy)
      uploadedAt: { type: Date }
    },
    purchaseOrders: [
      {
        fileName: String,
        url: String,
        publicId: String,
        storage: { type: String, enum: ["cloudinary", "local"] }, // absent = cloudinary (legacy)
        requestType: {
          type: String,
          enum: ["CREATED", "UPGRADE", "DOWNGRADE", "SHIFTING", "IP_ADDITION"],
          // required: true
        },
        uploadedAt: { type: Date, default: Date.now },
      }
    ],
    caf: {
      fileName: String,
      url: String,
      publicId: String,
      storage: { type: String, enum: ["cloudinary", "local"] }, // absent = cloudinary (legacy)
      uploadedAt: { type: Date, default: Date.now }
    },
    // Unsigned CAF / PO generated at creation, handed to the customer for signing.
    // The signed copies uploaded later become the official `caf` / `purchaseOrders` (CREATED) documents.
    // pageCount / signatureBoxes (where each signature line was drawn) place the eSign stamps.
    generatedDocuments: {
      caf: {
        fileName: String,
        url: String,
        publicId: String,
        storage: { type: String, enum: ["cloudinary", "local"] },
        generatedAt: { type: Date },
        pageCount: Number,
        signatureBoxes: [SignatureBoxSchema],
      },
      po: {
        fileName: String,
        url: String,
        publicId: String,
        storage: { type: String, enum: ["cloudinary", "local"] },
        generatedAt: { type: Date },
        pageCount: Number,
        signatureBoxes: [SignatureBoxSchema],
      },
    },
    // eSign requests sent to DIVSign for the generated CAF / PO and RMACD forms, newest last.
    esignRequests: [EsignRequestSchema],
    // RMACD (Charge Deviation Form) per upgrade / downgrade / shifting request: generated unsigned,
    // then the customer-signed copy is uploaded. historyEntryId links it to the request's history entry.
    rmacdForms: [
      {
        requestType: { type: String, enum: ["UPGRADE", "DOWNGRADE", "SHIFTING"] },
        historyEntryId: { type: mongoose.Schema.Types.ObjectId },
        unsigned: {
          fileName: String,
          url: String,
          publicId: String,
          storage: { type: String, enum: ["cloudinary", "local"] },
          generatedAt: { type: Date },
          // Where the customer signature line is, for the eSign stamp.
          pageCount: Number,
          signatureBoxes: [SignatureBoxSchema],
        },
        signed: {
          fileName: String,
          url: String,
          publicId: String,
          storage: { type: String, enum: ["cloudinary", "local"] },
          uploadedAt: { type: Date },
        },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    businessAgreement: {
      fileName: String,
      url: String,
      publicId: String,
      storage: { type: String, enum: ["cloudinary", "local"] }, // absent = cloudinary (legacy)
      uploadedAt: { type: Date, default: Date.now }
    },
    remarks: {
      type: String,
      trim: true,
      maxlength: [500, "Remarks cannot exceesd 500 characters"],
    },
    fabCircuitId: { type: String, trim: true },
    telecoCircuitId: { type: String, trim: true },
    acceptanceDate: { type: Date },

    scheduledRateRevision: {
      mrc: Number,
      ratePerMb: Number,
      effectiveDate: Date
    },

    // --- SYSTEM FIELDS ---
    status: {
      type: String,
      enum: ["Pending", "Approved", "Generation", "Active", "Notice Period", "Disconnected", "Rejected", "Cancelled", "Deleted"],
      default: "Pending",
    },

    rejectionDetails: {
      reason: { type: String, trim: true },
      rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      rejectedAt: { type: Date },
    },

    terminationDetails: {
      raiseDate: { type: Date },
      finalDate: { type: Date },
      reason: { type: String, trim: true },
      // One of DISCONNECTION_REASONS; reason holds "<category>: <details>" for display.
      reasonCategory: { type: String, enum: [...DISCONNECTION_REASONS, null], default: undefined },
    },

    // Termination / extension / retention requests and their admin decisions, newest last.
    churnRequests: [ChurnRequestSchema],

    // --- THE TRACKER ---
    history: [HistoryEntrySchema],
  },
  { timestamps: true },
);

ConnectionSchema.index({ opportunityId: 1 }, { unique: true });
ConnectionSchema.index(
  { telecoCircuitId: 1, "technicalDetails.telcoProvider": 1 },
  {unique: true, partialFilterExpression: { telecoCircuitId: { $type: "string", $regex: /./ } }}
);
ConnectionSchema.index({ customer: 1 });
ConnectionSchema.index({ bulkBatch: 1 }, { partialFilterExpression: { bulkBatch: { $type: "objectId" } } });
ConnectionSchema.index({ status: 1 });
ConnectionSchema.index({ createdBy: 1 });
// DIVSign's callback finds the connection by the documentId it returned when we sent the PDF.
ConnectionSchema.index({ "esignRequests.documentId": 1 }, { sparse: true });
ConnectionSchema.index({ createdAt: -1 });
ConnectionSchema.index({ "churnRequests.status": 1 });
// Incremental sync (Ledgerly) pages by (updatedAt, _id).
ConnectionSchema.index({ updatedAt: 1, _id: 1 });

ConnectionSchema.pre("save", async function (next) {
  if (this.isNew && !this.opportunityId) {
    const id = generateOpportunityId();
    this.opportunityId = id;;
    this.fabCircuitId = id;
  }
  next();
});
ConnectionSchema.index({ createdAt: -1, status: 1 });
ConnectionSchema.index({ status: 1, "commercials.mrc": 1 });
module.exports = mongoose.model("Connection", ConnectionSchema);
