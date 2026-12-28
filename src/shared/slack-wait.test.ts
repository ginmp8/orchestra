// #1138 — the pure rules of a wait in Slack. All names and messages are invented (public repo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSlackWait, isBareApproval, shouldPostWait, slackWaitParts, SLACK_WAIT_PART } from './slack-wait.ts';
import { slackMrkdwnFrom } from './slack-core.ts';
import { MISSED_WAIT_LINE } from './wait-figures.ts';
import { parseSlackPermission } from './slack-question.ts';

test('shouldPostWait: the messages on globally and for the repo, a sure wait of any kind, no fil lié', () => {
  const on = { enabled: true, slackUserId: 'U0OWNER01', waitMessages: true };
  const wait = { kind: 'words' as const, sure: true, line: 'Valider le plan' };
  const base = { wait, settings: on, repo: undefined, hasLinkedThread: false };
  assert.equal(shouldPostWait(base), true);
  assert.equal(shouldPostWait({ ...base, repo: {} }), true, 'a repo posts unless switched off');
  assert.equal(shouldPostWait({ ...base, repo: { slackWaitMessages: false } }), false);
  assert.equal(shouldPostWait({ ...base, wait: { ...wait, sure: false } }), false);
  assert.equal(shouldPostWait({ ...base, wait: { ...wait, line: MISSED_WAIT_LINE } }), false, 'opened by « il m’attendait », not judged');
  assert.equal(shouldPostWait({ ...base, hasLinkedThread: true }), false);
  assert.equal(shouldPostWait({ ...base, settings: { ...on, waitMessages: false } }), false, 'switched off');
  assert.equal(shouldPostWait({ ...base, settings: { ...on, enabled: false } }), false);
  assert.equal(shouldPostWait({ ...base, settings: { ...on, slackUserId: '' } }), false);
  for (const kind of ['formal-question', 'permission', 'gate', 'stopped'] as const) assert.equal(shouldPostWait({ ...base, wait: { ...wait, kind } }), true, `${kind} passes the same gate`);
});

test('isBareApproval: only a reply whose every word approves', () => {
  for (const yes of ['ok', 'OK.', 'oui', 'Oui !', 'go', 'send ok', 'SEND OK', 'ok go', 'vas-y', 'Vas y', 'c’est bon', "d'accord", 'ok merci', 'yes please', 'lgtm', 'validé', '👍', '👍🏽', ':+1:', ':white_check_mark:', '<@U0BOT0001> ok', 'approuvé', 'je valide', 'c’est ok', 'ok pour moi', 'ça marche', 'do it', 'proceed', 'ok 🙂', 'ok :)', 'ok :slightly_smiling_face:', '+1', 'envoie-le', 'vas-y envoie-le', 'c’est parti', 'ok 🎉', 'ok :tada:', 'fais-le', 'allez-y', 'confirmé', 'ça me va', 'bien sûr', 'ça roule', 'ok top', 'entendu', 'carrément', 'Ça me va très bien', 'oui bien sûr']) assert.equal(isBareApproval(yes), true, yes);
  for (const no of ['', 'non', 'no', 'ok, but rename the file first', 'oui mais demain', 'go through the list again', 'send it to the other team', 'merci', 'why?', ':-1:', '👎', 'ok?  and the tests', 'it', '🙂', 'ok 👎', 'ok :thumbsdown:', 'pas ok', 'je ne valide pas', 'do it tomorrow', '-1', '+1 but later', 'le', '🎉', 'envoie-le à Alice', 'c’est parti en vacances', 'ok ?', 'ok, mais…', 'ça me va pas', 'bien sûr que non', 'ça roule ?', 'top']) assert.equal(isBareApproval(no), false, no);
});

test('every word that allows a permission is a bare approval, so a settled permission thread refuses it', () => {
  for (const word of ['oui', 'yes', 'allow', 'autoriser', 'autorise', 'Autorisé !']) assert.equal(isBareApproval(word), true, word);
  for (const word of ['oui', 'yes', 'allow', 'autoriser', 'autorise']) assert.equal(parseSlackPermission(word), 'allow', word);
});

test('slackWaitParts: nothing is lost, each part fits one message, code fences kept balanced', () => {
  assert.deepEqual(slackWaitParts('  short  '), ['short']);
  assert.deepEqual(slackWaitParts(' '), []);
  const words = (s: string): string[] => s.replace(/```/g, '').split(/\s+/).filter(Boolean);
  for (const long of [
    Array.from({ length: 300 }, (_, k) => `**Q${k}** - a question & its <answer>?${k % 3 ? '' : '\n'}`).join('\n'),
    Array.from({ length: 3000 }, (_, k) => `word${k}`).join(' '),
    `Before\n\`\`\`\n${Array.from({ length: 900 }, (_, k) => `x${k} = 1`).join('\n')}\n\`\`\`\nRun it?`,
  ]) {
    const parts = slackWaitParts(long);
    assert.ok(parts.length > 1);
    assert.deepEqual(words(parts.join('\n')), words(long));
    for (const p of parts) {
      assert.ok(slackMrkdwnFrom(p).length <= SLACK_WAIT_PART, `${slackMrkdwnFrom(p).length}`);
      assert.equal((p.match(/^```/gm) ?? []).length % 2, 0);
    }
  }
  assert.equal(slackWaitParts('😀'.repeat(5000)).join('').replace(/\n/g, '').length, 10_000);
});

test('formatSlackWait: what is expected, the end of the message, the hint, the link only with an https base; nothing pings', () => {
  const body = formatSlackWait({ line: 'Valider <!channel>\nle plan', lastMessage: 'Here is **the plan**. <!here> Go?', workspaceId: 'ws-1', mobileBase: 'https://box.tail0000.ts.net:8443' }).text;
  assert.match(body, /Valider &lt;!channel&gt; le plan/);
  assert.match(body, /Here is \*the plan\*\. &lt;!here&gt; Go\?/);
  assert.match(body, /_Réponds dans ce fil\._ · <https:\/\/box\.tail0000\.ts\.net:8443\/#w=ws-1\|Ouvrir dans Orchestra>/);
  const bare = formatSlackWait({ line: 'Valider', lastMessage: undefined, workspaceId: 'ws-1', mobileBase: '' }).text;
  assert.ok(bare.endsWith('_Réponds dans ce fil._'));
  assert.ok(!bare.includes('Ouvrir'));
});
