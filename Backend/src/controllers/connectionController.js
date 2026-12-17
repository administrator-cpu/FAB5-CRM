const mongoose = require("mongoose");
const path = require("path");
const archiver = require("archiver");
const CompanyPO = require("../models/po.model.js");
const { generateGlobalPoNumber, getPdfTemplatePath, generatePoExcel, generatePoPdf } = require("../utils/documentGenerators");
const Connection = require("../models/connectionModel");
const Customer = require("../models/customerModel");
const { uploadDocument } = require("../services/upload.service");
const { createGeneratedCaf } = require("../services/caf.service");
const { createGeneratedPo } = require("../services/po.service");
const { createGeneratedRmacd } = require("../services/rmacd.service");
const divsign = require("../services/divsign.service");
const { buildIps, expectedMrc } = require("../utils/ipCost");
const {
  hasSignedDocuments, areSignedDocumentsLocked, applySignedDocuments, currentRmacdForm, isRmacdFormOpen,
} = require("../utils/signedDocuments");
const esignSend = require("../services/esignSend.service");
const generateOpportunityId = require("../services/opportunityId.service");
const { sendConnectionEmail, sendChangeEmail } = require("../services/sendEmail");
const emailQueue = require("../queue/email.queue");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const logger = require("../utils/logger");
const ROLES = require("../constants/roles");
const ioHelper = require("../utils/ioHelper.js");
const { STORAGE_DRIVERS, resolveLocalPath } = require("../config/storage");
const { canAccessConnection, withoutProviderCost } = require("../utils/access");

const buildSnapshot = (connection) => ({
  serviceType: connection.serviceType,
  bandwidth: connection.bandwidth,
  telecoCircuitId: connection.telecoCircuitId || undefined,
  technicalDetails: connection.technicalDetails,
  commercials: connection.commercials,
  ips: connection.ips,
  providerCost: { mrc: connection.providerCost?.mrc, ratePerMb: connection.providerCost?.ratePerMb },
  terminationDetails: connection.terminationDetails || {},
});

// The telco rate a live connection runs on: the one saved with its last activation or, when that is
// 0 (IP additions used to wipe it), the latest history entry that still has a real rate. Null if none.
const lastProviderCost = (history, lastActivation) => {
  const hasRate = (entry) => Number(entry?.providerCost?.ratePerMb) > 0;
  const entry = hasRate(lastActivation) ? lastActivation : [...history].reverse().find(hasRate);
  if (!entry) return null;
  const { mrc, ratePerMb } = entry.providerCost;
  return { mrc, ratePerMb, updatedAt: new Date() };
};

const getRequestType = (historyArray) => {
  const recentHistory = [...historyArray].reverse();
  const definingAction = recentHistory.find(entry =>
    ["CREATED", "UPGRADE", "DOWNGRADE", "SHIFTING"].includes(entry.action)
  );
  return definingAction ? definingAction.action : "CREATED";
};

const RMACD_REQUEST_TYPES = ["UPGRADE", "DOWNGRADE", "SHIFTING"];

const REQUEST_LABELS = {
  UPGRADE: "Upgrade", DOWNGRADE: "Downgrade", SHIFTING: "Shift", RATE_REVISION: "Rate revision", IP_ADDITION: "IP addition",
};

// The change request being processed: the latest creation / upgrade / downgrade / shift / rate revision / IP addition.
const currentRequestType = (history) => [...history].reverse()
  .find((entry) => ["CREATED", ...Object.keys(REQUEST_LABELS)].includes(entry.action))?.action || "CREATED";

const wasActivated = (connection) => connection.history.some((entry) => entry.action === "ACTIVATED");

// Puts a live link back as it ran at its last activation, undoing a change request that won't go
// ahead (rejected). Adds no ACTIVATED entry: integrations read those as activation dates.
const restoreLastActive = (connection) => {
  const last = [...connection.history].reverse().find((entry) => entry.action === "ACTIVATED");
  if (!last) return false;
  if (last.bandwidth !== undefined) connection.bandwidth = last.bandwidth;
  if (last.serviceType) connection.serviceType = last.serviceType;
  if (last.commercials) connection.commercials = last.commercials;
  if (last.technicalDetails?.aEnd || last.technicalDetails?.telcoProvider) connection.technicalDetails = last.technicalDetails;
  const providerCost = lastProviderCost(connection.history, last);
  if (providerCost) connection.providerCost = providerCost;
  if (last.ips) {
    const { count, cost, perIpCost } = last.ips;
    connection.ips = buildIps({ count, totalCost: cost, perIpCost: perIpCost || undefined });
  }
  connection.isIpAdditionRequest = false;
  connection.scheduledRateRevision = undefined;
  connection.rejectionDetails = undefined;
  connection.status = "Active";
  return true;
};

// Cancelled and deleted connections no longer hold their Telco Circuit ID, so it can be reused.
const CIRCUIT_ID_RELEASED_STATUSES = ["Cancelled", "Deleted"];

const withCreatedBy = async (connectionId) => {
  return await Connection
    .findById(connectionId)
    .populate("createdBy", "name email");
};

const createConnection = asyncHandler(async (req, res, next) => {
  const customerId = req.params.customerId;
  const {
    AbtsId, Aaddress, Alatitude, Alongitude,
    BbtsId, Baddress, Blatitude, Blongitude,
    telcoProvider,
    serviceType, bandwidth,
    mrc, otc, advance, ratePerMb, remarks,
    ipCount, ipCost, RatePerIP, billingProfileId,
  } = req.body;
  // ipCost from the form is the total IP charge; RatePerIP is the per-IP rate.
  const ips = buildIps({ count: ipCount, totalCost: ipCost, perIpCost: RatePerIP });


  if (!bandwidth || !mrc) {
    return next(new AppError("mrc and Bandwidth are required", 400));
  }

  const customer = await Customer.findById(customerId);
  if (!customer) return next(new AppError("Customer not found", 404));

  if (req.user.role === ROLES.EMPLOYEE && !customer.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only create orders for your own customers", 403));
  }

  // Billing address printed on the generated CAF / PO (falls back to the first profile when none is chosen).
  let billing = customer.billingProfile?.[0];
  if (billingProfileId) {
    billing = customer.billingProfile.id(billingProfileId);
    if (!billing) return next(new AppError("Selected billing address does not belong to this customer", 400));
  }

  let businessAgreement = null;
  const businessAgreementFile = req.files?.businessAgreement?.[0];
  if (businessAgreementFile && businessAgreementFile.size > 0) {
    const uploaded = await uploadDocument(businessAgreementFile, "crm/connections/businessAgreements");
    businessAgreement = {
      fileName: businessAgreementFile.originalname,
      url: uploaded.url,
      publicId: uploaded.publicId,
      storage: uploaded.storage,
    };
  }

  // Generated up front so the CAF can carry it; the pre-save hook skips ids that are already set.
  const opportunityId = generateOpportunityId();

  // Unsigned CAF / PO for the customer to sign — the signed copies are uploaded later
  // (uploadSignedDocuments) and only those become the official documents.
  const orderDetails = {
    serviceType, bandwidth, ratePerMb, mrc, otc, ipCount,
    aEndBtsId: AbtsId, aEndAddress: Aaddress, bEndBtsId: BbtsId, bEndAddress: Baddress,
  };
  const generatedAt = new Date();
  const [generatedPo, generatedCaf] = await Promise.all([
    createGeneratedPo({ opportunityId, customer, billing, connection: orderDetails }),
    createGeneratedCaf({ opportunityId, customer, billing, connection: orderDetails }),
  ]);

  const connection = await Connection.create({
    opportunityId,
    fabCircuitId: opportunityId,
    customer: customerId,
    billingProfileId: billing?._id || null,
    createdBy: req.user._id,
    serviceType,
    bandwidth,
    remarks: remarks || "",
    generatedDocuments: {
      po: { ...generatedPo, generatedAt },
      caf: { ...generatedCaf, generatedAt },
    },
    businessAgreement: businessAgreement || undefined,
    technicalDetails: {
      aEnd: { btsId: AbtsId, address: Aaddress, latitude: Alatitude, longitude: Alongitude },
      bEnd: { btsId: BbtsId, address: Baddress, latitude: Blatitude, longitude: Blongitude },
      telcoProvider,
    },
    commercials: {
      mrc: mrc || 0,
      ratePerMb: ratePerMb || 0,
      otc: otc || 0,
      advance: advance || 0,
    },
    ips,
    status: "Pending",
    history: [{
      action: "CREATED",
      performedBy: req.user._id,
      date: new Date(),
      note: "Order created",
      serviceType,
      bandwidth,
      technicalDetails: {
        aEnd: { btsId: AbtsId, address: Aaddress, latitude: Alatitude, longitude: Alongitude },
        bEnd: { btsId: BbtsId, address: Baddress, latitude: Blatitude, longitude: Blongitude },
        telcoProvider,
      },
      commercials: {
        mrc: mrc || 0,
        ratePerMb: ratePerMb || 0,
        otc: otc || 0,
        advance: advance || 0,
      },
      ips,
    }],
  });
  ioHelper.broadcastChange("connections_mutated", {
    action: "CREATE",
    id: connection._id
  });

  logger.info("Connection created", {
    opportunityId: connection.opportunityId,
    customerId,
    createdBy: req.user._id,
  });

  try {
    const populated = await withCreatedBy(connection._id);

    await emailQueue.add(
      "sendEmail",
      {
        type: "WELCOME",
        data: populated,
        user: req.user,
      },
      {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
      }
    );
  } catch (error) {
    logger.error("Failed to send WELCOME email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(201).json({
    success: true,
    message: "Order created successfully",
    connection,
  });
});

const connectionByCustomer = asyncHandler(async (req, res, next) => {
  const customer = await Customer.findById(req.params.customerId);
  if (!customer) return next(new AppError("Customer not found", 404));

  if (req.user.role === ROLES.EMPLOYEE && !customer.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only view your own customers", 403));
  }

  const connections = await Connection.find({
    customer: req.params.customerId,
    status: { $ne: "Deleted" },
  })
    .sort({ createdAt: -1 }).populate("customer");

  res.status(200).json({
    success: true,
    count: connections.length,
    connections: connections.map((connection) => withoutProviderCost(req.user, connection)),
  });
});

const getConnectionById = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findOne({
    _id: req.params.id,
    status: { $ne: "Deleted" },
  }).populate("customer", "name email mobile person managedBy")
    .populate("createdBy", "name email role")
    .populate("approvedBy", "name email role")
    .populate("activatedBy", "name email role")
    .populate("history.performedBy", "name email role")
    .populate("vendorMails.raisedBy vendorMails.decidedBy", "name")
    .populate("rejectionDetails.rejectedBy", "name");

  if (!connection) return next(new AppError("Connection not found", 404));
  if (!(await canAccessConnection(req.user, connection))) {
    return next(new AppError("You can only view your own customers' connections", 403));
  }

  res.status(200).json({ success: true, connection: withoutProviderCost(req.user, connection) });
});

