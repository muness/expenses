---
name: process-amazon-orders
description: Project-specific expenses repo workflow for reviewing Amazon orders, adding allocated line items to monthly Xero DRAFT bills, and attaching a merged PDF receipt packet.
---

# Process Amazon Orders

This skill is scoped to the expenses repo only.

Summary of the active flow (read `source.md` completely before acting):
- Authenticate with `amazon_login` (prompt user for 6-digit OTP), check `amazon-order-status.sqlite` (via `scripts/amazon-status.mjs`), and pull order history with `time_filter="months-3"` by default (or `year=YYYY` for older lookbacks).
- Never auto-skip uncertain/low-confidence orders; handle gift-card orders (`subtotal + tax - promos`) and returns explicitly.
- Group approved business items by calendar month (`YYYY-MM`), download Amazon's real invoice / Printable Order Summary PDFs via `amazon_download_invoices(order_ids=[...], output_dir="/tmp/receipts-YYYY-MM")` (falling back to `amazon-order-to-pdf.cjs` only if needed), post allocated `lineItems[]` (each with `accountCode`, optional `taxType`/`tracking`) to that month's DRAFT `ACCPAY` bill (`XERO_REIMBURSEMENT_VENDOR`), merge that month's PDFs via `scripts/merge-receipt-packet.mjs`, and attach with `xero_attach_file(..., { overwrite: true })`.
- Never auto-submit bills (`xero_submit_bill`) unless the user explicitly asks.
