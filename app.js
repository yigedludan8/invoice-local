import { extractTextFromOfd } from "./lib/ofd-reader.js";
import {
  formatArchiveInvoiceName,
  markDuplicateInvoices,
  parseTextInvoice,
  parseXmlInvoice,
} from "./lib/invoice-parser.js";
import { buildInvoiceXlsx } from "./lib/xlsx-writer.js";
import { imposeInvoicesToA4Pdf } from "./lib/pdf-imposer.js";
import { createZipArchive } from "./lib/zip-writer.js";
import {
  BUY_URL,
  FREE_INVOICE_LIMIT,
  clearInvoiceLicense,
  getStoredInvoiceLicense,
  saveInvoiceLicense,
  verifyOfflineInvoiceKey,
} from "./lib/license.js";

let pdfjsLibPromise = null;
async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import("./vendor/pdf.min.mjs").then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = "./vendor/pdf.worker.min.mjs";
      return mod;
    });
  }
  return pdfjsLibPromise;
}

const state = {
  items: [], // Array<{ record, originalBytes, fileExt }>
  summary: { validCount: 0, duplicateCount: 0, totalWithoutTax: 0, totalTax: 0, totalAmount: 0 },
  isPro: false,
  license: null,
};

const els = {
  tierBadge: document.getElementById("tierBadge"),
  openLicenseBtn: document.getElementById("openLicenseBtn"),
  dropZone: document.getElementById("dropZone"),
  fileInput: document.getElementById("fileInput"),
  pickFilesBtn: document.getElementById("pickFilesBtn"),
  loadDemoBtn: document.getElementById("loadDemoBtn"),
  clearAllBtn: document.getElementById("clearAllBtn"),
  statusBar: document.getElementById("statusBar"),
  kpiTotalCount: document.getElementById("kpiTotalCount"),
  kpiDupCount: document.getElementById("kpiDupCount"),
  kpiNetTax: document.getElementById("kpiNetTax"),
  kpiTotalAmount: document.getElementById("kpiTotalAmount"),
  layoutSelect: document.getElementById("layoutSelect"),
  cutLinesChk: document.getElementById("cutLinesChk"),
  skipDuplicatesChk: document.getElementById("skipDuplicatesChk"),
  exportXlsxBtn: document.getElementById("exportXlsxBtn"),
  exportPdfBtn: document.getElementById("exportPdfBtn"),
  exportZipBtn: document.getElementById("exportZipBtn"),
  ledgerBody: document.getElementById("ledgerBody"),
  licenseModal: document.getElementById("licenseModal"),
  closeLicenseBtn: document.getElementById("closeLicenseBtn"),
  activeLicenseBox: document.getElementById("activeLicenseBox"),
  cdKeyInput: document.getElementById("cdKeyInput"),
  activateBtn: document.getElementById("activateBtn"),
  buyLinkBtn: document.getElementById("buyLinkBtn"),
  licenseMsg: document.getElementById("licenseMsg"),
  deactivateBtn: document.getElementById("deactivateBtn"),
};

function setStatus(msg) {
  if (!msg) {
    els.statusBar.classList.add("hidden");
    return;
  }
  els.statusBar.textContent = msg;
  els.statusBar.classList.remove("hidden");
}