const getConnectionsByStatus = asyncHandler(async (req, res, next) => {
  const { status } = req.params;
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 25;
  const skip = (page - 1) * limit;

  const validStatuses = ["Pending", "Approved", "Generation", "Active", "Notice Period", "Disconnected", "Rejected"];
  if (!validStatuses.includes(status)) {
    return next(new AppError(`Invalid status. Must be one of: ${validStatuses.join(", ")}`, 400));
  }

  if (req.user.role === ROLES.ORDER_GENERATION && status !== "Approved") {
    return next(new AppError("Order Generation can only view Approved orders", 403));
  }
  if (req.user.role === ROLES.PROJECT_MANAGER && status !== "Generation") {
    return next(new AppError("Project Manager can only view Generation orders", 403));
  }

  let query = { status };
  if (req.user.role === ROLES.EMPLOYEE) {
    const myCustomers = await Customer.find({ managedBy: req.user._id }, { _id: 1 });
    query.customer = { $in: myCustomers.map((c) => c._id) };
  }

  const [connections, total] = await Promise.all([
    Connection.find(query)
      .populate("customer", "name email mobile person managedBy")
      .populate("createdBy", "name email")
      .skip(skip)
      .limit(limit)
      .sort({ createdAt: -1 }),
    Connection.countDocuments(query),
  ]);

  res.status(200).json({
    success: true,
    status,
    total,
    page,
    pages: Math.ceil(total / limit),
    connections,
  });
});

const approveConnection = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Pending") {
    return next(new AppError(`Cannot approve — current status is ${connection.status}`, 400));
  }
  if (connection.status === "Cancelled") {
    return next(new AppError(`Cannot approve a cancelled connection`, 400));
  }

  const recentHistory = [...connection.history].reverse();
  const definingAction = recentHistory.find(entry =>
    ["CREATED", "UPGRADE", "DOWNGRADE", "SHIFTING", "RATE_REVISION", "IP_ADDITION"].includes(entry.action)
  );
  const requestType = definingAction ? definingAction.action : null;

  if (requestType === "CREATED" && !hasSignedDocuments(connection)) {
    return next(new AppError("Signed CAF and signed PO must be uploaded before this order can be approved", 400));
  }

  if (RMACD_REQUEST_TYPES.includes(requestType)) {
    const { form } = currentRmacdForm(connection);
    if (form && !form.signed?.url) {
      return next(new AppError("The signed RMACD form must be uploaded before this request can be approved", 400));
    }
  }

  if (requestType === "RATE_REVISION") {
    if (!connection.scheduledRateRevision) {
      return next(new AppError("Scheduled rate revision data is missing from this connection.", 400));
    }

    const today = new Date();
    const firstOfNextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    connection.scheduledRateRevision.effectiveDate = firstOfNextMonth;
    connection.status = "Active";
    connection.remarks = "";
    connection.history.push({
      action: "ACTIVATED",
      performedBy: req.user._id,
      date: new Date(),
      note: `Rate Revision Approved. New rate will automatically activate on ${firstOfNextMonth.toLocaleDateString("en-IN", { day: 'numeric', month: 'short', year: 'numeric' })}.`,
      ...buildSnapshot(connection),
    });

    await connection.save();

    return res.status(200).json({
      success: true,
      message: "Rate Revision approved. New rates will apply on the 1st of next month.",
      opportunityId: connection.opportunityId,
      status: connection.status,
    });
  }

  connection.status = "Approved";
  connection.approvedBy = req.user._id;
  connection.history.push({
    action: "APPROVED",
    performedBy: req.user._id,
    date: new Date(),
    note: req.body.note || "Approved",
    ...buildSnapshot(connection),
  })
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });

  logger.info("Connection Approved", {
    opportunityId: connection.opportunityId,
    approvedBy: req.user._id,
  })

  try {
    const populated = await withCreatedBy(connection._id);
    await sendConnectionEmail("ORDER_APPROVED", populated, req.user);
  } catch (error) {
    logger.error("Failed to send ORDER_APPROVED email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(200).json({
    success: true,
    message: "Connection Approved Successfully",
    opportunityId: connection.opportunityId,
    status: connection.status,
  });
});

const rejectConnection = asyncHandler(async (req, res, next) => {
  const { reason } = req.body
  if (!reason) return next(new AppError("Rejection reason is required", 400));

  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  const nonRejectableStatuses = ["Active", "Notice Period", "Disconnected", "Rejected", "Cancelled", "Deleted"];
  if (nonRejectableStatuses.includes(connection.status)) {
    return next(new AppError(`Cannot reject a connection with status: ${connection.status}`, 400));
  }

  // Order Generation and Project Managers can only reject orders at their own stage.
  const stageByRole = { [ROLES.ORDER_GENERATION]: "Approved", [ROLES.PROJECT_MANAGER]: "Generation" };
  const allowedStage = stageByRole[req.user.role];
  if (allowedStage && connection.status !== allowedStage) {
    return next(new AppError(`You can only reject connections in ${allowedStage} status`, 403));
  }

  // A rejected change to a live link (upgrade, shift, IP addition, …) only drops that request: the link
  // goes back to how it ran before and stays Active. A new order that was never live becomes Rejected,
  // to be edited and resubmitted.
  const requestType = currentRequestType(connection.history);
  const liveLinkChange = requestType !== "CREATED" && wasActivated(connection);
  if (liveLinkChange) {
    restoreLastActive(connection);
    connection.history.push({
      action: "REJECTED",
      performedBy: req.user._id,
      note: `${REQUEST_LABELS[requestType] || "Change"} request rejected: ${reason}. The link continues as before.`,
      ...buildSnapshot(connection),
    });
  } else {
    connection.status = "Rejected";
    connection.rejectionDetails = {
      reason,
      rejectedBy: req.user._id,
      rejectedAt: new Date(),
    };
    connection.history.push({
      action: "REJECTED",
      performedBy: req.user._id,
      note: reason,
      ...buildSnapshot(connection),
    });
  }
  await connection.save();

  ioHelper.broadcastChange("connections_mutated", {
    action: "REJECTED",
    id: connection._id
  });


  logger.info("Connection Rejected", {
    opportunityId: connection.opportunityId,
    rejectedBy: req.user._id,
    reason,
  })

  try {
    const populated = await withCreatedBy(connection._id);
    await sendConnectionEmail("ORDER_REJECTED", populated, req.user);
  } catch (error) {
    logger.error("Failed to send ORDER_REJECTED email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(200).json({
    success: true,
    message: liveLinkChange
      ? `${REQUEST_LABELS[requestType] || "Change"} request rejected. The link stays active as it was.`
      : "Connection rejected",
    opportunityId: connection.opportunityId,
    status: connection.status,
  });
});

const updateProviderCost = asyncHandler(async (req, res, next) => {
  const { ratePerMb } = req.body;

  if (ratePerMb === undefined) {
    return next(new AppError("ratePerMb are required", 400));
  }

  const connection = await Connection.findById(req.params.id);
  if (!connection) {
    return next(new AppError("Connection not found", 404));
  }

  const bandwidth = Number(connection.bandwidth || 0);
  const ipTotalCost = Number(connection.ips?.cost || 0); // total for all IPs
  const providedRate = Number(ratePerMb);

  const calculatedMrc = (providedRate * bandwidth) + ipTotalCost

  if (
    connection.providerCost?.ratePerMb === providedRate &&
    connection.providerCost?.mrc === connection.commercials.mrc
  ) {
    return res.status(200).json({
      success: true,
      message: "No changes detected. Provider cost remains the same.",
      providerCost: connection.providerCost
    });
  }

  connection.providerCost = {
    ratePerMb: providedRate,

    mrc: calculatedMrc,

    updatedAt: new Date(),
  };

  await connection.save();

  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });

  logger.info("Provider cost updated", {
    opportunityId: connection.opportunityId,
    updatedBy: req.user._id,

    newMrc: calculatedMrc,
  });

  res.status(200).json({
    success: true,
    message: "Provider cost saved successfully",
    providerCost: connection.providerCost
  });
});

