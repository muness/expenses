# Process Business Expense Emails

Process queued Gmail and Outlook emails into monthly Xero **DRAFT bills** (`ACCPAY`, vendor = `XERO_REIMBURSEMENT_VENDOR`) with per-line-item account allocation and **one merged PDF receipt packet** attached per bill. These are **business expenses for tax purposes**.

Before starting, load the business identity from the project `.env` or its mounted 1Password Environment: `EXPENSE_OWNER_NAME`, `EXPENSE_OWNER_EMAIL`, and `XERO_REIMBURSEMENT_VENDOR`. Do not hardcode the person's name, email, or vendor name in this recipe.

## How It Works

- Group personal-card business expenses into **one DRAFT `ACCPAY` bill per calendar month** (e.g., reference `Expenses December 2026`, bill date = last day of that month). Never mix expenses from two different calendar months (or tax years) on the same bill.
- **Per-line-item allocation**: each expense is a separate line item on the monthly bill with its own `accountCode` (e.g., `651` hardware vs. `678` software subscriptions), optional `taxType`, and optional `tracking` categories (up to 2). Prefix every line description with `YYYY-MM-DD Vendor — Item` so transactions remain auditable.
- **One merged PDF receipt packet per bill**: collect every receipt PDF/image for that month locally, merge them into a single indexed PDF packet with `scripts/merge-receipt-packet.mjs` (stays under Xero's 10 MB per-file cap and avoids Xero's 10-attachment-per-bill cap), and attach it with `xero_attach_file(invoiceId, packetPath, { fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`.
- If a single month's merged PDF exceeds 10 MB, split the receipts into `Part 1` and `Part 2` packets (and attach both, or split across two monthly bills if desired).
- **DRAFT only**: never call `xero_submit_bill` unless the user explicitly asks to submit.
- **Legacy receipts opt-in only**: do not call deprecated `xero_create_receipt` / `xero_submit_expense_claim` (Classic Expenses API retires Feb 2027) unless the user explicitly asks for legacy expense claims.

## Instructions

0. **Use the configured mail MCPs / connectors**:
   - **Gmail**: use whichever Gmail integration is mounted in the active harness:
     - **omp / local stdio MCP (`gmail-expenses` in `gmail-expenses-mcp.js`)**: `gmail_list_starred`, `gmail_search`, `gmail_get_email` (supports `saveHtmlPath` for direct HTML→PDF export), `gmail_get_attachment`, `gmail_label` (`xero/processed` / `xero/skipped`), `gmail_unstar`. One-time auth: `node gmail-expenses-mcp.js auth`.
     - **Codex (`@gmail` plugin)**: `search_emails`, `batch_read_email` / `read_email`, `read_attachment`, and Gmail plugin label actions.
   - **Outlook/O365**: use whichever Outlook integration is mounted in the active harness:
     - **omp / local stdio MCP (`outlook-email` via `@softeria/ms-365-mcp-server`)**: `list-mail-messages` (with `--filter "flag/flagStatus eq 'flagged'"` or `--search '"receipt"'` — never combine `$filter` and `$search` on one Graph call), `get-mail-message`, `list-mail-attachments`, `download-bytes-to-file`, `update-mail-message`. One-time auth: `npx -y @softeria/ms-365-mcp-server --preset mail --no-delete --auth-browser --login`.
     - **Codex (`outlook-email` plugin)**: `list_messages`, `search_messages`, `fetch_message` / `fetch_messages_batch`, `list_attachments`, `fetch_attachment`.
   - Common Outlook tracking rules:
     - Track processed/skipped state with Outlook categories named `xero/processed` and `xero/skipped`
     - Create missing Outlook categories before applying them
     - Preserve any existing Outlook categories when adding `xero/processed` or `xero/skipped`; the Outlook category write replaces the full category list
     - The Outlook connector may not support clearing flags; if no unflag action is available, leave the flag and rely on categories to prevent reprocessing

