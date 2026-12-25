// The scripts an agent left running in the background, and the long command holding its turn: a strip above its composer (name, last output, age, stop; a click unfolds the output) and a `›_ N` count on its sidebar row.
import { useEffect, useState } from 'react';
import { syncBackgroundTasks, useStore } from '../store';
import type { AgentSession } from '../../shared/types';
import { lastOutputLine, runningScripts, runningShells, scriptLabel, scriptTitle, shortDuration, stripScripts } from '../../shared/background-scripts';
import { pruneStopRequests, stopButtonState } from '../../shared/background-task-actions';

/** The output is a file on the host: while the strip is on screen it is read again at this pace. */
const POLL_MS = 3000;

export function BackgroundScriptsCount({ wsId }: { wsId: string }) {
  // A string, so a streaming session re-renders no row.
  const titles = useStore((s) => runningScripts(s.agentSessions[wsId]?.tasks).map(scriptTitle).join('\n'));
  if (!titles) return null;
  const list = titles.split('\n');
  const label = `${list.length} script${list.length > 1 ? 's' : ''} en arrière-plan`;
  return (
    <span className="bg-scripts-count" role="img" title={`${label}\n${titles}`} aria-label={`${label} : ${list.join(', ')}`} data-bg-scripts={wsId}>
      <span aria-hidden="true">›_</span>{list.length}
    </span>
  );
}

export function BackgroundScriptsStrip({ session, workspaceId, isActive }: { session: AgentSession | undefined; workspaceId: string; isActive: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  const scripts = stripScripts(session?.tasks, now);
  // Ticks as soon as a command runs: a foreground one enters the strip by its age.
  const live = isActive && runningShells(session?.tasks).length > 0;
  useEffect(() => { if (isActive) void syncBackgroundTasks(workspaceId); }, [isActive, workspaceId]);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    void syncBackgroundTasks(workspaceId);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void syncBackgroundTasks(workspaceId), POLL_MS);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [live, workspaceId]);
  const tasks = session?.tasks;
  useEffect(() => { setRequested((r) => pruneStopRequests(r, tasks ?? {})); }, [tasks]);
  if (scripts.length === 0) return null;

  const stop = (id: string): void => {
    const undo = (): void => setRequested((r) => new Set([...r].filter((x) => x !== id)));
    setRequested((r) => new Set(r).add(id));
    window.orchestra.agentSdkStopTask(workspaceId, id).then((ok) => { if (!ok) undo(); }, undo);
  };

  return (
    <div className="bg-scripts" role="region" aria-label="Scripts en cours">
      {scripts.map((t) => {
        const { title, command } = scriptLabel(t);
        const line = lastOutputLine(t.outputTail);
        const stopping = stopButtonState(t, requested) === 'stopping';
        return (
          <div key={t.id} className="bg-script" data-task={t.id}>
            <div className="bg-script-line">
              <button type="button" className="bg-script-main" aria-expanded={open === t.id} title={title} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <span className="bg-script-prompt" aria-hidden="true">›_</span>
                <span className="bg-script-title">{title}</span>
                {(line || command) && <code className="bg-script-last">{line || command}</code>}
                {line && t.lastOutputAt !== undefined && <span className="bg-script-num">il y a {shortDuration(now - t.lastOutputAt)}</span>}
              </button>
              <span className="bg-script-num">tourne depuis {shortDuration(now - t.startedAt)}</span>
              <button type="button" className="bg-script-stop" disabled={stopping} aria-label={`Arrêter ${title}`} onClick={() => stop(t.id)}>
                {stopping ? 'Arrêt…' : 'Arrêter'}
              </button>
            </div>
            {open === t.id && (
              <pre className="bg-script-output">
                <div>
                  {(t.command || command) && <span className="bg-script-command">$ {t.command || t.description}{'\n'}</span>}
                  {t.outputTail || (t.foreground ? 'Commande au premier plan : sa sortie arrive à la fin.' : 'Aucune sortie pour l’instant (le script écrit peut-être dans son propre fichier).')}
                </div>
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