const markAsGeneration = asyncHandler(async (req, res, next) => {
  const { connectionIds } = req.body;

  if (!connectionIds || !Array.isArray(connectionIds) || connectionIds.length === 0) {
    return next(new AppError("Please select at least one connection", 400));
  }

  const validIds = connectionIds.filter(id => id && mongoose.isValidObjectId(id));
  if (validIds.length !== connectionIds.length) {
    return next(new AppError("One or more provided Connection IDs are invalid or empty.", 400));
  }

  const connections = await Connection.find({ _id: { $in: validIds } });
  if (connections.length !== validIds.length) {
    return next(new AppError("One or more connections could not be found", 404));
  }

  const unapproved = connections.filter(c => c.status !== "Approved");
  if (unapproved.length > 0) {
    return next(new AppError("All selected connections must be in 'Approved' status", 400));
  }

  const NLD_FAMILY = ["DNC", "Mix", "Peering"];
  const getServiceFamily = (serviceType) => {
    if (NLD_FAMILY.includes(serviceType)) return "NLD";
    return serviceType;
  };
  const baseServiceType = connections[0].serviceType;
  const baseServiceFamily = getServiceFamily(connections[0].serviceType);
  const baseRequestType = getRequestType(connections[0].history);
  const baseIsIpAddition = Boolean(connections[0].isIpAdditionRequest);

  for (const conn of connections) {
    const currentReqType = getRequestType(conn.history);
    const currentServiceFamily = getServiceFamily(conn.serviceType);
    const currentIsIpAddition = Boolean(conn.isIpAdditionRequest);
    if (currentIsIpAddition !== baseIsIpAddition) {
      return next(new AppError(`Mixed batches are not allowed! You cannot mix IP Addition requests with standard requests.`, 400));
    }

    if (currentServiceFamily !== baseServiceFamily || currentReqType !== baseRequestType) {
      return next(new AppError(`Mixed batches are not allowed! You cannot mix ${baseServiceFamily} (${connections[0].serviceType}) ${baseRequestType} with ${currentServiceFamily} (${conn.serviceType}) ${currentReqType}.`, 400));
    }

    if (!currentIsIpAddition) {
      if (!conn.providerCost || !conn.providerCost.mrc || conn.providerCost.mrc <= 0) {
        return next(new AppError(`Provider Cost is missing or zero for Connection ID: ${conn.opportunityId}. Please update the provider cost first!`, 400));
      }
    }

    const btsA = conn.technicalDetails?.aEnd?.btsId;
    const addrA = conn.technicalDetails?.aEnd?.address;
    const btsB = conn.technicalDetails?.bEnd?.btsId;
    const addrB = conn.technicalDetails?.bEnd?.address;

    if (conn.serviceType === "ILL") {
      if (!btsA || !addrA) {
        return next(new AppError(`A-End Details (BTS ID or Address) are missing for ILL Connection ID: ${conn.opportunityId}.`, 400));
      }
    } else {
      if (!btsA || !addrA || !btsB || !addrB) {
        return next(new AppError(`Both A-End and B-End Details are required for NLD connections. Missing on: ${conn.opportunityId}.`, 400));
      }
    }
  }

  if (baseIsIpAddition) {
    for (const connection of connections) {
      connection.status = "Generation";
      connection.history.push({
        action: "GENERATION",
        performedBy: req.user._id,
        date: new Date(),
        note: req.body.note || "IP Addition processing in Generation",
        ...buildSnapshot(connection),
      });

      await connection.save();
      ioHelper.broadcastChange("connections_mutated", {
        action: "GENERATION",
        id: connection._id
      });

      logger.info("Connection marked as Generation (IP Addition)", {
        opportunityId: connection.opportunityId,
        by: req.user._id,
      });
    }

    return res.status(200).json({
      success: true,
      message: "IP Addition requests successfully moved to Generation status.",
    });
  }

  let templatePath;
  try {
    templatePath = getPdfTemplatePath(baseServiceType, connections[0].history);
  } catch (error) {
    return next(error);
  }

  const { poNumber, financialYear } = await generateGlobalPoNumber();
  const safePoName = poNumber.replace(/\//g, '_');

  const excelBuffer = await generatePoExcel(connections);
  const pdfBuffer = await generatePoPdf(templatePath, poNumber);

  const excelUpload = await uploadDocument({ buffer: excelBuffer }, "crm/company_pos", { ext: ".xlsx" });
  const pdfUpload = await uploadDocument({ buffer: pdfBuffer }, "crm/company_pos", { ext: ".pdf" });

  await CompanyPO.create({
    poNumber: poNumber,
    financialYear: financialYear,
    connections: validIds,
    generatedBy: req.user._id,
    pdfUrl: pdfUpload.url,
    excelUrl: excelUpload.url,
    storage: pdfUpload.storage
  });

  for (const connection of connections) {
    connection.status = "Generation";
    connection.history.push({
      action: "GENERATION",
      performedBy: req.user._id,
      date: new Date(),
      note: req.body.note || "Under provisioning",
      ...buildSnapshot(connection),
    });

    await connection.save()
    ioHelper.broadcastChange("connections_mutated", {
      action: "GENERATION",
      id: connection._id
    });
    logger.info("Connection marked as Generation", {
      opportunityId: connection.opportunityId,
      by: req.user._id,
    });
  }

  res.attachment(`${safePoName}.zip`);
  const archive = archiver("zip", { zlib: { level: 9 } });

  archive.on("error", (err) => {
    logger.error("Archiver error during ZIP creation", { error: err });
    if (!res.headersSent) return next(new AppError("Error generating ZIP file", 500));
  });

  archive.pipe(res);
  archive.append(pdfBuffer, { name: `${safePoName}.pdf` });
  archive.append(excelBuffer, { name: `${safePoName}.xlsx` });

  await archive.finalize();
});

const activateConnection = asyncHandler(async (req, res, next) => {
  const { telecoCircuitId, acceptanceDate } = req.body;

  if (!telecoCircuitId) return next(new AppError("Telecom Circuit ID (LSI ID) is required", 400));
  if (!acceptanceDate) return next(new AppError("Acceptance date is required", 400));

  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Generation") {
    return next(new AppError(`Cannot activate — current status is ${connection.status}`, 400));
  }

  const provider = connection.technicalDetails?.telcoProvider;

  const existingDuplicate = await Connection.findOne({
    telecoCircuitId: telecoCircuitId.trim(),
    "technicalDetails.telcoProvider": provider,
    _id: { $ne: connection._id },
    status: { $nin: CIRCUIT_ID_RELEASED_STATUSES },
  });

  if (existingDuplicate) {
    return next(new AppError(`Telecom Circuit ID "${telecoCircuitId}" is already in use by another ${provider || "Unknown Provider"} connection (Opportunity: ${existingDuplicate.opportunityId}).`, 400));
  }

  const formattedDate = new Date(acceptanceDate).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  // A re-activation (after an upgrade, shift or IP addition) may carry a different ID; note the old one.
  const previousCircuitId = connection.telecoCircuitId;
  const circuitIdChanged = Boolean(previousCircuitId) && previousCircuitId !== telecoCircuitId.trim();

  connection.status = "Active";
  connection.telecoCircuitId = telecoCircuitId.trim();
  connection.acceptanceDate = new Date(acceptanceDate);
  connection.remarks = "";
  connection.activatedBy = req.user._id;
  if (connection.isIpAdditionRequest) {
    connection.isIpAdditionRequest = false;
  }
  connection.history.push({
    action: "ACTIVATED",
    performedBy: req.user._id,
    date: new Date(acceptanceDate),
    note: circuitIdChanged
      ? `Activated on ${formattedDate}. Telco Circuit ID changed: ${previousCircuitId} → ${connection.telecoCircuitId}`
      : `Activated on ${formattedDate}`,
    ...buildSnapshot(connection),
  });

  await connection.save();

  if (global.ioHelper) {
    global.ioHelper.broadcastChange("connections_mutated", {
      action: "ACTIVATED",
      id: connection._id
    });
  }

  logger.info("Connection activated", {
    opportunityId: connection.opportunityId,
    telecoCircuitId,
    acceptanceDate: formattedDate,
    activatedBy: req.user._id,
  });

  try {
    const populated = await withCreatedBy(connection._id);
    await sendConnectionEmail("ACTIVATED", populated, req.user);
  } catch (error) {
    logger.error("Failed to send ACTIVATED email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(200).json({
    success: true,
    message: "Connection activated successfully",
    opportunityId: connection.opportunityId,
    fabCircuitId: connection.fabCircuitId,
    telecoCircuitId: connection.telecoCircuitId,
    status: connection.status,
  });
});

const editConnection = asyncHandler(async (req, res, next) => {
  const { serviceType, bandwidth, mrc, ratePerMb, remarks } = req.body;

  const connection = await Connection.findOne({
    _id: req.params.id,
    status: { $ne: "Deleted" },
  });
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Active") {
    return next(new AppError("Can only edit active connections", 400));
  }

  const customer = await Customer.findById(connection.customer);
  if (req.user.role === ROLES.EMPLOYEE && !customer?.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only edit your own customers' connections", 403));
  }
  const isRateRevision = ratePerMb !== undefined && Number(ratePerMb) !== Number(connection.commercials.ratePerMb) && (!bandwidth || Number(bandwidth) === Number(connection.bandwidth));
  if (isRateRevision) {
    const oldRate = connection.commercials.ratePerMb;
    const oldMrc = connection.commercials.mrc;
    const newRate = Number(ratePerMb);
    if (!Number.isFinite(newRate) || newRate < 0) return next(new AppError("Rate per Mb must be a number of 0 or more", 400));
    // Worked out here (bandwidth × new rate + IP charges) rather than trusted from the request, so a
    // missing or stale MRC can never be scheduled.
    const newMrc = expectedMrc(connection.bandwidth, newRate, connection.ips?.cost);
    const formattedOldMrc = new Intl.NumberFormat("en-IN").format(oldMrc);
    const formattedNewMrc = new Intl.NumberFormat("en-IN").format(newMrc);
    connection.scheduledRateRevision = {
      mrc: newMrc,
      ratePerMb: newRate,
      date: new Date(),
    };
    connection.status = "Pending";
    connection.history.push({
      action: "RATE_REVISION",
      performedBy: req.user._id,
      date: new Date(),
      note: `Rate revised ${oldRate} → ${newRate} per Mb (MRC: ₹${formattedOldMrc} → ₹${formattedNewMrc}). Scheduled for next billing cycle.`,
      ...buildSnapshot(connection),
    });
    await connection.save();

    return res.status(200).json({
      success: true,
      message: "Rate revision requested successfully",
      status: connection.status,
    })
  }

  const oldBandwidth = parseInt(connection.bandwidth);
  const newBandwidth = parseInt(bandwidth);
  const actionType = bandwidth && oldBandwidth > newBandwidth ? "DOWNGRADE" : "UPGRADE";
  // Values before the change, for the RMACD form.
  const previous = {
    bandwidth: connection.bandwidth,
    ratePerMb: connection.commercials.ratePerMb,
    mrc: connection.commercials.mrc,
  };

  if (connection.scheduledRateRevision) {
    connection.scheduledRateRevision = undefined
  }

  if (serviceType) connection.serviceType = serviceType;
  if (bandwidth) connection.bandwidth = bandwidth;
  if (mrc !== undefined) connection.commercials.mrc = mrc;
  if (ratePerMb !== undefined) connection.commercials.ratePerMb = ratePerMb;
  if (remarks) connection.remarks = remarks;

  connection.status = "Pending";
  connection.history.push({
    action: actionType,
    performedBy: req.user._id,
    date: new Date(),
    note: `${actionType}: ${oldBandwidth} → ${newBandwidth}`,
    ...buildSnapshot(connection),
  });

  // Unsigned RMACD for the customer to sign; approval waits for the signed copy.
  const requestEntry = connection.history[connection.history.length - 1];
  const unsignedRmacd = await createGeneratedRmacd({
    customer,
    form: {
      requestType: actionType,
      opportunityId: connection.opportunityId,
      serviceType: connection.serviceType,
      bandwidth: { old: previous.bandwidth, new: connection.bandwidth },
      ratePerMb: { old: previous.ratePerMb, new: connection.commercials.ratePerMb },
      mrc: { old: previous.mrc, new: connection.commercials.mrc },
      location: {
        aEnd: { btsId: connection.technicalDetails?.aEnd?.btsId, address: connection.technicalDetails?.aEnd?.address },
        bEnd: { btsId: connection.technicalDetails?.bEnd?.btsId, address: connection.technicalDetails?.bEnd?.address },
      },
    },
  });
  connection.rmacdForms.push({ requestType: actionType, historyEntryId: requestEntry._id, unsigned: unsignedRmacd });

  connection.providerCost = { mrc: 0, ratePerMb: 0 };
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });
  logger.info("Connection edited", {
    opportunityId: connection.opportunityId,
    createdBy: req.user._id,
    action: actionType
  })

  if (actionType === "UPGRADE" || actionType === "DOWNGRADE") {
    try {
      const populated = await withCreatedBy(connection._id);
      await sendChangeEmail(actionType, {
        opportunityId: populated.opportunityId,
        oldBandwidth,
        newBandwidth,
        createdBy: populated.createdBy,
      }, req.user);
    } catch (error) {
      logger.error(`Failed to send ${actionType} email`, {
        opportunityId: connection.opportunityId,
        error: error.message,
      });
    }
  }

  res.status(200).json({
    success: true,
    message: `${actionType} request submitted — awaiting approval`,
    opportunityId: connection.opportunityId,
  });
});