1. **List queued emails** from both sources:
   - Gmail queue: starred Gmail messages, excluding `xero/processed` and `xero/skipped`
   - Outlook queue/candidates:
     - Flagged Outlook messages, excluding categories `xero/processed` and `xero/skipped`
     - Recent targeted Outlook searches for terms such as `receipt`, `invoice`, `paid`, `payment`, `bill`, `subscription`, `order confirmation`, and `hasattachment:true`
     - Known O365-only expense senders such as `subscription.notifications@post.xero.com` and `microsoft-noreply@microsoft.com`
     - Start with the current and previous month, then expand the date window if the user says something is missing
     - Dedupe Outlook candidates by message id before processing
   - Use metadata first: subject, sender, timestamp, category/label state, and attachment names
   - For Outlook category verification, prefer `list_messages` or broader mailbox scans if single-message fetch returns `categories: null`

2. **For each email**, decide based on metadata:
   - If has PDF/image attachment: download ONLY the attachment to `/tmp/receipts-YYYY-MM/`, use vision to extract vendor, amount, date, description
   - If no attachment: then read email body, parse for the same info, generate PDF from body into `/tmp/receipts-YYYY-MM/`
   - **Do NOT fetch full email content unless needed** - attachment name + sender is usually enough to identify invoices
   - **Receipt-link notifications count as receipt candidates**: starred Gmail messages, flagged Outlook messages, SMS/text notifications, forwarded messages, or plain notifications with wording like "view receipt", "paid", "invoice", "receipt", "order", "ticket", or a plausible receipt/invoice URL must be treated as possible receipts/invoices. Do **not** skip them from metadata alone just because the sender is Google Voice, SMS, a notification service, or a generic relay.
   - If metadata is not enough but the sender/subject could plausibly contain a receipt/invoice link, read the body, follow/render the linked receipt/invoice page, extract vendor/amount/date/description from that linked source, and save a PDF of the rendered receipt/invoice into `/tmp/receipts-YYYY-MM/`.
   - For Xero-hosted subscription invoices in Outlook, render the public `in.xero.com` invoice page when the email body does not include the amount.

3. **Collect receipt line items grouped by calendar month (`YYYY-MM`)**:
   - Show me one concise line per receipt: source mailbox, date, vendor, amount, account code, description
   - Build each line item with:
     - `description`: `YYYY-MM-DD Vendor — Brief item/service description`
     - `amount`: exact total paid (in org base currency)
     - `accountCode`: per-line Xero expense account code (see Account Codes below; check `xero_list_accounts` if unsure)
     - `taxType` / `tracking`: include when applicable (call `xero_list_tracking_categories` if tracking is used)
   - Record each receipt's local PDF/image path + metadata in a month manifest JSON (`/tmp/receipts-YYYY-MM/manifest.json`) for packet merging.

4. **If not a receipt/invoice**:
   - **ASK the user** before labeling skipped — do not auto-skip uncertain items. Exception: obvious non-expenses like bank reward certificates, personal email exchanges, or renewal *notices* (not receipts) can be skipped with explanation.
   - Gmail: label `xero/skipped` and keep the star
   - Outlook: add category `xero/skipped` and keep the flag only for messages selected into the current expense-review queue; do not bulk-tag unrelated active work/personal mail returned by broad Outlook searches

