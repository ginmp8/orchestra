// Bot slack (#813): the fil lié table survives a restart; a torn file is an empty table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PENDING_MAX_AGE_MS, configureFilLie, filLieKey, findFilLieByWorkspace, pendingDemandes, recordAgentPostedTs, recordFilLie, resolveFilLie, setFilLieReply, setPendingDemandes, wasPostedByAgent, AGENT_POSTED_TS_MAX } from './slack-fil-lie.ts';

test('record / reply / reverse lookup, persisted 0600, reloaded from disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fil-lie-'));
  const file = path.join(dir, 'slack', 'fil-lie.json');
  configureFilLie(file);
  const key = filLieKey({ team: 'T1', channel: 'C1', threadTs: '1.2' });
  assert.equal(resolveFilLie(key), undefined);
  recordFilLie(key, 'ws-9');
  setFilLieReply(key, '5.6');
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
  configureFilLie(file); // a restart
  assert.deepEqual(resolveFilLie(key), { workspaceId: 'ws-9', lastReplyTs: '5.6' });
  assert.equal(findFilLieByWorkspace('ws-9')?.key, key);
  assert.equal(findFilLieByWorkspace('ws-other'), undefined);
  assert.equal(filLieKey({ team: 'T1', channel: 'D1', threadTs: '1.2' }), 'T1:D1:1.2', 'a DM is keyed by thread, as a channel (#1080)');
  assert.throws(() => recordFilLie('bad key', 'x'));
  fs.writeFileSync(file, '{ torn');
  configureFilLie(file);
  assert.equal(resolveFilLie(key), undefined, 'a torn file is an empty table');
  configureFilLie(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pending demandes persist beside the table (a restart keeps them), stale ones are dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fil-lie-pending-'));
  const file = path.join(dir, 'fil-lie.json');
  configureFilLie(file);
  const fresh = { ts: '1700000001.000100', at: Date.now() };
  setPendingDemandes('ws-1', [fresh, { ts: '1700000002.000100', at: Date.now() }]);
  setPendingDemandes('ws-old', [{ ts: '1.1', at: Date.now() - PENDING_MAX_AGE_MS - 1000 }]);
  configureFilLie(file); // a restart
  assert.equal(pendingDemandes('ws-1').length, 2);
  assert.deepEqual(pendingDemandes('ws-1')[0], fresh);
  assert.deepEqual(pendingDemandes('ws-old'), [], 'a day-old demande is never answered');
  setPendingDemandes('ws-1', []);
  configureFilLie(file);
  assert.deepEqual(pendingDemandes('ws-1'), []);
  configureFilLie(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#873 an agent-posted ts belongs to ONE workspace + thread: persisted, never another workspace\'s (same thread too), newest 200 kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fil-lie-posted-'));
  const file = path.join(dir, 'fil-lie.json');
  try {
    configureFilLie(file);
    const key = filLieKey({ team: 'T1', channel: 'C1', threadTs: '1.2' });
    const other = filLieKey({ team: 'T1', channel: 'C1', threadTs: '9.9' });
    recordAgentPostedTs({ workspaceId: 'ws-a', key, ts: '10.1' });
    recordAgentPostedTs({ workspaceId: 'ws-a', key, ts: '10.1' }); // confirmed twice: one record
    configureFilLie(file); // a restart
    assert.equal(wasPostedByAgent('ws-a', key, '10.1'), true);
    assert.equal(wasPostedByAgent('ws-b', key, '10.1'), false, 'another workspace, same thread');
    assert.equal(wasPostedByAgent('ws-a', other, '10.1'), false, 'same workspace, another thread');
    assert.equal(wasPostedByAgent('ws-a', key, '10.2'), false, 'a ts nobody recorded');
    for (let i = 0; i < AGENT_POSTED_TS_MAX + 5; i++) recordAgentPostedTs({ workspaceId: 'ws-a', key, ts: `20.${i + 1}` });
    assert.equal(wasPostedByAgent('ws-a', key, '10.1'), false, 'the oldest fell off');
    assert.equal(wasPostedByAgent('ws-a', key, `20.${AGENT_POSTED_TS_MAX + 5}`), true);
  } finally {
    configureFilLie(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1080 upgrade: the former single link of the bot\'s DM is dropped, a channel link is kept, and a demande still owed keeps where to answer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fil-lie-upgrade-'));
  const file = path.join(dir, 'fil-lie.json');
  try {
    const now = Date.now();
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      entries: { 'T1:D1': { workspaceId: 'ws-dm', lastReplyTs: '3.1' }, 'T1:C1:1.2': { workspaceId: 'ws-c' }, 'T1:D1:5.5': { workspaceId: 'ws-thread' } },
      pending: { 'ws-dm': [{ ts: '4.1', at: now }, { ts: '4.2', at: now, key: 'T1:D1' }], 'ws-c': [{ ts: '4.3', at: now }] },
    }));
    configureFilLie(file);
    assert.equal(resolveFilLie('T1:D1'), undefined);
    assert.equal(findFilLieByWorkspace('ws-dm'), undefined);
    assert.equal(resolveFilLie('T1:C1:1.2')?.workspaceId, 'ws-c');
    assert.equal(resolveFilLie('T1:D1:5.5')?.workspaceId, 'ws-thread', 'a thread of the DM is not the former link');
    assert.deepEqual(pendingDemandes('ws-dm').map((d) => [d.ts, d.key]), [['4.1', 'T1:D1'], ['4.2', 'T1:D1']]);
    // the next write drops it from the file; the owed demandes survive a second restart
    setPendingDemandes('ws-c', pendingDemandes('ws-c'));
    assert.equal('T1:D1' in (JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: object }).entries, false);
    configureFilLie(file);
    assert.deepEqual(pendingDemandes('ws-dm').map((d) => d.key), ['T1:D1', 'T1:D1']);
  } finally {
    configureFilLie(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
