// All messages are invented (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slackTextOf } from './slack-blocks-text.ts';

const flat = '_Tout est en ligne._ Voir <https://example.com/1|PR 1>. • _Un_ : fait • _Deux_ : reste A &amp; B';

test('a bot message in blocks keeps its lines; Slack\'s own `text` has none', () => {
  const said = '_Tout est en ligne._ Voir <https://example.com/1|PR 1>.\n• _Un_ : fait\n• _Deux_ : reste A &amp; B';
  assert.equal(slackTextOf({ text: flat, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: said } }] }), said);
});

test('rich text: styles, links, people, nested and numbered lists, quotes, code', () => {
  const t = (text: string, style?: unknown) => ({ type: 'text', text, ...(style ? { style } : {}) });
  const sec = (...elements: unknown[]) => ({ type: 'rich_text_section', elements });
  const blocks = [{ type: 'rich_text', elements: [
    sec(t('Bilan ', { bold: true }), t('pour '), { type: 'user', user_id: 'U0ALICE01' }, t(' A & B\n')),
    { type: 'rich_text_list', style: 'bullet', indent: 0, elements: [sec(t('un')), sec({ type: 'link', url: 'https://example.com/?a=1&b=2', text: 'deux' })] },
    { type: 'rich_text_list', style: 'bullet', indent: 1, elements: [sec(t('sous'))] },
    { type: 'rich_text_list', style: 'ordered', indent: 0, offset: 2, elements: [sec(t('trois'))] },
    { type: 'rich_text_quote', elements: [t('cité')] },
    { type: 'rich_text_preformatted', elements: [t('x = 1')] },
  ] }];
  assert.equal(
    slackTextOf({ text: 'Bilan pour <@U0ALICE01>', blocks }),
    '*Bilan* pour <@U0ALICE01> A &amp; B\n• un\n• <https://example.com/?a=1&amp;b=2|deux>\n    • sous\n3. trois\n&gt; cité\n```\nx = 1\n```',
  );
});

test('`text` stays when it has lines already, or when the blocks do not hold all of it', () => {
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'autre\nchose' } }];
  assert.equal(slackTextOf({ text: 'a\nb', blocks }), 'a\nb');
  assert.equal(slackTextOf({ text: 'le vrai message', blocks }), 'le vrai message');
  assert.equal(slackTextOf({ text: 'seul' }), 'seul');
  assert.equal(slackTextOf({ text: '', blocks }), '', 'an empty text keeps its own fallback');
  assert.equal(slackTextOf(null), '');
});
