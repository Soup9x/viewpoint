import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  BOX_LABEL,
  PLAN,
  TILE,
  type Area,
  type BoxKind,
  type Brand,
  type Control,
  type ScreenInput,
  type ScreenView,
  type TabletRow,
} from '../shared/types.ts';
import { api } from './api.ts';
import { Check, Dialog, Field, Icon, useAction, useApp } from './ui.tsx';

type Spot = Pick<ScreenView, 'id' | 'areaId' | 'x' | 'y'>;
interface Draft { areas: Area[]; screens: Spot[] }

const snap = (n: number) => Math.round(n * 2) / 2;
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, snap(n)));
const pct = (n: number, of: number) => `${(n / of) * 100}%`;

export function SetupPage() {
  const { snapshot } = useApp();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<ScreenView | 'new' | null>(null);
  const { busy, note, run } = useAction();
  const current = editing === 'new' ? null : snapshot.screens.find((s) => s.id === editing?.id) ?? null;
  const start = () => setDraft({
    areas: snapshot.areas.map((a) => ({ ...a })),
    screens: snapshot.screens.map(({ id, areaId, x, y }) => ({ id, areaId, x, y })),
  });
  return (
    <div className="setup">
      <div className="page-head">
        <h1>Floor plan and devices</h1>
        {draft ? (
          <>
            <button type="button" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api('PUT', '/api/layout', draft).then(() => setDraft(null)))}>Save layout</button>
          </>
        ) : (
          <>
            <button type="button" onClick={start}>Move things around</button>
            <button type="button" className="primary" onClick={() => setEditing('new')}>Add a TV</button>
          </>
        )}
      </div>
      {note}
      <p className="muted">{draft ? 'Drag TVs and rooms into place, or select one and use the arrow keys. Drag a room’s corner to resize it.' : 'Tap a TV to change its name, sources or how it’s controlled.'}</p>
      <Editor draft={draft} setDraft={setDraft} onOpen={setEditing} />
      {draft && <Areas draft={draft} setDraft={setDraft} />}
      <Tablets />
      {editing && (editing === 'new' || current) && <ScreenForm screen={current} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Editor({ draft, setDraft, onOpen }: { draft: Draft | null; setDraft: (d: Draft) => void; onOpen: (s: ScreenView) => void }) {
  const { snapshot } = useApp();
  const plan = useRef<HTMLDivElement>(null);
  const areas = draft?.areas ?? snapshot.areas;

  type Target = { kind: 'screen' | 'area' | 'size'; id: string };
  const place = (from: Draft, t: Target, dx: number, dy: number) => {
    if (t.kind === 'screen') {
      const size = TILE[snapshot.screens.find((s) => s.id === t.id)!.kind];
      setDraft({
        ...from,
        screens: from.screens.map((s) => {
          if (s.id !== t.id) return s;
          const x = clamp(s.x + dx, PLAN.w - size.w);
          const y = clamp(s.y + dy, PLAN.h - size.h);
          const cx = x + size.w / 2;
          const cy = y + size.h / 2;
          const over = from.areas.find((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h);
          return { ...s, x, y, areaId: over?.id ?? s.areaId };
        }),
      });
    } else {
      setDraft({
        ...from,
        areas: from.areas.map((a) => {
          if (a.id !== t.id) return a;
          return t.kind === 'size'
            ? { ...a, w: Math.max(8, clamp(a.w + dx, PLAN.w - a.x)), h: Math.max(8, clamp(a.h + dy, PLAN.h - a.y)) }
            : { ...a, x: clamp(a.x + dx, PLAN.w - a.w), y: clamp(a.y + dy, PLAN.h - a.h) };
        }),
      });
    }
  };
  const drag = (t: Target) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!draft) return;
      e.stopPropagation();
      const el = e.currentTarget;
      const box = plan.current!.getBoundingClientRect();
      const { clientX, clientY } = e;
      const from = draft;
      el.setPointerCapture(e.pointerId);
      const move = (m: globalThis.PointerEvent) =>
        place(from, t, ((m.clientX - clientX) / box.width) * PLAN.w, ((m.clientY - clientY) / box.height) * PLAN.h);
      const end = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointercancel', end);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    },
    onKeyDown: (e: KeyboardEvent) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!draft || !step) return;
      e.preventDefault();
      place(draft, t, step[0]!, step[1]!);
    },
  });

  return (
    <div className="plan-fit">
      <div ref={plan} className={draft ? 'plan editing' : 'plan'}>
        {areas.map((a) => (
          <div key={a.id} className="area" style={{ left: pct(a.x, PLAN.w), top: pct(a.y, PLAN.h), width: pct(a.w, PLAN.w), height: pct(a.h, PLAN.h) }}>
            {draft ? (
              <>
                <button type="button" className="area-grip" {...drag({ kind: 'area', id: a.id })}>{a.name}</button>
                <button type="button" className="area-size" aria-label={`Resize ${a.name}`} {...drag({ kind: 'size', id: a.id })} />
              </>
            ) : <h2>{a.name}</h2>}
          </div>
        ))}
        {snapshot.screens.map((s) => {
          const spot = draft?.screens.find((d) => d.id === s.id) ?? s;
          return (
            <button
              key={s.id}
              type="button"
              className={`tile setup-tile ${s.kind}`}
              style={{ left: pct(spot.x, PLAN.w), top: pct(spot.y, PLAN.h), width: pct(TILE[s.kind].w, PLAN.w), height: pct(TILE[s.kind].h, PLAN.h) }}
              {...drag({ kind: 'screen', id: s.id })}
              onClick={() => { if (!draft) onOpen(s); }}
            >
              <span className="tile-title">{s.name}</span>
              <span className="tile-foot">{s.kind === 'group' ? `${s.tvs.length} TVs` : `${s.tvs[0]!.brand}${s.tvs[0]!.control === 'ir' ? ', IR' : ''}`}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Areas({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  return (
    <section className="areas-edit">
      <h2>Rooms</h2>
      {draft.areas.map((a) => {
        const used = draft.screens.some((s) => s.areaId === a.id);
        return (
          <div key={a.id} className="row">
            <input aria-label="Room name" value={a.name} maxLength={40} onChange={(e) => setDraft({ ...draft, areas: draft.areas.map((x) => (x.id === a.id ? { ...x, name: e.target.value } : x)) })} />
            <button type="button" disabled={used} title={used ? 'Move its TVs out first' : undefined} onClick={() => setDraft({ ...draft, areas: draft.areas.filter((x) => x.id !== a.id) })}>Remove</button>
          </div>
        );
      })}
      <button type="button" onClick={() => setDraft({ ...draft, areas: [...draft.areas, { id: `a_${crypto.getRandomValues(new Uint32Array(2)).join('')}`, name: 'New room', x: 30, y: 25, w: 30, h: 20 }] })}>Add a room</button>
    </section>
  );
}

const BRANDS: Brand[] = ['LG', 'Samsung', 'Hisense', 'Other'];
const CONTROL_LABEL: Record<Control, string> = { network: 'Network', cloud: 'Cloud', ir: 'Infrared (one-way)' };

function ScreenForm({ screen, onClose }: { screen: ScreenView | null; onClose: () => void }) {
  const { snapshot, notify } = useApp();
  const [form, setForm] = useState<ScreenInput>(() => screen
    ? {
        name: screen.name, areaId: screen.areaId, kind: screen.kind, houseAudio: screen.houseAudio,
        tvs: screen.tvs.map(({ id, name, brand, control }) => ({ id, name, brand, control: control === 'ir' ? 'ir' : 'network' })),
        boxes: screen.boxes.map(({ id, kind, input, control }) => ({ id, kind, input, control })),
      }
    : { name: '', areaId: snapshot.areas[0]!.id, kind: 'single', houseAudio: false, tvs: [{ name: 'TV', brand: 'LG', control: 'network' }], boxes: [{ kind: 'directv', input: 1, control: 'network' }] });
  const { busy, note, run } = useAction();
  const set = (patch: Partial<ScreenInput>) => setForm((f) => ({ ...f, ...patch }));
  const setTv = (i: number, patch: Partial<ScreenInput['tvs'][number]>) => set({ tvs: form.tvs.map((t, n) => (n === i ? { ...t, ...patch } : t)) });
  const setBox = (i: number, patch: Partial<ScreenInput['boxes'][number]>) => set({ boxes: form.boxes.map((b, n) => (n === i ? { ...b, ...patch } : b)) });
  const done = (text: string) => { onClose(); notify(text); };
  const freeInput = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !form.boxes.some((b) => b.input === n)) ?? 1;

  return (
    <Dialog wide title={screen ? `Set up ${screen.name}` : 'Add a TV'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => (screen ? api('PUT', `/api/screens/${screen.id}`, form) : api('POST', '/api/screens', form)).then(() => done(screen ? `Saved ${form.name}.` : `Added ${form.name} in the top left corner. Use “Move things around” to place it.`))); }}>
        <div className="row">
          <Field label="Name"><input value={form.name} onChange={(e) => set({ name: e.target.value })} required maxLength={40} autoFocus /></Field>
          <Field label="Room">
            <select value={form.areaId} onChange={(e) => set({ areaId: e.target.value })}>{snapshot.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </Field>
        </div>
        <Check label="Several TVs that always show the same picture" checked={form.kind === 'group'} onChange={(on) => set({ kind: on ? 'group' : 'single', tvs: on ? form.tvs : form.tvs.slice(0, 1) })} />
        <Check label="Its sound can play through the building" checked={form.houseAudio} onChange={(houseAudio) => set({ houseAudio })} />
        <fieldset>
          <legend>{form.kind === 'group' ? 'TVs' : 'TV'}</legend>
          {form.tvs.map((t, i) => (
            <div className="row" key={t.id ?? `new-${i}`}>
              {form.kind === 'group' && <input aria-label="TV name" value={t.name} maxLength={40} onChange={(e) => setTv(i, { name: e.target.value })} required />}
              <select aria-label="Brand" value={t.brand} onChange={(e) => setTv(i, { brand: e.target.value as Brand })}>{BRANDS.map((b) => <option key={b}>{b}</option>)}</select>
              <select aria-label="TV control" value={t.control} onChange={(e) => setTv(i, { control: e.target.value as 'network' | 'ir' })}>
                <option value="network">{CONTROL_LABEL.network}</option><option value="ir">{CONTROL_LABEL.ir}</option>
              </select>
              {form.tvs.length > 1 && <button type="button" className="icon-button" aria-label={`Remove ${t.name}`} onClick={() => set({ tvs: form.tvs.filter((_, n) => n !== i) })}><Icon name="close" /></button>}
            </div>
          ))}
          {form.kind === 'group' && form.tvs.length < 16 && <button type="button" onClick={() => set({ tvs: [...form.tvs, { name: `TV ${form.tvs.length + 1}`, brand: 'LG', control: 'network' }] })}>Add a TV to the group</button>}
        </fieldset>
        <fieldset>
          <legend>Sources</legend>
          {form.boxes.map((b, i) => (
            <div className="row" key={b.id ?? `new-${i}`}>
              <select aria-label="Source" value={b.kind} onChange={(e) => { const kind = e.target.value as BoxKind; setBox(i, { kind, control: ({ directv: 'network', everpass: 'cloud', roku: 'ir' } as const)[kind] }); }}>
                {(Object.keys(BOX_LABEL) as BoxKind[]).map((k) => <option key={k} value={k}>{BOX_LABEL[k]}</option>)}
              </select>
              <select aria-label="Input" value={b.input} onChange={(e) => setBox(i, { input: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>HDMI {n}</option>)}</select>
              {b.kind === 'directv' ? (
                <select aria-label="Source control" value={b.control} onChange={(e) => setBox(i, { control: e.target.value as Control })}><option value="network">{CONTROL_LABEL.network}</option><option value="ir">{CONTROL_LABEL.ir}</option></select>
              ) : <span className="muted">{CONTROL_LABEL[b.control]}</span>}
              <button type="button" className="icon-button" aria-label={`Remove ${BOX_LABEL[b.kind]}`} onClick={() => set({ boxes: form.boxes.filter((_, n) => n !== i) })}><Icon name="close" /></button>
            </div>
          ))}
          {form.boxes.length < 8 && <button type="button" onClick={() => set({ boxes: [...form.boxes, { kind: 'directv', input: freeInput, control: 'network' }] })}>Add a source</button>}
        </fieldset>
        {screen && <Practice screen={screen} />}
        {note}
        <footer>
          {screen && <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(`Remove ${screen.name} from Viewpoint?`)) void run(() => api('DELETE', `/api/screens/${screen.id}`).then(() => done(`Removed ${screen.name}.`))); }}>Remove</button>}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

/** Lets you see how Viewpoint reacts to everyday trouble, using the simulated devices. */
function Practice({ screen }: { screen: ScreenView }) {
  const { busy, note, run } = useAction();
  const [unplugged, setUnplugged] = useState<ReadonlySet<string>>(new Set(screen.tvs.filter((t) => !t.online).map((t) => t.id)));
  return (
    <details>
      <summary>Practice: pretend something goes wrong</summary>
      {screen.tvs.map((t) => (
        <div className="row" key={t.id}>
          <span>{screen.kind === 'group' ? t.name : screen.name}</span>
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            const off = unplugged.has(t.id);
            await api('POST', `/api/simulate/${t.id}`, { action: off ? 'online' : 'offline' });
            const next = new Set(unplugged);
            if (off) next.delete(t.id); else next.add(t.id);
            setUnplugged(next);
          })}>{unplugged.has(t.id) ? 'Plug it back in' : 'Unplug its network'}</button>
          <button type="button" disabled={busy} onClick={() => void run(() => api('POST', `/api/simulate/${t.id}`, { action: 'remote-power' }))}>Press power on the real remote</button>
        </div>
      ))}
      {note}
    </details>
  );
}

function Tablets() {
  const { notify, refreshSession } = useApp();
  const [data, setData] = useState<{ tablets: TabletRow[]; thisOne: string | null } | null>(null);
  const [name, setName] = useState('');
  const { busy, note, run } = useAction();
  const load = useCallback(() => api<{ tablets: TabletRow[]; thisOne: string | null }>('GET', '/api/tablets').then(setData), []);
  useEffect(() => { load().catch(() => {}); }, [load]);
  return (
    <section className="tablets">
      <h2>Shared tablets</h2>
      <p className="muted">On an approved tablet, people pick their name and enter a PIN. PINs don't work anywhere else.</p>
      <ul className="cards">
        {data?.tablets.map((t) => (
          <li key={t.id} className="card">
            <div><h2>{t.name}</h2><p className="muted">Approved {new Date(t.createdAt).toLocaleDateString()}{t.id === data.thisOne ? ', this device' : ''}</p></div>
            <button type="button" disabled={busy} onClick={() => void run(() => api('DELETE', `/api/tablets/${t.id}`).then(load).then(refreshSession))}>Remove</button>
          </li>
        ))}
      </ul>
      {data && !data.thisOne && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); void run(() => api('POST', '/api/tablets', { name }).then(load).then(() => { setName(''); refreshSession(); notify('This device is approved. Sign out to see the PIN screen.'); })); }}>
          <Field label="Approve the device you're using now"><input value={name} placeholder="Main bar iPad" onChange={(e) => setName(e.target.value)} required maxLength={40} /></Field>
          <button disabled={busy}>Approve</button>
        </form>
      )}
      {note}
    </section>
  );
}
