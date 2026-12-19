import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { mergeReceiptPacket } from "./merge-receipt-packet.mjs";

// Minimal valid 1x1 red PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64"
);

async function makeSamplePdf(filePath, pageCount = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 600]);
    page.drawText(`Receipt page ${i + 1}`, { x: 40, y: 540, size: 14 });
  }
  writeFileSync(filePath, await doc.save());
}

test("mergeReceiptPacket combines multi-page PDFs and PNG images with an index cover page", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-packet-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pdfA = join(dir, "amazon.pdf");
  const pngB = join(dir, "coffee.png");
  const out = join(dir, "Expenses-2026-12-Receipts.pdf");

  await makeSamplePdf(pdfA, 2);
  writeFileSync(pngB, TINY_PNG);

  const result = await mergeReceiptPacket({
    title: "Expenses December 2026",
    outputPath: out,
    items: [
      {
        file: pdfA,
        date: "2026-12-03",
        vendor: "Amazon",
        description: "USB-C Hub",
        accountCode: "651",
        amount: 79.99,
      },
      {
        file: pngB,
        date: "2026-12-05",
        vendor: "Cafe",
        description: "Client coffee",
        accountCode: "620",
        amount: 12.5,
      },
    ],
  });

  assert.equal(result.receiptCount, 2);
  assert.equal(result.coverPageCount, 1);
  assert.equal(result.totalPages, 4); // 1 cover + 2 pdf + 1 png
  assert.deepEqual(
    result.entries.map((e) => [e.startPage, e.endPage]),
    [
      [2, 3],
      [4, 4],
    ]
  );

  const loaded = await PDFDocument.load(readFileSync(out));
  assert.equal(loaded.getPageCount(), 4);
});

test("mergeReceiptPacket works without a cover page when includeCover is false", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-packet-nocover-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pdfA = join(dir, "one.pdf");
  const out = join(dir, "out.pdf");
  await makeSamplePdf(pdfA, 1);

  const result = await mergeReceiptPacket({
    items: [pdfA],
    outputPath: out,
    includeCover: false,
  });

  assert.equal(result.coverPageCount, 0);
  assert.equal(result.totalPages, 1);
  assert.equal(result.entries[0].startPage, 1);
});

test("mergeReceiptPacket rejects packets exceeding maxBytes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-packet-size-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pdfA = join(dir, "one.pdf");
  const out = join(dir, "too-big.pdf");
  await makeSamplePdf(pdfA, 1);

  await assert.rejects(
    () =>
      mergeReceiptPacket({
        items: [pdfA],
        outputPath: out,
        maxBytes: 100,
      }),
    /exceeding limit/
  );
});

test("mergeReceiptPacket rejects unsupported file types and missing files", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-packet-bad-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const txt = join(dir, "notes.txt");
  writeFileSync(txt, "plain text receipt");

  await assert.rejects(
    () => mergeReceiptPacket({ items: [txt], outputPath: join(dir, "out.pdf") }),
    /Unsupported receipt format/
  );

  await assert.rejects(
    () =>
      mergeReceiptPacket({
        items: [join(dir, "does-not-exist.pdf")],
        outputPath: join(dir, "out.pdf"),
      }),
    /not found/
  );
});
