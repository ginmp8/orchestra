import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permissionLine, projectHumanWaits, questionLine, type HumanWaitSources } from './human-waits-projection.ts';
import type { HumanWait } from './human-waits.ts';

const words = (workspaceId: string, openedAt: number): HumanWait => ({ id: `w-${workspaceId}`, workspaceId, kind: 'words', line: 'Valider le texte', sure: true, openedAt });
const sources = (s: Partial<HumanWaitSources>): HumanWaitSources => ({ recorded: [], asks: [], gates: [], formalTurns: new Map(), ...s });

test('every kind is in one list, oldest first', () => {
  const list = projectHumanWaits(sources({
    recorded: [words('a', 30), { ...words('b', 10), id: 'stop:b', kind: 'stopped' }],
    asks: [{ workspaceId: 'c', requestId: 'r1', kind: 'permission', line: 'Autoriser Bash', openedAt: 20 }],
    gates: [{ gateId: 4, workspaceId: 'd', question: 'Publier ?', openedAt: 5 }],
  }));
  assert.deepEqual(list.map((w) => [w.kind, w.workspaceId]), [['gate', 'd'], ['stopped', 'b'], ['permission', 'c'], ['words', 'a']]);
});

test('no words row for the turn that asked a formal question; an earlier words wait and a stop stay', () => {
  const list = projectHumanWaits(sources({
    recorded: [words('same', 120), words('earlier', 50), { ...words('same', 130), id: 'stop:same', kind: 'stopped' }],
    formalTurns: new Map([['same', 100], ['earlier', 100]]),
  }));
  assert.deepEqual(list.map((w) => w.id), ['w-earlier', 'stop:same']);
});

test("a formal question's own text is its line; a permission names the tool and what it would run", () => {
  assert.equal(questionLine({ questions: [{ question: 'Which\nbranch?' }] }), 'Which branch?');
  assert.equal(questionLine({ questions: [{ question: 'A?' }, { question: 'B?' }] }), 'A? (+1)');
  assert.equal(questionLine({}), "Répondre à la question de l'agent");
  assert.equal(permissionLine('Bash', { command: 'make publish' }), 'Autoriser Bash : make publish');
  assert.equal(permissionLine('Write', {}), 'Autoriser Write');
  assert.ok(permissionLine('Bash', { command: 'x'.repeat(500) }).length <= 140);
});