const SERVICE_TYPES = ["DNC", "Mix", "ILL", "Peering", "IP"];
const TELCO_PROVIDERS = ["Airtel", "TCL", "Vodafone", "Jio", "Other"];

// What the CAF and PO print for an order, as labelled values (also used to list what an edit changed).
const printedDetails = (connection) => ({
  "Service type": connection.serviceType || "",
  Bandwidth: `${Number(connection.bandwidth) || 0} Mbps`,
  "Rate per Mb": `₹${Number(connection.commercials?.ratePerMb) || 0}`,
  MRC: `₹${Number(connection.commercials?.mrc) || 0}`,
  OTC: `₹${Number(connection.commercials?.otc) || 0}`,
  "Number of IPs": String(Number(connection.ips?.count) || 0),
  "A-end BTS ID": connection.technicalDetails?.aEnd?.btsId || "",
  "A-end address": connection.technicalDetails?.aEnd?.address || "",
  "B-end BTS ID": connection.technicalDetails?.bEnd?.btsId || "",
  "B-end address": connection.technicalDetails?.bEnd?.address || "",
  "Billing address": connection.billingProfileId ? String(connection.billingProfileId) : "",
});

// Labelled changes between two printedDetails results, e.g. "Bandwidth: 60 Mbps → 100 Mbps".
const describeChanges = (before, after) => Object.keys(after)
  .filter((label) => before[label] !== after[label])
  .map((label) => (label === "Billing address" ? "Billing address changed" : `${label}: ${before[label] || "—"} → ${after[label] || "—"}`));

// Edits a new order that was rejected (or is still pending and unsigned) and sends it back for approval.
// Every field is sent; the MRC is worked out here as on creation (bandwidth × rate per Mb + IP charges).
const editRejectedConnection = asyncHandler(async (req, res, next) => {
  const body = req.body;
  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Rejected" && connection.status !== "Pending") {
    return next(new AppError(`Cannot edit a connection with status: ${connection.status}`, 400));
  }

  const customer = await Customer.findById(connection.customer);
  if (req.user.role === ROLES.EMPLOYEE && !customer?.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only edit your own customers' connections", 403));
  }

  // A link that has been live is never edited here: a rejected change to it is dropped (or, for
  // ones rejected before that rule, put back with restoreRejectedConnection).
  if (wasActivated(connection)) {
    return next(new AppError("This connection has been live, so it can't be edited here. Restore the live link, then raise a new MACD request.", 400));
  }

  // A pending order stays editable only until the customer signs it; editing after that would
  // get values approved that differ from the signed documents.
  if (connection.status === "Pending" && hasSignedDocuments(connection)) {
    return next(new AppError("The signed CAF and PO are already uploaded. Ask an approver to reject the order, then edit it and upload newly signed copies.", 400));
  }

  const text = (value) => String(value ?? "").trim();
  const amount = (value, label, { required = false, whole = false } = {}) => {
    if (value === undefined || value === null || text(value) === "") {
      if (required) throw new AppError(`${label} is required`, 400);
      return 0;
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || (whole && !Number.isInteger(number))) {
      throw new AppError(`${label} must be ${whole ? "a whole number" : "a number"} of 0 or more`, 400);
    }
    return number;
  };

  const serviceType = text(body.serviceType);
  if (!SERVICE_TYPES.includes(serviceType)) return next(new AppError("Choose a service type", 400));
  const telcoProvider = text(body.telcoProvider);
  if (!TELCO_PROVIDERS.includes(telcoProvider)) return next(new AppError("Choose a telecom provider", 400));

  const isIpOnly = serviceType === "IP";
  const bandwidth = amount(body.bandwidth, "Bandwidth", { required: !isIpOnly });
  if (!isIpOnly && bandwidth <= 0) return next(new AppError("Bandwidth must be more than 0", 400));
  const ratePerMb = amount(body.ratePerMb, "Rate per Mb", { required: !isIpOnly });
  const ipCount = amount(body.ipCount, "Number of IPs", { whole: true });
  const perIpCost = amount(body.RatePerIP, "Per IP cost");
  if (isIpOnly && ipCount < 1) return next(new AppError("An IP order needs at least 1 IP", 400));
  const otc = amount(body.otc, "One time charge");
  const advance = amount(body.advance, "Advance payment");

  const aAddress = text(body.Aaddress);
  if (!isIpOnly && !aAddress) return next(new AppError("A-end address is required", 400));
  const hasBEnd = !isIpOnly && serviceType !== "ILL";
  const bAddress = hasBEnd ? text(body.Baddress) : "";
  if (hasBEnd && !bAddress) return next(new AppError("B-end address is required", 400));

  if (body.billingProfileId) {
    if (!customer?.billingProfile?.id(body.billingProfileId)) {
      return next(new AppError("Selected billing address does not belong to this customer", 400));
    }
    connection.billingProfileId = body.billingProfileId;
  }

  const printedBefore = printedDetails(connection);
  const otherBefore = {
    telcoProvider: connection.technicalDetails?.telcoProvider || "",
    advance: Number(connection.commercials?.advance) || 0,
    perIpCost: Number(connection.ips?.perIpCost) || 0,
    remarks: connection.remarks || "",
    location: JSON.stringify([connection.technicalDetails?.aEnd?.latitude, connection.technicalDetails?.aEnd?.longitude,
      connection.technicalDetails?.bEnd?.latitude, connection.technicalDetails?.bEnd?.longitude].map((v) => String(v ?? ""))),
  };

  const ipTotal = Math.round(ipCount * perIpCost * 100) / 100;
  connection.serviceType = serviceType;
  connection.bandwidth = String(bandwidth);
  connection.technicalDetails.telcoProvider = telcoProvider;
  connection.technicalDetails.aEnd = {
    btsId: text(body.AbtsId), address: aAddress, latitude: text(body.Alatitude), longitude: text(body.Alongitude),
  };
  connection.technicalDetails.bEnd = hasBEnd
    ? { btsId: text(body.BbtsId), address: bAddress, latitude: text(body.Blatitude), longitude: text(body.Blongitude) }
    : { btsId: "", address: "" };
  connection.commercials.mrc = expectedMrc(bandwidth, ratePerMb, ipTotal);
  connection.commercials.ratePerMb = ratePerMb;
  connection.commercials.otc = otc;
  connection.commercials.advance = advance;
  connection.ips = buildIps({ count: ipCount, totalCost: ipTotal, perIpCost });
  if (body.remarks !== undefined) connection.remarks = text(body.remarks);

  // Changes to anything printed on the CAF / PO make new documents, and the customer signs again:
  // the old signed copies are taken off and eSign requests still out for them no longer count.
  const printedAfter = printedDetails(connection);
  const changes = describeChanges(printedBefore, printedAfter);
  const documentsRegenerated = changes.length > 0;
  if (documentsRegenerated) {
    const billing = (connection.billingProfileId && customer?.billingProfile?.id(connection.billingProfileId)) || customer?.billingProfile?.[0];
    const orderDetails = {
      serviceType, bandwidth, ratePerMb, mrc: connection.commercials.mrc, otc, ipCount,
      aEndBtsId: connection.technicalDetails.aEnd.btsId, aEndAddress: connection.technicalDetails.aEnd.address,
      bEndBtsId: connection.technicalDetails.bEnd?.btsId, bEndAddress: connection.technicalDetails.bEnd?.address,
    };
    const generatedAt = new Date();
    const [generatedPo, generatedCaf] = await Promise.all([
      createGeneratedPo({ opportunityId: connection.opportunityId, customer, billing, connection: orderDetails }),
      createGeneratedCaf({ opportunityId: connection.opportunityId, customer, billing, connection: orderDetails }),
    ]);
    connection.generatedDocuments = {
      po: { ...generatedPo, generatedAt },
      caf: { ...generatedCaf, generatedAt },
    };
    connection.caf = undefined;
    connection.purchaseOrders = connection.purchaseOrders.filter((po) => po.requestType !== "CREATED");
    for (const request of connection.esignRequests || []) {
      if (["CAF", "PO", "CAF_PO"].includes(request.docType) && request.status === "PENDING") request.status = "SUPERSEDED";
    }
  }
  const otherChanges = [];
  if (otherBefore.telcoProvider !== telcoProvider) otherChanges.push(`Telecom provider: ${otherBefore.telcoProvider || "—"} → ${telcoProvider}`);
  if (otherBefore.advance !== advance) otherChanges.push(`Advance: ₹${otherBefore.advance} → ₹${advance}`);
  if (otherBefore.perIpCost !== Number(connection.ips?.perIpCost || 0) && !changes.some((c) => c.startsWith("MRC"))) {
    otherChanges.push(`Per IP cost: ₹${otherBefore.perIpCost} → ₹${Number(connection.ips?.perIpCost || 0)}`);
  }
  if (otherBefore.location !== JSON.stringify([connection.technicalDetails.aEnd.latitude, connection.technicalDetails.aEnd.longitude,
    connection.technicalDetails.bEnd?.latitude, connection.technicalDetails.bEnd?.longitude].map((v) => String(v ?? "")))) {
    otherChanges.push("Latitude / longitude updated");
  }
  if (otherBefore.remarks !== (connection.remarks || "")) otherChanges.push("Remarks updated");
  const allChanges = [...changes, ...otherChanges];

  const previousStatus = connection.status;
  const rejection = connection.rejectionDetails?.reason
    ? (connection.rejectionDetails.toObject?.() || connection.rejectionDetails)
    : null;
  connection.rejectionDetails = undefined;
  connection.status = "Pending";
  connection.history.push({
    action: "EDITED",
    performedBy: req.user._id,
    note: [
      previousStatus === "Rejected"
        ? `Edited and resubmitted after rejection${rejection ? ` (${rejection.reason})` : ""}`
        : "Edited before signing",
      allChanges.length ? `Changed: ${allChanges.join("; ")}` : "No details changed",
      documentsRegenerated ? "New CAF and PO generated; the customer needs to sign them again." : "",
    ].filter(Boolean).join(". "),
    ...buildSnapshot(connection),
  });

  await connection.save();

  // Tell whoever rejected it (the commercial team inbox is copied) that it's back for approval.
  if (previousStatus === "Rejected") {
    try {
      const rejecter = rejection?.rejectedBy ? await mongoose.model("User").findById(rejection.rejectedBy).select("email").lean() : null;
      await sendConnectionEmail("ORDER_RESUBMITTED", {
        opportunityId: connection.opportunityId,
        customer: { name: customer?.name },
        resubmission: {
          reason: rejection?.reason,
          changes: allChanges,
          documentsRegenerated,
          editedBy: req.user.name,
          notifyEmail: rejecter?.email,
        },
      }, req.user);
    } catch (error) {
      logger.error("Failed to send ORDER_RESUBMITTED email", { opportunityId: connection.opportunityId, error: error.message });
    }
  }
  ioHelper.broadcastChange("connections_mutated", { action: "EDITED", id: connection._id });
  logger.info("Connection edited and resubmitted", { opportunityId: connection.opportunityId, editedBy: req.user._id, previousStatus });

  res.status(200).json({
    success: true,
    message: [
      previousStatus === "Rejected" ? "Changes saved and sent for approval again." : "Changes saved.",
      documentsRegenerated ? "New CAF and PO generated: get them signed again." : "",
    ].filter(Boolean).join(" "),
    documentsRegenerated,
    opportunityId: connection.opportunityId,
    status: connection.status,
  });
});

