# Expenses Project

## MCP Server

The MCP server lives in the sibling repo `../xero-expenses-mcp/index.js` (`muness/xero-expenses-mcp`). If the current functionality doesn't meet the user's needs, update the MCP code there directly.

### Current Capabilities

**Bills (default — survives Classic Expenses Feb 2027 retirement):**
- `xero_create_bill` - Create a DRAFT bill (single line or `lineItems[]` with per-line `accountCode`, `taxType`, `tracking`)
- `xero_list_draft_bills` - Find existing draft bills to add expenses to
- `xero_get_bill` - Get bill details including per-line allocations (`accountCode`, `taxType`, `tracking`)
- `xero_add_line_item_to_bill` - Add one allocated expense line item to an existing DRAFT bill
- `xero_add_line_items_to_bill` - Append multiple allocated line items to an existing DRAFT bill in one call
- `xero_update_bill_line_item` - Update one line item's allocation (`accountCode`, `taxType`, `tracking`, description, or amount) on a DRAFT bill
- `xero_list_tracking_categories` - List tracking categories and options for per-line allocation
- `xero_submit_bill` - Change DRAFT to SUBMITTED (shows as "Awaiting Approval" in Xero UI)
- `xero_attach_file` - Attach a file (≤10 MB) to a bill; supports `fileName` override and `overwrite: true` for replacing a merged receipt packet PDF

**Expense Claims (legacy — Classic Expenses API retires Feb 2027):**
- `xero_list_users` - List users (for legacy expense claims)
- `xero_create_receipt` - Create a receipt
- `xero_attach_file_to_receipt` - Attach files to receipts
- `xero_submit_expense_claim` - Batch receipts into expense claim

**Sales Invoices:**
- `xero_create_invoice` - Create a DRAFT sales invoice (accounts receivable)
- `xero_list_draft_invoices` - Find draft sales invoices by customer/reference
- `xero_get_invoice` - Get sales invoice details including line items
- `xero_update_draft_invoice` - Correct a DRAFT sales invoice as one consolidated invoice with one line item
- `xero_delete_draft_invoice` - Delete an incorrect DRAFT sales invoice


**Other:**
- `xero_list_accounts` - List expense account categories
- `xero_list_bank_accounts` - List bank accounts
- `xero_list_contacts` - Search vendors/contacts
- `xero_create_expense` - Create spend money transactions (DO NOT USE - see below)

### Re-authentication
If OAuth scopes are modified, delete `~/.xero-mcp/token.json` to force re-authentication with the new scopes.

### IMPORTANT: Do NOT Use `xero_create_expense`
`xero_create_expense` creates bank transactions (spend money) - that's for expenses paid directly from a business bank account. The user's expenses are paid via **personal credit card** and need reimbursement.

## Expense Workflows

Business identity configuration lives in the project `.env` or a mounted 1Password Environment: `EXPENSE_OWNER_NAME`, `EXPENSE_OWNER_EMAIL`, `XERO_EXPENSE_USER_ID`, and `XERO_REIMBURSEMENT_VENDOR`. Do not hardcode these values. `/generate-invoice-from-clockify` prompts for the client name and hourly rate at runtime; this repo intentionally has no client list.

### Monthly Bills + Merged PDF Packet Workflow (default)
Used by `/process-expenses`, `/process-expenses-bills`, and `/process-amazon-orders`. Survives the Feb 2027 Classic Expenses retirement and works on lower-tier Xero plans.

1. Group personal-card expenses by calendar month (`YYYY-MM`); never mix months or tax years on one bill.
2. `xero_list_draft_bills` to find an existing monthly draft bill (`Expenses [Month Year]`) for `XERO_REIMBURSEMENT_VENDOR`, or create one with `xero_create_bill({ vendorName, reference, date, lineItems })` where each line item carries its own `accountCode` (e.g., `651` hardware, `678` software subscriptions), optional `taxType`, and optional `tracking`.
3. Append additional allocated lines with `xero_add_line_items_to_bill` / `xero_add_line_item_to_bill`, or reallocate a line with `xero_update_bill_line_item`.
4. Merge all receipt PDFs/images for that month into **one indexed PDF packet** using `node scripts/merge-receipt-packet.mjs` (≤10 MB, avoiding Xero's 10-attachment-per-bill limit) and attach it with `xero_attach_file({ invoiceId, filePath, fileName: "Expenses-YYYY-MM-Receipts.pdf", overwrite: true })`. Split into `Part 1`/`Part 2` packets only if the merged PDF exceeds 10 MB.
5. **STOP** - report the line items, per-account subtotals, packet filename/size, and bill total, then wait.
6. Only call `xero_submit_bill` when user explicitly asks.

### Legacy Receipt Expense Claims (retiring Feb 2027 — opt-in only)
Only use `xero_create_receipt` / `xero_submit_expense_claim` when the user explicitly requests legacy expense claims. If used, verify `XERO_EXPENSE_USER_ID` and `EXPENSE_OWNER_EMAIL` against `xero_list_users` and never default to the first returned Xero user.

### Critical Rules
- **Do NOT automatically submit** - leave bills in DRAFT; user may have more expenses to add
- All expenses paid via personal credit card, not business bank account (never use `xero_create_expense`)
- Every line item must carry an explicit `accountCode` and be backed by its receipt in the attached PDF packet

## HTML to PDF Tool

The `html-to-pdf.cjs` script converts HTML files to PDF using Puppeteer (headless Chrome). Use this to convert email receipts to PDF format for tax records.

### Usage
```bash
# Basic - outputs to same directory with .pdf extension
node html-to-pdf.cjs /tmp/receipt.html

# Specify output path
node html-to-pdf.cjs /tmp/receipt.html /tmp/receipt.pdf
```

### When to Use
- Email receipts that are HTML-only (no PDF attachment)
- Preserves original email content for tax purposes
- Outputs A4 format with margins
