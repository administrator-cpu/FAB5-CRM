const ExcelJS = require("exceljs");
const IpJustificationForm = require("../models/ipJustificationForm.model");
const Customer = require("../models/customerModel");
const { uploadDocument, deleteStoredDocument } = require("../services/upload.service");
const divsign = require("../services/divsign.service");
const esignSend = require("../services/esignSend.service");
const generateOpportunityId = require("../services/opportunityId.service");
const { generateIpJustificationPdf } = require("../utils/ipJustificationGenerator");
const { documentFileName } = require("../utils/pdfLayout");
const { canAccessCustomer } = require("../utils/access");
const { parseIpList } = require("../utils/ipAddresses");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const logger = require("../utils/logger");
const ROLES = require("../constants/roles");

// Customer IP Address Justification Form: a customer document (not tied to a connection). Admins and the
// employee managing the customer fill it in; the PDF is generated, sent for eSign through DIVSign (or
// signed by hand and uploaded) and the signed copy is kept on the form.

const FOLDER = "crm/customers/ipJustification";
// Questions 6–12 (and the utilization table) are filled in by the user. Questions 1–4 always come from
// the CRM (see fillFromCrm): anything sent for them is ignored. Question 5 (email) starts as the CRM
// email and can be changed.
const TEXT_FIELDS = [
  "email", "bandwidthRequirement", "existingPublicIps", "networkLayout", "equipmentAndAddresses", "requisitionReason",
  "natJustification", "place",
];
// What the CRM must hold for questions 1–4, and where to fix it when it doesn't.
const CRM_REQUIRED = {
  organizationName: "a customer name",
  address: "a billing address",
  ipAdminName: "a contact person",
  contactNo: "a contact number",
};
const MAX_UTILIZATION_ROWS = 20;
// pdf-lib can append PDFs, PNGs and JPEGs to the form.
const DIAGRAM_TYPES = ["application/pdf", "image/png", "image/jpeg"];

const formatAddress = (billing) => {
  const a = billing?.address || {};
  const parts = [a.street, [a.city, a.state].filter(Boolean).join(", ")].filter(Boolean).join(", ");
  return a.pincode ? `${parts}${parts ? " - " : ""}${a.pincode}` : parts;
};

// Answers from a (multipart) body: only the fields sent; utilization arrives as a JSON string.
const answersFromBody = (body) => {
  const answers = {};
  for (const field of TEXT_FIELDS) {
    if (body[field] !== undefined) answers[field] = String(body[field]).trim();
  }
  if (body.ipAddressesRequired !== undefined) answers.ipAddressesRequired = Number(body.ipAddressesRequired);
  if (body.utilization !== undefined) {
    let rows = body.utilization;
    if (typeof rows === "string") {
      try { rows = rows.trim() ? JSON.parse(rows) : []; } catch { return { error: "Utilization rows must be valid JSON" }; }
    }
    if (!Array.isArray(rows)) return { error: "Utilization must be a list of rows" };
    answers.utilization = rows
      .map((row) => ({
        equipment: String(row?.equipment ?? "").trim(),
        ipAddresses: String(row?.ipAddresses ?? "").trim(),
        remark: String(row?.remark ?? "").trim(),
      }))
      .filter((row) => row.equipment || row.ipAddresses || row.remark);
    // "No of IP address" holds the actual addresses: check each entry and store them normalised.
    for (const [index, row] of answers.utilization.entries()) {
      const { invalid, text } = parseIpList(row.ipAddresses);
      if (invalid.length) {
        return { error: `Utilization row ${index + 1}: "${invalid[0]}" isn't a valid IP address, CIDR block (103.10.20.0/29) or range (103.10.20.5-103.10.20.9)` };
      }
      row.ipAddresses = text;
    }
  }
  return { answers };
};

