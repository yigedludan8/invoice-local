/**
 * Zero-dependency multi-sheet .xlsx (OOXML) generator built on zip-writer.js.
 * Produces real Excel/WPS workbooks with:
 *   - Sheet 1: 报销汇总 (KPI summary & totals)
 *   - Sheet 2: 发票明细台账 (inline strings + numeric currency cells so SUM() works natively)
 */

import { createZipArchive } from "./zip-writer.js";

const textEncoder = new TextEncoder();

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetter(zeroBasedCol) {
  let col = "";
  let n = zeroBasedCol;
  while (n >= 0) {
    col = String.fromCharCode((n % 26) + 65) + col;
    n = Math.floor(n / 26) - 1;
  }
  return col;
}

function cellXml(rowIdx1, colIdx0, val, { styleIdx = 0, isNumber = false } = {}) {
  const ref = `${colLetter(colIdx0)}${rowIdx1}`;
  if (isNumber && Number.isFinite(Number(val))) {
    return `<c r="${ref}" s="${styleIdx}" t="n"><v>${Number(val).toFixed(2)}</v></c>`;
  }
  return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
}

function buildWorksheetXml(rows, colWidths = []) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join("")}</cols>`
    : "";

  const rowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const cells = row
        .map((cell, cIdx) => {
          if (cell && typeof cell === "object" && !Array.isArray(cell)) {
            return cellXml(rowNum, cIdx, cell.v, { styleIdx: cell.s ?? 0, isNumber: Boolean(cell.n) });
          }
          return cellXml(rowNum, cIdx, cell);
        })
        .join("");
      return `<row r="${rowNum}">${cells}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

/**
 * Generates a binary .xlsx workbook (Uint8Array) from parsed invoice summary + records.
 *
 * @param {{ validCount: number, duplicateCount: number, totalWithoutTax: number, totalTax: number, totalAmount: number }} summary
 * @param {Array<object>} records
 * @returns {Uint8Array}
 */
export function buildInvoiceXlsx(summary, records) {
  const generatedDate = new Date().toISOString().slice(0, 10);

  const sheet1Rows = [
    [{ v: "票小助 InvoiceLocal — 报销汇总表", s: 1 }, { v: "", s: 1 }],
    ["导出日期", generatedDate],
    ["原始导入张数", { v: records.length, n: false, s: 0 }],
    ["有效发票张数（已去重）", { v: summary.validCount, n: false, s: 0 }],
    ["重复发票张数", { v: summary.duplicateCount, n: false, s: 0 }],
    ["不含税金额合计 (元)", { v: summary.totalWithoutTax, n: true, s: 2 }],
    ["税额合计 (元)", { v: summary.totalTax, n: true, s: 2 }],
    ["价税合计总金额 (元)", { v: summary.totalAmount, n: true, s: 2 }],
    ["", ""],
    ["隐私声明", "本表由纯本地离线工具生成，所有发票数据未上传至任何服务器。"],
  ];

  const headerRow = [
    "序号",
    "状态",
    "开票日期",
    "发票类型",
    "发票号码",
    "销售方名称",
    "购买方名称",
    "不含税金额(元)",
    "税额(元)",
    "价税合计(元)",
    "原始文件名",
    "重复备注",
  ].map((label) => ({ v: label, s: 1 }));

  const detailRows = [headerRow];
  records.forEach((rec, i) => {
    detailRows.push([
      String(i + 1),
      rec.isDuplicate ? "重复" : "有效",
      rec.issueDate || "",
      rec.invoiceType || "",
      rec.invoiceNumber || "",
      rec.sellerName || "",
      rec.buyerName || "",
      { v: Number(rec.amountWithoutTax || 0), n: true, s: 2 },
      { v: Number(rec.taxAmount || 0), n: true, s: 2 },
      { v: Number(rec.totalAmount || 0), n: true, s: 2 },
      rec.fileName || "",
      rec.isDuplicate ? `与 ${rec.duplicateOf} 重复` : "",
    ]);
  });

  // Totals footer row
  detailRows.push([
    "",
    { v: "有效合计", s: 1 },
    "",
    "",
    "",
    "",
    "",
    { v: Number(summary.totalWithoutTax || 0), n: true, s: 2 },
    { v: Number(summary.totalTax || 0), n: true, s: 2 },
    { v: Number(summary.totalAmount || 0), n: true, s: 2 },
    "",
    "",
  ]);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="报销汇总" sheetId="1" r:id="rId1"/>
    <sheet name="发票明细台账" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Arial"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

  const sheet1Xml = buildWorksheetXml(sheet1Rows, [28, 30]);
  const sheet2Xml = buildWorksheetXml(detailRows, [7, 8, 13, 16, 24, 30, 30, 15, 13, 15, 28, 26]);

  return createZipArchive([
    { name: "[Content_Types].xml", data: textEncoder.encode(contentTypesXml) },
    { name: "_rels/.rels", data: textEncoder.encode(rootRelsXml) },
    { name: "xl/workbook.xml", data: textEncoder.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: textEncoder.encode(workbookRelsXml) },
    { name: "xl/styles.xml", data: textEncoder.encode(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: textEncoder.encode(sheet1Xml) },
    { name: "xl/worksheets/sheet2.xml", data: textEncoder.encode(sheet2Xml) },
  ]);
}