// Puts back a live link that was set to Rejected when a change to it was rejected (before such
// rejections started keeping the link Active).
const restoreRejectedConnection = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));
  if (connection.status !== "Rejected" || !wasActivated(connection)) {
    return next(new AppError("Only a live link whose change request was rejected can be restored", 400));
  }
  if (!(await canAccessConnection(req.user, connection))) {
    return next(new AppError("You can only change your own customers' connections", 403));
  }
  const requestType = currentRequestType(connection.history);
  restoreLastActive(connection);
  connection.history.push({
    action: "EDITED",
    performedBy: req.user._id,
    note: `${REQUEST_LABELS[requestType] || "Change"} request dropped after rejection. The link continues as before.`,
    ...buildSnapshot(connection),
  });
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", { action: "UPDATE", id: connection._id });
  logger.info("Rejected live link restored", { opportunityId: connection.opportunityId, by: req.user._id });
  res.status(200).json({ success: true, message: "The link is active again as it was", status: connection.status });
});

const editRemark = asyncHandler(async (req, res, next) => {
  const { remarks } = req.body;
  const connectionId = req.params.id;

  if (remarks === undefined) {
    return next(new AppError("Please provide the remarks text", 400));
  }

  const connection = await Connection.findById(connectionId);
  if (!connection) {
    return next(new AppError("Connection not found", 404));
  }
  if (connection.status !== "Pending") {
    return next(new AppError(`Remarks can only be edited when the connection is in Pending state. Current status is ${connection.status}`, 400));
  }

  if (req.user.role !== ROLES.ADMIN && connection.createdBy.toString() !== req.user._id.toString()) {
    return next(new AppError("You do not have permission to edit this connection's remarks", 403));
  }

  connection.remarks = remarks;
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });

  logger.info("Connection remarks updated", {
    opportunityId: connection.opportunityId,
    updatedBy: req.user._id,
  });

  res.status(200).json({
    success: true,
    message: "Remarks updated successfully",
    remarks: connection.remarks,
  });
});

const cancelConnection = asyncHandler(async (req, res, next) => {
  const { reason } = req.body;

  if (!reason) {
    return next(new AppError("Cancellation Reason is Required", 400));
  }

  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status === "Cancelled") {
    return next(new AppError(`Already Cancelled`, 400));
  }

  if (["Active", "Disconnected", "Notice Period", "Deleted"].includes(connection.status)) {
    return next(new AppError(`Cannot cancel a connection with status: ${connection.status}`, 400));
  }

  const hasBeenActivated = connection.history.some(h => h.action === "ACTIVATED");

  if (hasBeenActivated) {

    const lastActiveSnapshot = [...connection.history].reverse().find(h => h.action === "ACTIVATED");

    if (lastActiveSnapshot) {
      connection.bandwidth = lastActiveSnapshot.bandwidth;
      connection.serviceType = lastActiveSnapshot.serviceType;
      connection.commercials = lastActiveSnapshot.commercials;
      // The telco rate was reset to 0 when the change was raised: put back the one the link runs on.
      const providerCost = lastProviderCost(connection.history, lastActiveSnapshot);
      if (providerCost) connection.providerCost = providerCost;
      // Undo a pending IP addition along with its MRC.
      if (lastActiveSnapshot.ips) {
        const { count, cost, perIpCost } = lastActiveSnapshot.ips;
        connection.ips = buildIps({ count, totalCost: cost, perIpCost: perIpCost || undefined });
      }
      if (connection.isIpAdditionRequest) connection.isIpAdditionRequest = false;

      connection.status = "Active";

      connection.history.push(
        {
          action: "CANCELLED",
          performedBy: req.user._id,
          note: `Modification pipeline cancelled. Reason: ${reason}`,
          date: new Date(),
          ...buildSnapshot(connection),
        },
        {
          action: "ACTIVATED",
          performedBy: req.user._id,
          note: "Connection restored to previous active state.",
          date: new Date(),
          ...buildSnapshot(connection),
        }
      );
    }
  } else {
    connection.status = "Cancelled";
    connection.history.push({
      action: "CANCELLED",
      performedBy: req.user._id,
      note: reason,
      date: new Date(),
      ...buildSnapshot(connection),
    });
  }

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "CANCELLED",
    id: connection._id
  });

  logger.info("Connection Cancelled/Reverted", {
    opportunityId: connection.opportunityId,
    cancelledBy: req.user._id,
    reason,
    wasReverted: hasBeenActivated
  });

  try {
    const populated = await withCreatedBy(connection._id);
    await sendConnectionEmail("CANCELLED", {
      opportunityId: populated.opportunityId,
      reason,
      createdBy: populated.createdBy,
    }, req.user);
  } catch (error) {
    logger.error("Failed to send CANCELLED email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(200).json({
    success: true,
    message: hasBeenActivated ? "Modification cancelled. Connection restored to Active state." : "Connection Cancelled Successfully",
    status: connection.status,
  });
});

const shiftConnection = asyncHandler(async (req, res, next) => {
  const { ABtsId, BBtsId, Aaddress, Baddress, otc, remarks, Alatitude, Alongitude, Blongitude, Blatitude } = req.body;

  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Active") {
    return next(new AppError("Cannot only shift an Active connections", 400));
  }

  const customer = await Customer.findById(connection.customer);
  if (req.user.role === ROLES.EMPLOYEE && !customer?.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only shift your own customers' connections", 403));
  }

  // Locations before the shift, for the RMACD form.
  const previousEnds = {
    aEnd: { btsId: connection.technicalDetails?.aEnd?.btsId, address: connection.technicalDetails?.aEnd?.address },
    bEnd: { btsId: connection.technicalDetails?.bEnd?.btsId, address: connection.technicalDetails?.bEnd?.address },
  };

  connection.technicalDetails = connection.technicalDetails || {};
  connection.technicalDetails.aEnd = connection.technicalDetails.aEnd || {};
  connection.technicalDetails.bEnd = connection.technicalDetails.bEnd || {};

  const currentAEnd = connection.technicalDetails?.aEnd?.btsId;
  const currentBEnd = connection.technicalDetails?.bEnd?.btsId;

  if (ABtsId) connection.technicalDetails.aEnd.btsId = ABtsId;
  if (Aaddress) connection.technicalDetails.aEnd.address = Aaddress;
  if (Alatitude) connection.technicalDetails.aEnd.latitude = Alatitude;
  if (Alongitude) connection.technicalDetails.aEnd.longitude = Alongitude;
  const isILL = connection.serviceType === "ILL";
  if (isILL) {
    connection.technicalDetails.bEnd = { btsId: "", address: "" };
  } else {
    if (BBtsId) connection.technicalDetails.bEnd.btsId = BBtsId;
    if (Baddress) connection.technicalDetails.bEnd.address = Baddress;
    if (Blatitude) connection.technicalDetails.bEnd.latitude = Blatitude;
    if (Blongitude) connection.technicalDetails.bEnd.longitude = Blongitude;
  }
  if (otc) connection.commercials.otc = otc;
  if (remarks) connection.remarks = remarks;
  connection.status = "Pending";
  connection.history.push({
    action: "SHIFTING",
    performedBy: req.user._id,
    date: new Date(),
    note: "Location shift requested",
    ...buildSnapshot(connection),
  });

  // Unsigned RMACD listing the end(s) that actually move; approval waits for the signed copy.
  const shifting = {};
  const endKeys = isILL ? ["aEnd"] : ["aEnd", "bEnd"];
  for (const key of endKeys) {
    const before = previousEnds[key];
    const after = { btsId: connection.technicalDetails[key]?.btsId, address: connection.technicalDetails[key]?.address };
    if ((before.btsId || "") !== (after.btsId || "") || (before.address || "") !== (after.address || "")) {
      shifting[key] = { old: before, new: after };
    }
  }
  const requestEntry = connection.history[connection.history.length - 1];
  const unsignedRmacd = await createGeneratedRmacd({
    customer,
    form: {
      requestType: "SHIFTING",
      opportunityId: connection.opportunityId,
      serviceType: connection.serviceType,
      bandwidth: { old: connection.bandwidth },
      ratePerMb: connection.commercials.ratePerMb,
      mrc: { old: connection.commercials.mrc },
      otc: otc || 0,
      shifting,
    },
  });
  connection.rmacdForms.push({ requestType: "SHIFTING", historyEntryId: requestEntry._id, unsigned: unsignedRmacd });

  connection.providerCost = { mrc: 0, ratePerMb: 0 };
  await connection.save();

  ioHelper.broadcastChange("connections_mutated", {
    action: "SHIFTING",
    id: connection._id
  });

  logger.info("Connection shifted requested", {
    opportunityId: connection.opportunityId,
    by: req.user._id,
  })

  try {
    const populated = await withCreatedBy(connection._id);
    await sendChangeEmail("SHIFTING", {
      opportunityId: populated.opportunityId,
      currentAEnd: currentAEnd || "N/A",
      newAEnd: ABtsId || currentAEnd || "N/A",
      currentBEnd: currentBEnd || "N/A",
      newBEnd: BBtsId || currentBEnd || "N/A",
      createdBy: populated.createdBy,
    }, req.user);
  } catch (error) {
    logger.error("Failed to send SHIFTING email", {
      opportunityId: connection.opportunityId,
      error: error.message,
    });
  }

  res.status(200).json({
    success: true,
    message: "Shift request submitted — awaiting approval",
    opportunityId: connection.opportunityId
  });
});