function triggerDownload(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function renderLicenseUi() {
  if (state.isPro) {
    els.tierBadge.textContent = state.license?.plan === "QUARTERLY" ? "Pro 季卡" : "Pro 永久无限版";
    els.tierBadge.className = "badge badge-pro";
    els.openLicenseBtn.textContent = "授权详情";
    const expStr = state.license?.exp ? new Date(state.license.exp * 1000).toLocaleDateString("zh-CN") : "永久有效";
    els.activeLicenseBox.textContent = `已解锁 Pro（${state.license?.plan || "LIFETIME"} · 有效期：${expStr}）`;
    els.activeLicenseBox.classList.remove("hidden");
    els.deactivateBtn.classList.remove("hidden");
  } else {
    els.tierBadge.textContent = `免费体验版（限 ${FREE_INVOICE_LIMIT} 张）`;
    els.tierBadge.className = "badge badge-free";
    els.openLicenseBtn.textContent = "激活 Pro 无限版";
    els.activeLicenseBox.classList.add("hidden");
    els.deactivateBtn.classList.add("hidden");
  }
}

function recomputeAndRender() {
  const rawRecords = state.items.map((x) => x.record);
  const res = markDuplicateInvoices(rawRecords);
  state.summary = res;
  res.records.forEach((rec, i) => {
    state.items[i].record = rec;
  });

  els.kpiTotalCount.textContent = `${state.items.length} 张`;
  els.kpiDupCount.textContent = `${res.duplicateCount} 张`;
  els.kpiNetTax.textContent = `¥${res.totalWithoutTax.toFixed(2)} / ¥${res.totalTax.toFixed(2)}`;
  els.kpiTotalAmount.textContent = `¥${res.totalAmount.toFixed(2)}`;
  els.clearAllBtn.classList.toggle("hidden", state.items.length === 0);

  els.ledgerBody.textContent = "";
  if (state.items.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 10;
    td.className = "empty-cell";
    td.textContent = "还没有导入发票。拖拽文件到上方区域，或点击「🧪 加载 6 张示例数电票体验」立即测试！";
    tr.appendChild(td);
    els.ledgerBody.appendChild(tr);
    return;
  }

  state.items.forEach((item, idx) => {
    const r = item.record;
    const tr = document.createElement("tr");
    if (r.isDuplicate) tr.className = "row-dup";

    const tdIdx = document.createElement("td");
    tdIdx.textContent = String(idx + 1);

    const tdStatus = document.createElement("td");
    const st = document.createElement("span");
    st.className = `tag ${r.isDuplicate ? "tag-dup" : "tag-ok"}`;
    st.textContent = r.isDuplicate ? "重复" : "有效";
    tdStatus.appendChild(st);

    const tdFmt = document.createElement("td");
    const fmtTag = document.createElement("span");
    fmtTag.className = "tag tag-fmt";
    fmtTag.textContent = r.format;
    tdFmt.appendChild(fmtTag);

    const makeInputCell = (field, type = "text", minWidth = "96px") => {
      const td = document.createElement("td");
      const inp = document.createElement("input");
      inp.className = "cell-input";
      inp.type = type;
      inp.style.minWidth = minWidth;
      inp.value = r[field] ?? "";
      inp.addEventListener("change", () => {
        state.items[idx].record[field] = type === "number" ? Number(inp.value) || 0 : inp.value.trim();
        recomputeAndRender();
      });
      td.appendChild(inp);
      return td;
    };

    const tdDel = document.createElement("td");
    const delBtn = document.createElement("button");
    delBtn.className = "btn-link danger";
    delBtn.type = "button";
    delBtn.textContent = "移除";
    delBtn.addEventListener("click", () => {
      state.items.splice(idx, 1);
      recomputeAndRender();
    });
    tdDel.appendChild(delBtn);

    tr.append(
      tdIdx,
      tdStatus,
      tdFmt,
      makeInputCell("issueDate", "text", "96px"),
      makeInputCell("invoiceNumber", "text", "158px"),
      makeInputCell("sellerName", "text", "150px"),
      makeInputCell("amountWithoutTax", "number", "82px"),
      makeInputCell("taxAmount", "number", "70px"),
      makeInputCell("totalAmount", "number", "86px"),
      tdDel
    );
    els.ledgerBody.appendChild(tr);
  });
}

async function extractTextFromPdf(bytes) {
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await loadingTask.promise;
  let allText = "";
  for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    allText += " " + tc.items.map((it) => it.str || "").join(" ");
  }
  return allText;
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  setStatus(`正在本地解析 ${files.length} 个发票文件...`);
  let ok = 0;
  for (const file of files) {
    const name = file.name || "invoice";
    const ext = (name.split(".").pop() || "").toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      let record;
      if (ext === "xml") {
        const xmlText = new TextDecoder("utf-8").decode(bytes);
        record = parseXmlInvoice(xmlText, name);
      } else if (ext === "ofd") {
        const ofd = await extractTextFromOfd(bytes);
        const xmlCandidate = ofd.xmlSnippets.find((s) => /InvoiceNumber|Fphm|TotalTax/i.test(s));
        record = xmlCandidate ? { ...parseXmlInvoice(xmlCandidate, name), format: "OFD" } : parseTextInvoice(ofd.text, name, "OFD");
      } else if (ext === "pdf") {
        const text = await extractTextFromPdf(bytes);
        record = parseTextInvoice(text, name, "PDF");
      } else {
        continue;
      }
      state.items.push({ record, originalBytes: bytes, fileExt: ext });
      ok += 1;
    } catch (err) {
      state.items.push({
        record: {
          fileName: name,
          format: ext.toUpperCase() || "FILE",
          invoiceType: "待手动确认",
          invoiceNumber: "",
          issueDate: "",
          sellerName: `解析异常(${err?.message || "请核对"})`,
          buyerName: "",
          amountWithoutTax: 0,
          taxAmount: 0,
          totalAmount: 0,
        },
        originalBytes: bytes,
        fileExt: ext || "pdf",
      });
    }
  }
  recomputeAndRender();
  setStatus(`本地解析完成！新增 ${ok} 个文件（共 ${state.items.length} 张，重复 ${state.summary.duplicateCount} 张）。`);
}

