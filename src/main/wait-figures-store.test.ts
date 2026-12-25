// #1137 — the judge's figures in the store and the report: per period, per model, and nothing but day × figure × model × count.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../cli/help.ts'; // first: help ↔ feature-cmd import each other
import { openFeatureStore, recordWaitFigure } from './feature-store.ts';
import type { WaitFigure } from '../shared/wait-figures.ts';
import { runFeatureCommand } from '../cli/feature-cmd.ts';

const DAY = 86_400_000;
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wait-figures-'));
const report = (h: string, ...args: string[]) => runFeatureCommand(['report', '--feature', 'waiting-list', ...args], { home: h, now: () => Date.now() });

test('the report gives, per period, every figure and the model used', () => {
  const h = home();
  const at = (days: number) => Date.now() - days * DAY;
  const add = (figure: WaitFigure, model: string, days = 0) => recordWaitFigure(h, { figure, model, at: at(days) });
  add('judged', 'claude-haiku-5-5');
  add('judged', 'claude-haiku-5-5');
  add('opened', 'claude-haiku-5-5');
  add('unsure', 'claude-haiku-5-5');
  add('missed', 'claude-haiku-5-5');
  add('nothing-to-do', 'claude-haiku-5-5');
  add('failed', 'claude-sonnet-5-6');
  add('missed', 'claude-sonnet-5-6');
  add('missed-not-model', 'claude-opus-5-6');
  add('judged', 'claude-opus-5-6', 40);
  const text = report(h).stdout;
  assert.match(text, /7d: 2 turn\(s\) judged, 1 wait\(s\) opened, 1 unsure, 2 missed, 1 « rien à faire », 1 failed call\(s\), 1 missed not on the model/);
  assert.match(text, /claude-haiku-5-5: 2 judged, 1 opened, 1 unsure, 1 missed, 1 « rien à faire », 0 failed\n\s+claude-sonnet-5-6: 0 judged, 0 opened, 0 unsure, 1 missed, 0 « rien à faire », 1 failed\n/);
  assert.match(text, /90d: 3 turn\(s\) judged/);
  const row = JSON.parse(report(h, '--json').stdout).features[0];
  assert.deepEqual(row.judge['30'].models, {
    'claude-haiku-5-5': { judged: 2, opened: 1, unsure: 1, missed: 1, nothingToDo: 1, failed: 0 },
    'claude-sonnet-5-6': { judged: 0, opened: 0, unsure: 0, missed: 1, nothingToDo: 0, failed: 1 },
  });
  assert.equal(row.judge['30'].missedNotModel, 1);
  assert.equal(row.judge['90'].judged, 3);
});

test('a row holds a day, a declared figure and a listed model: no text, no line', () => {
  const h = home();
  recordWaitFigure(h, { figure: 'judged', model: 'Publie-t-on la version ?' });
  recordWaitFigure(h, { figure: 'Publie-t-on la version ?' as never, model: 'claude-haiku-5-5' });
  recordWaitFigure(h, { figure: 'judged', model: 'claude-haiku-5-5' });
  const db = openFeatureStore(h);
  try {
    assert.deepEqual((db.prepare('PRAGMA table_info(judge_figures)').all() as { name: string }[]).map((c) => c.name), ['day', 'figure', 'model', 'n']);
    assert.deepEqual(db.prepare('SELECT figure, model, n FROM judge_figures').all(), [{ figure: 'judged', model: 'claude-haiku-5-5', n: 1 }]);
  } finally {
    db.close();
  }
});
