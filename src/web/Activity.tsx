import { useCallback, useEffect, useState } from 'react';
import type { LogRow } from '../shared/types.ts';
import { api } from './api.ts';
import { clock, Icon } from './ui.tsx';

const day = (at: number) => new Date(at).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

export function Activity() {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback((before?: number) => {
    api<LogRow[]>('GET', `/api/log${before ? `?before=${before}` : ''}`).then(
      (next) => {
        setRows((old) => (before ? [...(old ?? []), ...next] : next));
        setMore(next.length === 100);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => load(), [load]);

  return (
    <div className="narrow">
      <div className="page-head"><h1>Activity</h1><button type="button" onClick={() => load()}>Refresh</button></div>
      {error && <p className="error">{error}</p>}
      {rows?.length === 0 && <p className="muted">Nothing yet. Every change to a TV, preset, person or device shows up here.</p>}
      <ol className="log">
        {rows?.map((r, i) => (
          <li key={r.id} className={r.ok ? '' : 'bad'}>
            {(i === 0 || day(rows[i - 1]!.at) !== day(r.at)) && <h2>{day(r.at)}</h2>}
            <div>
              <time dateTime={new Date(r.at).toISOString()}>{clock(r.at)}</time>
              <span>{!r.ok && <Icon name="alert" size={16} />}{r.what}</span>
              <span className="muted">{r.who}</span>
            </div>
          </li>
        ))}
      </ol>
      {rows && rows.length > 0 && more && <button type="button" onClick={() => load(rows.at(-1)!.id)}>Show older</button>}
    </div>
  );
}