// Questions 1–4 from the customer record: name, billing address (the profile chosen for this form, else
// the first), contact person and mobile. Refilled on every (re)generation so CRM corrections show up.
// Question 5 keeps the email the user entered, and takes the CRM email only when it is empty.
const fillFromCrm = (form, customer) => {
  const billing = (form.billingProfileId && customer.billingProfile.id(form.billingProfileId)) || customer.billingProfile?.[0];
  form.billingProfileId = billing?._id || null;
  form.organizationName = customer.name || "";
  form.address = formatAddress(billing);
  form.ipAdminName = customer.person || "";
  form.contactNo = customer.mobile || "";
  if (!form.email) form.email = customer.email || "";
};

// Checks the whole form (CRM details plus the user's answers). Returns an error message or null.
const validationError = (form) => {
  for (const [field, what] of Object.entries(CRM_REQUIRED)) {
    if (!String(form[field] || "").trim()) return `The customer has no ${what.replace(/^an? /, "")} in the CRM. Add ${what} to the customer first.`;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email || "")) return "Enter a valid email ID (question 5)";
  if (!Number.isInteger(form.ipAddressesRequired) || form.ipAddressesRequired < 1) {
    return "Number of IP addresses required must be a whole number of at least 1";
  }
  const rows = form.utilization || [];
  if (rows.length > MAX_UTILIZATION_ROWS) return `Up to ${MAX_UTILIZATION_ROWS} utilization rows`;
  return null;
};

const newFormNumber = async () => {
  let formNumber;
  do { formNumber = `IPJ${generateOpportunityId().slice(3)}`; } while (await IpJustificationForm.exists({ formNumber }));
  return formNumber;
};

// Builds the PDF from the form's answers (with its diagram appended) and stores it as generatedDocument.
const generateAndStore = async (form, customerName, diagram) => {
  const pdf = await generateIpJustificationPdf({ ...form.toObject(), date: new Date() }, diagram);
  const uploaded = await uploadDocument({ buffer: pdf, mimetype: "application/pdf", size: pdf.length }, FOLDER);
  form.generatedDocument = {
    fileName: documentFileName(customerName, form.formNumber, "IP_Justification"),
    ...uploaded,
    generatedAt: new Date(),
    pageCount: pdf.pageCount,
    signatureBoxes: pdf.signatureBoxes,
    dateLine: pdf.fieldLines?.find((line) => line.label === "Date"),
  };
};

// The diagram file from the request (optional); a string error when it can't be used.
const diagramFromRequest = (req) => {
  const file = req.file;
  if (!file || file.size === 0) return { file: null };
  if (!DIAGRAM_TYPES.includes(file.mimetype)) return { error: "The network diagram must be a PDF, PNG or JPEG" };
  return { file };
};

const storeDiagram = async (file) => ({
  fileName: file.originalname,
  ...(await uploadDocument(file, `${FOLDER}/diagrams`)),
  mimetype: file.mimetype,
  uploadedAt: new Date(),
});

// Admins and the employee managing the customer can fill in, send and upload; owners can only view.
const canEdit = (user, customer) => user.role === ROLES.ADMIN || (user.role === ROLES.EMPLOYEE && canAccessCustomer(user, customer));

const loadForm = async (req, next, { forEdit = false } = {}) => {
  const form = await IpJustificationForm.findById(req.params.id);
  if (!form) { next(new AppError("IP justification form not found", 404)); return null; }
  const customer = await Customer.findById(form.customer).select("name managedBy person mobile email billingProfile");
  if (!customer || !canAccessCustomer(req.user, customer) || (forEdit && !canEdit(req.user, customer))) {
    next(new AppError("You can only work with your own customers' forms", 403));
    return null;
  }
  return { form, customer };
};

