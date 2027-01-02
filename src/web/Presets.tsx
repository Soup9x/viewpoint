import { useState } from 'react';
import { BOX_LABEL, type LiveState, type Preset, type PresetSound, type Snapshot } from '../shared/types.ts';
import { api } from './api.ts';
import { isConnected } from './Tvs.tsx';
import { Check, Dialog, Field, useAction, useApp } from './ui.tsx';

function summary(preset: Preset, snapshot: LiveState): string {
  const zones = preset.sound.filter((s) => snapshot.audio.some((z) => z.id === s.zoneId));
  const sound = zones.length > 2 ? `Sets ${zones.length} sets of speakers` : zones.map((s) => {
    const zone = snapshot.audio.find((z) => z.id === s.zoneId)!;
    return `${zone.name} ${s.muted ? 'muted' : s.volume === null ? 'unmuted' : `at ${s.volume}`}`;
  }).join(', ');
  return [preset.items.length ? tvSummary(preset, snapshot) : '', sound].filter(Boolean).join('. ');
}

function tvSummary(preset: Preset, snapshot: Snapshot): string {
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
        {canEdit && <button type="button" className="primary" onClick={() => setEditing('new')}>New preset</button>}
      </div>
      {!snapshot.presets.length && (
        <p className="muted">No presets yet. {canEdit ? 'Set up the TVs and sound the way you want them, then save that here.' : 'A manager can add them.'}</p>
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
  const [sound, setSound] = useState<PresetSound[]>(() => (preset?.sound ?? []).filter((s) => snapshot.audio.some((z) => z.id === s.zoneId)));
  const [soundEdited, setSoundEdited] = useState(false);
  const editSound = (next: PresetSound[]) => { setSound(next); setSoundEdited(true); };
  const { busy, note, run } = useAction();
  const done = (text: string) => { onClose(); notify(text); };
  const save = () => {
    const body = { name, ...(recapture ? { screenIds: [...ids].filter((id) => snapshot.screens.some((s) => s.id === id)) } : {}), ...(soundEdited ? { sound } : {}) };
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
                  <Check key={s.id} label={isConnected(s) ? s.name : `${s.name} (not connected)`} checked={isConnected(s) && ids.has(s.id)} disabled={!isConnected(s)} onChange={(on) => { const next = new Set(ids); if (on) next.add(s.id); else next.delete(s.id); setIds(next); }} />
                ))}
              </fieldset>
            ))}
          </>
        )}
        {snapshot.audio.length > 0 && <SoundPart sound={sound} onChange={editSound} />}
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

/** Picks which speakers a preset sets. The ones left out stay as they are. */
function SoundPart({ sound, onChange }: { sound: PresetSound[]; onChange: (sound: PresetSound[]) => void }) {
  const { snapshot } = useApp();
  const set = (id: string, patch: Partial<PresetSound>) => onChange(sound.map((s) => (s.zoneId === id ? { ...s, ...patch } : s)));
  return (
    <fieldset>
      <legend>Speakers</legend>
      <p className="muted">Pick the speakers this preset sets. The others stay as they are.</p>
      {snapshot.audio.map((z) => {
        const mine = sound.find((s) => s.zoneId === z.id);
        const add = () => onChange([...sound, { zoneId: z.id, volume: z.state?.volume ?? null, muted: z.state?.muted ?? false }]);
        return (
          <div key={z.id}>
            <Check label={z.state ? z.name : `${z.name} (hasn’t answered yet)`} checked={!!mine} disabled={!mine && !z.state} onChange={(on) => (on ? add() : onChange(sound.filter((s) => s.zoneId !== z.id)))} />
            {mine && (
              <div className="preset-sound">
                {mine.volume === null ? <p className="muted">The volume is fixed.</p> : (
                  <div className="volume">
                    <input type="range" min={0} max={100} value={mine.volume} aria-label={`${z.name} volume`} onChange={(e) => set(z.id, { volume: Number(e.target.value) })} />
                    <output>{mine.volume}</output>
                  </div>
                )}
                <Check label="Muted" checked={mine.muted} onChange={(muted) => set(z.id, { muted })} />
              </div>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
