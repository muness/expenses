---
name: process-expenses
description: Project-specific expenses repo workflow for processing queued Gmail and Outlook receipts into monthly Xero DRAFT bills with per-line account allocation and a merged PDF receipt packet.
---

# Process Expenses

This skill is scoped to the expenses repo only.

Summary of the active flow (read `source.md` completely before acting):
- Read queued emails from Gmail (`@gmail`, starred) and Outlook/O365 (flagged + targeted searches), skipping `xero/processed` and `xero/skipped`.
- Save receipt attachments or render email bodies/receipt links to PDFs under `/tmp/receipts-YYYY-MM/`.
- Group expenses by calendar month (`YYYY-MM`) — never mix months/tax years on one bill — and post allocated `lineItems[]` (per-line `accountCode`, optional `taxType`/`tracking`) to a monthly DRAFT `ACCPAY` bill for `XERO_REIMBURSEMENT_VENDOR` via `xero_create_bill` / `xero_add_line_items_to_bill` / `xero_update_bill_line_item`.
- Merge all receipts for the month into one indexed PDF packet with `scripts/merge-receipt-packet.mjs` (≤10 MB) and attach with `xero_attach_file(..., { overwrite: true })`.
- Leave bills in DRAFT (never call `xero_submit_bill` unless explicitly requested).