// POST /api/ip-justification/customer/:customerId (multipart; optional file "networkDiagram")
// Answers left out are prefilled from the customer (name, billing address, contact person, phone, email).
const createIpJustificationForm = asyncHandler(async (req, res, next) => {
  const customer = await Customer.findById(req.params.customerId);
  if (!customer) return next(new AppError("Customer not found", 404));
  if (!canEdit(req.user, customer)) return next(new AppError("You can only create forms for your own customers", 403));

  const { answers, error } = answersFromBody(req.body);
  if (error) return next(new AppError(error, 400));
  const { file: diagram, error: diagramError } = diagramFromRequest(req);
  if (diagramError) return next(new AppError(diagramError, 400));

  if (req.body.billingProfileId && !customer.billingProfile.id(req.body.billingProfileId)) {
    return next(new AppError("Selected billing address does not belong to this customer", 400));
  }
  // A customer with several addresses: the user must say which one goes on the form.
  if (!req.body.billingProfileId && (customer.billingProfile?.length || 0) > 1) {
    return next(new AppError("This customer has more than one address: choose the address for the form", 400));
  }
  const form = new IpJustificationForm({
    formNumber: await newFormNumber(),
    customer: customer._id,
    createdBy: req.user._id,
    billingProfileId: req.body.billingProfileId || null,
    networkLayout: diagram ? "As attached" : "",
    ...answers,
  });
  fillFromCrm(form, customer);
  const invalid = validationError(form);
  if (invalid) return next(new AppError(invalid, 400));

  if (diagram) form.networkDiagram = await storeDiagram(diagram);
  await generateAndStore(form, customer.name, diagram);
  await form.save();
  logger.info("✓ IP justification form created", { formNumber: form.formNumber, customerId: customer._id, by: req.user._id });

  res.status(201).json({ success: true, message: `IP justification form ${form.formNumber} created`, form });
});

// GET /api/ip-justification/customer/:customerId
const listCustomerIpJustificationForms = asyncHandler(async (req, res, next) => {
  const customer = await Customer.findById(req.params.customerId).select("managedBy");
  if (!customer) return next(new AppError("Customer not found", 404));
  if (!canAccessCustomer(req.user, customer)) return next(new AppError("You can only view your own customers' forms", 403));

  const forms = await IpJustificationForm.find({ customer: customer._id })
    .sort({ createdAt: -1 })
    .populate("createdBy", "name email")
    .lean();
  res.status(200).json({ success: true, count: forms.length, forms });
});

// GET /api/ip-justification/:id
const getIpJustificationForm = asyncHandler(async (req, res, next) => {
  const loaded = await loadForm(req, next);
  if (!loaded) return;
  await loaded.form.populate([{ path: "createdBy", select: "name email" }, { path: "updatedBy", select: "name email" }]);
  res.status(200).json({ success: true, form: loaded.form });
});

// PUT /api/ip-justification/:id (multipart): change answers and regenerate the PDF, until it is signed.
// Send removeNetworkDiagram=true to drop the diagram, or a new "networkDiagram" file to replace it.
const updateIpJustificationForm = asyncHandler(async (req, res, next) => {
  const loaded = await loadForm(req, next, { forEdit: true });
  if (!loaded) return;
  const { form, customer } = loaded;
  if (form.status === "Signed") return next(new AppError("This form is signed and can no longer be changed", 400));

  const { answers, error } = answersFromBody(req.body);
  if (error) return next(new AppError(error, 400));
  const { file: newDiagram, error: diagramError } = diagramFromRequest(req);
  if (diagramError) return next(new AppError(diagramError, 400));

  form.set(answers);
  if (req.body.billingProfileId) {
    if (!customer.billingProfile.id(req.body.billingProfileId)) {
      return next(new AppError("Selected billing address does not belong to this customer", 400));
    }
    form.billingProfileId = req.body.billingProfileId;
  }
  fillFromCrm(form, customer);
  const invalid = validationError(form);
  if (invalid) return next(new AppError(invalid, 400));

  let diagram = null;
  if (newDiagram) {
    form.networkDiagram = await storeDiagram(newDiagram);
    diagram = newDiagram;
  } else if (String(req.body.removeNetworkDiagram) === "true") {
    form.networkDiagram = undefined;
  } else if (form.networkDiagram?.url) {
    diagram = { buffer: await divsign.readStoredDocument(form.networkDiagram), mimetype: form.networkDiagram.mimetype };
  }

  // A signature still out on the old version must not count for the new one.
  for (const request of form.esignRequests) {
    if (request.status === "PENDING") request.status = "SUPERSEDED";
  }
  form.updatedBy = req.user._id;
  await generateAndStore(form, customer.name, diagram);
  await form.save();
  logger.info("✓ IP justification form updated", { formNumber: form.formNumber, by: req.user._id });

  res.status(200).json({ success: true, message: `IP justification form ${form.formNumber} updated`, form });
});

