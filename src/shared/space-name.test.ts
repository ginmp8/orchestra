import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPACE_NAME_MAX, checkSpaceName, nameUnderHeader, orderByTicket, roleLook, shortenTitle, spaceLabel, ticketGroups, ticketRow } from './space-name.ts';
import { parsePlanNames } from './noagent-pane.ts';

const row = (id: string, branch: string, createdAt: number, ticket?: string, spaceName?: string) => ({ id, branch, createdAt, parentId: 'p', ...(ticket ? { ticket } : {}), ...(spaceName ? { spaceName } : {}) });

test('the label is the space name, else the branch untouched', () => {
  assert.equal(spaceLabel({ branch: 'witty-falcon' }), 'witty-falcon');
  assert.equal(spaceLabel({ branch: 'docs/adr-0120', spaceName: 'Staging Verdict' }), 'Staging Verdict');
});

test('a space name is one line of at most 40 characters, refused when longer, never cut', () => {
  assert.deepEqual(checkSpaceName('  Export \n comptable '), { ok: true, name: 'Export comptable' });
  assert.equal(checkSpaceName('é'.repeat(SPACE_NAME_MAX)).ok, true);
  assert.equal(checkSpaceName('é'.repeat(SPACE_NAME_MAX + 1)).ok, false);
  assert.equal(checkSpaceName(' \n ').ok, false);
});

test('a long ticket title is cut at a word, within the limit', () => {
  const t = shortenTitle('B2a: The app attaches to the daemon, shows the fleet live and reconnects');
  assert.equal(t, 'B2a: The app attaches to the daemon…');
  assert.ok([...t].length <= SPACE_NAME_MAX);
  assert.equal(shortenTitle('Short'), 'Short');
});

test('the rôle is read only on a spawned agent; the planner and the Boucle have their own word', () => {
  assert.equal(roleLook({ branch: 'review-notes' }), null);
  assert.deepEqual(roleLook({ branch: 'review-901', parentId: 'p' }), { word: 'relit', family: 'controle' });
  assert.equal(roleLook({ branch: 'renamed', spawnRole: 'implementer' })?.word, 'code');
  assert.equal(roleLook({ branch: 'explo-plan-ab12cd34', parentId: 'p' })?.word, 'planifie');
  assert.equal(roleLook({ branch: 'boucle-paiement', noAgent: true })?.family, 'organise');
});

test('children: no-ticket rows first in their own order, then each ticket as it happened', () => {
  const kids = [row('i2', 'impl-902', 6, '902'), row('fix', 'impl-901-2', 10, '901'), row('x', 'explo-a', 9), row('r1', 'review-901', 7, '901'), row('i1', 'impl-901', 5, '901'), row('y', 'explo-b', 1)];
  assert.deepEqual(orderByTicket(kids).map((k) => k.id), ['x', 'y', 'i1', 'r1', 'fix', 'i2']);
  assert.deepEqual(orderByTicket([kids[2], kids[5]]).map((k) => k.id), ['x', 'y']);
});

test('a ticket is never guessed from a name, and its header reads the first coder', () => {
  assert.deepEqual(ticketGroups([row('a', 'impl-901', 1)]), []);
  const g = ticketGroups([row('t', 'accept-901', 1, '901', 'Critères'), row('c', 'impl-901', 2, '901', 'Bouton de remboursement')]);
  assert.deepEqual(g, [{ ticket: '901', name: 'Bouton de remboursement', firstName: 'Critères', ids: ['t', 'c'] }]);
});

test('a running ticket reads the same with one agent or several: its first row has the name and the number', () => {
  const coder = row('c', 'impl-901', 1, '901', 'Export');
  const [alone] = ticketGroups([coder]);
  const [two] = ticketGroups([coder, row('r', 'review-901', 2, '901', 'Export')]);
  assert.deepEqual(ticketRow(alone, 'c', false), { showTicket: true, first: true });
  assert.deepEqual(ticketRow(two, 'c', false), ticketRow(alone, 'c', false));
  assert.deepEqual(ticketRow(two, 'r', false), { above: 'Export', showTicket: false, first: false });
  assert.deepEqual(ticketRow(two, 'c', true), { above: 'Export', showTicket: false, first: true });
});

test('under its header a row says only what the header does not', () => {
  assert.equal(nameUnderHeader('Export', 'Export'), '');
  assert.equal(nameUnderHeader('Export, corrections', 'Export'), 'corrections');
  assert.equal(nameUnderHeader('Exportation', 'Export'), 'Exportation');
});

test('plan names: the plan\'s own short name, else its title cut', () => {
  assert.deepEqual(parsePlanNames(JSON.stringify({ tickets: [{ id: '1', title: 'A long title', name: 'Court' }, { id: '2', title: 'x'.repeat(60) }] })), { 1: 'Court', 2: `${'x'.repeat(39)}…` });
  assert.deepEqual(parsePlanNames(''), {});
});