const addIp = asyncHandler(async (req, res, next) => {
  const { count, cost, remarks } = req.body;
  if (!count || cost === undefined) return next(new AppError("Missing required fields", 400));

  const connection = await Connection.findById(req.params.id);
  if (!connection) return next(new AppError("Connection not found", 404));

  if (connection.status !== "Active") {
    return next(new AppError("Can only add IPs to Active connections", 400));
  }

  if (req.user.role === ROLES.EMPLOYEE) {
    const customer = await Customer.findById(connection.customer);
    if (!customer?.managedBy.equals(req.user._id)) {
      return next(new AppError("You can only modify your own customers' connections", 403));
    }
  }

  const currentIpCount = Number(connection.ips?.count) || 0;
  const currentIpCost = Number(connection.ips?.cost) || 0;

  const addedCount = Number(count);
  const addedCost = Number(cost);
  if (!Number.isInteger(addedCount) || addedCount < 1) {
    return next(new AppError("Number of IPs must be a whole number of at least 1", 400));
  }
  if (!Number.isFinite(addedCost) || addedCost < 0) {
    return next(new AppError("IP cost must be zero or more", 400));
  }

  const newTotalCount = currentIpCount + addedCount;
  const newTotalCost = currentIpCost + addedCost;
  // cost = total for all IPs; the per-IP rate becomes the average over all IPs.
  connection.ips = buildIps({ count: newTotalCount, totalCost: newTotalCost });

  // MRC = bandwidth × rate per Mb + total IP cost. Without a bandwidth and rate to work from
  // (other than IP-only services), add the new IP charge to the existing MRC instead.
  const oldMrc = Number(connection.commercials?.mrc) || 0;
  const bandwidthMb = Number(connection.bandwidth) || 0;
  const ratePerMb = Number(connection.commercials?.ratePerMb) || 0;
  const canRecalculate = connection.serviceType === "IP" || (bandwidthMb > 0 && ratePerMb > 0);
  const newMrc = canRecalculate ? expectedMrc(bandwidthMb, ratePerMb, newTotalCost) : oldMrc + addedCost;
  connection.commercials.mrc = newMrc;

  const pending = connection.scheduledRateRevision;
  if (pending && pending.ratePerMb !== undefined && pending.ratePerMb !== null) {
    pending.mrc = canRecalculate
      ? expectedMrc(bandwidthMb, pending.ratePerMb, newTotalCost)
      : (Number(pending.mrc) || 0) + addedCost;
  }

  if (remarks) connection.remarks = remarks;

  if (!req.files?.purchaseOrder?.[0]) {
    return next(new AppError("A Purchase Order document is required to process this IP addition request", 400));
  }

  const poFile = req.files.purchaseOrder[0];
  const uploadResult = await uploadDocument(poFile, "crm/customer_pos");

  connection.purchaseOrders.push({
    fileName: poFile.originalname,
    url: uploadResult.url,
    publicId: uploadResult.publicId,
    storage: uploadResult.storage,
    requestType: "IP_ADDITION"
  });

  // Extra IPs don't change the telco link, so its rate stays; only the provider MRC follows the new IP
  // total (worked out as in updateProviderCost). It used to be reset to 0, and IP additions skip the
  // "enter provider cost" step, so the connection went live again with no telco rate.
  const providerRate = Number(connection.providerCost?.ratePerMb) || 0;
  if (providerRate > 0) {
    connection.providerCost = { ratePerMb: providerRate, mrc: providerRate * bandwidthMb + newTotalCost, updatedAt: new Date() };
  }

  connection.status = "Pending";
  connection.isIpAdditionRequest = true;
  connection.history.push({
    action: "IP_ADDITION",
    performedBy: req.user._id,
    date: new Date(),
    note: `Adding ${addedCount} IPs (₹${addedCost}). Total IPs will be ${newTotalCount} at ₹${newTotalCost}. MRC ₹${oldMrc} → ₹${newMrc}.`,
    ...buildSnapshot(connection),
  });
  await connection.save();

  if (global.ioHelper) {
    global.ioHelper.broadcastChange("connections_mutated", {
      action: "IP_ADDITION",
      id: connection._id
    });
  }

  logger.info("IP addition requested", {
    opportunityId: connection.opportunityId,
    count: addedCount,
    by: req.user._id
  });

  return res.status(200).json({
    success: true,
    message: "IP addition request submitted — awaiting approval",
    opportunityId: connection.opportunityId,
    ips: connection.ips,
    mrc: connection.commercials.mrc,
  });
});

const getProjectManagerReport = asyncHandler(async (req, res, next) => {
  const connections = await Connection.find({})
    .select(
      // Added 'history' to the selection string
      "opportunityId fabCircuitId telecoCircuitId status serviceType bandwidth technicalDetails acceptanceDate createdAt terminationDetails customer createdBy " +
      // Only the history fields mapped below; skips each entry's full snapshot. Response shape is unchanged.
      "history.action history.date history.bandwidth history.performedBy history.note"
    )
    .populate("customer", "name")
    .populate("createdBy", "name email")
    // Optional: Populate the user who performed the history action so you get their name instead of just an ID
    .populate("history.performedBy", "name")
    .lean();

  const reportData = connections.map(conn => ({
    _id: conn._id,
    customerName: conn.customer?.name || "Unknown Customer",
    salesManager: conn.createdBy?.name || "Unknown Manager",
    // Lets Drishti hide test-account rows; additive, existing fields are unchanged.
    createdByEmail: conn.createdBy?.email || null,
    telecoCircuitId: conn.telecoCircuitId || "N/A",
    fabCircuitId: conn.fabCircuitId || "N/A",
    opportunityId: conn.opportunityId || "N/A",
    status: conn.status,
    serviceType: conn.serviceType,
    bandwidth: conn.bandwidth || "N/A",
    provider: conn.technicalDetails?.telcoProvider || "N/A",
    technicalDetails: conn.technicalDetails || "N/A",
    acceptanceDate: conn.acceptanceDate || null,
    createdAt: conn.createdAt,
    terminationDetails: conn.terminationDetails || {},

    // Formatting the history array to include bandwidth and other key details
    history: conn.history ? conn.history.map(entry => ({
      action: entry.action,
      date: entry.date,
      bandwidth: entry.bandwidth || "N/A", // Capturing the specific bandwidth from history
      performedBy: entry.performedBy?.name || "Unknown",
      note: entry.note || ""
    })) : []
  }));

  res.status(200).json({
    success: true,
    count: reportData.length,
    data: reportData
  });
});

const updateCoordinates = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { ALatitude, ALongitude, BLatitude, BLongitude } = req.body;

  if (req.user.role !== "admin") {
    return next(new AppError("Access denied. Only Admins can update GPS coordinates.", 403));
  }

  const connection = await Connection.findById(id);

  if (!connection) {
    return next(new AppError("Connection not found", 404));
  }

  connection.technicalDetails = connection.technicalDetails || {};
  connection.technicalDetails.aEnd = connection.technicalDetails.aEnd || {};
  connection.technicalDetails.bEnd = connection.technicalDetails.bEnd || {};

  if (ALatitude !== undefined) connection.technicalDetails.aEnd.latitude = ALatitude;
  if (ALongitude !== undefined) connection.technicalDetails.aEnd.longitude = ALongitude;

  if (BLatitude !== undefined) connection.technicalDetails.bEnd.latitude = BLatitude;
  if (BLongitude !== undefined) connection.technicalDetails.bEnd.longitude = BLongitude;

  connection.history.push({
    action: "EDITED",
    performedBy: req.user._id,
    date: new Date(),
    note: "Admin added/updated GPS coordinates",
    ...buildSnapshot(connection)
  });

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "EDITED",
    id: connection._id
  });
  logger.info("Connection GPS coordinates updated", {
    opportunityId: connection.opportunityId,
    editedBy: req.user._id,
  });

  res.status(200).json({
    success: true,
    message: "Coordinates successfully added to connection",
    data: {
      opportunityId: connection.opportunityId,
      technicalDetails: connection.technicalDetails
    }
  });
});

// Admin-only report: which connections have IPs (count, total IP charge, per-IP rate). Deleted ones are left out.
const getIpStats = asyncHandler(async (req, res) => {
  const connections = await Connection.find({ "ips.count": { $gt: 0 }, status: { $ne: "Deleted" } })
    .select("opportunityId status ips customer")
    .populate("customer", "name")
    .sort({ "ips.count": -1 })
    .lean();

  const LIVE = ["Active", "Notice Period"];
  const byStatus = {};
  const live = { connections: 0, ips: 0, totalIpCharges: 0 };
  const rows = connections.map((conn) => {
    const ips = buildIps({ count: conn.ips.count, totalCost: conn.ips.cost, perIpCost: conn.ips.perIpCost || undefined });
    byStatus[conn.status] = (byStatus[conn.status] || 0) + 1;
    if (LIVE.includes(conn.status)) {
      live.connections += 1;
      live.ips += ips.count;
      live.totalIpCharges += ips.cost;
    }
    return {
      opportunityId: conn.opportunityId,
      customer: conn.customer?.name || null,
      status: conn.status,
      ipCount: ips.count,
      totalIpCost: ips.cost,
      perIpCost: ips.perIpCost,
    };
  });

  res.status(200).json({
    success: true,
    connectionsWithIps: rows.length,
    byStatus,
    live,
    connections: rows,
  });
});

// Admin-only change of the Telco Circuit ID (vendors re-issue it from time to time).
const updateTelcoCircuitId = asyncHandler(async (req, res, next) => {
  if (req.user.role !== ROLES.ADMIN) {
    return next(new AppError("Access denied. Only Admins can change the Telco Circuit ID.", 403));
  }

  const newId = String(req.body.telecoCircuitId ?? "").trim();
  if (!newId) return next(new AppError("Telecom Circuit ID (LSI ID) is required", 400));

  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  // Only circuits that were activated (and so already have an ID) can be changed here.
  if (!connection.telecoCircuitId) {
    return next(new AppError("This connection has no Telco Circuit ID yet — it is set when the connection is activated", 400));
  }

  const oldId = connection.telecoCircuitId;
  if (oldId === newId) return next(new AppError("No changes to save", 400));

  const provider = connection.technicalDetails?.telcoProvider;
  const existingDuplicate = await Connection.findOne({
    telecoCircuitId: newId,
    "technicalDetails.telcoProvider": provider,
    _id: { $ne: connection._id },
    status: { $nin: CIRCUIT_ID_RELEASED_STATUSES },
  });
  if (existingDuplicate) {
    return next(new AppError(`Telecom Circuit ID "${newId}" is already in use by another ${provider || "Unknown Provider"} connection (Opportunity: ${existingDuplicate.opportunityId}).`, 400));
  }

  connection.telecoCircuitId = newId;
  connection.history.push({
    action: "EDITED",
    performedBy: req.user._id,
    date: new Date(),
    note: `Telco Circuit ID changed: ${oldId} → ${newId}`,
    ...buildSnapshot(connection),
  });

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "EDITED",
    id: connection._id
  });
  logger.info("Telco Circuit ID changed", {
    opportunityId: connection.opportunityId,
    from: oldId,
    to: newId,
    editedBy: req.user._id,
  });

  res.status(200).json({
    success: true,
    message: "Telco Circuit ID updated",
    telecoCircuitId: connection.telecoCircuitId,
  });
});

