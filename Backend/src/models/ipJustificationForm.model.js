const mongoose = require("mongoose");
const { SignatureBoxSchema, EsignRequestSchema } = require("./esignRequest.schema");

// Customer IP Address Justification Form: filled in by an admin or the customer's managing employee,
// generated as a PDF, signed by the customer (DIVSign or a hand-signed upload). It belongs to a
// customer, not to a connection.

const fileFields = {
  fileName: String,
  url: String,
  publicId: String,
  storage: { type: String, enum: ["cloudinary", "local"] },
};

const text = (maxlength) => ({ type: String, trim: true, maxlength, default: "" });

const IpJustificationFormSchema = new mongoose.Schema(
  {
    formNumber: { type: String, required: true, unique: true, trim: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    // Questions 1–4 are copied from the customer on every (re)generation (question 5, email, starts as the
    // customer email and can be changed); billingProfileId says which
    // billing address is used for question 2. Questions 6–12 are the user's answers.
    billingProfileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // The 12 questions of the form, in order.
    organizationName: { ...text(200), required: true },
    address: { ...text(500), required: true },
    ipAdminName: { ...text(100), required: true },
    contactNo: { ...text(20), required: true },
    email: { ...text(200), lowercase: true, required: true },
    bandwidthRequirement: text(100),
    existingPublicIps: text(1000),
    networkLayout: text(1000),
    equipmentAndAddresses: text(1000),
    ipAddressesRequired: { type: Number, min: 1, required: true },
    requisitionReason: text(1000),
    natJustification: text(1000),
    // Printed on the Place line next to the signature.
    place: { ...text(100), default: "New Delhi" },
    // "IP Address Utilization Details up to /32 Levels"
    utilization: [
      {
        _id: false,
        equipment: text(300),
        // "No of IP address" column: the addresses themselves (IPs, CIDR blocks or ranges, comma-separated).
        ipAddresses: text(500),
        remark: text(300),
      },
    ],

    // Optional network diagram (PDF or image) as uploaded; it is also appended to the generated PDF.
    networkDiagram: { ...fileFields, mimetype: String, uploadedAt: Date },

    // Unsigned PDF; pageCount / signatureBoxes place the eSign stamp on the subscriber signature line.
    // dateLine: where the Date line is, so the signing date can be written on the eSigned copy.
    generatedDocument: {
      ...fileFields,
      generatedAt: Date,
      pageCount: Number,
      signatureBoxes: [SignatureBoxSchema],
      dateLine: { _id: false, page: Number, x: Number, y: Number, width: Number },
    },
    // Customer-signed copy: from the DIVSign callback (with the signing date written on the Date line; the
    // PDF exactly as DIVSign returned it stays on the eSign request) or a manual upload. Once set the form is final.
    signedDocument: { ...fileFields, uploadedAt: Date, source: { type: String, enum: ["esign", "upload"] } },
    status: { type: String, enum: ["Unsigned", "Signed"], default: "Unsigned" },

    // DIVSign requests, newest last. Editing the form marks pending ones SUPERSEDED: a signature that
    // still comes back for them is kept on the request but doesn't count as the signed form.
    esignRequests: [EsignRequestSchema],
  },
  { timestamps: true },
);

IpJustificationFormSchema.index({ customer: 1, createdAt: -1 });
// The DIVSign callback finds the form by the documentId it returned when we sent the PDF.
IpJustificationFormSchema.index({ "esignRequests.documentId": 1 }, { sparse: true });

module.exports = mongoose.model("IpJustificationForm", IpJustificationFormSchema);
