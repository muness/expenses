import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './invoice-workflow.mjs';

function instance(t, patch = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'invoice-workflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'binding.json');
  const approver = { searchText: 'Reviewer', selectedName: 'Fixture Reviewer (review@example.test)', displayName: 'Fixture Reviewer', directoryResult: 'Fixture, Reviewer (Employee ID: TEST-ID)' };
  writeFileSync(path, JSON.stringify({ profile: 'test-profile', adapterId: 'concur', reviewerContext: 'Test context only', approvalStatus: 'Fixture Review', approver, ...patch }), { mode: 0o600 });
  const calls = [];
  const notices = [];
  const options = { path, notice: text => notices.push(text), call(profile, command, body) {
    calls.push({ profile, command, body });
    if (command === 'tabs') return [{ tabId: 10, adapterIds: ['other'] }, { tabId: 20, adapterIds: ['concur'] }, { tabId: 30, adapterIds: ['concur'] }];
    assert.equal(command, 'runs.start', 'must not answer a pending approval');
  } };
  return { path, options, calls, notices, approver };
}

test('setup binds the full employee identity on the selected tab and starts no submission', t => {
  const { options, calls, notices, approver } = instance(t);
  run(['setup', '--tab', '30', 'TEST-INVOICE'], options);
  assert.deepEqual(calls.map(c => [c.profile, c.command]), [['test-profile', 'tabs'], ['test-profile', 'runs.start']]);
  const { workflowId, inputs, tabs } = calls[1].body;
  assert.equal(workflowId, 'set-invoice-workflow-approver');
  const { searchText, directoryResult, selectedName } = approver;
  assert.deepEqual(inputs, { invoiceNumber: 'TEST-INVOICE', searchText, directoryResult, selectedName });
  assert.deepEqual(tabs, { invoice: 30 });
  assert.match(notices.join('\n'), /Test context only/);
});

test('submit binds the runtime invoice and exact displayed total, not policy or lookup data', t => {
  const { options, calls } = instance(t, { invoiceNumber: 'STALE', expectedTotal: '0' });
  run(['submit', 'TEST-INVOICE', '$1,234.00', '--tab', '20'], options);
  assert.deepEqual(calls.map(c => c.command), ['tabs', 'runs.start']);
  assert.equal(calls[1].body.workflowId, 'submit-reviewed-invoice');
  assert.deepEqual(calls[1].body.inputs, { invoiceNumber: 'TEST-INVOICE', expectedTotal: '$1,234.00', displayName: 'Fixture Reviewer', approvalStatus: 'Status: Fixture Review' });
});

test('a blank expected approval stage stops submission before contacting the bridge', t => {
  const { options, calls } = instance(t, { approvalStatus: ' ' });
  assert.throws(() => run(['submit', 'TEST', '1.00'], options), /Missing approvalStatus/);
  assert.deepEqual(calls, []);
});

test('missing or blank review inputs and force flags stop before a bridge call', t => {
  const { options, calls } = instance(t);
  for (const args of [['submit', 'TEST'], ['submit', 'TEST', ' '], ['submit', '', '1'], ['submit', 'TEST', '1', '--force']]) {
    assert.throws(() => run(args, options));
  }
  assert.deepEqual(calls, []);
});

test('ambiguous and wrong-adapter tabs cannot start a run', t => {
  const { options, calls } = instance(t);
  assert.throws(() => run(['setup', 'TEST'], options), /Multiple matching tabs/);
  assert.throws(() => run(['setup', 'TEST', '--tab', '10'], options), /No matching invoice tab/);
  assert.deepEqual(calls.map(c => c.command), ['tabs', 'tabs']);
});

test('binding a name without its directory ID is rejected before contacting the bridge', t => {
  const { options, calls } = instance(t, { approver: { searchText: 'Reviewer', directoryResult: 'Fixture (Employee ID: )', selectedName: 'Fixture (review@example.test)', displayName: 'Fixture' } });
  assert.throws(() => run(['setup', 'TEST'], options), /full directory name and Employee ID/);
  assert.deepEqual(calls, []);
});

test('group-readable and symlinked private bindings cannot launch runs', t => {
  const { path, options, calls } = instance(t);
  chmodSync(path, 0o640);
  assert.throws(() => run(['setup', 'TEST'], options), /0600/);
  chmodSync(path, 0o600);
  symlinkSync(path, path + '.link');
  assert.throws(() => run(['setup', 'TEST'], { ...options, path: path + '.link' }), { code: 'ELOOP' });
  assert.deepEqual(calls, []);
});

test('uncertain writes leave a recoverable run ID and are not retried', t => {
  const { options, notices } = instance(t);
  let starts = 0;
  options.call = (_profile, command, body) => {
    if (command === 'tabs') return [{ tabId: 20, adapterIds: ['concur'] }];
    assert.ok(notices.some(text => text.includes(body.runId)));
    starts++;
    throw new Error('reply lost');
  };
  assert.throws(() => run(['submit', 'TEST', '1.00'], options), /reply lost/);
  assert.equal(starts, 1);
});
