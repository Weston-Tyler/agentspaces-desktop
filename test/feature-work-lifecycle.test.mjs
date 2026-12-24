import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../app/store.mjs';
import { Engine } from '../app/engine.mjs';

const minute = 60_000;
const owner = null;
const builder = { sessionId: 'builder' };
const reviewer = { sessionId: 'reviewer' };
const tester = { sessionId: 'tester' };
const op = (action, data = {}) => ({ action, deliveryId: randomUUID(), ...data });
const brief = paths => op('create', {
  title: 'Prevent duplicate checkout', brief: 'Verify retries bill exactly once.',
  repository: 'https://example.invalid/store', base: 'a'.repeat(40), allowedFiles: paths,
});
const locks = ['/synthetic/slot-a', '/synthetic/slot-b'];
const machine = () => op('machine_create', {
  name: 'Test machine', host: 'fixture', lockPaths: locks, gateCommand: [],
});
const request = (machineId, extra) => op('machine_request', {
  machineId, title: 'Checkout tests', minutes: 1, ...extra,
});
const acquire = entryId => op('machine_acquire', { entryId });
const release = entryId => op('machine_release', { entryId, summary: 'Runner stopped and locks returned.' });

// The only doubles are the clock, local participants and model boundary.
// The actual WorkBoard signs, persists and restores every mutation.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'as-coordination-'));
  const profile = { id: 'test-scope', account: 'fixture', active: true, policy: 'local-retrieval' };
  let now = Date.now();
  let engine;
  const revoked = new Set();
  function close() {
    engine?.workBoard.close();
    if (engine) assert.equal(engine.modelCalls, 0);
  }
  function restart() {
    close();
    engine = new Engine(new Store(root), { diagnostics: () => ({}), close() {} }, {
      clock: () => now, nativeFactory: () => assert.fail('Unexpected native call'),
    });
    engine.workspace.index = { profile };
    engine.catalog = [builder, reviewer, tester].map(({ sessionId: id }) => ({
      id, host: 'fixture', scopeId: profile.id, account: profile.account, title: id,
      nativeThreadId: 'native-' + id, provider: 'codex', project: 'shop',
    }));
    engine.store.data.projects.shop = { id: 'shop', account: profile.account, metadataGrant: true };
    engine.workspace.sessionAllowed = () => true;
    engine.permissions = ({ id }) => ({ enrolled: true, retrieve: !revoked.has(id), share: !revoked.has(id) });
    engine.discussions.participant = ({ sessionId }) => {
      if (revoked.has(sessionId)) throw new Error('Source revoked');
      return engine.session(sessionId);
    };
  }
  t.after(() => { try { close(); } finally { rmSync(root, { force: true, recursive: true }); } });
  restart();
  return {
    get board() { return engine.workBoard; }, restart, revoked,
    advance(ms) { now += ms; },
    snapshot() { return readFileSync(engine.workBoard.path); },
    change(input, actor) { return engine.workBoard.mutate(input, actor); },
  };
}

test('different spellings of the same repository path cannot be held by two lanes', async t => {
  const f = fixture(t);
  const first = await f.change(brief('src/checkout.js'), builder);
  await f.change(op('claim', { entryId: first.entryId }), builder);
  f.restart();
  for (const path of ['./src/checkout.js', 'src//checkout.js', 'src/./checkout.js', '.', 'src/.']) {
    const item = await f.change(brief(path), reviewer);
    await assert.rejects(f.change(op('claim', { entryId: item.entryId }), reviewer),
      { code: 'work_paths_conflict' }, path);
  }
  // A shared string prefix alone does not imply a shared directory.
  const unrelated = await f.change(brief('src/checkout.jsx'), reviewer);
  assert.equal((await f.change(op('claim', { entryId: unrelated.entryId }), reviewer)).status, 'claimed');
});

test('an owner-admitted reservation can be released by its requester after restart', async t => {
  const f = fixture(t);
  const { machineId } = await f.change(machine(), owner);
  const job = await f.change(request(machineId, { exclusive: true }), builder);
  const admission = await f.change(acquire(job.entryId), owner);
  assert.equal(admission.actor, 'desktop-owner');
  f.restart();
  await assert.rejects(f.change(release(job.entryId), reviewer), /requester/);
  assert.equal((await f.change(release(job.entryId), builder)).status, 'released');
  const next = await f.change(request(machineId, { exclusive: true }), reviewer);
  const admitted = await f.change(acquire(next.entryId), reviewer);
  assert.deepEqual(admitted.lockPaths.sort(), locks);
});

