#!/usr/bin/env node
/**
 * Merge receipt PDFs and images (PNG/JPEG) into one indexed PDF receipt packet
 * for attaching to a single monthly Xero ACCPAY reimbursement bill.
 *
 * Usage:
 *   node scripts/merge-receipt-packet.mjs --output /tmp/Expenses-2026-12-Receipts.pdf --title "Expenses December 2026" file1.pdf file2.png ...
 *   node scripts/merge-receipt-packet.mjs --output /tmp/Expenses-2026-12-Receipts.pdf --manifest /tmp/manifest.json
 *
 * Manifest JSON format:
 *   {
 *     "title": "Expenses December 2026",
 *     "items": [
 *       { "file": "/tmp/a.pdf", "date": "2026-12-03", "vendor": "Amazon", "description": "USB-C Hub", "accountCode": "651", "amount": 79.99 },
 *       ...
 *     ]
 *   }
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export const XERO_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB Xero API limit
const PAGE_WIDTH = 612; // US Letter 8.5"
const PAGE_HEIGHT = 792; // US Letter 11"
const MARGIN = 40;

function sanitizeWinAnsi(value) {
  return String(value ?? "")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text, maxChars) {
  const clean = sanitizeWinAnsi(text);
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, Math.max(0, maxChars - 3)) + "...";
}

function formatMoney(amount) {
  if (amount == null || amount === "" || !Number.isFinite(Number(amount))) return "";
  return `$${Number(amount).toFixed(2)}`;
}

function detectFileType(filePath, bytes) {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "pdf";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpg";
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".png") return "png";
  if (ext === ".jpg" || ext === ".jpeg") return "jpg";
  throw new Error(
    `Unsupported receipt format for "${filePath}". Expected PDF, PNG, or JPEG.`
  );
}

function drawCoverPages(doc, { title, entries, font, boldFont }) {
  const rowsPerFirstPage = 32;
  const rowsPerNextPage = 38;
  const pages = [];

  let offset = 0;
  let pageIndex = 0;
  while (offset < entries.length || pageIndex === 0) {
    const cap = pageIndex === 0 ? rowsPerFirstPage : rowsPerNextPage;
    const slice = entries.slice(offset, offset + cap);
    offset += slice.length;

    const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);

    let y = PAGE_HEIGHT - MARGIN;

    if (pageIndex === 0) {
      page.drawText(sanitizeWinAnsi(title || "Expense Receipt Packet"), {
        x: MARGIN,
        y,
        size: 16,
        font: boldFont,
        color: rgb(0.1, 0.1, 0.1),
      });
      y -= 20;

      const totalAmount = entries.reduce(
        (sum, item) => (Number.isFinite(Number(item.amount)) ? sum + Number(item.amount) : sum),
        0
      );
      const hasAmounts = entries.some(
        (item) => item.amount != null && item.amount !== "" && Number.isFinite(Number(item.amount))
      );
      const totalPages = entries.reduce((sum, item) => sum + item.pageCount, 0);
      const summary = [
        `${entries.length} receipt${entries.length === 1 ? "" : "s"}`,
        `${totalPages} receipt page${totalPages === 1 ? "" : "s"}`,
        hasAmounts ? `Total: ${formatMoney(totalAmount)}` : null,
      ]
        .filter(Boolean)
        .join("  |  ");

      page.drawText(sanitizeWinAnsi(summary), {
        x: MARGIN,
        y,
        size: 10,
        font,
        color: rgb(0.35, 0.35, 0.35),
      });
      y -= 24;
    } else {
      page.drawText(sanitizeWinAnsi(`${title || "Expense Receipt Packet"} (continued)`), {
        x: MARGIN,
        y,
        size: 12,
        font: boldFont,
        color: rgb(0.2, 0.2, 0.2),
      });
      y -= 22;
    }

    // Table header
    const cols = {
      idx: MARGIN,
      date: MARGIN + 24,
      acct: MARGIN + 92,
      desc: MARGIN + 132,
      amt: MARGIN + 435,
      pg: MARGIN + 505,
    };

    page.drawText("#", { x: cols.idx, y, size: 9, font: boldFont });
    page.drawText("Date", { x: cols.date, y, size: 9, font: boldFont });
    page.drawText("Acct", { x: cols.acct, y, size: 9, font: boldFont });
    page.drawText("Vendor / Description", { x: cols.desc, y, size: 9, font: boldFont });
    page.drawText("Amount", { x: cols.amt, y, size: 9, font: boldFont });
    page.drawText("Pages", { x: cols.pg, y, size: 9, font: boldFont });

    y -= 6;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness: 0.75,
      color: rgb(0.6, 0.6, 0.6),
    });
    y -= 14;

    for (const item of slice) {
      const label = [item.vendor, item.description].filter(Boolean).join(" - ") || item.fileName;
      const pageRange =
        item.startPage === item.endPage
          ? `p.${item.startPage}`
          : `p.${item.startPage}-${item.endPage}`;

      page.drawText(String(item.index), { x: cols.idx, y, size: 8.5, font });
      page.drawText(truncate(item.date || "", 10), { x: cols.date, y, size: 8.5, font });
      page.drawText(truncate(item.accountCode || "", 6), { x: cols.acct, y, size: 8.5, font });
      page.drawText(truncate(label, 52), { x: cols.desc, y, size: 8.5, font });
      page.drawText(formatMoney(item.amount), { x: cols.amt, y, size: 8.5, font });
      page.drawText(pageRange, { x: cols.pg, y, size: 8.5, font });

      y -= 17;
    }

    pageIndex++;
  }

  return pages.length;
}

/**
 * Merge receipt PDFs/images into a single indexed PDF packet.
 *
 * @param {object} options
 * @param {Array<string|object>} options.items File paths or `{ file, date?, vendor?, description?, accountCode?, amount? }`
 * @param {string} options.outputPath Destination PDF path
 * @param {string} [options.title] Cover page title
 * @param {boolean} [options.includeCover=true] Include index cover page(s)
 * @param {number} [options.maxBytes=XERO_MAX_ATTACHMENT_BYTES] Max output size before throwing
 */
