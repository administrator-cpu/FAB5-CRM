const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");

/**
 * Writes text on a line recorded when the PDF was generated (pdfLayout signRow's fieldLines), e.g. the
 * signing date on the Date line of a signed copy.
 * @param {Buffer} pdf
 * @param {{page: number, x: number, y: number, width: number}} line - 1-based page; points from the top-left, y = the line
 * @param {string} text
 * @returns {Promise<Buffer|null>} the stamped PDF, or null when the page isn't there
 */
const writeOnLine = async (pdf, line, text) => {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const page = doc.getPages()[line.page - 1];
  if (!page) return null;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = 9;
  page.drawText(text, {
    x: line.x + 4,
    // pdf-lib measures from the bottom: sit the text just above the line.
    y: page.getHeight() - line.y + 2,
    size,
    font,
    color: rgb(0.12, 0.12, 0.12),
    maxWidth: line.width - 8,
  });
  return Buffer.from(await doc.save());
};

module.exports = { writeOnLine };
