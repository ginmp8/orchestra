import test from 'node:test';
import assert from 'node:assert/strict';
import { findSkillRequests, insertSkillSection, renderSkillSection, skillFooter, type SkillRef } from './slack-skills.ts';
import { REQUEST_HEADING } from './slack-thread-prompt.ts';

const mp = (n: string): SkillRef => ({ name: `mattpocock-skills:${n}`, source: 'plugin' });
/** The shape of the owner's real set: a plugin, user skills, a project skill that shares a name with a plugin one. */
const SKILLS: SkillRef[] = [
  ...['to-tickets', 'to-spec', 'implement', 'implement-spec', 'triage', 'retro', 'handoff', 'tdd', 'research', 'grill-me', 'grilling', 'grill-with-docs', 'code-review', 'prototype', 'teach', 'pr', 'wait-what'].map(mp),
  { name: 'retro', source: 'user' },
  { name: 'fleet-status', source: 'user' },
  { name: 'yolo', source: 'project' },
  { name: 'release-vecna', source: 'project' },
  { name: 'loop', source: 'builtin' },
  { name: 'run', source: 'builtin' },
  { name: 'code-review', source: 'builtin' },
  { name: 'ship', source: 'project' },
  { name: 'verify', source: 'project' },
];

const run = (text: string, skills: SkillRef[] = SKILLS) => findSkillRequests(text, skills);
const launched = (text: string, skills?: SkillRef[]): string[] => run(text, skills).launch.map((l) => l.name.replace('mattpocock-skills:', 'mp:'));

/** The message that failed (2026-12-28), word for word. */
const FAILED = 'prends le relais, pose des questions et répond si nécessaire, /to-ticket puis implem yolo ultracode';

test('the failing sentence: to-tickets then implement, in that order; « yolo » read as a word and said', () => {
  const r = run(FAILED);
  assert.deepEqual(launched(FAILED), ['mp:to-tickets', 'mp:implement']);
  assert.equal(r.launch[0].typed, '/to-ticket');
  assert.equal(r.launch[0].close, true);
  assert.deepEqual(r.ignored.map((i) => i.typed), ['yolo']);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.ambiguous, []);
});

test('slash, prefix, spelling and position do not matter', () => {
  for (const text of [
    '/to-tickets',
    'peux-tu faire /to-ticket sur cette spec',
    'ok, /mattpocock-skills:to-tickets stp',
    '/TO-TICKETS',
    '/to_tickets',
    '/totickets',
    '/to-tickts maintenant',
    'to-ticket, puis on verra',
    'lance to-tickets',
    'mattpocock-skills:to-tickets',
    'utilise le skill to-tickets',
  ]) assert.deepEqual(launched(text), ['mp:to-tickets'], text);
});

test('one quoted word is still a name', () => {
  assert.deepEqual(launched('lance « to-tickets »'), ['mp:to-tickets']);
});

test('several skills keep their order', () => {
  assert.deepEqual(launched('to-ticket, puis implem'), ['mp:to-tickets', 'mp:implement']);
  assert.deepEqual(launched('/to-spec then /to-tickets and then implement'), ['mp:to-spec', 'mp:to-tickets', 'mp:implement']);
  assert.deepEqual(launched('triage puis /handoff'), ['mp:triage', 'mp:handoff']);
  assert.deepEqual(launched('/to-tickets -> implem -> pr'), ['mp:to-tickets', 'mp:implement', 'mp:pr']);
  assert.deepEqual(launched('/tdd /tdd'), ['mp:tdd']);
  assert.deepEqual(launched('*/to-tickets* puis yolo'), ['mp:to-tickets', 'yolo']);
});

test('a single word is a skill when the message names it as one', () => {
  assert.deepEqual(launched('retro'), ['retro']);
  assert.deepEqual(launched('lance triage sur #12'), ['mp:triage']);
  assert.deepEqual(launched('le skill handoff'), ['mp:handoff']);
  assert.deepEqual(launched('use the tdd skill on this'), ['mp:tdd']);
  assert.deepEqual(launched('implement #12'), ['mp:implement']);
});

test('the user copy wins a shared name; the plugin prefix still reaches the other', () => {
  assert.deepEqual(launched('/retro'), ['retro']);
  assert.deepEqual(launched('/mattpocock-skills:retro'), ['mp:retro']);
  assert.deepEqual(launched('/yolo corrige ça'), ['yolo']);
});

// ---- a normal sentence launches nothing ----