// Admin-only edit of the network topology (A-End / B-End BTS ID, address and coordinates).
const TOPOLOGY_FIELDS = [
  ["btsId", "BTS ID"],
  ["address", "Address"],
  ["latitude", "Latitude"],
  ["longitude", "Longitude"],
];

const updateTopology = asyncHandler(async (req, res, next) => {
  if (req.user.role !== ROLES.ADMIN) {
    return next(new AppError("Access denied. Only Admins can edit the network topology.", 403));
  }

  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  connection.technicalDetails = connection.technicalDetails || {};
  // ILL links have no B-End, so only the A-End can be edited for them.
  const ends = connection.serviceType === "ILL" ? [["aEnd", "A-End"]] : [["aEnd", "A-End"], ["bEnd", "B-End"]];
  const changed = [];

  for (const [endKey, endLabel] of ends) {
    const input = req.body[endKey];
    if (!input || typeof input !== "object") continue;
    connection.technicalDetails[endKey] = connection.technicalDetails[endKey] || {};
    const end = connection.technicalDetails[endKey];

    for (const [field, fieldLabel] of TOPOLOGY_FIELDS) {
      if (input[field] === undefined) continue;
      const value = String(input[field] ?? "").trim();
      if ((end[field] || "") !== value) {
        end[field] = value;
        changed.push(`${endLabel} ${fieldLabel}`);
      }
    }
  }

  if (changed.length === 0) {
    return next(new AppError("No changes to save", 400));
  }

  connection.markModified("technicalDetails");
  connection.history.push({
    action: "EDITED",
    performedBy: req.user._id,
    date: new Date(),
    note: `Admin updated network topology: ${changed.join(", ")}`,
    ...buildSnapshot(connection),
  });

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "EDITED",
    id: connection._id
  });
  logger.info("Connection network topology updated", {
    opportunityId: connection.opportunityId,
    changed,
    editedBy: req.user._id,
  });

  res.status(200).json({
    success: true,
    message: "Network topology updated",
    data: {
      opportunityId: connection.opportunityId,
      technicalDetails: connection.technicalDetails,
    },
  });
});

const migratePurchaseOrders = asyncHandler(async (req, res, next) => {
  const connectionsToMigrate = await Connection.find({
    purchaseOrder: { $exists: true, $ne: null },
  });

  let migratedCount = 0;

  for (const conn of connectionsToMigrate) {
    if (conn.purchaseOrder && conn.purchaseOrder.url) {
      conn.purchaseOrders.push({
        fileName: conn.purchaseOrder.fileName,
        url: conn.purchaseOrder.url,
        publicId: conn.purchaseOrder.publicId,
        requestType: "CREATED",
        uploadedAt: conn.purchaseOrder.uploadedAt || conn.createdAt
      });

      conn.purchaseOrder = undefined;

      await conn.save({ validateBeforeSave: false });
      migratedCount++;
    }
    ioHelper.broadcastChange("connections_mutated", {
      action: "CREATED",
      id: conn._id
    });
  }

  res.status(200).json({
    success: true,
    message: `Database Migration Complete! Successfully moved ${migratedCount} POs to the new array structure.`,
  });
});

const deleteConnection = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findById(req.params.id)
  if (!connection) {
    return next(new AppError("Connection Not Found", 400));
  }
  if (connection.status === "Deleted") {
    return next(new AppError("Connection Already Deleted", 400));
  }
  // if (connection.status !== "Pending") {
  //   return next(new AppError("Only Pending connections can be deleted", 400));
  // }
  // if (connection.history.length > 1) {
  //   return next(new AppError("This Connection has been approved previously, Cannot be deleted", 400));
  // }

  connection.status = "Deleted";
  connection.history.push({
    action: "DELETED",
    performedBy: req.user._id,
    note: "Connection Deleted",
    ...buildSnapshot(connection),
  })
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "DELETED",
    id: connection._id
  });
  logger.info("Connection Deleted", {
    opportunityId: connection.opportunityId,
    deletedBy: req.user._id
  });
  res.status(200).json({
    success: true,
    message: "Connection Deleted Successfully",
  })
});

const downloadDocument = asyncHandler(async (req, res, next) => {
  const { opportunityId, docType } = req.params;
  const { field } = req.query;

  // One message for every miss, so the response never reveals which opportunity ids exist.
  const notFound = () => res.status(404).json({ message: "Document not found." });

  const connection = await Connection.findOne({ opportunityId: String(opportunityId) });
  if (!connection || !(await canAccessConnection(req.user, connection))) {
    return notFound();
  }

  let document = null;
  let downloadName = "";

  if (docType === "caf") {
    document = connection.caf;
    downloadName = `CAF_${opportunityId}`;
  } else if (docType === "businessAgreement") {
    document = connection.businessAgreement;
    downloadName = `Business_Agreement_${opportunityId}`;
  } else if (docType === "po") {
    if (!connection.purchaseOrders || connection.purchaseOrders.length === 0) {
      return notFound();
    }
    let targetPO;
    if (field) {
      targetPO = mongoose.isValidObjectId(field) ? connection.purchaseOrders.id(field) : null;
    } else {
      targetPO = connection.purchaseOrders[connection.purchaseOrders.length - 1];
    }
    if (!targetPO) {
      return notFound();
    }
    document = targetPO;
    const requestTypeLabel = targetPO.requestType || "Doc";
    downloadName = `PO_${requestTypeLabel}_${opportunityId}`;
  } else {
    return res.status(400).json({ message: "Invalid document type requested" });
  }

  if (!document?.url) {
    return notFound();
  }

  if (document.storage === STORAGE_DRIVERS.LOCAL) {
    const absPath = resolveLocalPath(document.publicId);
    if (!absPath) {
      return res.status(404).json({ message: "Document file not found." });
    }
    return res.download(absPath, `${downloadName}${path.extname(absPath)}`, (err) => {
      if (err && !res.headersSent) {
        logger.error("Local document download failed", { opportunityId, docType, error: err.message });
        res.status(404).json({ message: "Document file not found." });
      }
    });
  }

  // Legacy / Cloudinary documents (no `storage` field) — force download via Cloudinary flag
  const finalDownloadUrl = document.url.replace(
    '/upload/',
    `/upload/fl_attachment:${downloadName}/`
  );

  res.redirect(finalDownloadUrl);
});

/* DEVELOPER ONLY (TRANSFER CONNECTIONS) */
const transferConnections = asyncHandler(async (req, res, next) => {
  const { targetCustomerId, connectionIds, reason } = req.body;

  if (!targetCustomerId || !connectionIds || !Array.isArray(connectionIds) || connectionIds.length === 0) {
    return next(new AppError("Target Customer ID and an array of Connection IDs are required.", 400));
  }

  const targetCustomer = await Customer.findById(targetCustomerId);
  if (!targetCustomer) {
    return next(new AppError("Target customer not found.", 404));
  }

  const connections = await Connection.find({ _id: { $in: connectionIds } });

  if (connections.length !== connectionIds.length) {
    return next(new AppError("One or more connections could not be found.", 404));
  }

  for (const connection of connections) {
    const oldCustomerId = connection.customer; // Store old ID for the log

    connection.customer = targetCustomerId;

    connection.history.push({
      action: "TRANSFERRED",
      performedBy: req.user._id,
      date: new Date(),
      note: reason || `Connection ownership transferred to ${targetCustomer.name}`,
      ...buildSnapshot(connection),
    });

    await connection.save();

    logger.info("Connection Transferred", {
      opportunityId: connection.opportunityId,
      oldCustomer: oldCustomerId,
      newCustomer: targetCustomerId,
      transferredBy: req.user._id
    });
  }

  res.status(200).json({
    success: true,
    message: `Successfully transferred ${connections.length} connections to ${targetCustomer.name}.`,
  });
});

const removeTransferLog = asyncHandler(async (req, res, next) => {
  const { connectionIds } = req.body;

  if (!connectionIds || !Array.isArray(connectionIds) || connectionIds.length === 0) {
    return next(new AppError("An array of Connection IDs is required.", 400));
  }

  const connections = await Connection.find({ _id: { $in: connectionIds } });

  if (connections.length !== connectionIds.length) {
    return next(new AppError("One or more connections could not be found.", 404));
  }

  let removedCount = 0;

  for (const connection of connections) {
    const lastActionIndex = connection.history.length - 1;

    if (lastActionIndex >= 0 && connection.history[lastActionIndex].action === "TRANSFERRED") {

      connection.history.pop();

      await connection.save();
      removedCount++;

      logger.info("Connection TRANSFERRED log removed (Audit Scrub)", {
        opportunityId: connection.opportunityId,
        scrubbedBy: req.user._id
      });
    }
  }

  res.status(200).json({
    success: true,
    message: `Successfully removed the 'TRANSFERRED' log from ${removedCount} out of ${connections.length} connections.`,
  });
});

const checkDuplicateTelcoCircuitIds = asyncHandler(async (req, res, next) => {
  const duplicates = await Connection.aggregate([
    {
      $match: {
        telecoCircuitId: { $nin: [null, "", undefined] },
        status: { $nin: CIRCUIT_ID_RELEASED_STATUSES },
      }
    },
    {
      $group: {
        _id: {
          telecoCircuitId: "$telecoCircuitId",
          provider: "$technicalDetails.telcoProvider"
        },
        count: { $sum: 1 },
        opportunityIds: { $push: "$opportunityId" }
      }
    },
    {
      $match: {
        count: { $gt: 1 }
      }
    },
    {
      $sort: { count: -1 }
    },
    {
      $project: {
        _id: 0,
        telecoCircuitId: "$_id.telecoCircuitId",
        provider: { $ifNull: ["$_id.provider", "Unknown Provider"] }, // Handle missing providers gracefully
        count: 1,
        opportunityIds: 1
      }
    }
  ]);

  res.status(200).json({
    success: true,
    totalDuplicateGroups: duplicates.length,
    duplicates,
  });
});

