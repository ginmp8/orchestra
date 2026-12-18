import { useEffect, useState } from 'react';
import type { SlackBotSettingsView } from '../../shared/slack-bot';
import { slackStripCopy } from '../../shared/slack-state';

const POLL_MS = 5000;

/** Bot slack status in the sidebar (prototype verdict B, 2026-12-18): a strip above the footer while the feature is on —
 *  « Slack connecté · dernière il y a 5 min », red with the host's reason when down. A click opens Settings > Bot Slack. */
export function SlackBotStrip({ onOpen }: { onOpen: () => void }) {
  const [view, setView] = useState<SlackBotSettingsView | null>(null);
  const [failures, setFailures] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const v = await window.orchestra.slackBot();
        if (!alive) return;
        setView(v);
        setFailures(0);
      } catch {
        if (alive) setFailures((n) => n + 1);
      }
      if (alive) setNow(Date.now());
    };
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const copy = slackStripCopy(view, now, failures >= 3);
  if (!copy) return null;
  return (
    <button className={`slack-bot-strip ${copy.tone}`} data-slack-strip={copy.tone} onClick={onOpen} title={copy.detail ? `${copy.label} — ${copy.detail}` : copy.label}>
      <span className="slack-bot-strip-dot" aria-hidden="true" />
      <span className="slack-bot-strip-label">{copy.label}</span>
      {copy.detail && <span className="slack-bot-strip-detail">{copy.detail}</span>}
    </button>
  );
}