const PLAIN = [
  'can you triage this bug?',
  'implement the login page like we said',
  'fais un handoff à Paul avant vendredi',
  'on en parlera à la retro',
  'la retro de sprint est décalée',
  'I did some research on this, teach me what you find',
  'the triage is done, implement it',
  'prépare le prototype et la PR',
  'peux-tu implémenter ça ?',
  'we should handoff this to the other team tomorrow',
  'le code-review de Paul est arrivé, corrige ses remarques',
  'check release-vecna logs',
  'la release-vecna a planté hier',
  'the fleet-status page is broken',
  'les tickets sont prêts, ajoute-les to tickets',
  'il faut grill-me un peu moins, the grill-me skill is annoying',
  'yolo, fais-le',
  'go yolo ultracode',
  'research, then tell me',
  'regarde pr et dis-moi',
  'loop back with me',
  'et/ou le dossier /home/lmas/dev et l’URL https://x.io/to-tickets',
  'le fichier <https://github.com/x/y/blob/main/skills/to-tickets|to-tickets> est cassé',
  'la route POST /v1/messages répond 500',
  ':retro: :yolo:',
  // from the owner's real prompts: a skill being talked about, an API route
  'I really like the dashboard created by the helptech triage skill, i would like an app',
  'doesnt the handoff skill clear and resume ?',
  'for the retro skill, i would like the release to have a description',
  'the label will not be updated by the handoff skill',
  'retro?? non je rigole, rien à faire',
];
for (const text of PLAIN) {
  test(`launches nothing: ${text}`, () => {
    assert.deepEqual(launched(text), []);
    assert.deepEqual(run(text).ambiguous, []);
    assert.deepEqual(run(text).unknown, []);
  });
}

test('quoted text, code and links never launch', () => {
  for (const text of [
    '&gt; /to-tickets\nregarde ce que Paul a écrit',
    '> /yolo tout',
    '&gt;&gt;&gt; il dit :\n/yolo tout de suite',
    'il a tapé `/yolo` et ça a planté',
    'voici le log :\n```\n/to-tickets\n```',
    'vois <https://x.slack.com/archives/C1/p1|/yolo>',
    'je vais oublier de dire "use handoff"',
    'il m’a répondu « lance /yolo tout de suite »',
  ]) assert.deepEqual(launched(text), [], text);
});

test('a negation or a question about a skill launches nothing and is said', () => {
  for (const [text, why] of [
    ["n'utilise pas /tdd", 'negated'],
    ['sans /to-tickets cette fois', 'negated'],
    ["don't run /triage", 'negated'],
    ["c'est quoi /to-tickets ?", 'question'],
    ['what does /triage do?', 'question'],
  ] as const) {
    const r = run(text);
    assert.deepEqual(r.launch, [], text);
    assert.deepEqual(r.ignored.map((i) => i.why), [why], text);
  }
  assert.deepEqual(launched('pas de questions, /to-tickets'), ['mp:to-tickets']);
});

// ---- never a wrong skill in silence ----

test('talking about a skill, or working on it, launches nothing', () => {
  for (const text of [
    'remove the gtk release from /retro skill',
    'I already have a /retro skill, isnt it enough ?',
    'maybe update the /retro skill ?',
    'corrige /to-tickets',
  ]) {
    const r = run(text);
    assert.deepEqual(r.launch, [], text);
    assert.deepEqual(r.ignored.map((i) => i.why), ['mention'], text);
  }
  const route = run('the GET /diagnosis route answers 500, and dans /dev aussi');
  assert.deepEqual([route.launch, route.unknown], [[], []]);
  assert.deepEqual(launched('use the /triage skill on #12'), ['mp:triage']);
  assert.deepEqual(launched('re-run the triage skill with the live MCPs now'), ['mp:triage']);
});

test('a skill installed twice is one skill', () => {
  assert.deepEqual(launched('use fleet-status', [...SKILLS, { name: 'fleet-status', source: 'user' }]), ['fleet-status']);
});

test('a real ambiguity launches nothing and names the candidates', () => {
  const r = run('/grill cette idée');
  assert.deepEqual(r.launch, []);
  assert.equal(r.ambiguous.length, 1);
  assert.deepEqual([...r.ambiguous[0].candidates].sort(), ['mattpocock-skills:grill-me', 'mattpocock-skills:grilling']);
});

