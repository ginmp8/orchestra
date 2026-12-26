// #1163 — the connexion assistée: one request at a time, `op` in Orchestra's own terminal, the secret from `op` to the page and nowhere else
// (no CLI answer, no log, no argv, no CDP). Electron-free: the panel, the notice and the terminal are handed in (signin-host.ts).
import {
  classifyOpFailure,
  itemMatchesPage,
  parseAccounts,
  parseItems,
  parseSecrets,
  pickNamed,
  siteLabel,
  toCandidate,
  type OpAccount,
  type SignInItem,
  type SignInOutcome,
  type SignInSecrets,
  type SignInStatus,
} from '../shared/signin.ts';
import { PAGE_AGENT, type FieldKind, type PageFill, type PageProbe } from './signin-page.ts';
import type { OpRun, OpTerminal } from './signin-op-terminal.ts';

/** The page being signed in: the workspace's active Browser tab. */
export interface SignInPage {
  /** Run `code` in an isolated world of the top document and give its value. */
  run(code: string): Promise<unknown>;
  loading(): boolean;
}

export interface SignInRequest {
  wsId: string;
  wsName: string;
  /** The item the agent named (id, title or username). */
  item?: string;
  /** Host clock after which nobody reads the answer: nothing is asked or filled any more. */
  expiresAt?: number;
  page(): Promise<{ page: SignInPage; done(): void } | null>;
}

export interface SignInNotice {
  id: number;
  wsId: string;
  wsName: string;
  site: string;
  pending: boolean;
}

export interface SignInDeps {
  /** The `op` executable, looked up per request; null when there is none. */
  opBin(): string | null;
  terminal: Pick<OpTerminal, 'run'>;
  /** Called with every secret BEFORE it reaches the page. */
  secret(value: string): void;
  /** Told BEFORE `op` is run, and again when the request ends. */
  notify(n: SignInNotice): void;
  /** How long one `op` command may wait for the human's approval. */
  approvalMs: number;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

/** How long the page is watched after a submit, and before the first field shows up. */
export const PAGE_WAIT = {
  firstFieldMs: 4_000,
  /** A step that did not move on: the site did not accept what was filled. */
  stepMs: 12_000,
  /** No login field left for this long after the password: signed in. */
  goneMs: 3_000,
  /** Same, when the item has a one-time code still to be asked. */
  goneBeforeOtpMs: 6_000,
  pollMs: 150,
} as const;

const KIND_WORDS: Record<FieldKind, string> = { username: 'username', password: 'password', otp: 'one-time code' };

class Stop extends Error {
  readonly outcome: SignInOutcome;
  constructor(status: SignInStatus, message: string, extra: Partial<SignInOutcome> = {}) {
    super(message);
    this.outcome = { status, message, ...extra };
  }
}

export class ConnexionAssistee {
  private tail: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private readonly deps: SignInDeps;