// POST /api/ip-justification/:id/esign { signers: [{ name, email }, …] } (in signing order)
const sendIpJustificationForEsign = asyncHandler(async (req, res, next) => {
  if (!divsign.isConfigured()) return next(esignSend.notConfiguredError());
  const loaded = await loadForm(req, next, { forEdit: true });
  if (!loaded) return;
  const { form, customer } = loaded;
  if (form.status === "Signed") return next(new AppError("This form is already signed", 400));
  if (!form.generatedDocument?.url) return next(new AppError("This form has no generated PDF to send", 400));

  const { signers, error } = esignSend.parseSigners(req.body);
  if (error) return next(error);

  const outcome = await esignSend.sendDocuments({
    documents: [{
      docType: "IP_JUSTIFICATION",
      generated: form.generatedDocument,
      title: `IP Justification Form - ${customer.name} - ${form.formNumber}`,
      fallbackName: `IP_Justification_${form.formNumber}.pdf`,
    }],
    signers,
    sentBy: req.user._id,
    logRef: form.formNumber,
  });
  if (outcome.failure) return next(esignSend.failureError({ ...outcome, failure: { ...outcome.failure, docType: "IP justification form" } }));

  form.esignRequests.push(...outcome.requests);
  await form.save();
  logger.info("✓ IP justification form sent for eSign", { formNumber: form.formNumber, signers: signers.length, by: req.user._id });

  res.status(200).json({
    success: true,
    message: esignSend.successMessage(["IP justification form"], signers),
    esignRequests: form.esignRequests,
  });
});

// PATCH /api/ip-justification/:id/signed (multipart file "signedForm"): a copy signed by hand.
const uploadSignedIpJustification = asyncHandler(async (req, res, next) => {
  const loaded = await loadForm(req, next, { forEdit: true });
  if (!loaded) return;
  const { form } = loaded;
  if (form.status === "Signed") return next(new AppError("This form is already signed", 400));

  const file = req.file;
  if (!file || file.size === 0) return next(new AppError("Please attach the signed form", 400));
  const uploaded = await uploadDocument(file, `${FOLDER}/signed`);
  form.signedDocument = { fileName: file.originalname, ...uploaded, uploadedAt: new Date(), source: "upload" };
  form.status = "Signed";
  form.updatedBy = req.user._id;
  await form.save();
  logger.info("✓ Signed IP justification form uploaded", { formNumber: form.formNumber, by: req.user._id });

  res.status(200).json({ success: true, message: `Signed form ${form.formNumber} saved`, form });
});

// DELETE /api/ip-justification/:id: only while the form is a draft. Once it has been sent for eSign
// (even if that request was later superseded or declined) or a signed copy is on it, it stays as a record.
const deleteIpJustificationForm = asyncHandler(async (req, res, next) => {
  const loaded = await loadForm(req, next, { forEdit: true });
  if (!loaded) return;
  const { form } = loaded;
  if (form.status === "Signed" || form.signedDocument?.url) {
    return next(new AppError("This form has been signed and can't be deleted", 400));
  }
  if (form.esignRequests?.length) {
    return next(new AppError("This form has been sent for eSign and can't be deleted", 400));
  }

  await form.deleteOne();
  // Best effort: the record is gone either way, a leftover file is only wasted space.
  const files = [form.generatedDocument, form.networkDiagram].filter((f) => f?.publicId);
  const results = await Promise.allSettled(files.map((f) => deleteStoredDocument(f)));
  results.forEach((r, i) => {
    if (r.status === "rejected") logger.warn("Couldn't remove a deleted IP form's file", { formNumber: form.formNumber, publicId: files[i].publicId, error: r.reason?.message });
  });
  logger.info("✓ IP justification form deleted", { formNumber: form.formNumber, customer: form.customer, by: req.user._id });
  res.json({ success: true, message: `Form ${form.formNumber} deleted` });
});

