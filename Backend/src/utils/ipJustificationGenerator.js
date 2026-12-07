const { PDFDocument, StandardFonts } = require("pdf-lib");
const {
  PAGE, MARGIN, CONTENT_WIDTH, COLORS, FONT, SIGNATURE_SPACE,
  formatDate, gradientHeading, stampHeadersAndFooters, ensureSpace, writeRuns, signRow, renderPdf,
} = require("./pdfLayout");
const { IP_FORM_INTRO, IP_FORM_CLOSING } = require("../templates/cafContent");
const { drawIpJustificationTable, drawIpUtilizationTable } = require("./ipFormTables");
const { watermarkPages } = require("./documentGenerators");

// The standalone Customer IP Address Justification Form (a customer document, not tied to a connection):
// the same wording and tables as the form printed blank in the CAF, filled in with the answers.

const drawPara = (doc, block) => {
  ensureSpace(doc, 14);
  writeRuns(doc, block.runs, MARGIN.left, CONTENT_WIDTH, block.align);
  doc.y += 4;
};

/**
 * @param {object} form - the IpJustificationForm's answers
 * @param {string} form.formNumber
 * @param {Date} [form.date]
 * @returns {Promise<Buffer>} with pageCount and signatureBoxes (see renderPdf)
 */
const renderForm = (form) => renderPdf(
  { title: `Customer IP Address Justification Form - ${form.formNumber}`, subject: "Customer IP Address Justification Form" },
  (doc) => {
    gradientHeading(doc, "Customer IP Address Justification Form", { align: "center" });
    doc.font(FONT.regular).fontSize(8.5).fillColor(COLORS.text)
      .text(`Form No: ${form.formNumber}     Date: ${formatDate(form.date || new Date())}`, MARGIN.left, doc.y, { width: CONTENT_WIDTH, align: "right" });
    doc.x = MARGIN.left;
    doc.y += 6;

    IP_FORM_INTRO.forEach((block) => drawPara(doc, block));
    drawIpJustificationTable(doc, [
      form.organizationName,
      form.address,
      form.ipAdminName,
      form.contactNo,
      form.email,
      form.bandwidthRequirement,
      form.existingPublicIps,
      form.networkLayout,
      form.equipmentAndAddresses,
      form.ipAddressesRequired,
      form.requisitionReason,
      form.natJustification,
    ]);
    drawIpUtilizationTable(doc, form.utilization || []);
    IP_FORM_CLOSING.forEach((block) => drawPara(doc, block));
    // The eSign stamp lands on the subscriber signature line (room for it above the row). Place is printed
    // now; the Date line is recorded so the signing date can be written on the eSigned copy.
    signRow(doc, ["Subscriber Signature", "Date", "Place"], {
      gapBefore: SIGNATURE_SPACE, signatureAt: 0, values: { Place: form.place }, recordLines: ["Date"],
    });
    stampHeadersAndFooters(doc, { footerLeft: `IP Justification Form No: ${form.formNumber}` });
  },
);

// Adds the network diagram after the form: a PDF's pages as they are, or an image fitted on an A4 page.
// Added pages get the watermark too. Returns the new PDF with the form's pageCount / signatureBoxes updated.
const appendDiagram = async (formPdf, diagram) => {
  const doc = await PDFDocument.load(formPdf);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const before = doc.getPageCount();

  if (diagram.mimetype === "application/pdf") {
    const source = await PDFDocument.load(diagram.buffer, { ignoreEncryption: true });
    (await doc.copyPages(source, source.getPageIndices())).forEach((page) => doc.addPage(page));
  } else {
    const image = diagram.mimetype === "image/png" ? await doc.embedPng(diagram.buffer) : await doc.embedJpg(diagram.buffer);
    const page = doc.addPage([PAGE.width, PAGE.height]);
    const title = "Network Diagram";
    page.drawText(title, { x: MARGIN.left, y: PAGE.height - MARGIN.left - 14, size: 14, font });
    const box = { width: CONTENT_WIDTH, height: PAGE.height - MARGIN.left * 2 - 40 };
    const scale = Math.min(box.width / image.width, box.height / image.height, 1);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, { x: MARGIN.left + (box.width - width) / 2, y: MARGIN.left + (box.height - height) / 2, width, height });
  }

  watermarkPages(doc.getPages().slice(before), font);
  const pdf = Buffer.from(await doc.save());
  pdf.pageCount = doc.getPageCount();
  pdf.signatureBoxes = formPdf.signatureBoxes;
  pdf.fieldLines = formPdf.fieldLines;
  return pdf;
};

/**
 * Builds the filled-in IP justification form PDF, with the network diagram (optional) appended.
 * @param {object} form - answers (see renderForm)
 * @param {{buffer: Buffer, mimetype: string}} [diagram] - PDF, PNG or JPEG
 * @returns {Promise<Buffer>} carrying pageCount and signatureBoxes for the eSign stamp, and fieldLines (the Date line)
 */
const generateIpJustificationPdf = async (form, diagram) => {
  const pdf = await renderForm(form);
  return diagram ? appendDiagram(pdf, diagram) : pdf;
};

module.exports = { generateIpJustificationPdf };