  constructor(deps: SignInDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
  private sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms));
  }

  /** One request at a time, in arrival order: they share the terminal, and so the approval. */
  request(req: SignInRequest): Promise<SignInOutcome> {
    const turn = this.tail.then(() => this.serve(req));
    this.tail = turn.catch(() => undefined);
    return turn;
  }

  private alive(req: SignInRequest): void {
    if (req.expiresAt !== undefined && this.now() >= req.expiresAt) {
      throw new Stop('busy', 'gave up waiting behind other sign-in requests; nothing was filled. Run the command again.');
    }
  }

  private async serve(req: SignInRequest): Promise<SignInOutcome> {
    let held: { page: SignInPage; done(): void } | null = null;
    let notice: SignInNotice | null = null;
    let site: string | undefined;
    const filledSecrets: string[] = [];
    const unsearched: string[] = [];
    const partial = (): string => (unsearched.length ? ` (1Password account ${unsearched.join(', ')} could not be searched)` : '');
    try {
      this.alive(req);
      held = await req.page();
      if (!held) throw new Stop('no-field', 'no page is open in this workspace\'s Browser panel — open the sign-in page first.');
      const page = held.page;
      const bin = this.deps.opBin();
      if (!bin) throw new Stop('op-missing', 'the 1Password CLI (`op`) is not installed on this computer. Tell the human.');
      // Nothing to fill → the human is not asked to approve anything.
      const first = await this.firstFields(page);
      site = siteLabel(first.href);
      this.alive(req);
      notice = { id: ++this.seq, wsId: req.wsId, wsName: req.wsName, site, pending: true };
      this.deps.notify(notice);
      const item = await this.choose(bin, first.href, req.item, unsearched);
      const secrets = await this.secretsOf(bin, item);
      if (secrets.password) this.deps.secret(secrets.password);
      const filled = await this.fill(bin, req, page, item, secrets, filledSecrets);
      return { status: 'signed-in', site, filled: filled.map((k) => KIND_WORDS[k]), message: `signed in on ${site}: filled ${filled.map((k) => KIND_WORDS[k]).join(', ')} from « ${item.title} ». Check the page with snapshot; do not read the fields back.${partial()}` };
    } catch (e) {
      const out = e instanceof Stop ? e.outcome : ({ status: 'op-failed', message: `sign-in failed: ${e instanceof Error ? e.message : String(e)}` } satisfies SignInOutcome);
      return { ...out, message: `${out.message}${partial()}`, ...(site ? { site } : {}) };
    } finally {
      // Whatever happened, no filled value stays readable in a field.
      if (held && filledSecrets.length) await held.page.run(code({ op: 'clear', values: filledSecrets })).catch(() => undefined);
      if (notice) this.deps.notify({ ...notice, pending: false });
      held?.done();
    }
  }

  // ── `op` ──────────────────────────────────────────────────────────────────────

  private async op(bin: string, args: string[]): Promise<string> {
    // op colours its JSON on a terminal: without --no-color nothing parses
    const r: OpRun | null = await this.deps.terminal.run(bin, [...args, '--no-color'], this.deps.approvalMs);
    if (!r) throw new Stop('timeout', `nobody approved in 1Password within ${Math.round(this.deps.approvalMs / 1000)} s. Tell the human; do not retry.`);
    if (r.code === 126 || r.code === 127) throw new Stop('op-missing', 'the 1Password CLI (`op`) cannot be run on this computer. Tell the human.');
    if (r.code !== 0) {
      const f = classifyOpFailure(r.stderr);
      throw new Stop(f.status, f.message);
    }
    return r.stdout;
  }

  private json<T>(text: string, parse: (t: string) => T): T {
    try {
      return parse(text.slice(text.search(/[[{]/)));
    } catch {
      // never quote the text: it may hold a secret
      throw new Stop('op-failed', 'op answered something that is not the expected JSON.');
    }
  }

  /** The site's items over ALL accounts, then the one to fill. */
  private async choose(bin: string, pageUrl: string, named: string | undefined, unsearched: string[]): Promise<SignInItem> {
    const site = siteLabel(pageUrl);
    const accounts: OpAccount[] = this.json(await this.op(bin, ['account', 'list', '--format', 'json']), parseAccounts);
    if (!accounts.length) throw new Stop('locked', '1Password CLI knows no account (locked, or its CLI integration is off). Ask the human.');
    const all: SignInItem[] = [];
    let failed: Stop | null = null;
    for (const a of accounts) {
      try {
        all.push(...this.json(await this.op(bin, ['item', 'list', '--categories', 'Login', '--account', a.id, '--format', 'json']), (t) => parseItems(t, a)));
      } catch (e) {
        // a refusal or a timeout ends the request: the human is not asked again for the next account
        if (!(e instanceof Stop) || e.outcome.status === 'refused' || e.outcome.status === 'timeout') throw e;
        failed ??= e;
        unsearched.push(a.label);
      }
    }
    const here = all.filter((i) => itemMatchesPage(i, pageUrl));
    const list = (items: SignInItem[]): string => items.map((c) => `  ${c.id}  ${c.title}  ${c.username || '(no username)'}  [${c.account}]`).join('\n');
    const several = (items: SignInItem[]): Stop =>
      new Stop('candidates', `${items.length} items match ${site}; name one with \`orchestra browser sign-in --item <id>\`:\n${list(items)}`, { candidates: items.map(toCandidate) });
    if (named !== undefined) {
      const picked = pickNamed(here, named);
      if (picked.length === 1) return picked[0]!;
      if (picked.length > 1) throw several(picked);
      if (pickNamed(all, named).length) throw new Stop('mismatch', `« ${named} » is saved for another website than ${site}: it is never filled here.`);
    }
    if (!here.length) throw failed ?? new Stop('no-match', `no 1Password login is saved for ${site}. Tell the human.`);
    if (named !== undefined) throw new Stop('no-match', `no login saved for ${site} is named « ${named} »:\n${list(here)}`, { candidates: here.map(toCandidate) });
    if (here.length > 1) throw several(here);
    return here[0]!;
  }

  private async secretsOf(bin: string, item: SignInItem): Promise<SignInSecrets> {
    const text = await this.op(bin, ['item', 'get', item.id, '--account', item.accountId, '--format', 'json', '--reveal']);
    return this.json(text, parseSecrets);
  }

  // ── the page ──────────────────────────────────────────────────────────────────

  private async probe(page: SignInPage): Promise<PageProbe | null> {
    if (page.loading()) return null;
    try {
      return (await page.run(code({ op: 'probe' }))) as PageProbe;
    } catch {
      return null; // the document is being replaced
    }
  }

  private async firstFields(page: SignInPage): Promise<PageProbe> {
    const until = this.now() + PAGE_WAIT.firstFieldMs;
    let last: PageProbe | null = null;
    for (;;) {
      last = (await this.probe(page)) ?? last;
      if (last?.kinds.length) return last;
      if (this.now() >= until) break;
      await this.sleep(PAGE_WAIT.pollMs);
    }
    if (last?.notSignIn) throw new Stop('no-field', 'this form is not a sign-in (sign-up, password change or account action): it is never filled.');
    throw new Stop('no-field', 'no sign-in field to fill on this page. Open the sign-in form, then run the command again.');
  }

  /** After a submit: the next step, signed in (no login field left), the same step still there, or a page that cannot be read. */
  private async next(page: SignInPage, done: Set<FieldKind>, otpExpected: boolean): Promise<PageProbe | 'gone' | 'stuck' | 'unreadable'> {
    const started = this.now();
    let goneSince: number | null = null;
    // once the password is in, a username field alone is another form ("invite a colleague"), not a step
    const counts = (k: FieldKind): boolean => !(k === 'username' && done.has('password'));
    // a username alone is not a sign-in: its password step is waited for as long as any step
    const quiet = !done.has('password') && !done.has('otp') ? PAGE_WAIT.stepMs : otpExpected && !done.has('otp') ? PAGE_WAIT.goneBeforeOtpMs : PAGE_WAIT.goneMs;
    for (;;) {
      await this.sleep(PAGE_WAIT.pollMs);
      const p = await this.probe(page);
      if (p) {
        const kinds = p.kinds.filter(counts);
        if (kinds.some((k) => !done.has(k))) return p;
        if (kinds.length === 0) {
          goneSince ??= this.now();
          if (this.now() - goneSince >= quiet) return 'gone';
        } else goneSince = null;
      }
      const waited = this.now() - started;
      if (waited >= PAGE_WAIT.stepMs && goneSince === null) return p ? 'stuck' : 'unreadable';
      // a closed tab or an endless load must not hold the queue
      if (waited >= 2 * PAGE_WAIT.stepMs) return 'unreadable';
    }
  }

  private async fill(bin: string, req: SignInRequest, page: SignInPage, item: SignInItem, secrets: SignInSecrets, filledSecrets: string[]): Promise<FieldKind[]> {
    const done = new Set<FieldKind>();
    let probe: PageProbe | null = await this.probe(page);
    if (!probe?.kinds.length) probe = await this.firstFields(page);
    const moved = (href: string): Stop => new Stop('mismatch', `the page is now on ${siteLabel(href)}, which « ${item.title} » is not saved for: nothing was filled there.`);
    for (let step = 0; step < 8; step++) {
      this.alive(req);
      // checked again just before each fill: the page may have navigated since the request
      if (!itemMatchesPage(item, probe.href)) throw moved(probe.href);
      const values: Partial<Record<FieldKind, string>> = {};
      if (probe.kinds.includes('username') && secrets.username && !done.has('password')) values.username = secrets.username;
      if (probe.kinds.includes('password') && secrets.password) values.password = secrets.password;
      if (probe.kinds.includes('otp') && secrets.hasOtp) {
        // asked for only now, so it is current
        const otp = (await this.op(bin, ['item', 'get', item.id, '--account', item.accountId, '--otp'])).trim();
        if (!/^\d{4,10}$/.test(otp)) throw new Stop('op-failed', 'op gave no one-time code.');
        this.deps.secret(otp);
        values.otp = otp;
      }
      const kinds = (Object.keys(values) as FieldKind[]).filter((k) => !done.has(k));
      // already sent: an answer that reads « no field » would invite sending the password (and another code) again
      if (!kinds.length && done.has('password')) {
        throw new Stop('rejected', `${[...done].map((k) => KIND_WORDS[k]).join(', ')} filled and submitted; the site now asks for ${probe.kinds.filter((k) => !done.has(k)).map((k) => KIND_WORDS[k]).join(' / ')} that « ${item.title} » does not hold (a code sent by SMS or e-mail?). Tell the human; do not sign in again.`);
      }
      if (!kinds.length) throw new Stop('no-field', `« ${item.title} » has nothing to put in this page's ${probe.kinds.map((k) => KIND_WORDS[k]).join(' / ')} field.`);
      for (const k of ['password', 'otp'] as const) if (values[k]) filledSecrets.push(values[k]);
      // the fill re-reads `location` in the same script that writes: a navigation in between fills nothing
      const res = (await page.run(code({ op: 'fill', origin: probe.origin, values }))) as PageFill;
      if (res.moved) {
        probe = await this.firstFields(page);
        continue;
      }
      if (!res.filled.length) throw new Stop('no-field', 'the sign-in fields disappeared before they could be filled.');
      for (const k of res.filled) done.add(k);
      const after = await this.next(page, done, secrets.hasOtp);
      if (after === 'gone') {
        if (!done.has('password') && !done.has('otp')) throw new Stop('no-field', 'the username was filled but no password field appeared.');
        return [...done];
      }
      if (after === 'stuck') {
        throw new Stop('rejected', `${[...done].map((k) => KIND_WORDS[k]).join(', ')} filled, but the page did not move on: the site may have refused it. Tell the human; do not retry.`);
      }
      if (after === 'unreadable') {
        throw new Stop('rejected', `${[...done].map((k) => KIND_WORDS[k]).join(', ')} filled and submitted, but the page could not be read afterwards (tab closed, or still loading). Tell the human; do not retry.`);
      }
      probe = after;
    }
    throw new Stop('rejected', 'the sign-in form kept asking: stopped after 8 steps.');
  }
}

/** The script for one page operation (the isolated world runs it; a fill carries the values, so it never goes through CDP). */
function code(cmd: { op: 'probe' } | { op: 'fill'; origin: string; values: Partial<Record<FieldKind, string>> } | { op: 'clear'; values: string[] }): string {
  return `(${PAGE_AGENT})(${JSON.stringify(cmd)})`;
}
