# Process Business Expenses via Bills

Canonical monthly reimbursement bill workflow. This shares the same monthly `ACCPAY` DRAFT bill + per-line-item allocation + merged PDF receipt packet workflow as `.claude/commands/process-expenses.md`.

Before starting, load `EXPENSE_OWNER_NAME`, `EXPENSE_OWNER_EMAIL`, and `XERO_REIMBURSEMENT_VENDOR` from the project `.env` or its mounted 1Password Environment. Do not hardcode the business/person name in this recipe.

## How It Works

- Group personal-card business expenses into **one DRAFT `ACCPAY` bill per calendar month** (vendor = `XERO_REIMBURSEMENT_VENDOR`, reference = `Expenses [Month Year]`, bill date = last day of that month). Never mix expenses across calendar months or tax years on the same bill.
- Allocate every line item individually via `accountCode` (e.g., `651` hardware, `678` software subscriptions, `620` meals), optional `taxType`, and optional `tracking` categories (max 2) using `xero_create_bill({ ..., lineItems })`, `xero_add_line_items_to_bill`, `xero_add_line_item_to_bill`, and `xero_update_bill_line_item`.
- Merge all receipts for the month into **one indexed PDF packet** using `scripts/merge-receipt-packet.mjs` (≤10 MB) and attach it with `xero_attach_file({ invoiceId, filePath, fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`.
- This workflow creates **DRAFT** bills only. Never call `xero_submit_bill` unless the user explicitly asks for submission.

## Instructions

1. **Check for existing monthly draft bill(s)**: Call `xero_list_draft_bills({ reference: "Expenses [Month Year]" })` for each calendar month present in the queued receipts.
   - If found, reuse that bill's `invoiceId` (inspect existing lines with `xero_get_bill` if you need to avoid duplicates or reallocate lines).
   - If not found, create a new DRAFT bill with `xero_create_bill({ vendorName: XERO_REIMBURSEMENT_VENDOR, reference: "Expenses [Month Year]", date: "YYYY-MM-<last-day>", lineItems })`.

2. **List queued emails from Gmail (`@gmail`) and Outlook/O365**:
   - Gmail: search starred messages via `@gmail` `search_emails`, excluding `xero/processed` and `xero/skipped`. Read shortlisted bodies with `batch_read_email`/`read_email`, attachments with `read_attachment`, and update labels with Gmail plugin actions. Do **not** use the legacy Gmail MCP server or `~/.gmail-mcp` credentials.
   - Outlook/O365: use the Outlook Email connector (`list_messages` flagged + targeted `search_messages`), excluding categories `xero/processed` and `xero/skipped`.
   - Fetch metadata first: subject, sender, timestamp, attachment names.

3. **For each email**, decide based on metadata:
   - If has PDF/image attachment: save ONLY the attachment to `/tmp/receipts-YYYY-MM/`, extract vendor, amount, date, description
   - If no attachment: read email body, parse for the same info, generate PDF from body via `node html-to-pdf.cjs` into `/tmp/receipts-YYYY-MM/`
   - **Do NOT fetch full email content unless needed**
   - **Receipt-link notifications count as receipt candidates**: starred/flagged emails, SMS/text notifications, forwarded messages, or plain notifications with wording like "view receipt", "paid", "invoice", "receipt", "order", "ticket", or a plausible receipt/invoice URL must be treated as possible receipts/invoices. Do **not** skip them from metadata alone just because the sender is Google Voice, SMS, a notification service, or a generic relay.
   - If metadata is not enough but the sender/subject could plausibly contain a receipt/invoice link, read the body, follow/render the linked receipt/invoice page, extract vendor/amount/date/description from that linked source, and save a PDF of the rendered receipt/invoice into `/tmp/receipts-YYYY-MM/`.

4. **If it's a receipt/invoice**:
   - Show me one line: source mailbox, date, vendor, amount, account code, description
   - Stage the line item (`description: "YYYY-MM-DD Vendor — Item"`, `amount`, `accountCode`, optional `taxType`/`tracking`) and add its PDF/image to `/tmp/receipts-YYYY-MM/manifest.json`

5. **If not a receipt/invoice**: **ASK the user** before labeling skipped — do not auto-skip. Exception: obvious non-expenses like bank reward certificates, personal email exchanges, or renewal *notices* (not receipts) can be skipped with explanation.

6. **Automatically continue** to the next queued email until none remain.

7. **Post each month's batch and merged PDF packet to Xero**:
   - Create or append line items on the month's DRAFT bill (`xero_create_bill` with `lineItems[]` or `xero_add_line_items_to_bill`).
   - Build the single indexed PDF receipt packet:
     ```bash
     node scripts/merge-receipt-packet.mjs \
       --manifest /tmp/receipts-YYYY-MM/manifest.json \
       --output /tmp/Expenses-YYYY-MM-Receipts.pdf
     ```
   - If the packet exceeds 10 MB, split the manifest into `Part 1` and `Part 2` packets and attach both.
   - Upload with `xero_attach_file({ invoiceId, filePath: "/tmp/Expenses-YYYY-MM-Receipts.pdf", fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`.
   - Label processed Gmail emails `xero/processed` and unstar; apply Outlook category `xero/processed`.

8. **STOP — Do NOT submit**: Show summary table, per-account breakdown, packet details, and bill total. Wait for the user to explicitly ask before calling `xero_submit_bill`.

## Account Codes

- 620: Meals & Entertainment
- 651: Computer & Electronic Expense
- 652: Office Expenses
- 677: eBooks, books, magazine subscriptions
- 678: Software and licenses
- 684: Travel

## Submitting the Bill

When user explicitly asks to submit/finalize:
1. Call `xero_submit_bill` with the `invoiceId`
2. This changes status from DRAFT to SUBMITTED for approval

## Notes

- **Do NOT ask for confirmation** per obvious receipt — process and continue to next
- Be concise — one line summary per email
- **Never guess or infer data** — if amount/vendor unclear from email, ask me
- Bill vendor should be `XERO_REIMBURSEMENT_VENDOR` (self-billing for reimbursement)
- **Never use `xero_create_expense`** (Spend Money is for company bank accounts)
- **Renewal notices** (e.g. Zoom "your account will renew on...") are NOT receipts — skip them and note the charge will arrive later
- **Amazon gift card orders**: `gift_card` field in order data just means payment method, NOT a return. `grand_total` may be $0 or null when fully paid by gift card — use subtotal+tax-promos as the expense amount. Always ask user if it's a business expense, don't auto-skip.

## Final Output

Show a summary table with all line items added, subtotals by account code, the bill reference and `invoiceId`, merged PDF packet details, and the bill total. Confirm the bill remains in **DRAFT** status.
