/**
 * Chinese E-Invoice (数电票 / VAT PDF / XML / OFD) parser, duplicate detector,
 * and archive filename formatter. Pure ES module, zero dependencies.
 */

function toNumber(raw) {
  if (raw === undefined || raw === null || raw === "") return 0;
  const cleaned = String(raw).replace(/[¥￥,\s元]/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function normalizeDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  }
  const compact = s.match(/(20\d{2})(\d{2})(\d{2})/);
  if (compact) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }
  return "";
}

function pickXmlTag(xml, tagNames) {
  for (const tag of tagNames) {
    const re = new RegExp(`<(?:\\w+:)?${tag}[^>]*>\\s*([^<]{1,200})\\s*<\\/(?:\\w+:)?${tag}>`, "i");
    const m = xml.match(re);
    if (m && m[1].trim()) return m[1].trim();
  }
  return "";
}

function sanitizeFilenameSegment(val, maxLen = 40) {
  return String(val || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, "_")
    .replace(/^[._\s]+|[._\s]+$/g, "")
    .slice(0, maxLen)
    .replace(/[._]+$/g, "");
}

/**
 * Parse structured Chinese 数电票 / VAT XML invoice content.
 *
 * @param {string} xmlText
 * @param {string} fileName
 */
export function parseXmlInvoice(xmlText, fileName = "invoice.xml") {
  const xml = String(xmlText || "");
  const invoiceNumber = pickXmlTag(xml, [
    "InvoiceNumber",
    "EiId",
    "Fphm",
    "InvNo",
    "InvoiceNo",
  ]);
  const issueRaw = pickXmlTag(xml, ["IssueTime", "Kprq", "IssueDate", "InvoiceDate"]);
  const issueDate = normalizeDate(issueRaw);
  const sellerName = pickXmlTag(xml, ["SellerName", "Xsfmc", "Seller", "XsfMc"]);
  const buyerName = pickXmlTag(xml, ["BuyerName", "Gmfmc", "Buyer", "GmfMc"]);
  const totalAmount = toNumber(
    pickXmlTag(xml, [
      "TotalTax-includedAmount",
      "TotalTaxIncludedAmount",
      "Jshj",
      "TotalAmount",
      "AmountInFigures",
    ])
  );
  const taxAmount = toNumber(
    pickXmlTag(xml, ["TotalTaxAm", "TotalTaxAmount", "Hjse", "TaxAmount"])
  );
  let amountWithoutTax = toNumber(
    pickXmlTag(xml, ["TotalAmWithoutTax", "TotalAmountWithoutTax", "Hjje", "AmountWithoutTax"])
  );
  if (!amountWithoutTax && totalAmount > 0) {
    amountWithoutTax = Math.round((totalAmount - taxAmount) * 100) / 100;
  }
  const invoiceType = pickXmlTag(xml, ["InvoiceType", "GeneralOrSpecialVAT", "Fplx", "Title"]) || "电子发票";

  return {
    fileName,
    format: "XML",
    invoiceType,
    invoiceNumber,
    issueDate,
    sellerName,
    buyerName,
    amountWithoutTax,
    taxAmount,
    totalAmount,
    isDuplicate: false,
    duplicateOf: "",
  };
}

/**
 * Parse Chinese e-invoice extracted text (from PDF or OFD).
 *
 * @param {string} rawText
 * @param {string} fileName
 * @param {"PDF" | "OFD"} [format="PDF"]
 */
