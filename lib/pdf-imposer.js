/**
 * Vector-preserving A4 invoice imposition engine using pdf-lib.
 * Supports:
 *   - 2up (Portrait A4 595.28 x 841.89 pt): 2 invoices per sheet + dashed horizontal cut line.
 *   - 4up (Landscape A4 841.89 x 595.28 pt): 4 invoices per sheet (2x2 grid) + dashed cross cut lines.
 */

const A4_SHORT = 595.28;
const A4_LONG = 841.89;

/**
 * Combines multiple PDF invoice byte arrays into a single print-ready A4 PDF.
 *
 * @param {object} pdfLibModule  The `pdf-lib` module (`globalThis.PDFLib` in browser or imported in Node).
 * @param {Array<{ bytes: Uint8Array, name?: string }>} pdfItems
 * @param {{ layout?: "2up" | "4up", drawCutLines?: boolean }} [options]
 * @returns {Promise<{ bytes: Uint8Array, inputPages: number, outputSheets: number }>}
 */
export async function imposeInvoicesToA4Pdf(pdfLibModule, pdfItems, options = {}) {
  const layout = options.layout === "4up" ? "4up" : "2up";
  const drawCutLines = options.drawCutLines !== false;
  const { PDFDocument, rgb } = pdfLibModule;

  const outDoc = await PDFDocument.create();
  const embeddedPages = [];

  for (const item of pdfItems) {
    if (!item?.bytes || item.bytes.length === 0) continue;
    const srcDoc = await PDFDocument.load(item.bytes, { ignoreEncryption: true });
    const srcPages = srcDoc.getPages();
    for (const srcPage of srcPages) {
      const embedded = await outDoc.embedPage(srcPage);
      embeddedPages.push(embedded);
    }
  }

  if (embeddedPages.length === 0) {
    throw new Error("No PDF pages available to impose.");
  }

  const is4Up = layout === "4up";
  const sheetW = is4Up ? A4_LONG : A4_SHORT;
  const sheetH = is4Up ? A4_SHORT : A4_LONG;
  const perSheet = is4Up ? 4 : 2;
  const margin = is4Up ? 18 : 24;

  // Define slots in PDF coordinate space (origin bottom-left)
  const slots = is4Up
    ? [
        { x: margin, y: sheetH / 2 + margin / 2, w: sheetW / 2 - margin * 1.5, h: sheetH / 2 - margin * 1.5 }, // top-left
        { x: sheetW / 2 + margin / 2, y: sheetH / 2 + margin / 2, w: sheetW / 2 - margin * 1.5, h: sheetH / 2 - margin * 1.5 }, // top-right
        { x: margin, y: margin, w: sheetW / 2 - margin * 1.5, h: sheetH / 2 - margin * 1.5 }, // bottom-left
        { x: sheetW / 2 + margin / 2, y: margin, w: sheetW / 2 - margin * 1.5, h: sheetH / 2 - margin * 1.5 }, // bottom-right
      ]
    : [
        { x: margin, y: sheetH / 2 + margin / 2, w: sheetW - margin * 2, h: sheetH / 2 - margin * 1.5 }, // top half
        { x: margin, y: margin, w: sheetW - margin * 2, h: sheetH / 2 - margin * 1.5 }, // bottom half
      ];

  let outputSheets = 0;
  for (let i = 0; i < embeddedPages.length; i += perSheet) {
    const page = outDoc.addPage([sheetW, sheetH]);
    outputSheets += 1;

    if (drawCutLines) {
      const cutColor = rgb(0.62, 0.65, 0.7);
      // Dashed horizontal center line
      page.drawLine({
        start: { x: 10, y: sheetH / 2 },
        end: { x: sheetW - 10, y: sheetH / 2 },
        thickness: 0.75,
        color: cutColor,
        dashArray: [5, 4],
      });
      if (is4Up) {
        // Dashed vertical center line
        page.drawLine({
          start: { x: sheetW / 2, y: 10 },
          end: { x: sheetW / 2, y: sheetH - 10 },
          thickness: 0.75,
          color: cutColor,
          dashArray: [5, 4],
        });
      }
    }

    for (let s = 0; s < perSheet; s++) {
      const emb = embeddedPages[i + s];
      if (!emb) break;
      const slot = slots[s];
      const scale = Math.min(slot.w / emb.width, slot.h / emb.height);
      const drawW = emb.width * scale;
      const drawH = emb.height * scale;
      const drawX = slot.x + (slot.w - drawW) / 2;
      const drawY = slot.y + (slot.h - drawH) / 2;
      page.drawPage(emb, { x: drawX, y: drawY, width: drawW, height: drawH });
    }
  }

  const outBytes = await outDoc.save();
  return {
    bytes: new Uint8Array(outBytes),
    inputPages: embeddedPages.length,
    outputSheets,
  };
}
