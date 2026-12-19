import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const privateFile = new URL('../.invoice-workflow.local.json', import.meta.url);
const usage = `Usage:
  node scripts/invoice-workflow.mjs setup [--tab ID] INVOICE_NUMBER
  node scripts/invoice-workflow.mjs submit [--tab ID] INVOICE_NUMBER 'TOTAL_AS_DISPLAYED'

Private binding: .invoice-workflow.local.json (owner only, mode 0600).
Keys: profile, adapterId (concur), reviewerContext, approvalStatus (first approval stage, without "Status:"),
and approver.{searchText,directoryResult,selectedName,displayName}. Use the full directory row including
Employee ID, the selected field's exact "Name (email)", and the saved name shown after a fresh reopen.

Review the invoice in the configured profile and note its number and displayed total.
Setup starts on that invoice's detail page with a blank approver. Finish the setup
run in Browser Recipes and verify the saved approver; setup does not submit.
Only when authorized, run submit for the SAME invoice, using its reviewed total.
Use the same tab; if several match, specify --tab for both commands. Review each
write in Runs. Stop on discrepancies. Verify the final status in All My Invoices;
a timeout or missing receipt is not permission to start again.`;

function nonempty(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${label}.`);
  return value;
}

function readBinding(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o600) {
      throw new Error('Private binding must be a regular file owned by you with mode 0600.');
    }
    let binding;
    try { binding = JSON.parse(readFileSync(fd, 'utf8')); }
    catch (err) { if (err instanceof SyntaxError) throw new Error('Private binding is not valid JSON.'); throw err; }
    nonempty(binding?.profile, 'profile');
    if (binding.adapterId !== 'concur') throw new Error('These workflows require adapterId concur.');
    nonempty(binding.reviewerContext, 'reviewerContext');
    nonempty(binding.approvalStatus, 'approvalStatus');
    const approver = binding.approver;
    for (const key of ['searchText', 'directoryResult', 'selectedName', 'displayName']) nonempty(approver?.[key], `approver.${key}`);
    if (!/\S[\s\S]*Employee ID:\s*[^\s)]/.test(approver.directoryResult)) {
      throw new Error('approver.directoryResult must include the full directory name and Employee ID.');
    }
    return binding;
  } finally { closeSync(fd); }
}

function cli(profile, command, body) {
  const start = command === 'runs.start';
  const stdout = execFileSync('browser-recipes', ['--profile', profile, command, ...(start ? ['-'] : [])], {
    input: start ? JSON.stringify(body) : undefined,
    encoding: 'utf8', stdio: ['pipe', start ? 'inherit' : 'pipe', 'inherit'],
  });
  if (!start) return JSON.parse(stdout);
}

export function run(args, { path = privateFile, call = cli, notice = console.error } = {}) {
  if (args.length === 1 && args[0] === '--help') { notice(usage); return; }
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { tab: { type: 'string' } } });
  const [action, invoiceNumber, expectedTotal] = positionals;
  const setup = action === 'setup';
  if ((!setup && action !== 'submit') || positionals.length !== (setup ? 2 : 3)) throw new Error(usage);
  nonempty(invoiceNumber, 'invoice number');
  if (!setup) nonempty(expectedTotal, 'reviewed total as displayed');
  if (values.tab !== undefined && (!/^\d+$/.test(values.tab) || !Number.isSafeInteger(Number(values.tab)))) {
    throw new Error('--tab requires a numeric tab ID.');
  }

  const { profile, adapterId, reviewerContext, approvalStatus, approver } = readBinding(path);
  const matches = call(profile, 'tabs').filter(t => t.adapterIds.includes(adapterId) &&
    (values.tab === undefined || t.tabId === Number(values.tab)));
  if (matches.length !== 1) throw new Error(matches.length ?
    `Multiple matching tabs (${matches.map(t => t.tabId).join(', ')}); select the reviewed tab with --tab.` :
    'No matching invoice tab in the configured profile. Open the correct tab and check its adapter.');
  const runId = randomUUID();
  const tabId = matches[0].tabId;
  notice(`Reviewer context: ${reviewerContext}\nProfile: ${profile}; tab: ${tabId}; invoice: ${invoiceNumber}`);
  notice(setup ? `Set approver only: ${approver.directoryResult}` : `Reviewed total: ${expectedTotal}; saved approver: ${approver.displayName}`);
  notice(`Run ID: ${runId}. Review writes in Runs; if interrupted, inspect this ID and the invoice before retrying.`);
  call(profile, 'runs.start', {
    kind: 'workflow', workflowId: setup ? 'set-invoice-workflow-approver' : 'submit-reviewed-invoice',
    runId, tabs: { invoice: tabId }, inputs: setup ? {
      invoiceNumber, searchText: approver.searchText, directoryResult: approver.directoryResult, selectedName: approver.selectedName,
    } : { invoiceNumber, displayName: approver.displayName, expectedTotal, approvalStatus: `Status: ${approvalStatus}` },
  });
}

if (import.meta.main) {
  try { run(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