test('revoked requesters lose duplicate access and only the owner can release on their behalf', async t => {
  const f = fixture(t);
  const { machineId } = await f.change(machine(), owner);
  const job = await f.change(request(machineId), builder);
  const acquireOnce = acquire(job.entryId);
  const held = await f.change(acquireOnce, builder);
  const cleanup = release(job.entryId);
  f.revoked.add(builder.sessionId);
  f.restart();
  const before = f.snapshot();
  await assert.rejects(f.change(acquireOnce, builder), /revoked/);
  await assert.rejects(f.change(cleanup, builder), /revoked/);
  await assert.rejects(f.change(cleanup, reviewer), /requester/);
  await assert.rejects(f.change(cleanup, { sessionId: 'unknown' }), /Unknown session/);
  assert.deepEqual(f.snapshot(), before);
  const row = f.board.machines(owner, { entryId: job.entryId }).requests[0];
  assert.equal(row.state, 'reserved');
  assert.deepEqual(row.admission.slotIds, held.slotIds);
  assert.equal((await f.change(cleanup, owner)).status, 'released');
  f.restart();
  assert.equal(f.board.machines(owner, { entryId: job.entryId }).requests[0].event.actor, 'desktop-owner');
});

test('signed path spelling survives a reopen while roots and aliases remain mutually exclusive', async t => {
  const f = fixture(t);
  for (const path of ['../outside', 'src/../sibling', '/absolute', './C:/escape', 'src/a\0b']) {
    await assert.rejects(f.change(brief(path), builder), /repository-relative/);
  }
  const scope = 'docs/notes.md\n./src//./checkout.js';
  const first = await f.change(brief(scope), builder);
  await f.change(op('claim', { entryId: first.entryId, leaseMinutes: 1 }), builder);
  const second = await f.change(brief('src\\checkout.js'), reviewer);
  const original = f.board.view(owner, { entryId: first.entryId }).items[0];
  f.restart();
  const attempt = op('claim', { entryId: second.entryId });
  await assert.rejects(f.change(attempt, reviewer), { code: 'work_paths_conflict' });
  const restored = f.board.view(owner, { entryId: first.entryId }).items[0];
  assert.equal(restored.value.allowedFiles, scope);
  assert.equal(restored.hash, original.hash);
  f.advance(minute);
  assert.equal((await f.change(attempt, reviewer)).holderSource, reviewer.sessionId);
  await assert.rejects(f.change(op('renew', { entryId: first.entryId }), builder), { code: 'work_claim_expired' });
});

