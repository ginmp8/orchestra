import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserProfile, BrowserProfileResult } from '../../shared/types';
import { BROWSER_PROFILE_NAME_MAX, EPHEMERAL_CHOICE, mainProfile, PROFILE_AT_REST_WARNING } from '../../shared/browser-profile';
import { useStore } from '../store';
import { dialog } from './Dialog';
import { ChromeSyncSettings } from './ChromeSyncSettings';

interface Props {
  onClose: () => void;
}

/** Settings > Browser (#400, #1160, ADR 0019): the profil principal every workspace carries, and how many are in navigation
 *  éphémère (chosen from the panel's URL bar; nothing here changes a workspace). Older profiles can be renamed or deleted.
 *  Every change goes through the human-only IPC and is applied at once. */
export function BrowserSettings({ onClose }: Props) {
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ALWAYS shown (review F1): cookies are not encrypted at rest on this build whatever the keyring says — no state to wait for (story 25: choose knowingly).
  const warning = PROFILE_AT_REST_WARNING;
  const workspaces = useStore((s) => s.workspaces);
  const profilesRefresh = useStore((s) => s.windowRefresh['browser-profiles'] ?? 0); // #1187: a command changed the list

  useEffect(() => {
    let cancelled = false;
    void window.orchestra
      .browserProfiles()
      .then((list) => {
        if (!cancelled) setProfiles(list);
      })
      .catch((e) => !cancelled && setError((e as Error).message))
      .finally(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [profilesRefresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editing]);

  /** Fold a result in: the profile list on record is always shown fresh; a refusal is shown as-is. */
  const apply = (r: BrowserProfileResult): boolean => {
    setProfiles(r.profiles);
    setError(r.ok ? null : r.message);
    return r.ok;
  };

  const principal = mainProfile(profiles);
  const ephemeral = workspaces.filter((w) => w.browserProfileId === EPHEMERAL_CHOICE).length;
  const count = (n: number): string => `${n} workspace${n === 1 ? '' : 's'}`;

  const commitRename = async () => {
    if (!editing) return;
    const { id, name } = editing;
    setBusy(true);
    try {
      if (apply(await window.orchestra.browserProfileRename(id, name))) setEditing(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: BrowserProfile) => {
    const ok = await dialog.confirm({
      title: `Delete “${p.name}”?`,
      message: 'Its stored cookies and sign-ins are erased and cannot be recovered.',
      detail: 'No workspace uses it.',
      tone: 'danger',
      confirmLabel: 'Delete profile',
    });
    if (!ok) return;
    setBusy(true);
    try {
      apply(await window.orchestra.browserProfileDelete(p.id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Portal to <body>: the sidebar carries `backdrop-filter`, which makes it the containing block of position:fixed.
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal sound-settings browser-settings" data-bp-settings role="dialog" aria-label="Browser profiles">
        <h2>Browser profiles</h2>
        <div className="sound-hint">
          Every workspace’s browser panel carries the “{principal?.name ?? 'Principal'}” profile: sign-ins kept across restarts
          and shared by all of them. From the panel’s URL bar you can put one workspace in ephemeral browsing: signed out,
          nothing kept. The profile also keeps session-only cookies (no expiry): each is kept for 30 days after its last
          change. Agents can change these settings too (<code>orchestra profile</code>, <code>orchestra chrome-sync</code>).
        </div>
        <div className="bp-body">
          {!loaded ? (
            <div className="bp-empty">Loading…</div>
          ) : (
            <ul className="bp-list" aria-label="Browser profiles">
              {profiles.map((p) => {
                const isMain = p.id === principal?.id;
                const isEditing = editing?.id === p.id;
                return (
                  <li key={p.id} className="bp-row" data-profile-id={p.id} data-profile-name={p.name} data-profile-main={isMain || undefined}>
                    {isEditing ? (
                      <input
                        className="accounts-input bp-name-input"
                        value={editing.name}
                        maxLength={BROWSER_PROFILE_NAME_MAX * 2}
                        autoFocus
                        aria-label={`New name for ${p.name}`}
                        onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitRename();
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setEditing(null);
                            setError(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="bp-name">{p.name}</span>
                    )}
                    <span className="bp-meta">
                      {isMain ? count(workspaces.length - ephemeral) : 'unused'}
                      <span className="bp-unencrypted" title={warning} data-profile-unencrypted>
                        {' '}
                        ⚠ not encrypted on disk
                      </span>
                    </span>
                    {isMain ? null : isEditing ? (
                      <>
                        <button className="btn" disabled={busy} onClick={() => void commitRename()}>
                          Save
                        </button>
                        <button
                          className="btn"
                          onClick={() => {
                            setEditing(null);
                            setError(null);
                          }}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="btn"
                          disabled={busy}
                          aria-label={`Rename ${p.name}`}
                          data-bp-rename
                          onClick={() => {
                            setError(null);
                            setEditing({ id: p.id, name: p.name });
                          }}
                        >
                          Rename
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          aria-label={`Delete ${p.name}`}
                          data-bp-delete
                          onClick={() => void remove(p)}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="bp-empty" data-bp-ephemeral>
            Ephemeral browsing: {count(ephemeral)}
          </div>
          <div className="bp-warning" role="status" data-profile-warning="at-rest">
            <span className="bp-warning-icon" aria-hidden="true">
              ⚠
            </span>
            <span>{warning}</span>
          </div>
          <ChromeSyncSettings />
        </div>
        {error && (
          <div className="modal-error" role="alert" data-bp-error>
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