test('two plugins with the same name are asked, not guessed', () => {
  const two: SkillRef[] = [{ name: 'a:deploy', source: 'plugin' }, { name: 'b:deploy', source: 'plugin' }];
  assert.deepEqual(run('/deploy', two).launch, []);
  assert.equal(run('/deploy', two).ambiguous.length, 1);
  assert.deepEqual(launched('/b:deploy', two), ['b:deploy']);
});

test('an unknown slash name is said, never replaced by a neighbour', () => {
  const r = run('/to-tikcets-v2 puis /deploy');
  assert.deepEqual(r.launch, []);
  assert.deepEqual(r.unknown, ['/to-tikcets-v2', '/deploy']);
  assert.deepEqual(run('/pz').unknown, ['/pz']);
  assert.deepEqual(run('/ultracode').unknown, []);
});

test('a workspace without the skill: said, nothing launched', () => {
  assert.deepEqual(run('/to-tickets', []).unknown, ['/to-tickets']);
  assert.deepEqual(run('implement the thing', []).launch, []);
});

// ---- the review of PR 1257 ----

test('a route, a page or a near word is never taken for a skill', () => {
  for (const text of ['la page /shop est lente', '/skip the tests', '/metro est fermé', 'la route /run renvoie une 404', 'le endpoint /verify renvoie 500', 'wait what?', 'j’ai un bug avec /ship', 'the problem is /ship.', 'le /ship a planté hier', 'the /ship script is broken']) {
    assert.deepEqual(launched(text), [], text);
  }
});

test('a question, a negation, a report or an edit about a skill launches nothing', () => {
  for (const text of [
    'pourquoi /ship a échoué ?',
    'ton dernier /ship a cassé la prod',
    'c’est /ship qui a cassé ça',
    'est-ce que je dois lancer /ship',
    'faut pas que tu fasses /ship',
    'ne fais pas tout de suite /ship',
    'ajoute une note sur /verify dans CLAUDE.md',
    'Paul m’a demandé de run ship, réponds-lui non',
  ]) assert.deepEqual(launched(text), [], text);
});

test('a noun beside a named skill stays a noun', () => {
  assert.deepEqual(launched('suite à la retro, /to-tickets'), ['mp:to-tickets']);
  assert.deepEqual(launched('on a parlé du triage, /to-tickets'), ['mp:to-tickets']);
  assert.deepEqual(launched('c’est la suite du handoff, /implement'), ['mp:implement']);
  assert.deepEqual(launched('regarde le bug dans la page research, et /implement'), ['mp:implement']);
});

test('the second step is not lost after « puis »', () => {
  for (const tail of ['puis implémente', 'puis implem le tout', 'puis implem direct', 'puis tu implement', '. Puis implem', 'puis implémente en yolo']) {
    assert.deepEqual(launched(`/to-tickets ${tail}`), ['mp:to-tickets', 'mp:implement'], tail);
  }
});

test('a slash after an article or a verb is an order', () => {
  assert.deepEqual(launched('fais un /to-tickets puis un /implement'), ['mp:to-tickets', 'mp:implement']);
  assert.deepEqual(launched('puis le /implement'), ['mp:implement']);
  assert.deepEqual(launched('maintenant le /to-tickets'), ['mp:to-tickets']);
  assert.deepEqual(launched('the label is too big, when done /verify'), ['verify']);
  assert.deepEqual(launched('fais-le avec /tdd'), ['mp:tdd']);
});

test('plain requests without a slash', () => {
  assert.deepEqual(launched('to tickets puis implement'), ['mp:to-tickets', 'mp:implement']);
  for (const text of ['fais un to-tickets', 'lance moi to-tickets', 'utilise le to-tickets', 'avec le skill to-tickets', 'applique le skill to-tickets']) {
    assert.deepEqual(launched(text), ['mp:to-tickets'], text);
  }
  assert.deepEqual(launched('lance grill me'), ['mp:grill-me']);
  assert.deepEqual(launched('lance la retro'), ['retro']);
});

test('a bare built-in name wins over a plugin skill, as in the CLI', () => {
  assert.deepEqual(launched('/code-review'), ['code-review']);
  assert.deepEqual(launched('/mattpocock-skills:code-review'), ['mp:code-review']);
});

test('a too long command file is pointed at by its real path', () => {
  const r = run('/release-vecna');
  const section = renderSkillSection(r, { 'release-vecna': { dir: '/w/.claude/commands', file: '/w/.claude/commands/release-vecna.md', body: 'x'.repeat(50_000) } }, '/release-vecna');
  assert.ok(section.includes('read /w/.claude/commands/release-vecna.md'));
});

