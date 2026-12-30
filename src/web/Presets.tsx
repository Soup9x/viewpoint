import { useState } from 'react';
import { BOX_LABEL, type Preset, type Snapshot } from '../shared/types.ts';
import { api } from './api.ts';
import { Check, Dialog, Field, useAction, useApp } from './ui.tsx';

function summary(preset: Preset, snapshot: Snapshot): string {
  const items = preset.items.filter((i) => snapshot.screens.some((s) => s.id === i.screenId));
  const on = items.filter((i) => i.on.length > 0);
  if (!on.length) return `Turns off ${items.length} screens`;
  const titles = new Set(
    on.map((i) => {
      const channel = snapshot.catalog.channels.find((c) => c.id === i.contentId);
      const box = snapshot.screens.find((s) => s.id === i.screenId)?.boxes.find((b) => b.id === i.boxId);
      return channel ? `${channel.number} ${channel.name}` : box ? BOX_LABEL[box.kind] : 'No source';
    }),
  );
  const off = items.length - on.length;
  return `${[...titles].join(', ')} on ${on.length} screens${off ? `, ${off} off` : ''}`;
}

export function Presets() {
  const { me, snapshot, command } = useApp();
  const [editing, setEditing] = useState<Preset | 'new' | null>(null);
  const canEdit = me.permissions.includes('presets.edit');
  return (
    <div className="narrow">
      <div className="page-head">
        <h1>Presets</h1>
        {canEdit && <button type="button" className="primary" onClick={() => setEditing('new')}>Save the TVs as a preset</button>}
      </div>
      {!snapshot.presets.length && (
        <p className="muted">No presets yet. {canEdit ? 'Set up the TVs the way you want them, then save that here.' : 'A manager can add them.'}</p>
      )}
      <ul className="cards">
        {snapshot.presets.map((p) => (
          <li key={p.id} className="card">
            <div><h2>{p.name}</h2><p className="muted">{summary(p, snapshot)}</p></div>
            {canEdit && <button type="button" onClick={() => setEditing(p)}>Edit</button>}
            <button type="button" className="primary" onClick={() => void command(`/api/presets/${p.id}/apply`, {}, `${p.name} is on its way.`)}>Use</button>
          </li>
        ))}
      </ul>
      {editing && <PresetForm preset={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function PresetForm({ preset, onClose }: { preset: Preset | null; onClose: () => void }) {
  const { snapshot, notify } = useApp();
  const [name, setName] = useState(preset?.name ?? '');
  const [recapture, setRecapture] = useState(!preset);
  const [ids, setIds] = useState(new Set(preset ? preset.items.map((i) => i.screenId) : snapshot.screens.map((s) => s.id)));
  const { busy, note, run } = useAction();
  const done = (text: string) => { onClose(); notify(text); };
  const save = () => {
    const body = { name, ...(recapture ? { screenIds: [...ids].filter((id) => snapshot.screens.some((s) => s.id === id)) } : {}) };
    return (preset ? api('PATCH', `/api/presets/${preset.id}`, body) : api('POST', '/api/presets', body)).then(() => done(`Saved ${name}.`));
  };
  return (
    <Dialog title={preset ? `Edit ${preset.name}` : 'New preset'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={40} autoFocus /></Field>
        {preset && <Check label="Replace it with what the TVs show right now" checked={recapture} onChange={setRecapture} />}
        {recapture && (
          <>
            <p className="muted">{snapshot.channels ? 'Saves whether each TV is on, its source and its DIRECTV channel. EverPass events end, so only the EverPass source is saved.' : 'Saves whether each TV is on, and its input.'}</p>
            {snapshot.areas.map((a) => (
              <fieldset key={a.id}>
                <legend>{a.name}</legend>
                {snapshot.screens.filter((s) => s.areaId === a.id).map((s) => (
                  <Check key={s.id} label={s.name} checked={ids.has(s.id)} onChange={(on) => { const next = new Set(ids); if (on) next.add(s.id); else next.delete(s.id); setIds(next); }} />
                ))}
              </fieldset>
            ))}
          </>
        )}
        {note}
        <footer>
          {preset && (
            <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(`Delete ${preset.name}?`)) void run(() => api('DELETE', `/api/presets/${preset.id}`).then(() => done(`Deleted ${preset.name}.`))); }}>Delete</button>
          )}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}
