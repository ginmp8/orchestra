import { useEffect, useState } from 'react';
import { DEFAULT_JUDGE_MODEL } from '../../shared/wait-judge-model';
import { MODEL_CHOICES } from './agent/model-util';

/** #1137: the model that judges a turn end for « T'attend ». The next turn end uses it — no restart. */
export function WaitJudgeModelSelect() {
  const [model, setModel] = useState(DEFAULT_JUDGE_MODEL);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void window.orchestra.waitJudgeModel().then(setModel).catch(() => {});
  }, []);

  const change = async (next: string) => {
    setError(null);
    try {
      setModel(await window.orchestra.setWaitJudgeModel(next));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // A value set from the CLI (an alias) stays selectable.
  const listed = MODEL_CHOICES.some((c) => c.value === model);
  return (
    <div className="field">
      <div className="field-head">
        <span className="field-label">Judging model</span>
        <span className="field-hint">Reads the end of each turn and says whether the agent is waiting for you.</span>
      </div>
      <select className="field-select" aria-label="Judging model" data-wait-judge-model value={model} onChange={(e) => void change(e.target.value)}>
        {!listed && <option value={model}>{model}</option>}
        {MODEL_CHOICES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label} — {c.value}
          </option>
        ))}
      </select>
      {error && <div className="field-hint" role="alert">{error}</div>}
    </div>
  );
}
