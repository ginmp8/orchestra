// All messages are invented (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slackToMarkdown } from './slack-mrkdwn.ts';

test('styles, links, people, places', () => {
  assert.equal(slackToMarkdown('*gras* _ital_ ~non~ `a*b &amp; c`'), '**gras** *ital* ~~non~~ `a*b & c`');
  assert.equal(slackToMarkdown('_Un « oui » suffit_, merci'), '*Un « oui » suffit*, merci');
  assert.equal(slackToMarkdown('<https://example.com/a?x=1&amp;y=2|PR 1>. <https://example.com>'), '[PR 1](<https://example.com/a?x=1&amp;y=2>). [https://example.com](<https://example.com>)');
  assert.equal(slackToMarkdown('<@U0A|Alice> <@U0B> <#C0A|produit> <!here> <!subteam^S1|@tech>'), '**@Alice** **@U0B** **#produit** **@here** **@tech**');
});

test('words that look like markdown stay words', () => {
  assert.equal(slackToMarkdown('a_b_c 2*3*4 [x](y) &lt;b&gt;'), 'a\\_b\\_c 2\\*3\\*4 \\[x\\](y) &lt;b&gt;');
  assert.equal(slackToMarkdown('# titre'), '\\# titre');
  assert.equal(slackToMarkdown('<javascript:alert(1)|clic>'), '\\<javascript:alert(1)\\|clic\\>');
});

test('lists, quotes and code are blocks of their own', () => {
  assert.equal(slackToMarkdown('Fait :\n• un\n    ◦ sous\n• deux\nSuite\n&gt; cité\nfin'), 'Fait :\n\n- un\n    - sous\n- deux\n\nSuite\n\n> cité\n\nfin');
  assert.equal(slackToMarkdown('avant ```a &lt; b\n*c*``` après'), 'avant\n\n```\na < b\n*c*\n```\n\naprès');
});

test('a message kept on one line gets its items and paragraphs back', () => {
  assert.equal(slackToMarkdown('Bilan. • _Un_ : fait. • _Deux_ : reste.  Merci'), 'Bilan.\n\n- *Un* : fait.\n- *Deux* : reste.\n\nMerci');
});
