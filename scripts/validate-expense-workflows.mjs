import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();

const files = {
  agents: "AGENTS.md",
  claude: "CLAUDE.md",
  processExpenses: ".claude/commands/process-expenses.md",
  processBills: ".claude/commands/process-expenses-bills.md",
  processAmazon: ".claude/commands/process-amazon-orders.md",
};

function read(path) {
  return readFileSync(resolve(root, path), "utf8");
}

function assertIncludes(path, text, label = text) {
  const body = read(path);
  if (!body.includes(text)) {
    throw new Error(`${path} is missing required guardrail: ${label}`);
  }
}

function assertNotIncludes(path, text, label = text) {
  const body = read(path);
  if (body.includes(text)) {
    throw new Error(`${path} still contains forbidden workflow text: ${label}`);
  }
}

for (const path of [files.agents, files.claude, files.processExpenses, files.processBills, files.processAmazon]) {
  assertIncludes(path, "XERO_REIMBURSEMENT_VENDOR", "configured reimbursement vendor");
  assertIncludes(path, "EXPENSE_OWNER_EMAIL", "configured expense owner email");
}

for (const path of [files.agents, files.claude]) {
  assertIncludes(path, "XERO_EXPENSE_USER_ID", "configured legacy Xero expense user ID");
}

assertIncludes(files.agents, "there is no hardcoded client list", "client list remains runtime configuration");
assertIncludes(files.claude, "no client list", "client list remains runtime configuration");
for (const path of [files.agents, files.claude, files.processExpenses, files.processBills, files.processAmazon]) {
  assertNotIncludes(path, "muness@217castle.com", "hardcoded owner email");
  assertNotIncludes(path, "830afbab-8e01-4618-9ed2-6197d5768be5", "hardcoded Xero user ID");
}

// Monthly DRAFT bills + per-line allocation + merged PDF packet guardrails
for (const path of [files.processExpenses, files.processBills, files.processAmazon]) {
  assertIncludes(path, "scripts/merge-receipt-packet.mjs", "merged receipt packet script");
  assertIncludes(path, "overwrite: true", "attachment overwrite for updated monthly packet");
  assertIncludes(path, "xero_add_line_items_to_bill", "batch per-line allocation tool");
  assertIncludes(path, "xero_submit_bill", "explicit-only bill submission guard");
  assertNotIncludes(path, "xero_attach_file_to_receipt", "legacy per-receipt attachment tool");
}

assertIncludes(
  files.processExpenses,
  "gmail-expenses-mcp.js",
  "Gmail local MCP instructions"
);
assertIncludes(
  files.processExpenses,
  "@softeria/ms-365-mcp-server",
  "Outlook local MCP instructions"
);
assertIncludes(
  files.processExpenses,
  "Never mix expenses from two different calendar months",
  "calendar month boundary guard"
);
assertIncludes(
  files.processExpenses,
  "never call `xero_submit_bill` unless the user explicitly asks",
  "no automatic bill submission"
);

assertIncludes(
  files.processBills,
  "Never call `xero_submit_bill` unless the user explicitly asks",
  "bills workflow no automatic submission"
);
assertIncludes(
  files.processAmazon,
  "Do **not** call `xero_submit_bill` unless the user explicitly asks",
  "Amazon workflow no automatic submission"
);
assertIncludes(
  files.processAmazon,
  "Never mix two different calendar months",
  "Amazon calendar month boundary guard"
);
assertIncludes(
  files.processAmazon,
  'time_filter="months-3"',
  "Amazon multi-month default lookback"
);
assertIncludes(
  files.processAmazon,
  "amazon_download_invoices",
  "Amazon real invoice PDF download default"
);
assertIncludes(
  files.claude,
  "Monthly Bills + Merged PDF Packet Workflow (default)",
  "shared default bills workflow"
);
assertIncludes(
  files.agents,
  "Never auto-submit bills (`xero_submit_bill`) unless the user explicitly asks.",
  "repo agent no-auto-submit guard"
);

console.log("Expense workflow guardrails OK");