// GET /api/ip-justification/export: Excel of customers' IP addresses from their IP justification forms.
// Sheet "IP Addresses": one row per address / block / range, with its form and status. Sheet "By Customer":
// totals per customer. Admins and owners get every customer; employees only the customers they manage.
const exportIpAddresses = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.user.role === ROLES.EMPLOYEE) {
    filter.customer = { $in: await Customer.find({ managedBy: req.user._id }).distinct("_id") };
  }
  const forms = await IpJustificationForm.find(filter)
    .select("formNumber customer status signedDocument esignRequests.status esignRequests.completedAt utilization createdAt createdBy")
    .populate("customer", "name")
    .populate("createdBy", "name")
    .sort({ createdAt: -1 })
    .lean();

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "FAB5 CRM";
  const date = (value) => (value ? new Date(value) : null);

  const sheet = workbook.addWorksheet("IP Addresses", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "Customer", key: "customer", width: 34 },
    { header: "Form No", key: "formNumber", width: 18 },
    { header: "Form Status", key: "status", width: 13 },
    { header: "Signed On", key: "signedOn", width: 13, style: { numFmt: "dd-mmm-yyyy" } },
    { header: "Equipment", key: "equipment", width: 30 },
    { header: "IP Address / Block", key: "ip", width: 30 },
    { header: "Type", key: "type", width: 9 },
    { header: "No. of Addresses", key: "count", width: 16 },
    { header: "Remark", key: "remark", width: 26 },
    { header: "Form Created On", key: "createdAt", width: 16, style: { numFmt: "dd-mmm-yyyy" } },
    { header: "Created By", key: "createdBy", width: 20 },
  ];

  const totals = new Map();
  for (const form of forms) {
    const customerName = form.customer?.name || "(deleted customer)";
    // eSigned: when the last signer signed; uploaded by hand: when it was uploaded.
    const completed = [...(form.esignRequests || [])].reverse().find((r) => r.status === "COMPLETED");
    const signedOn = form.status === "Signed"
      ? date(form.signedDocument?.source === "esign" ? completed?.completedAt || form.signedDocument?.uploadedAt : form.signedDocument?.uploadedAt)
      : null;
    const total = totals.get(customerName) || { customer: customerName, forms: 0, signedForms: 0, entries: 0, addresses: 0 };
    total.forms += 1;
    if (form.status === "Signed") total.signedForms += 1;

    for (const row of form.utilization || []) {
      for (const entry of parseIpList(row.ipAddresses).entries) {
        sheet.addRow({
          customer: customerName,
          formNumber: form.formNumber,
          status: form.status === "Signed" ? "Signed" : "Not signed",
          signedOn,
          equipment: row.equipment,
          ip: entry.value,
          type: entry.type,
          count: entry.count,
          remark: row.remark,
          createdAt: date(form.createdAt),
          createdBy: form.createdBy?.name || "",
        });
        total.entries += 1;
        total.addresses += entry.count;
      }
    }
    totals.set(customerName, total);
  }

  const summary = workbook.addWorksheet("By Customer", { views: [{ state: "frozen", ySplit: 1 }] });
  summary.columns = [
    { header: "Customer", key: "customer", width: 34 },
    { header: "Forms", key: "forms", width: 8 },
    { header: "Signed Forms", key: "signedForms", width: 13 },
    { header: "IP Entries", key: "entries", width: 11 },
    { header: "Total Addresses", key: "addresses", width: 16 },
  ];
  [...totals.values()].sort((a, b) => a.customer.localeCompare(b.customer)).forEach((row) => summary.addRow(row));

  for (const ws of [sheet, summary]) {
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F46E5" } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  }

  logger.info("✓ IP address Excel exported", { forms: forms.length, rows: sheet.rowCount - 1, by: req.user._id });
  const fileDate = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename=Customer_IP_Addresses_${fileDate}.xlsx`);
  await workbook.xlsx.write(res);
  res.end();
});

module.exports = {
  exportIpAddresses,
  deleteIpJustificationForm,
  createIpJustificationForm,
  listCustomerIpJustificationForms,
  getIpJustificationForm,
  updateIpJustificationForm,
  sendIpJustificationForEsign,
  uploadSignedIpJustification,
};
