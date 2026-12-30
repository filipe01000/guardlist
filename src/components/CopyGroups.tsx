import React, { useMemo, useState } from 'react';
import { indicatorGroups } from '../utils/indicatorGroups';

export const CopyGroups = React.memo(function CopyGroups({ values }: { values: string[] }) {
  const groups = useMemo(() => indicatorGroups(values), [values]);
  const [choice, setChoice] = useState('');
  const [feedback, setFeedback] = useState('');
  if (!groups.length) return null;
  const selected = groups.find(g => g.label === choice);
  async function copy() {
    try {
      const text = (selected ? [selected] : groups).map(g => g.values.join('\n')).join('\n\n');
      await navigator.clipboard.writeText(text);
      setFeedback('Copiado');
      window.setTimeout(() => setFeedback(''), 1800);
    } catch { setFeedback('O navegador não permitiu copiar.'); }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <select aria-label="Grupo de indicadores para copiar" className="rounded-lg p-2 bg-slate-900 text-slate-100"
      value={selected?.label ?? ''} onChange={e => { setChoice(e.target.value); setFeedback(''); }}>
      <option value="">Todos os grupos ({values.length})</option>
      {groups.map(g => <option key={g.label} value={g.label}>{g.label} ({g.values.length})</option>)}
    </select>
    <button className="btn btn--sm" type="button" onClick={copy}>Copiar sem cabeçalhos</button>
    <span role="status">{feedback}</span>
  </div>;
});
