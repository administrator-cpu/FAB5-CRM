// Tables of the Customer IP Address Justification Form. The CAF prints them blank; the standalone
// IP justification form passes the answers to print in them.
const { MARGIN, CONTENT_WIDTH, COLORS, FONT, ensureSpace } = require("./pdfLayout");
const { IP_JUSTIFICATION_ROWS, IP_UTILIZATION } = require("../templates/cafContent");

/**
 * The 12 numbered questions, with an answer column.
 * @param {PDFKit.PDFDocument} doc
 * @param {string[]} [answers] - in question order; blank / missing answers leave the cell empty
 */
const drawIpJustificationTable = (doc, answers = []) => {
  const cols = [28, 250, CONTENT_WIDTH - 278];
  const pad = 5;
  doc.y += 6;

  IP_JUSTIFICATION_ROWS.forEach((label, i) => {
    const answer = answers[i] === undefined || answers[i] === null ? "" : String(answers[i]).trim();
    doc.font(FONT.regular).fontSize(8.5);
    const rowHeight = Math.max(
      18,
      doc.heightOfString(label, { width: cols[1] - pad * 2 }) + 8,
      answer ? doc.heightOfString(answer, { width: cols[2] - pad * 2 }) + 8 : 0,
    );
    ensureSpace(doc, rowHeight);
    const y = doc.y;
    let x = MARGIN.left;
    cols.forEach((w) => {
      doc.rect(x, y, w, rowHeight).lineWidth(0.6).stroke(COLORS.border);
      x += w;
    });
    doc.fillColor(COLORS.text)
      .text(String(i + 1), MARGIN.left, y + 4.5, { width: cols[0], align: "center" })
      .text(label, MARGIN.left + cols[0] + pad, y + 4.5, { width: cols[1] - pad * 2 });
    if (answer) {
      doc.text(answer, MARGIN.left + cols[0] + cols[1] + pad, y + 4.5, { width: cols[2] - pad * 2 });
    }
    doc.x = MARGIN.left;
    doc.y = y + rowHeight;
  });
  doc.y += 10;
};

/**
 * "IP Address Utilization Details": equipment, its IP addresses (the "No of IP address" column), remark.
 * @param {PDFKit.PDFDocument} doc
 * @param {{equipment?: string, ipAddresses?: string, remark?: string}[]} [rows] - filled rows; blank
 *   rows are added up to the form's usual count
 */
const drawIpUtilizationTable = (doc, rows = []) => {
  // Wide enough for a list of addresses in the middle column.
  const cols = [230, 170, CONTENT_WIDTH - 400];
  const pad = 5;
  doc.font(FONT.bold).fontSize(8.5);

  ensureSpace(doc, 20);
  let y = doc.y;
  doc.rect(MARGIN.left, y, CONTENT_WIDTH, 18).lineWidth(0.6).fillAndStroke(COLORS.labelFill, COLORS.border);
  doc.fillColor(COLORS.text).text(IP_UTILIZATION.title, MARGIN.left, y + 5, { width: CONTENT_WIDTH, align: "center" });
  doc.y = y + 18;

  const headerHeight = Math.max(...IP_UTILIZATION.columns.map((c, i) =>
    doc.heightOfString(c, { width: cols[i] - pad * 2 }))) + 10;
  const filled = rows.map((row) => [row.equipment, row.ipAddresses, row.remark]
    .map((cell) => (cell === undefined || cell === null ? "" : String(cell).trim())));
  const blanks = Math.max(IP_UTILIZATION.emptyRows - filled.length, 0);
  const allRows = [IP_UTILIZATION.columns, ...filled, ...Array(blanks).fill(["", "", ""])];

  allRows.forEach((cells, r) => {
    doc.font(r === 0 ? FONT.bold : FONT.regular).fontSize(8);
    const rowHeight = r === 0
      ? headerHeight
      : Math.max(18, ...cells.map((cell, i) => (cell ? doc.heightOfString(cell, { width: cols[i] - pad * 2 }) + 10 : 0)));
    ensureSpace(doc, rowHeight);
    y = doc.y;
    let x = MARGIN.left;
    cells.forEach((cell, i) => {
      doc.rect(x, y, cols[i], rowHeight).lineWidth(0.6).stroke(COLORS.border);
      if (cell) {
        doc.font(r === 0 ? FONT.bold : FONT.regular).fontSize(8).fillColor(COLORS.text)
          .text(cell, x + pad, y + 5, { width: cols[i] - pad * 2, align: i === 0 ? "left" : "center" });
      }
      x += cols[i];
    });
    doc.x = MARGIN.left;
    doc.y = y + rowHeight;
  });
  doc.y += 10;
};

module.exports = { drawIpJustificationTable, drawIpUtilizationTable };