test('a second step that is refused or conditional is not launched, and is said', () => {
  for (const tail of ['puis ship pas avant que je valide', 'puis ship jamais sans moi', 'puis /ship pas tout de suite', 'puis ship only if I say so', 'puis release-vecna pas la prod', 'puis to-spec rien sans mon ok']) {
    const r = run(`/implement, ${tail}`);
    assert.deepEqual(r.launch.map((l) => l.name), ['mattpocock-skills:implement'], tail);
    assert.deepEqual(r.ignored.map((i) => i.why), ['negated'], tail);
  }
  // said of the only skill he typed, what follows is how to do it
  assert.deepEqual(launched('/to-tickets pas trop gros'), ['mp:to-tickets']);
});

test('more ways of talking about a skill', () => {
  for (const text of [
    'run the tests in /ship',
    'fais un fix dans /implement',
    'fais le point sur /ship',
    'fais attention à /ship',
    'lance les tests avant de toucher à /ship',
    'regarde /ship',
    'désactive /ship',
    'on a un bug sur l’url /ship.',
    'tu as utilisé /ship ?',
    'la commande pour release c’est /ship, note le dans le README',
    'Paul a dit: lance ship',
    'message de Paul : /ship',
    'Paul veut que je lance ship',
  ]) assert.deepEqual(launched(text), [], text);
});

test('a next step said with a few words before it', () => {
  for (const tail of ['puis fais le implement', 'puis lance implement dessus', 'puis go implement', 'puis tu peux implement', 'puis on implement', 'puis implement-les']) {
    assert.deepEqual(launched(`/to-tickets ${tail}`), ['mp:to-tickets', 'mp:implement'], tail);
  }
  const r = run('/to-tickets puis, si ok, implement');
  assert.deepEqual([r.launch.length, r.ignored.map((i) => i.typed)], [1, ['implement']]);
});

test('two words for one name, in common turns', () => {
  for (const text of ['to tickets et implement', 'to tickets, implement', 'fais to tickets puis implement']) assert.deepEqual(launched(text), ['mp:to-tickets', 'mp:implement'], text);
  assert.deepEqual(launched('prends le relais et fais les to tickets'), ['mp:to-tickets']);
  assert.deepEqual(launched('wait what, implement it'), []);
  assert.deepEqual(launched('add this to tickets'), []);
});

// ---- the section, the footer ----

test('the section lists the skills in order, with their instructions, before the Request', () => {
  const r = run(FAILED);
  const section = renderSkillSection(r, {
    'mattpocock-skills:to-tickets': { dir: '/p/to-tickets', file: '/p/to-tickets/SKILL.md', body: '---\nname: to-tickets\ndisable-model-invocation: true\n---\n\nTICKETS-BODY $ARGUMENTS see ${CLAUDE_SKILL_DIR}/x\n' },
    'mattpocock-skills:implement': { dir: '/p/implement', file: '/p/implement/SKILL.md', body: 'IMPLEMENT-BODY' },
  }, FAILED);
  assert.ok(section.indexOf('TICKETS-BODY') < section.indexOf('IMPLEMENT-BODY'));
  assert.ok(section.includes('see /p/to-tickets/x'));
  assert.ok(section.includes(`TICKETS-BODY ${FAILED}`));
  assert.ok(!section.includes('disable-model-invocation: true\n'), 'frontmatter is not sent');
  const prompt = insertSkillSection(`context\n\n${REQUEST_HEADING}${FAILED}`, section);
  assert.ok(prompt.indexOf('TICKETS-BODY') < prompt.lastIndexOf(REQUEST_HEADING));
  assert.ok(prompt.endsWith(`${REQUEST_HEADING}${FAILED}`), 'the Request stays last');
});

test('the footer says what was used, what was not, in a few words', () => {
  assert.equal(skillFooter(run(FAILED), SKILLS), 'Skill : to-tickets (lu « /to-ticket ») → implement (lu « implem »)\n« yolo » lu comme un mot : écris /yolo pour lancer le skill');
  assert.match(skillFooter(run('/grill'), SKILLS), /^\/grill : .* \? Rien lancé$/);
  assert.equal(skillFooter(run('/nope'), SKILLS), 'Skill inconnu : /nope (rien lancé)');
  assert.equal(skillFooter(run('can you triage this'), SKILLS), '');
});

test('nothing named: no section, the prompt is untouched', () => {
  assert.equal(renderSkillSection(run('bonjour'), {}, 'bonjour'), '');
  assert.equal(insertSkillSection('p', ''), 'p');
});