export async function mergeReceiptPacket({
  items,
  outputPath,
  title = "Expense Receipt Packet",
  includeCover = true,
  maxBytes = XERO_MAX_ATTACHMENT_BYTES,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("At least one receipt file is required to build a packet");
  }
  if (!outputPath || typeof outputPath !== "string") {
    throw new Error("outputPath is required");
  }

  const normalized = items.map((entry, i) => {
    const obj = typeof entry === "string" ? { file: entry } : entry;
    if (!obj || typeof obj.file !== "string" || !obj.file.trim()) {
      throw new Error(`items[${i}] is missing a valid file path`);
    }
    const resolved = path.resolve(obj.file);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Receipt file not found: ${resolved}`);
    }
    const bytes = fs.readFileSync(resolved);
    if (bytes.length === 0) {
      throw new Error(`Receipt file is empty: ${resolved}`);
    }
    const kind = detectFileType(resolved, bytes);
    return {
      index: i + 1,
      file: resolved,
      fileName: path.basename(resolved),
      bytes,
      kind,
      date: obj.date || "",
      vendor: obj.vendor || "",
      description: obj.description || "",
      accountCode: obj.accountCode != null ? String(obj.accountCode) : "",
      amount: obj.amount,
    };
  });

  // First assemble receipt pages into a body document so we know exact page counts
  const bodyDoc = await PDFDocument.create();
  const entries = [];
  let runningPage = 1;

  for (const item of normalized) {
    let pageCount = 0;

    if (item.kind === "pdf") {
      const srcDoc = await PDFDocument.load(item.bytes, { ignoreEncryption: true });
      const copiedPages = await bodyDoc.copyPages(srcDoc, srcDoc.getPageIndices());
      for (const page of copiedPages) {
        bodyDoc.addPage(page);
      }
      pageCount = copiedPages.length;
    } else {
      const image =
        item.kind === "png"
          ? await bodyDoc.embedPng(item.bytes)
          : await bodyDoc.embedJpg(item.bytes);

      const maxW = PAGE_WIDTH - MARGIN * 2;
      const maxH = PAGE_HEIGHT - MARGIN * 2;
      const scale = Math.min(maxW / image.width, maxH / image.height, 1);
      const drawW = image.width * scale;
      const drawH = image.height * scale;

      const page = bodyDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      page.drawImage(image, {
        x: (PAGE_WIDTH - drawW) / 2,
        y: (PAGE_HEIGHT - drawH) / 2,
        width: drawW,
        height: drawH,
      });
      pageCount = 1;
    }

    entries.push({
      index: item.index,
      file: item.file,
      fileName: item.fileName,
      date: item.date,
      vendor: item.vendor,
      description: item.description,
      accountCode: item.accountCode,
      amount: item.amount,
      pageCount,
      startPage: runningPage,
      endPage: runningPage + pageCount - 1,
    });
    runningPage += pageCount;
  }

  let finalDoc;
  let coverPageCount = 0;

  if (includeCover) {
    // Compute cover page count upfront so receipt page numbers include the cover offset
    const estimatedCoverPages =
      entries.length <= 32 ? 1 : 1 + Math.ceil((entries.length - 32) / 38);
    const shiftedEntries = entries.map((e) => ({
      ...e,
      startPage: e.startPage + estimatedCoverPages,
      endPage: e.endPage + estimatedCoverPages,
    }));

    finalDoc = await PDFDocument.create();
    const font = await finalDoc.embedFont(StandardFonts.Helvetica);
    const boldFont = await finalDoc.embedFont(StandardFonts.HelveticaBold);
    coverPageCount = drawCoverPages(finalDoc, {
      title,
      entries: shiftedEntries,
      font,
      boldFont,
    });

    const bodyPages = await finalDoc.copyPages(bodyDoc, bodyDoc.getPageIndices());
    for (const p of bodyPages) {
      finalDoc.addPage(p);
    }

    entries.splice(0, entries.length, ...shiftedEntries);
  } else {
    finalDoc = bodyDoc;
  }

  finalDoc.setTitle(sanitizeWinAnsi(title));
  let pdfBytes = await finalDoc.save({ useObjectStreams: true });

  const resolvedOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, pdfBytes);

  let compressed = false;
  if (pdfBytes.length > maxBytes && maxBytes >= 1024 * 1024) {
    const tmpCompressed = `${resolvedOut}.compressed.pdf`;
    try {
      execFileSync(
        "gs",
        [
          "-sDEVICE=pdfwrite",
          "-dCompatibilityLevel=1.4",
          "-dPDFSETTINGS=/ebook",
          "-dNOPAUSE",
          "-dQUIET",
          "-dBATCH",
          `-sOutputFile=${tmpCompressed}`,
          resolvedOut,
        ],
        { stdio: "ignore" }
      );
      const smaller = fs.readFileSync(tmpCompressed);
      if (smaller.length < pdfBytes.length) {
        fs.renameSync(tmpCompressed, resolvedOut);
        pdfBytes = smaller;
        compressed = true;
      } else {
        fs.unlinkSync(tmpCompressed);
      }
    } catch {
      if (fs.existsSync(tmpCompressed)) fs.unlinkSync(tmpCompressed);
    }
  }

  if (pdfBytes.length > maxBytes) {
    fs.unlinkSync(resolvedOut);
    const actualMb = (pdfBytes.length / (1024 * 1024)).toFixed(2);
    const limitMb = (maxBytes / (1024 * 1024)).toFixed(2);
    throw new Error(
      `Merged receipt packet is ${actualMb} MB, exceeding limit of ${limitMb} MB. Split into Part 1 / Part 2 packets.`
    );
  }

  return {
    outputPath: resolvedOut,
    receiptCount: entries.length,
    coverPageCount,
    totalPages: finalDoc.getPageCount(),
    sizeBytes: pdfBytes.length,
    compressed,
    entries: entries.map(({ index, fileName, pageCount, startPage, endPage }) => ({
      index,
      fileName,
      pageCount,
      startPage,
      endPage,
    })),
  };
}

function parseCliArgs(argv) {
  let outputPath = null;
  let title = null;
  let manifestPath = null;
  let includeCover = true;
  const files = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--output" || arg === "-o") {
      outputPath = argv[++i];
    } else if (arg === "--title" || arg === "-t") {
      title = argv[++i];
    } else if (arg === "--manifest" || arg === "-m") {
      manifestPath = argv[++i];
    } else if (arg === "--no-cover") {
      includeCover = false;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/merge-receipt-packet.mjs --output <out.pdf> [--title <title>] [--manifest <manifest.json>] [--no-cover] [receipt1.pdf receipt2.png ...]"
      );
      process.exit(0);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      files.push(arg);
    }
  }

  let items = files;
  if (manifestPath) {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(manifestPath), "utf8"));
    if (!title && manifest.title) title = manifest.title;
    const manifestItems = Array.isArray(manifest) ? manifest : manifest.items;
    if (!Array.isArray(manifestItems)) {
      throw new Error("Manifest JSON must be an array or an object with an items[] array");
    }
    items = [...manifestItems, ...files];
  }

  return {
    outputPath,
    title: title || "Expense Receipt Packet",
    includeCover,
    items,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = await mergeReceiptPacket(opts);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