function getExportItems() {
  const skipDup = els.skipDuplicatesChk.checked;
  return skipDup ? state.items.filter((x) => !x.record.isDuplicate) : state.items.slice();
}

function enforceProLimit(count) {
  if (!state.isPro && count > FREE_INVOICE_LIMIT) {
    els.licenseModal.classList.remove("hidden");
    els.licenseMsg.className = "status-msg err";
    els.licenseMsg.textContent = `免费版单次限导出 ${FREE_INVOICE_LIMIT} 张（当前 ${count} 张），请输入 INV1- 激活码解锁无限批量。`;
    return false;
  }
  return true;
}

async function generateDemoPdf(label, invNo, dateStr, totalAmt) {
  const { PDFDocument, rgb, StandardFonts } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 396]); // Standard Chinese A5-ish e-invoice aspect
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);

  page.drawRectangle({
    x: 18,
    y: 18,
    width: 559,
    height: 360,
    borderColor: rgb(0.55, 0.22, 0.18),
    borderWidth: 1.5,
  });
  page.drawText("E-INVOICE DEMO (LOCAL OFFLINE)", { x: 155, y: 342, size: 17, font, color: rgb(0.65, 0.18, 0.15) });
  page.drawLine({ start: { x: 140, y: 332 }, end: { x: 455, y: 332 }, thickness: 1.2, color: rgb(0.65, 0.18, 0.15) });
  page.drawText(`Invoice No: ${invNo}`, { x: 42, y: 292, size: 13, font: regular, color: rgb(0.1, 0.1, 0.1) });
  page.drawText(`Issue Date: ${dateStr}`, { x: 42, y: 266, size: 13, font: regular, color: rgb(0.1, 0.1, 0.1) });
  page.drawText(`Merchant:   ${label}`, { x: 42, y: 230, size: 13, font, color: rgb(0.12, 0.18, 0.25) });
  page.drawText(`Total (CNY): ${totalAmt.toFixed(2)}`, { x: 42, y: 175, size: 18, font, color: rgb(0.06, 0.46, 0.43) });
  page.drawText("Generated locally by InvoiceLocal for testing A4 2-up / 4-up print layout.", { x: 42, y: 52, size: 10, font: regular, color: rgb(0.45, 0.48, 0.52) });

  return new Uint8Array(await doc.save());
}

