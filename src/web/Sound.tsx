import { useEffect, useState } from 'react';
import { AUDIO_LABEL, type AudioChange, type AudioKind, type AudioZoneInput, type AudioZoneRow, type AudioZoneView, type FoundSpeaker, type SonosStatus } from '../shared/types.ts';
import { api } from './api.ts';
import { Dialog, Field, Icon, useAction, useApp } from './ui.tsx';

export function Sound() {
  const { me, snapshot } = useApp();
  const [editing, setEditing] = useState<AudioZoneRow | 'new' | null>(null);
  const { note, run } = useAction();
  const canSetUp = me.permissions.includes('layout.edit');
  const edit = (id: string) =>
    run(async () => setEditing((await api<AudioZoneRow[]>('GET', '/api/audio/zones')).find((z) => z.id === id) ?? null));
  return (
    <div className="narrow">
      <div className="page-head">
        <h1>Sound</h1>
        {canSetUp && <button type="button" className="primary" onClick={() => setEditing('new')}>Add speakers</button>}
      </div>
      {note}
      {snapshot.audio.length > 0
        ? <p className="muted">Play picks up whatever was on last. To choose music, use the speaker’s own app.{snapshot.audioSimulated && ' These speakers are simulated.'}</p>
        : <p className="muted">No speakers yet. {canSetUp ? 'Add Bluesound, Denon or Marantz HEOS, or Sonos speakers.' : 'An admin can add them.'}</p>}
      <ul className="cards">
        {snapshot.audio.map((z) => <Zone key={z.id} zone={z} onEdit={canSetUp ? () => void edit(z.id) : undefined} />)}
      </ul>
      {editing && <ZoneForm zone={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function status(z: AudioZoneView): string {
  if (z.error) return `${z.error}${z.state ? '. Showing what it last reported' : ''}`;
  if (!z.state) return 'Checking';
  if (z.busy) return 'Changing';
  return `${z.state.playing ? 'Playing' : 'Not playing'}${z.state.muted ? ', muted' : ''}`;
}

function Zone({ zone, onEdit }: { zone: AudioZoneView; onEdit: (() => void) | undefined }) {
  const { snapshot, notify } = useApp();
  const room = snapshot.areas.find((a) => a.id === zone.areaId)?.name;
  const send = (change: AudioChange) =>
    api('POST', `/api/audio/zones/${zone.id}/set`, change).catch((e: Error) => notify(e.message, true));

  // While someone is setting the volume, show their number and send it once they pause.
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    if (draft === null) return;
    const later = setTimeout(() => void send({ volume: draft }).then(() => setDraft((d) => (d === draft ? null : d))), 300);
    return () => clearTimeout(later);
  }, [draft]);

  const { state } = zone;
  const volume = draft ?? state?.volume ?? 0;
  const nudge = (by: number) => setDraft(Math.max(0, Math.min(100, volume + by)));
  return (
    <li className="card zone">
      <div>
        <h2>{zone.name}</h2>
        <p className={zone.error ? 'error with-status' : 'muted with-status'} role="status">
          {zone.error && <Icon name="alert" size={16} />}
          {status(zone)}
        </p>
        <p className="muted">{[room, AUDIO_LABEL[zone.kind]].filter(Boolean).join(', ')}</p>
      </div>
      {onEdit && <button type="button" onClick={onEdit} aria-label={`Set up ${zone.name}`}>Set up</button>}
      {state && zone.can && (
        <div className="zone-controls">
          {state.volume === null ? <p className="muted">The volume is fixed. Change it on the amplifier.</p> : (
            <div className="volume">
              <button type="button" className="icon-button" aria-label={`${zone.name} quieter`} onClick={() => nudge(-2)}>−</button>
              <input type="range" min={0} max={100} value={volume} aria-label={`${zone.name} volume`} onChange={(e) => setDraft(Number(e.target.value))} />
              <button type="button" className="icon-button" aria-label={`${zone.name} louder`} onClick={() => nudge(2)}>+</button>
              <output>{volume}</output>
            </div>
          )}
          <button type="button" onClick={() => void send({ muted: !state.muted })}>{state.muted ? 'Unmute' : 'Mute'}</button>
          <button type="button" onClick={() => void send({ playing: !state.playing })}>{state.playing ? 'Pause' : 'Play'}</button>
        </div>
      )}
      {state && !zone.can && <p className="muted">Your role can’t change these speakers.</p>}
    </li>
  );
}

function ZoneForm({ zone, onClose }: { zone: AudioZoneRow | null; onClose: () => void }) {
  const { snapshot, notify } = useApp();
  const [form, setForm] = useState<AudioZoneInput>(zone ?? { name: '', kind: 'bluos', areaId: null, address: '', ref: '' });
  const [found, setFound] = useState<FoundSpeaker[] | null>(null);
  const [sonos, setSonos] = useState<SonosStatus | null>(null);
  const { busy, note, run } = useAction();
  const set = (patch: Partial<AudioZoneInput>) => setForm((f) => ({ ...f, ...patch }));
  const moved = (patch: Partial<AudioZoneInput>) => { set({ ...patch, ref: '' }); setFound(null); };
  const loadSonos = () => api<SonosStatus>('GET', '/api/audio/sonos').then(setSonos);
  useEffect(() => { loadSonos().catch(() => {}); }, []);

  const pick = (s: FoundSpeaker) => setForm((f) => ({ ...f, ref: s.ref, name: f.name || s.name.slice(0, 40) }));
  const find = () => run(async () => {
    const list = await api<FoundSpeaker[]>('POST', '/api/audio/find', { kind: form.kind, address: form.address });
    setFound(list);
    if (list[0]) pick(list.find((s) => s.ref === form.ref) ?? list[0]);
  });
  const save = () => run(async () => {
    const { name, kind, areaId, address, ref } = form;
    await (zone ? api('PUT', `/api/audio/zones/${zone.id}`, { name, kind, areaId, address, ref }) : api('POST', '/api/audio/zones', { name, kind, areaId, address, ref }));
    onClose();
    notify(`Saved ${name}.`);
  });
  const needsSonos = form.kind === 'sonos' && !snapshot.audioSimulated && sonos !== null && !sonos.connected;
  const picked = found !== null || zone?.ref === form.ref && zone.address === form.address && zone.kind === form.kind;

  return (
    <Dialog title={zone ? `Set up ${zone.name}` : 'Add speakers'} onClose={onClose}>
      <Field label="Speaker system" hint={form.kind === 'sonos' ? 'Works through Sonos’s cloud, so it needs the internet.' : 'Works over your own network.'}>
        <select value={form.kind} onChange={(e) => moved({ kind: e.target.value as AudioKind })}>
          {Object.entries(AUDIO_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </Field>
      {needsSonos ? <ConnectSonos status={sonos} onDone={() => void loadSonos()} /> : (
        <form onSubmit={(e) => { e.preventDefault(); void (picked ? save() : find()); }}>
          {form.kind !== 'sonos' && (
            <Field label="Network address" hint="Find it in the speaker’s own app. Reserve it in your router so it doesn’t change.">
              <input value={form.address} placeholder="192.168.1.50" inputMode="decimal" onChange={(e) => moved({ address: e.target.value })} required />
            </Field>
          )}
          {found && !found.length && <p className="muted">No speakers were found there.</p>}
          {found && found.length > 0 && (
            <Field label="Speaker">
              <select value={form.ref} onChange={(e) => pick(found.find((s) => s.ref === e.target.value)!)}>
                {found.map((s) => <option key={s.ref} value={s.ref}>{s.name}</option>)}
              </select>
            </Field>
          )}
          {picked && (
            <>
              <Field label="Name"><input value={form.name} onChange={(e) => set({ name: e.target.value })} required maxLength={40} /></Field>
              <Field label="Room" hint="People limited to certain rooms can only change speakers in those rooms.">
                <select value={form.areaId ?? ''} onChange={(e) => set({ areaId: e.target.value || null })}>
                  <option value="">Whole building</option>
                  {snapshot.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </Field>
            </>
          )}
          {note}
          <footer>
            {zone && <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(`Remove ${zone.name} from Viewpoint?`)) void run(() => api('DELETE', `/api/audio/zones/${zone.id}`).then(() => { onClose(); notify(`Removed ${zone.name}.`); })); }}>Remove</button>}
            {picked && <button type="button" disabled={busy} onClick={() => void find()}>Find again</button>}
            <button className="primary" disabled={busy || (found !== null && !found.length)}>{picked ? 'Save' : busy ? 'Looking' : 'Find speakers'}</button>
          </footer>
        </form>
      )}
    </Dialog>
  );
}

function ConnectSonos({ status, onDone }: { status: SonosStatus; onDone: () => void }) {
  const [form, setForm] = useState({ clientId: status.clientId, secret: '', redirectUri: status.redirectUri });
  const [url, setUrl] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const { busy, note, run } = useAction();
  if (url) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); void run(() => api('POST', '/api/audio/sonos/finish', { pasted }).then(onDone)); }}>
        <p><a href={url} target="_blank" rel="noreferrer">Sign in to Sonos</a> and allow access. Your browser then goes to your redirect address. Copy that whole address and paste it here.</p>
        <Field label="Address you were sent to"><input value={pasted} onChange={(e) => setPasted(e.target.value)} required /></Field>
        {note}
        <footer><button type="button" onClick={() => setUrl(null)}>Back</button><button className="primary" disabled={busy}>Connect</button></footer>
      </form>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api<{ url: string }>('POST', '/api/audio/sonos/start', form).then((r) => setUrl(r.url))); }}>
      <p>Sonos needs a free developer key. Create a control integration at <a href="https://developer.sonos.com" target="_blank" rel="noreferrer">developer.sonos.com</a>, then copy these from it.</p>
      <Field label="Key"><input value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} required /></Field>
      <Field label="Secret"><input type="password" autoComplete="off" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} required /></Field>
      <Field label="Redirect address" hint="Exactly as entered at Sonos. Any https page you own works."><input type="url" value={form.redirectUri} placeholder="https://example.com/sonos" onChange={(e) => setForm({ ...form, redirectUri: e.target.value })} required /></Field>
      {note}
      <footer><button className="primary" disabled={busy}>Continue</button></footer>
    </form>
  );
}
