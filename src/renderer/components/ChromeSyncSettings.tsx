import { useEffect, useState } from 'react';
import type { ChromeSyncResult, ChromeSyncView } from '../../shared/types';

/** How often the open dialog re-reads the status: a pass can run at any moment. */
const POLL_MS = 1500;

/** Settings > Browser, the synchro Chrome (#1162, ADR 0019): on / off, last pass, why it failed, the sites exclus. */
export function ChromeSyncSettings() {
  const [view, setView] = useState<ChromeSyncView | null>(null);
  const [site, setSite] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const read = () =>
      void window.orchestra
        .chromeSyncState()
        .then((v) => !cancelled && setView(v))
        .catch((e) => !cancelled && setError((e as Error).message));
    read();
    const timer = window.setInterval(read, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  /** Run a change and show what it left on record; a refusal is shown as-is. */
  const change = async (op: () => Promise<ChromeSyncResult>): Promise<boolean> => {
    try {
      const r = await op();
      setView(r.view);
      setError(r.ok ? null : r.message);
      return r.ok;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const exclude = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await change(() => window.orchestra.chromeSyncExclude(site))) setSite('');
  };

  if (!view) return null;
  return (
    <section className="cs-section" data-cs aria-label="Chrome sync">
      <h3>Chrome sync</h3>
      <label className="cs-toggle">
        <input
          type="checkbox"
          checked={view.enabled}
          data-cs-enabled
          onChange={(e) => {
            const on = e.target.checked;
            void change(() => window.orchestra.chromeSyncSetEnabled(on));
          }}
        />
        Copy the sign-ins of your own Chrome into the browser panel
      </label>
      <div className="cs-status" data-cs-last-success={view.lastSuccessAt ?? ''}>
        {view.enabled ? '' : 'Off. '}
        Last successful sync: {view.lastSuccessAt === null ? 'none yet' : new Date(view.lastSuccessAt).toLocaleString()}
      </div>
      {view.lastFailure && (
        <div className="cs-problem" role="status" data-cs-failure>
          The last sync failed: {view.lastFailure}
        </div>
      )}
      {view.problem && (
        <div className="cs-problem" role="alert" data-cs-problem>
          {view.problem}
        </div>
      )}
      <div className="cs-sites-title">Excluded sites</div>
      <div className="sound-hint">
        An excluded site is not copied: the panel keeps its own sign-in there. Its subdomains are excluded too, and so are
        the cookies its parent domain shares with it. Use it when a site signs your Chrome out.
      </div>
      {view.excludedSites.length > 0 && (
        <ul className="bp-list" aria-label="Excluded sites">
          {view.excludedSites.map((s) => (
            <li key={s} className="bp-row" data-cs-site={s}>
              <span className="bp-name">{s}</span>
              <button
                className="btn"
                aria-label={`Remove ${s} from the excluded sites`}
                data-cs-remove
                onClick={() => void change(() => window.orchestra.chromeSyncInclude(s))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="bp-create-row" onSubmit={exclude}>
        <input
          className="accounts-input"
          value={site}
          placeholder="example.com"
          aria-label="Site to exclude"
          data-cs-site-input
          onChange={(e) => {
            setSite(e.target.value);
            setError(null);
          }}
        />
        <button className="btn" type="submit" disabled={!site.trim()} data-cs-exclude>
          Exclude site
        </button>
      </form>
      {error && (
        <div className="modal-error" role="alert" data-cs-error>
          {error}
        </div>
      )}
    </section>
  );
}