async function handleLoadDemo() {
  setStatus("正在生成 6 张示例数电票（含 1 张重复票）...");
  const samples = [
    { name: "高铁差旅_京沪.pdf", no: "26112000000010002001", date: "2026-12-03", seller: "中国铁路北京局集团有限公司", ascii: "China Railway Travel Ticket", net: 507.34, tax: 45.66, total: 553.0 },
    { name: "云服务账单.pdf", no: "26112000000010002002", date: "2026-12-08", seller: "阿里云计算有限公司", ascii: "Alibaba Cloud Computing Co.", net: 282.08, tax: 16.92, total: 299.0 },
    { name: "餐饮招待费.pdf", no: "26112000000010002003", date: "2026-12-12", seller: "北京眉州东坡餐饮管理有限公司", ascii: "Dining Receipt Demo", net: 347.17, tax: 20.83, total: 368.0 },
    { name: "办公耗材.pdf", no: "26112000000010002004", date: "2026-12-15", seller: "京东商城世纪信息技术有限公司", ascii: "JD Office Supplies Demo", net: 176.11, tax: 22.89, total: 199.0 },
    { name: "打车行程票.pdf", no: "26112000000010002005", date: "2026-12-21", seller: "滴滴出行科技有限公司", ascii: "DiDi Ride Receipt Demo", net: 85.44, tax: 2.56, total: 88.0 },
    { name: "办公耗材_重复上传.pdf", no: "26112000000010002004", date: "2026-12-15", seller: "京东商城世纪信息技术有限公司", ascii: "JD Office Supplies (DUP)", net: 176.11, tax: 22.89, total: 199.0 },
  ];

  state.items = [];
  for (const s of samples) {
    const pdfBytes = await generateDemoPdf(s.ascii, s.no, s.date, s.total);
    state.items.push({
      record: {
        fileName: s.name,
        format: "PDF",
        invoiceType: "电子普通发票",
        invoiceNumber: s.no,
        issueDate: s.date,
        sellerName: s.seller,
        buyerName: "演示报销公司",
        amountWithoutTax: s.net,
        taxAmount: s.tax,
        totalAmount: s.total,
      },
      originalBytes: pdfBytes,
      fileExt: "pdf",
    });
  }
  recomputeAndRender();
  setStatus("已加载 6 张示例数电票（自动标黄 1 张重复票）。点击导出即可体验 Excel 台账与 A4 拼版 PDF！");
}

