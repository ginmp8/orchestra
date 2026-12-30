import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkSlackMentions, mayHoldMention, unresolvedMentionWarning } from './slack-outbound-mentions.ts';
import { slackMrkdwnFrom } from './slack-core.ts';

const BOB = { id: 'U0BOB', name: 'bob.durand', displayName: 'Bob', realName: 'Bob Durand' };
const ALICE = { id: 'U0ALICE', name: 'alice.martin', displayName: 'Alice', realName: 'Alice Martin' };
const PEOPLE = [BOB, ALICE];
/** As the product runs it: the agent's CommonMark, converted, then linked. */
const link = (md: string, people = PEOPLE) => linkSlackMentions(slackMrkdwnFrom(md), people);
const kept = (md: string) => assert.equal(link(md).text, slackMrkdwnFrom(md), md);

test('rule 1: the display name, full name or handle of one person of the thread, whatever the case', () => {
  assert.deepEqual(link("@Bob C'est bon, @ALICE MARTIN et @alice.martin."), { text: "<@U0BOB> C'est bon, <@U0ALICE> et <@U0ALICE>.", unresolved: [] });
  assert.equal(link("**@Bob** _@Alice_ (@bob) @Bob's > @Alice !").text, "*<@U0BOB>* _<@U0ALICE>_ (<@U0BOB>) <@U0BOB>'s &gt; <@U0ALICE> !");
  assert.equal(link('- @Bob\n> @Alice\n# @Bob').text, '• <@U0BOB>\n> <@U0ALICE>\n*<@U0BOB>*');
  assert.equal(link('@Alice Martin').text, '<@U0ALICE>', 'the longest name wins');
});

test('rule 1: the form the agent is shown (`@Name (ID)`) does not repeat the id', () => {
  assert.equal(link('@Bob (U0BOB) ok').text, '<@U0BOB> ok');
  assert.equal(link('@Bob (U0ALICE) ok').text, '<@U0BOB> (U0ALICE) ok');
});

test('rule 2: nobody or several people of that name ⇒ the text stays and is reported once', () => {
  const twins = [BOB, { id: 'U0OTHERB', displayName: 'bob' }];
  assert.deepEqual(link('@Bob and @Bob', twins), { text: '@Bob and @Bob', unresolved: ['@Bob'] });
  assert.deepEqual(link('@Zed, @Bobby and @Chloé.'), { text: '@Zed, @Bobby and @Chloé.', unresolved: ['@Zed', '@Bobby', '@Chloé'] });
  assert.deepEqual(link('@Bob', [{ ...BOB, deleted: true } as typeof BOB]).unresolved, ['@Bob']);
  assert.equal(mayHoldMention('nothing here, a@b.com'), false);
  assert.equal(mayHoldMention('@Bob'), true);
});

test('rule 3: code, links and addresses are never converted nor reported', () => {
  for (const md of [
    '`@Bob`',
    '``a ` @Bob``',
    '```\n@Bob\n```',
    '~~~js\n@Bob\n~~~',
    '```\n@Bob',
    '> ```\n> @Bob\n> ```',
    '- ```\n  @Bob\n  ```',
    'text\n\n    @Bob\n\n    @Alice',
    '| who |\n|---|\n| @Bob |',
    '[@Bob](https://example.com/x)',
    'https://example.com/@Bob',
    'www.example.com/@Bob',
    'example.com/@Bob',
    '<https://example.com|@Bob>',
    'mail@Bob.fr and alice.martin@Bob and x+@Bob',
    '@types/node and @Bob/cli',
  ]) {
    kept(md);
    assert.deepEqual(link(md).unresolved, [], md);
  }
  kept('@Bob.example.com'); // a domain, not the person (reported, like any unknown @word)
  assert.equal(link('`code` @Bob `more`').text, '`code` <@U0BOB> `more`');
  assert.equal(link('```\nx\n```\n@Bob').text, '```\nx\n```\n<@U0BOB>');
});

test('rule 3: @here, @channel and @everyone never notify, even as a person’s name; an existing <@ID> stays', () => {
  const tricky = [...PEOPLE, { id: 'U0HERE', displayName: 'here' }, { id: 'U0ALL', displayName: 'channel', realName: 'everyone' }];
  assert.deepEqual(link('@here @channel @Everyone <!channel>', tricky), { text: '@here @channel @Everyone &lt;!channel&gt;', unresolved: [] });
  assert.deepEqual(link('<@U0ALICE> and <@U0NOBODY|x>'), { text: '<@U0ALICE> and <@U0NOBODY|x>', unresolved: [] });
});

test('the warning names the mention and gives the id syntax', () => {
  const w = unresolvedMentionWarning(['@Zed'], 'edit it');
  assert.match(w, /@Zed/);
  assert.match(w, /<@THEIR_SLACK_ID>/);
  assert.match(w, /edit it$/);
});