/* Get Back Disconnected Connections */
const undoDisconnection = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findById(req.params.id);

  if (!connection) {
    return next(new AppError("Connection not found", 404));
  }

  if (connection.status !== "Disconnected") {
    return next(new AppError(`Can only undo a Disconnected connection. Current status is ${connection.status}`, 400));
  }

  while (
    connection.history.length > 0 &&
    ["TERMINATED", "DISCONNECT_INITIATED", "EXTENDED", "NOTICE_PERIOD"].includes(
      connection.history[connection.history.length - 1].action
    )
  ) {
    connection.history.pop();
  }

  connection.terminationDetails = {
    raiseDate: null,
    finalDate: null,
    reason: "",
    reasonCategory: null,
  };

  connection.status = "Active";

  await connection.save();

  logger.info("Disconnection Erased (Surgical Rollback)", {
    opportunityId: connection.opportunityId,
    rolledBackBy: req.user._id
  });

  res.status(200).json({
    success: true,
    message: "Disconnection completely erased. Connection is Active again.",
    status: connection.status
  });
});

// Upload the customer-signed CAF and/or PO for a new connection; these become the official documents.
const uploadSignedDocuments = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  if (req.user.role === ROLES.EMPLOYEE) {
    const customer = await Customer.findById(connection.customer);
    if (!customer?.managedBy.equals(req.user._id)) {
      return next(new AppError("You can only upload documents for your own customers", 403));
    }
  }

  if (areSignedDocumentsLocked(connection)) {
    return next(new AppError("Signed documents can no longer be changed once the order has been approved", 400));
  }

  const cafFile = req.files?.caf?.[0];
  const poFile = req.files?.purchaseOrder?.[0];
  if ((!cafFile || cafFile.size === 0) && (!poFile || poFile.size === 0)) {
    return next(new AppError("Please attach the signed CAF and/or signed PO", 400));
  }

  const store = async (file, folder) => {
    if (!file || file.size === 0) return null;
    const uploaded = await uploadDocument(file, folder);
    return { fileName: file.originalname, ...uploaded, uploadedAt: new Date() };
  };
  const uploadedLabels = applySignedDocuments(connection, {
    caf: await store(cafFile, "crm/connections/cafs"),
    po: await store(poFile, "crm/connections/purchaseOrders"),
  });

  connection.history.push({
    action: "SIGNED_DOCUMENT_UPLOADED",
    performedBy: req.user._id,
    date: new Date(),
    note: `Signed ${uploadedLabels.join(" & ")} uploaded`,
  });

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });

  logger.info("Signed documents uploaded", {
    opportunityId: connection.opportunityId,
    documents: uploadedLabels,
    by: req.user._id,
  });

  res.status(200).json({
    success: true,
    message: `Signed ${uploadedLabels.join(" & ")} uploaded successfully`,
    signedDocumentsComplete: hasSignedDocuments(connection),
  });
});

// Sends the generated (unsigned) CAF and/or PO of a new order to DIVSign, which emails the
// signers a signing link one after another, in the order given. Already-signed documents are skipped;
// the signed copy comes back through the DIVSign callback (esignWebhook.controller).
const sendForEsign = asyncHandler(async (req, res, next) => {
  if (!divsign.isConfigured()) return next(esignSend.notConfiguredError());

  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  const customer = await Customer.findById(connection.customer);
  if (req.user.role === ROLES.EMPLOYEE && !customer?.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only send documents for your own customers", 403));
  }

  if (connection.bulkBatch) {
    return next(new AppError("This connection is part of a bulk batch — send the batch's CAF and PO for eSign from Import Connections", 400));
  }
  if (getRequestType(connection.history) !== "CREATED") {
    return next(new AppError("eSign of the CAF and PO is only for new orders", 400));
  }
  if (areSignedDocumentsLocked(connection)) {
    return next(new AppError("Signed documents can no longer be changed once the order has been approved", 400));
  }

  const { signers, error } = esignSend.parseSigners(req.body);
  if (error) return next(error);

  const signed = {
    CAF: Boolean(connection.caf?.url),
    PO: connection.purchaseOrders.some((po) => po.requestType === "CREATED" && po.url),
  };
  const requested = Array.isArray(req.body.documents) ? req.body.documents : ["CAF", "PO"];
  const docTypes = ["CAF", "PO"].filter((docType) =>
    requested.includes(docType) && !signed[docType] && connection.generatedDocuments?.[docType.toLowerCase()]?.url);
  if (docTypes.length === 0) {
    return next(new AppError("There is no unsigned CAF or PO to send", 400));
  }

  const outcome = await esignSend.sendDocuments({
    // Both unsigned: sent as one combined CAF & PO PDF, so the customer signs once.
    documents: esignSend.cafPoDocuments({
      docTypes,
      generatedOf: (docType) => connection.generatedDocuments[docType.toLowerCase()],
      customerName: customer?.name,
      ref: connection.opportunityId,
    }),
    signers,
    sentBy: req.user._id,
    logRef: connection.opportunityId,
  });

  if (outcome.sent.length > 0) {
    connection.esignRequests.push(...outcome.requests);
    connection.history.push({
      action: "ESIGN_SENT",
      performedBy: req.user._id,
      date: new Date(),
      note: `${outcome.sent.join(" & ")} sent for eSign. Signing order: ${esignSend.signerSummary(signers)}`,
    });
    await connection.save();
    ioHelper.broadcastChange("connections_mutated", { action: "UPDATE", id: connection._id });
    logger.info("✓ Documents sent for eSign", { opportunityId: connection.opportunityId, documents: outcome.sent, by: req.user._id });
  }
  if (outcome.failure) return next(esignSend.failureError(outcome));

  res.status(200).json({
    success: true,
    message: esignSend.successMessage(outcome.sent, signers),
    esignRequests: connection.esignRequests,
  });
});

// Sends the RMACD form of the connection's current upgrade / downgrade / shifting request for eSign.
// Like the manual upload, only until that request is approved.
const sendRmacdForEsign = asyncHandler(async (req, res, next) => {
  if (!divsign.isConfigured()) return next(esignSend.notConfiguredError());

  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  const customer = await Customer.findById(connection.customer);
  if (req.user.role === ROLES.EMPLOYEE && !customer?.managedBy.equals(req.user._id)) {
    return next(new AppError("You can only send documents for your own customers", 403));
  }

  const { form } = currentRmacdForm(connection);
  if (!form?.unsigned?.url) {
    return next(new AppError("There is no pending upgrade, downgrade or shifting request with an RMACD form", 400));
  }
  if (!isRmacdFormOpen(connection, form)) {
    return next(new AppError("The RMACD can no longer be signed once the request has been approved", 400));
  }
  if (form.signed?.url) return next(new AppError("The signed RMACD for this request is already here", 400));

  const { signers, error } = esignSend.parseSigners(req.body);
  if (error) return next(error);

  const outcome = await esignSend.sendDocuments({
    documents: [{
      docType: "RMACD",
      generated: form.unsigned,
      title: `RMACD (${form.requestType}) - ${customer?.name || ""} - ${connection.opportunityId}`,
      fallbackName: `RMACD_${form.requestType}_${connection.opportunityId}.pdf`,
      extra: { rmacdFormId: form._id },
    }],
    signers,
    sentBy: req.user._id,
    logRef: connection.opportunityId,
  });
  if (outcome.failure) return next(esignSend.failureError(outcome));

  connection.esignRequests.push(...outcome.requests);
  connection.history.push({
    action: "ESIGN_SENT",
    performedBy: req.user._id,
    date: new Date(),
    note: `RMACD (${form.requestType}) sent for eSign. Signing order: ${esignSend.signerSummary(signers)}`,
  });
  await connection.save();
  ioHelper.broadcastChange("connections_mutated", { action: "UPDATE", id: connection._id });
  logger.info("✓ RMACD sent for eSign", { opportunityId: connection.opportunityId, requestType: form.requestType, by: req.user._id });

  res.status(200).json({
    success: true,
    message: esignSend.successMessage(["RMACD"], signers),
    esignRequests: connection.esignRequests,
  });
});

// Upload the customer-signed RMACD for the connection's current upgrade / downgrade / shifting request.
const uploadSignedRmacd = asyncHandler(async (req, res, next) => {
  const connection = await Connection.findOne({ _id: req.params.id, status: { $ne: "Deleted" } });
  if (!connection) return next(new AppError("Connection not found", 404));

  if (req.user.role === ROLES.EMPLOYEE) {
    const customer = await Customer.findById(connection.customer);
    if (!customer?.managedBy.equals(req.user._id)) {
      return next(new AppError("You can only upload documents for your own customers", 403));
    }
  }

  const { form } = currentRmacdForm(connection);
  if (!form) {
    return next(new AppError("There is no pending upgrade, downgrade or shifting request that needs an RMACD form", 400));
  }

  // Replaceable until this request is approved.
  if (!isRmacdFormOpen(connection, form)) {
    return next(new AppError("The signed RMACD can no longer be changed once the request has been approved", 400));
  }

  const file = req.files?.rmacd?.[0];
  if (!file || file.size === 0) return next(new AppError("Please attach the signed RMACD form", 400));

  const replacing = Boolean(form.signed?.url);
  const uploaded = await uploadDocument(file, "crm/connections/rmacd");
  form.signed = {
    fileName: file.originalname,
    url: uploaded.url,
    publicId: uploaded.publicId,
    storage: uploaded.storage,
    uploadedAt: new Date(),
  };

  const label = `Signed RMACD (${form.requestType})${replacing ? " replaced" : ""}`;
  connection.history.push({
    action: "SIGNED_DOCUMENT_UPLOADED",
    performedBy: req.user._id,
    date: new Date(),
    note: `${label} uploaded`,
  });

  await connection.save();
  ioHelper.broadcastChange("connections_mutated", {
    action: "UPDATE",
    id: connection._id
  });
  logger.info("Signed RMACD uploaded", {
    opportunityId: connection.opportunityId,
    requestType: form.requestType,
    replaced: replacing,
    by: req.user._id,
  });

  res.status(200).json({ success: true, message: `${label} uploaded successfully` });
});

module.exports = {
  getIpStats,
  uploadSignedRmacd,
  uploadSignedDocuments,
  sendForEsign,
  sendRmacdForEsign,
  updateTopology,
  updateTelcoCircuitId,
  createConnection,
  connectionByCustomer,
  getConnectionById,
  getConnectionsByStatus,
  approveConnection,
  rejectConnection,
  updateProviderCost,
  markAsGeneration,
  cancelConnection,
  activateConnection,
  editRejectedConnection,
  restoreRejectedConnection,
  editConnection,
  editRemark,
  updateCoordinates,
  migratePurchaseOrders,
  transferConnections,
  removeTransferLog,
  deleteConnection,
  shiftConnection,
  addIp,
  getProjectManagerReport,
  downloadDocument,
  undoDisconnection,
  checkDuplicateTelcoCircuitIds
};
