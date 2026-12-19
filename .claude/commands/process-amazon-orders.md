# Process Amazon Orders for Business Expenses

Review Amazon orders across the requested lookback window (default: past 3 months via `months-3`; or a specific `year`) and add business expenses as allocated line items on monthly Xero **DRAFT bills** (`ACCPAY`, vendor = `XERO_REIMBURSEMENT_VENDOR`) with **one merged PDF receipt packet** attached per calendar-month bill.

Before starting, load `EXPENSE_OWNER_NAME`, `EXPENSE_OWNER_EMAIL`, and `XERO_REIMBURSEMENT_VENDOR` from the project `.env` or its mounted 1Password Environment. Do not hardcode the person's name, email, or vendor name in this recipe.

## Instructions

1. **Login to Amazon** first using `amazon_login` - ASK THE USER for their OTP code from their authenticator app

2. **Load order status**:
   - Prefer `amazon-order-status.sqlite` when present; use `node scripts/amazon-status.mjs get <order_number>` / `upsert <order_number> '<json>'` for reads and writes
   - If SQLite has not been initialized, load `amazon-order-status.json` in the current directory (create if it doesn't exist)
   - To initialize SQLite from JSON, run `npm run amazon-status:migrate`

3. **Fetch orders for the lookback window** (default **past 3 months** so multi-month backlogs aren't missed):
   - Use `amazon_get_order_history(time_filter="months-3", full_details=true)` by default (or `time_filter="last30"` if the user asks for 30 days only, or `year=YYYY` if the user asks for a full calendar year / older months).
   - Skip any orders already in the status file (by `order_number`).
   - Group remaining orders by calendar month (`YYYY-MM` of `order_placed_date`) and work chronologically so each month produces its own clean `ACCPAY` draft bill and merged PDF packet.

4. **For each order**, score business expense confidence (0-100):

   **HIGH confidence (70+)** - Auto-process:
   - Computer/electronics (monitors, keyboards, cables, adapters)
   - Office supplies (paper, pens, desk accessories)
   - Software/subscriptions
   - Books (technical, business)
   - Cloud services, domains, hosting

   **LOW confidence (below 30)** - Still ask user before skipping (NEVER auto-skip):
   - Food/groceries (unless clearly catering)
   - Clothing/personal items
   - Home goods, furniture (unless clearly office)
   - Entertainment, games, toys
   - Health/beauty products

   **UNCERTAIN (30-70)** - Ask user:
   - Present item name, price, and your reasoning
   - Ask: "Is this a business expense? (yes/no/skip)"

5. **For business expenses** (grouped by calendar month `YYYY-MM` of `order_placed_date`):
   - **Download Amazon's real invoice / Printable Order Summary PDFs** in one batch per calendar month via `amazon_download_invoices(order_ids=[...], output_dir="/tmp/receipts-YYYY-MM")` (falls back to `amazon-order-to-pdf.cjs` only if Amazon's invoice page is unavailable; see Receipt PDFs below).
   - Stage a line item for that month's DRAFT bill with per-line allocation:
     - `description`: `{order_placed_date} Amazon — {item_title_truncated} (Order #{order_number})`
     - `amount`: item price (or order total if single item; for gift-card orders where `grand_total` is 0/null, `subtotal + tax - promos`)
     - `accountCode`: appropriate per-line Xero account code (see Account Codes below)
     - `taxType` / `tracking`: include when applicable
   - Add each saved PDF path + metadata to `/tmp/receipts-YYYY-MM/manifest.json`
   - Never mix two different calendar months (or tax years) on the same bill.

6. **Post each month's batch to Xero as a DRAFT bill + merged PDF packet**:
   - Check for an existing monthly draft bill via `xero_list_draft_bills({ reference: "Expenses [Month Year]" })` (vendor = `XERO_REIMBURSEMENT_VENDOR`).
   - If found, append the new allocated line items with `xero_add_line_items_to_bill({ invoiceId, lineItems })`.
   - If not found, create one with `xero_create_bill({ vendorName: XERO_REIMBURSEMENT_VENDOR, reference: "Expenses [Month Year]", date: "YYYY-MM-<last-day>", lineItems })`.
   - Merge all receipts in `/tmp/receipts-YYYY-MM/manifest.json` (combining with any email receipts already staged in that month's folder, or creating an Amazon-specific packet `Expenses-YYYY-MM-Amazon-Receipts.pdf` if appending to a bill whose email packet is already uploaded):
     ```bash
     node scripts/merge-receipt-packet.mjs \
       --manifest /tmp/receipts-YYYY-MM/manifest.json \
       --output /tmp/Expenses-YYYY-MM-Receipts.pdf
     ```
   - Attach the merged packet to the bill:
     - If rebuilding the full monthly packet: `xero_attach_file({ invoiceId, filePath: "/tmp/Expenses-YYYY-MM-Receipts.pdf", fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`
     - If attaching an Amazon-only packet alongside an existing email packet on the same bill: `xero_attach_file({ invoiceId, filePath: "/tmp/Expenses-YYYY-MM-Amazon-Receipts.pdf", fileName: "Expenses-YYYY-MM-Amazon-Receipts.pdf", overwrite: true })`
   - Update status storage after each posted order: `status: processed`, `billId: <invoiceId>`, `pdfPath: <path>` (save progress incrementally)

7. **For non-business items**:
   - Update status file: `status: skipped`, `reason: <brief reason>`

8. **After all orders processed — STOP (Do NOT submit)**:
   - Show summary table (`order_number`, date, item, `accountCode`, amount, status, `billId`, packet filename)
   - Report totals: processed count, skipped count, subtotals by account code, total business expense amount
   - Do **not** call `xero_submit_bill` unless the user explicitly asks to submit.

## Receipt PDFs (REQUIRED)

Every business expense line item MUST have its receipt PDF included in the bill's attached receipt packet.

### Primary: Download Amazon's Real Invoice / Printable Order Summary (Preferred)

Call `amazon_download_invoices` once per calendar month with the approved `order_ids`:

```text
amazon_download_invoices(
  order_ids=["113-9513267-6793804", "..."],
  output_dir="/tmp/receipts-YYYY-MM"
)
```

- Downloads seller-issued invoice/credit-note PDFs directly when Amazon provides them; otherwise fetches Amazon's Printable Order Summary (`gp/css/summary/print.html`) and renders it to A4 PDF via Playwright Chromium (reusing one browser instance for the batch).
- Skips files that already exist and returns exact saved file paths (`<date>_<order_number>_<item_hint>_<doc_type>.pdf`) to record in `/tmp/receipts-YYYY-MM/manifest.json`.

### Fallback: Synthesize PDF from Scraped Order JSON (`amazon-order-to-pdf.cjs`)

Use only if `amazon_download_invoices` fails for a specific order:

```javascript
const { generateOrderPdf } = require('./amazon-order-to-pdf.cjs');

const pdfPath = await generateOrderPdf(orderData, '/tmp/receipts-YYYY-MM/amazon-order-XXX.pdf');
```

Then merge all monthly order PDFs into one indexed packet (auto-compresses with Ghostscript if needed to stay ≤10 MB) and attach to the DRAFT bill:
```bash
node scripts/merge-receipt-packet.mjs \
  --manifest /tmp/receipts-YYYY-MM/manifest.json \
  --output /tmp/Expenses-YYYY-MM-Amazon-Receipts.pdf
```

## Status Storage

SQLite is preferred for growing history:

```bash
npm run amazon-status:migrate
npm run amazon-status:summary
node scripts/amazon-status.mjs get 111-1234567-1234567
node scripts/amazon-status.mjs upsert 111-1234567-1234567 '{"status":"processed","item":"USB-C Hub Adapter"}'
```

Legacy JSON format (`amazon-order-status.json`):

```json
{
  "orders": {
    "111-1234567-1234567": {
      "item": "USB-C Hub Adapter",
      "amount": "$29.99",
      "date": "2026-12-01",
      "status": "processed",
      "confidence": 85,
      "billId": "abc-123",
      "pdfPath": "/tmp/receipts-2026-12/amazon-order-111-1234567-1234567.pdf",
      "reason": "Office equipment"
    },
    "111-9876543-9876543": {
      "item": "Kitchen Towels",
      "amount": "$15.99",
      "date": "2026-12-02",
      "status": "skipped",
      "confidence": 10,
      "reason": "Personal/household item"
    }
  }
}
```

## Account Codes

- 651: Computer & Electronic Expense (cables, adapters, hardware)
- 652: Office Expenses (supplies, desk items)
- 677: eBooks, books, magazine subscriptions
- 678: Software and licenses
- 684: Travel (luggage, travel accessories)

## Notes

- For multi-item orders, evaluate each item separately if prices differ significantly
- If order has mixed business/personal items, only expense the business items (and add a brief note in the line description)
- **NEVER auto-skip** - always ask the user, even for low-confidence items
- **Gift card orders**: `gift_card` field means payment method, not a return. When `grand_total` is null/0 (fully paid by gift card), compute expense as subtotal + tax - promos. Always ask if it's a business expense.
- **Returned orders**: Only skip if user explicitly confirms it was returned. `refund_total` present does NOT automatically mean returned.
- **Bills workflow (DRAFT only)**: post to monthly `ACCPAY` draft bills for `XERO_REIMBURSEMENT_VENDOR` with per-line `accountCode`. Do **not** use deprecated `xero_create_receipt` / `xero_submit_expense_claim` (Classic Expenses API retires Feb 2027) unless explicitly requested.
- Do **not** call `xero_submit_bill` unless the user explicitly asks to submit.
- Save status file after each order (not at the end) to preserve progress
- **ALWAYS generate PDFs and attach the merged PDF packet** — bills without receipt packets are incomplete!