export function parseTextInvoice(rawText, fileName = "invoice.pdf", format = "PDF") {
  const text = String(rawText || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ");

  // Invoice number: prefer 20-digit 数电票, fallback to labeled 8-digit 传统增值税发票号
  let invoiceNumber = "";
  const labeled20 = text.match(/(?:发票号码|电子发票号码|票\s*号)[^\d]{0,10}(\d{20})/);
  const bare20 = text.match(/\b(2[3-9]\d{18})\b/);
  const labeled8 = text.match(/(?:发票号码|票\s*号)[^\d]{0,10}(\d{8})/);
  if (labeled20) invoiceNumber = labeled20[1];
  else if (bare20) invoiceNumber = bare20[1];
  else if (labeled8) invoiceNumber = labeled8[1];

  // Issue date
  const dateMatch =
    text.match(/开票日期[^\d]{0,10}(20\d{2}\s*[年\-/.]\s*\d{1,2}\s*[月\-/.]\s*\d{1,2})/) ||
    text.match(/(20\d{2}\s*年\s*\d{1,2}\s*月\s*\d{1,2})/);
  const issueDate = dateMatch ? normalizeDate(dateMatch[1]) : "";

  // Seller & Buyer names
  const sellerMatch = text.match(/(?:销售方(?:信息)?|销方)[^名]{0,25}名\s*称[：:\s]+([^\s]{2,48})/);
  const buyerMatch = text.match(/(?:购买方(?:信息)?|购方)[^名]{0,25}名\s*称[：:\s]+([^\s]{2,48})/);
  const sellerName = sellerMatch ? sellerMatch[1].replace(/统一社会信用代码.*$/, "").trim() : "";
  const buyerName = buyerMatch ? buyerMatch[1].replace(/统一社会信用代码.*$/, "").trim() : "";

  // Total amount (价税合计 / 小写)
  let totalAmount = 0;
  const lowerMatch = text.match(/(?:小\s*写|价税合计)[^¥￥\d]{0,18}[¥￥]?\s*([\d,]+\.\d{2})/);
  if (lowerMatch) {
    totalAmount = toNumber(lowerMatch[1]);
  } else {
    const currencyMatches = [...text.matchAll(/[¥￥]\s*([\d,]+\.\d{2})/g)].map((m) => toNumber(m[1]));
    if (currencyMatches.length > 0) {
      totalAmount = Math.max(...currencyMatches);
    }
  }

  // Amount without tax & Tax amount (合 计 ¥xx.xx ¥yy.yy)
  let amountWithoutTax = 0;
  let taxAmount = 0;
  const sumRow = text.match(/合\s*计[^¥￥\d]{0,10}[¥￥]?\s*([\d,]+\.\d{2})\s+[¥￥]?\s*([\d,]+\.\d{2})/);
  if (sumRow) {
    amountWithoutTax = toNumber(sumRow[1]);
    taxAmount = toNumber(sumRow[2]);
    if (!totalAmount) {
      totalAmount = Math.round((amountWithoutTax + taxAmount) * 100) / 100;
    }
  } else {
    const taxOnly = text.match(/税\s*额[：:\s]*[¥￥]?\s*([\d,]+\.\d{2})/);
    if (taxOnly) taxAmount = toNumber(taxOnly[1]);
    if (totalAmount > 0) {
      amountWithoutTax = Math.round((totalAmount - taxAmount) * 100) / 100;
    }
  }

  let invoiceType = "电子普通发票";
  if (/专用发票/.test(text)) invoiceType = "增值税专用发票";
  else if (/铁路电子客票|电子客票/.test(text)) invoiceType = "铁路电子客票";
  else if (/航空运输电子客票/.test(text)) invoiceType = "航空电子客票";

  return {
    fileName,
    format,
    invoiceType,
    invoiceNumber,
    issueDate,
    sellerName,
    buyerName,
    amountWithoutTax,
    taxAmount,
    totalAmount,
    isDuplicate: false,
    duplicateOf: "",
  };
}

/**
 * Marks duplicate invoices and computes accurate financial totals (excluding duplicates).
 *
 * @param {Array<object>} records
 */
export function markDuplicateInvoices(records) {
  const seen = new Map();
  let duplicateCount = 0;
  let validCount = 0;
  let totalAmount = 0;
  let totalTax = 0;
  let totalWithoutTax = 0;

  const updated = records.map((rec) => {
    const amt = toNumber(rec.totalAmount);
    const tax = toNumber(rec.taxAmount);
    const net = toNumber(rec.amountWithoutTax) || Math.round((amt - tax) * 100) / 100;

    const dedupeKey = rec.invoiceNumber
      ? `NO:${String(rec.invoiceNumber).trim()}`
      : amt > 0 || rec.sellerName
        ? `FALLBACK:${rec.issueDate || ""}|${amt.toFixed(2)}|${rec.sellerName || ""}`
        : "";

    let isDuplicate = false;
    let duplicateOf = "";
    if (dedupeKey) {
      if (seen.has(dedupeKey)) {
        isDuplicate = true;
        duplicateOf = seen.get(dedupeKey);
        duplicateCount += 1;
      } else {
        seen.set(dedupeKey, rec.fileName || rec.invoiceNumber || "前序记录");
      }
    }

    if (!isDuplicate) {
      validCount += 1;
      totalAmount += amt;
      totalTax += tax;
      totalWithoutTax += net;
    }

    return {
      ...rec,
      totalAmount: amt,
      taxAmount: tax,
      amountWithoutTax: net,
      isDuplicate,
      duplicateOf,
    };
  });

  return {
    records: updated,
    duplicateCount,
    validCount,
    totalAmount: Math.round(totalAmount * 100) / 100,
    totalTax: Math.round(totalTax * 100) / 100,
    totalWithoutTax: Math.round(totalWithoutTax * 100) / 100,
  };
}

/**
 * Formats a clean archived invoice filename: 日期_销售方_金额元_票号.ext
 */
export function formatArchiveInvoiceName(record, ext = "pdf", index = 1, usedSet = new Set()) {
  const safeExt = String(ext || "pdf").toLowerCase().replace(/^\.+/, "");
  const datePart = record.issueDate || "未知日期";
  const sellerPart = sanitizeFilenameSegment(record.sellerName || "未知商户", 26) || "未知商户";
  const amountPart = `${(toNumber(record.totalAmount)).toFixed(2)}元`;
  const noPart = sanitizeFilenameSegment(record.invoiceNumber || String(index).padStart(3, "0"), 24);
  const base = `${datePart}_${sellerPart}_${amountPart}_${noPart}`;

  let candidate = `${base}.${safeExt}`;
  let dup = 2;
  while (usedSet.has(candidate.toLowerCase())) {
    candidate = `${base}_${dup}.${safeExt}`;
    dup += 1;
  }
  usedSet.add(candidate.toLowerCase());
  return candidate;
}
