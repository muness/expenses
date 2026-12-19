# Expenses Project

This repo has project-specific Claude command recipes in `.claude/commands/`.
Treat them as Codex skills only while working in this repository.

When a user asks for one of these workflows, read the matching command file completely before acting:

- Invoice from Clockify: `.claude/commands/generate-invoice-from-clockify.md`
- Amazon expenses: `.claude/commands/process-amazon-orders.md`
- Email expenses (monthly bills + merged PDF packet): `.claude/commands/process-expenses.md`
- Expense bills workflow (alias): `.claude/commands/process-expenses-bills.md`

The `.agents/skills/*/source.md` files symlink to those recipes for convenience. Do not apply these skills outside this repo.

Use the 1Password MCP server for project secrets and environment management when available. Do not ask the user to paste credentials, API keys, or OTP seeds into chat. 1Password's MCP server can manage Environments and mounted `.env` files without exposing raw secret values to Codex.

Use the configured Gmail plugin/app (`@gmail`) for Gmail access. Do not use the legacy Gmail MCP server or local Gmail OAuth files for the expense workflows. For starred expense email processing, search Gmail with native Gmail query syntax, read shortlisted messages with the Gmail plugin, read attachments through the plugin's attachment tool, and apply/remove Gmail labels through the plugin's label actions.

Business identity configuration:

- Load `EXPENSE_OWNER_NAME`, `EXPENSE_OWNER_EMAIL`, `XERO_EXPENSE_USER_ID`, and `XERO_REIMBURSEMENT_VENDOR` from the project `.env` or a mounted 1Password Environment. Do not hardcode these values in prompts, scripts, or reports.
- Invoice client names and hourly rates are runtime inputs to `/generate-invoice-from-clockify`; there is no hardcoded client list in this repo.

Guardrails for Xero expense workflows:

- `/process-expenses`, `/process-expenses-bills`, and `/process-amazon-orders` all post personal-card business expenses to monthly Xero **DRAFT `ACCPAY` bills** for `XERO_REIMBURSEMENT_VENDOR` with **per-line-item `accountCode`** (and optional `taxType`/`tracking`) allocation.
- Never mix different calendar months or tax years on the same bill.
- Merge each month's receipt PDFs/images into one indexed PDF packet with `scripts/merge-receipt-packet.mjs` (≤10 MB) and attach it with `xero_attach_file(..., { overwrite: true })` instead of hitting Xero's 10-attachment-per-bill limit.
- Never auto-submit bills (`xero_submit_bill`) unless the user explicitly asks.
- Do not use deprecated `xero_create_receipt` / `xero_submit_expense_claim` (Classic Expenses API retires Feb 2027) unless the user explicitly asks for legacy expense claims; if explicitly requested, verify `XERO_EXPENSE_USER_ID` against `xero_list_users` and never default to the first user.
- After changing expense workflow instructions, run `npm run validate:workflows`.
