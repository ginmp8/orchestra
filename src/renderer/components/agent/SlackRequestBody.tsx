// A Slack demande in the conversation: what the owner wrote and the skills loaded for it — the prompt the agent got stays folded.
import React, { useState } from 'react';
import { MarkdownView } from './MarkdownView';
import { SlackLogo } from '../SlackLogo';
import { slackToMarkdown } from '../../../shared/slack-mrkdwn';

export function SlackRequestBody({ request, skills, full }: { request: string; skills: string[]; full: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="se-req" data-se-req="1">
      <div className="se-req-head">
        <SlackLogo down={false} />
        <span className="se-req-source">Slack</span>
        {skills.length ? <span className="se-req-skills">Skill : {skills.map((s) => s.slice(s.indexOf(':') + 1)).join(' → ')}</span> : null}
      </div>
      <div className="av-md">
        <MarkdownView text={slackToMarkdown(request)} done />
      </div>
      <button type="button" className="se-req-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Masquer le prompt complet' : 'Voir le prompt complet'}
      </button>
      {open ? <pre className="se-req-full">{full}</pre> : null}
    </div>
  );
}