function handleExportXlsx() {
  const list = getExportItems();
  if (list.length === 0) return setStatus("请先导入发票或加载示例数据。");
  if (!enforceProLimit(list.length)) return;

  const summary = markDuplicateInvoices(list.map((x) => x.record));
  const bytes = buildInvoiceXlsx(summary, summary.records);
  triggerDownload(
    bytes,
    `报销发票汇总台账_${summary.validCount}张_${new Date().toISOString().slice(0, 10)}.xlsx`,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  setStatus(`已导出标准双 Sheet Excel 台账（${summary.records.length} 张，有效合计 ¥${summary.totalAmount.toFixed(2)}）。`);
}

async function handleExportPdf() {
  const list = getExportItems().filter((x) => x.fileExt === "pdf" && x.originalBytes?.length > 0);
  if (list.length === 0) return setStatus("当前没有可拼版的 PDF 发票文件（XML/OFD 请导出 Excel 台账或打包 ZIP）。");
  if (!enforceProLimit(list.length)) return;

  const layout = els.layoutSelect.value;
  const drawCutLines = els.cutLinesChk.checked;
  setStatus(`正在本地矢量拼版 ${list.length} 张 PDF...`);
  try {
    const out = await imposeInvoicesToA4Pdf(globalThis.PDFLib, list.map((x) => ({ bytes: x.originalBytes, name: x.record.fileName })), {
      layout,
      drawCutLines,
    });
    triggerDownload(out.bytes, `发票A4_${layout === "4up" ? "四合一" : "二合一"}_${out.inputPages}张_${out.outputSheets}页.pdf`, "application/pdf");
    setStatus(`拼版完成！${out.inputPages} 张发票已合成为 ${out.outputSheets} 页高清 A4 矢量打印 PDF。`);
  } catch (err) {
    setStatus(`拼版失败：${err?.message || err}`);
  }
}

function handleExportZip() {
  const list = getExportItems();
  if (list.length === 0) return setStatus("请先导入发票或加载示例数据。");
  if (!enforceProLimit(list.length)) return;

  const used = new Set();
  const files = list.map((item, i) => ({
    name: formatArchiveInvoiceName(item.record, item.fileExt || "pdf", i + 1, used),
    data: item.originalBytes,
  }));
  const zipBytes = createZipArchive(files);
  triggerDownload(zipBytes, `发票规范归档_${files.length}张.zip`, "application/zip");
  setStatus(`已按「日期_销售方_金额_票号」规范重命名并打包 ${files.length} 张发票 ZIP。`);
}

function bindEvents() {
  els.pickFilesBtn.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  });

  ["dragenter", "dragover"].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.dropZone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    els.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.dropZone.classList.remove("drag-over");
    });
  });
  els.dropZone.addEventListener("drop", (e) => handleFiles(e.dataTransfer?.files));

  els.loadDemoBtn.addEventListener("click", handleLoadDemo);
  els.clearAllBtn.addEventListener("click", () => {
    state.items = [];
    recomputeAndRender();
    setStatus("");
  });

  els.exportXlsxBtn.addEventListener("click", handleExportXlsx);
  els.exportPdfBtn.addEventListener("click", handleExportPdf);
  els.exportZipBtn.addEventListener("click", handleExportZip);

  els.openLicenseBtn.addEventListener("click", () => els.licenseModal.classList.remove("hidden"));
  els.closeLicenseBtn.addEventListener("click", () => els.licenseModal.classList.add("hidden"));
  els.licenseModal.addEventListener("click", (e) => {
    if (e.target === els.licenseModal) els.licenseModal.classList.add("hidden");
  });

  els.activateBtn.addEventListener("click", async () => {
    const key = els.cdKeyInput.value.trim();
    const res = await verifyOfflineInvoiceKey(key);
    if (!res.valid) {
      const msgMap = {
        INVALID_PREFIX: "激活码格式错误，应以 INV1- 开头。",
        SIGNATURE_MISMATCH: "激活码签名校验失败，请检查是否复制完整。",
        EXPIRED: "该激活码已过期，请续费或更换永久版。",
      };
      els.licenseMsg.className = "status-msg err";
      els.licenseMsg.textContent = msgMap[res.reason] || `激活失败：${res.reason}`;
      return;
    }
    saveInvoiceLicense(res.license);
    state.isPro = true;
    state.license = res.license;
    renderLicenseUi();
    els.licenseMsg.className = "status-msg ok";
    els.licenseMsg.textContent = "激活成功！已永久解锁无限张汇总、A4 拼版与重命名打包。";
    els.cdKeyInput.value = "";
  });

  els.deactivateBtn.addEventListener("click", () => {
    clearInvoiceLicense();
    state.isPro = false;
    state.license = null;
    renderLicenseUi();
    els.licenseMsg.className = "status-msg";
    els.licenseMsg.textContent = "已移除当前设备授权。";
  });
}

async function init() {
  if (BUY_URL) {
    els.buyLinkBtn.href = BUY_URL;
    els.buyLinkBtn.classList.remove("hidden");
  }
  bindEvents();
  const stored = await getStoredInvoiceLicense();
  state.isPro = stored.isPro;
  state.license = stored.license;
  renderLicenseUi();
  recomputeAndRender();
}

init();