5. **Post each month's batch to Xero as a DRAFT bill + merged PDF packet**:
   - Call `xero_list_draft_bills({ reference: "Expenses [Month Year]" })` to check for an existing monthly draft bill for `XERO_REIMBURSEMENT_VENDOR`.
   - If an existing draft bill exists:
     - Append the new allocated lines with `xero_add_line_items_to_bill({ invoiceId, lineItems })` (or `xero_add_line_item_to_bill`).
     - If any existing line item needs reallocation, use `xero_update_bill_line_item({ invoiceId, lineItemId, accountCode, taxType, tracking })`.
   - If no draft bill exists for that month:
     - Create one with `xero_create_bill({ vendorName: XERO_REIMBURSEMENT_VENDOR, reference: "Expenses [Month Year]", date: "YYYY-MM-<last-day>", lineItems })`.
   - Merge all local receipts for that month into one indexed PDF packet:
     ```bash
     node scripts/merge-receipt-packet.mjs \
       --manifest /tmp/receipts-YYYY-MM/manifest.json \
       --output /tmp/Expenses-YYYY-MM-Receipts.pdf
     ```
   - Attach the merged packet to the bill (overwriting if updating an existing monthly packet):
     - `xero_attach_file({ invoiceId, filePath: "/tmp/Expenses-YYYY-MM-Receipts.pdf", fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`
   - Mark processed emails only after the bill line items and receipt packet are attached:
     - Gmail: label `xero/processed`, unstar
     - Outlook: add category `xero/processed`; leave the flag if no unflag action is available

6. **STOP — Do NOT submit**:
   - Report the summary table, bill ID(s), per-account breakdown, packet path/size, and total amount.
   - Wait for the user to explicitly ask before calling `xero_submit_bill`.

## PDF Handling & Packet Merging

- **Gmail email has PDF/image attachment**: Read with `@gmail` `read_attachment` and save into `/tmp/receipts-YYYY-MM/`
- **Outlook email has PDF/image attachment**: Use Outlook `list_attachments` then `fetch_attachment` and save into `/tmp/receipts-YYYY-MM/`
- **Email has no attachment**: Generate a PDF from the email body using `node html-to-pdf.cjs`
- **Email has receipt/invoice link**: Render the linked receipt/invoice page and save a PDF of the rendered page
- **Packet merge**: Always merge all receipts for a monthly bill into one indexed PDF via `node scripts/merge-receipt-packet.mjs`. When adding more receipts later in the same month (e.g., after also running `/process-amazon-orders`), include all receipts for that month in `/tmp/receipts-YYYY-MM/` and re-upload with `overwrite: true` (or attach a clearly named secondary packet like `Expenses-YYYY-MM-Receipts-Part2.pdf` if prior raw PDFs are no longer on disk).

**The email, its attachments, and any receipt/invoice links inside the email are the SOURCE OF TRUTH** - extract all data (vendor, amount, date) from the email, attachment, or linked receipt/invoice page only. DO NOT MAKE UP RECEIPTS!

Every bill line item MUST be backed by its receipt inside the bill's attached PDF packet.

## Account Codes

- 620: Meals & Entertainment
- 651: Computer & Electronic Expense (hardware, cables, adapters, monitors)
- 652: Office Expenses (supplies, desk items)
- 677: eBooks, books, magazine subscriptions
- 678: Software and licenses (SaaS, cloud subscriptions, domains)
- 684: Travel

For capital equipment above the capitalization threshold (e.g., >$2,500 laptop), check with the user whether to code to a Fixed Asset account or give it its own standalone bill.

## Notes

- **Do NOT ask for confirmation** per obvious receipt — process and continue to next
- Be concise — one line summary per email
- **Never guess or infer data** — if amount/vendor unclear from email, ask me
- Bill vendor is `XERO_REIMBURSEMENT_VENDOR` (self-billing for personal credit card reimbursement)
- **Never use `xero_create_expense`** (Spend Money is for company bank accounts, not personal cards)
- **Renewal notices** (e.g. Zoom "your account will renew on...") are NOT receipts — skip them and note the charge will arrive later
- Create/apply Gmail labels through `@gmail` if they don't exist; create/apply Outlook categories through the Outlook Email connector if they don't exist

## Final Output

Show:
1. Summary table of all line items added (source mailbox, date, vendor, account code, amount)
2. Subtotal by account code (e.g., `651` vs. `678`)
3. Bill reference, `invoiceId`, merged PDF packet filename + page count + size, and bill total
4. Explicit note that the bill is in **DRAFT** status and has **not** been submitted.