test('exclusive FIFO protects a spare slot, rolls back failed cleanup and fences expired admissions', async t => {
  const f = fixture(t);
  const { machineId } = await f.change(machine(), owner);
  const queue = () => f.board.machines(owner).requests;
  const stateOf = id => queue().find(r => r.entryId === id).state;
  const one = await f.change(request(machineId), builder);
  f.advance(1);
  const whole = await f.change(request(machineId, { exclusive: true }), reviewer);
  f.advance(1);
  const next = await f.change(request(machineId), tester);

  // Three simultaneous turns on the same board. A later single-slot request
  // must not leapfrog an earlier whole-machine request.
  const [first, exclusive, later] = await Promise.allSettled([
    f.change(acquire(one.entryId), builder), f.change(acquire(whole.entryId), reviewer),
    f.change(acquire(next.entryId), tester),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(first.value.requiresActualLocks, true);
  assert.equal(first.value.lockPaths.length, 1);
  assert.equal(exclusive.reason.code, 'machine_busy');
  assert.equal(later.reason.code, 'machine_waiting');

  const before = f.snapshot();
  const cleanup = release(one.entryId);
  await assert.rejects(f.change({ ...cleanup, summary: ' ' }, builder), /summary/);
  assert.deepEqual(f.snapshot(), before);
  f.restart();
  assert.equal(stateOf(one.entryId), 'reserved');
  await f.change(cleanup, builder);
  const admission = acquire(whole.entryId);
  const [accepted, replay] = await Promise.all([
    f.change(admission, reviewer), f.change(admission, reviewer),
  ]);
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.slotIds, accepted.slotIds);
  assert.deepEqual(accepted.lockPaths.slice().sort(), locks);
  assert.equal(new Set(accepted.slotIds).size, locks.length);

  f.advance(minute - 1);
  await assert.rejects(f.change(acquire(next.entryId), tester), { code: 'machine_busy' });
  f.advance(1);
  f.restart();
  assert.equal(stateOf(whole.entryId), 'reconciliation_required');
  await assert.rejects(f.change(acquire(next.entryId), tester), { code: 'machine_reconciliation_required' });
  const reconcile = op('machine_reconcile', { entryId: whole.entryId, summary: 'Owner confirmed cleanup.' });
  await assert.rejects(f.change(reconcile, reviewer), /owner/);
  // Cleanup and owner reconciliation race. Only one can retire the held slots.
  const outcomes = await Promise.allSettled([
    f.change(release(whole.entryId), reviewer), f.change(reconcile, owner),
  ]);
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
  const resumed = await f.change(acquire(next.entryId), tester);
  assert.equal(resumed.lockPaths.length, 1);
  assert.ok(!accepted.slotIds.includes(resumed.slotIds[0]));
  f.restart();
  assert.equal((await f.change(admission, reviewer)).duplicate, true);
  assert.equal(stateOf(whole.entryId), 'released');
  assert.deepEqual(queue().filter(r => r.state === 'reserved').map(r => r.entryId), [next.entryId]);
});

test('normal work keeps its age across heartbeats and restart, then expires exactly at the deadline', async t => {
  const f = fixture(t);
  const { machineId } = await f.change(machine(), owner);
  const first = await f.change(request(machineId), builder);
  const waiting = () => f.board.machines(reviewer).requests.filter(r => r.state === 'waiting')
    .sort((a,b) => a.position - b.position).map(r => [r.entryId, r.rank]);
  // Heartbeats keep the requester present without resetting time in line.
  for (let i = 0; i < 5; i++) {
    f.advance(9 * minute);
    await f.change(op('machine_heartbeat', { entryId: first.entryId }), builder);
    if (i === 2) f.restart();
  }
  const releaseRun = await f.change(request(machineId, { priority: 'release' }), owner);
  f.restart();
  assert.deepEqual(waiting(), [[first.entryId, 3], [releaseRun.entryId, 2]]);
  f.advance(5 * minute);
  await f.change(op('machine_heartbeat', { entryId: releaseRun.entryId }), owner);
  f.advance(5 * minute - 1);
  await assert.rejects(f.change(acquire(releaseRun.entryId), owner), { code: 'machine_waiting' });
  f.advance(1);
  assert.deepEqual(waiting(), [[releaseRun.entryId, 2]]);
  await assert.rejects(f.change(op('machine_heartbeat', { entryId: first.entryId }), builder), /not waiting/);
  assert.equal((await f.change(acquire(releaseRun.entryId), owner)).status, 'reserved');
});

const change = (action, entryId, fields = {}) => op(action, {
  entryId, branch: 'feature/checkout', head: 'b'.repeat(40),
  summary: 'Retry test at the cutoff', evidence: 'Synthetic checkout replay', ...fields,
});
const decision = entryId => op('decision_create', {
  title: 'Retry cutoff', question: 'How long should we remember a charge?',
  options: [{ id: 'short', label: 'Five minutes' }, { id: 'long', label: 'One day' }],
  recommendation: 'short', blockedWork: [entryId],
});
const answer = entryId => op('decision_answer', {
  entryId, optionId: 'long', rationale: 'Retries can arrive the following morning.',
});

test('owner and requester races retain one decision, leave work blocked and preserve the exact evidence chain', async t => {
  const f = fixture(t);
  const { entryId } = await f.change(brief('src/checkout.js'), builder);
  await f.change(op('claim', { entryId }), builder);
  const blocked = await f.change(change('update', entryId, { status: 'blocked' }), builder);
  const report = op('artifact_create', {
    name: 'retry.txt', workEntryId: entryId, text: 'Replayed 120 retries. One charge.',
  });
  const uploaded = await f.change(report, builder);
  const question = await f.change(decision(entryId), builder);
  const lane = () => f.board.lanes(owner).items.find(row => row.sessionId === builder.sessionId);
  const decisionRow = () => f.board.decisions(reviewer, { entryId: question.entryId }).items[0];
  const hash = decisionRow().hash;
  assert.equal(lane().status, 'waiting-owner');
  assert.equal(lane().provenance.entryId, question.entryId);
  const choice = answer(question.entryId);
  const withdrawal = op('decision_withdraw', { entryId: question.entryId, rationale: 'Superseded' });
  await assert.rejects(f.change(choice, reviewer), /Only the owner/);
  const [saved, second, competing] = await Promise.allSettled([
    f.change(choice, owner), f.change(choice, owner), f.change(withdrawal, builder),
  ]);
  assert.equal(saved.status, 'fulfilled');
  assert.equal(second.value.duplicate, true);
  assert.equal(second.value.resultEntryId, saved.value.resultEntryId);
  assert.match(competing.reason.message, /closed/);
  f.restart();
  const row = decisionRow();
  assert.equal(row.status, 'answered');
  assert.equal(row.answer.value.actor, 'desktop-owner');
  assert.equal(row.answer.value.optionId, 'long');
  assert.equal(row.hash, hash);
  assert.deepEqual(row.value.blockedWork, [entryId]);
  assert.equal(row.authorization, null);
  assert.equal(lane().status, 'blocked');
  assert.equal(lane().provenance.entryId, blocked.resultEntryId);
  assert.equal(lane().lastReport.digest, uploaded.digest);
  await assert.rejects(f.change({ ...choice, optionId: 'short' }, owner), /reused/);
  await assert.rejects(f.change(change('complete', entryId), reviewer), /live claim/);
  const complete = change('complete', entryId, { evidence: uploaded.entryId });
  const result = await f.change(complete, builder);
  f.restart();
  assert.equal((await f.change(complete, builder)).duplicate, true);
  const work = f.board.view(reviewer, { entryId }).items[0];
  assert.equal(work.status, 'completed');
  assert.deepEqual(work.results.map(r => r.entryId), [blocked.resultEntryId, result.resultEntryId]);
  const exact = work.results.at(-1).value.evidence;
  assert.equal(f.board.artifacts(reviewer, { entryId: exact }).items[0].value.artifact.text, report.text);
  f.revoked.add(builder.sessionId);
  assert.throws(() => f.board.artifacts(reviewer, { entryId: exact }), /unavailable/);
  await assert.rejects(f.change(complete, builder), /revoked/);
  assert.equal(lane(), undefined);
});

test('reassigning an expired lease rejects stale progress and late evidence without losing earlier records', async t => {
  const f = fixture(t);
  const { entryId } = await f.change(brief('src/checkout.js'), builder);
  const claim = op('claim', { entryId, leaseMinutes: 1 });
  const old = await f.change(claim, builder);
  const progress = await f.change(change('update', entryId, { status: 'in_progress' }), builder);
  f.advance(minute);
  const [won, lost] = await Promise.allSettled([
    f.change(op('claim', { entryId }), reviewer), f.change(op('claim', { entryId }), tester),
  ]);
  assert.equal(won.status, 'fulfilled');
  assert.equal(lost.reason.code, 'work_claim_conflict');
  assert.notEqual(won.value.holder, old.holder);
  f.restart();
  assert.equal((await f.change(claim, builder)).duplicate, true);
  const before = f.snapshot();
  await assert.rejects(f.change(change('update', entryId, { status: 'blocked' }), builder), /live claim/);
  await assert.rejects(f.change(op('artifact_create', {
    name: 'late.txt', workEntryId: entryId, text: 'Late report',
  }), builder), /live claim/);
  await assert.rejects(f.change(change('complete', entryId, { evidence: '   ' }), reviewer), /evidence/);
  assert.deepEqual(f.snapshot(), before);
  const handback = await f.change(change('complete', entryId, { head: 'c'.repeat(40) }), reviewer);
  f.restart();
  const row = f.board.view(tester, { entryId }).items[0];
  assert.equal(row.completionHolder, won.value.holder);
  assert.deepEqual(row.results.map(r => [r.entryId, r.value.actor]), [
    [progress.resultEntryId, builder.sessionId], [handback.resultEntryId, reviewer.sessionId],
  ]);
});
