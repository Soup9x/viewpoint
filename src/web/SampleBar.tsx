import { useEffect, useState } from 'react';
import type { SampleLeft } from '../shared/types.ts';
import { api } from './api.ts';
import { useAction, useApp } from './ui.tsx';

/** Older versions started new installs with a made-up bar. This offers to take out what's left of it. */
export function SampleBarCard() {
  const { snapshot, notify } = useApp();
  const [left, setLeft] = useState<SampleLeft | null>(null);
  const { busy, note, run } = useAction();
  // Checked again after every edit, because a changed TV no longer counts as made up.
  const version = JSON.stringify(snapshot.screens.map((s) => [s.id, s.name, s.areaId, s.x, s.y, s.tvs.map((t) => [t.name, t.brand, t.control, t.connected])]));
  useEffect(() => {
    let current = true;
    api<SampleLeft>('GET', '/api/layout/sample').then((l) => { if (current) setLeft(l); }, () => {});
    return () => { current = false; };
  }, [version, snapshot.presets.length]);
  if (!left?.tvs.length && !left?.presets.length) return null;
  const list = [
    left.tvs.length && `${left.tvs.length} ${left.tvs.length === 1 ? 'TV' : 'TVs'} (${left.tvs.join(', ')})`,
    left.presets.length && `${left.presets.length} ${left.presets.length === 1 ? 'preset' : 'presets'} (${left.presets.join(', ')})`,
  ].filter(Boolean).join(' and ');
  const remove = () => {
    if (!confirm(`Remove ${list}, with the sample rooms and furniture? This can\u2019t be undone. Anything you added, changed or connected stays.`)) return;
    void run(() => api('DELETE', '/api/layout/sample').then(() => { setLeft(null); notify('Removed the sample bar.'); }));
  };
  return (
    <section className="card next-step" aria-label="Sample bar">
      <div>
        <h2>Remove the sample bar</h2>
        <p className="muted">Viewpoint came with a made-up bar. Still here and unchanged: {list}. Anything you added, changed or connected stays.</p>
        {note}
      </div>
      <button type="button" disabled={busy} onClick={remove}>Remove it</button>
    </section>
  );
}
