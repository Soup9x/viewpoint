import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  BOX_LABEL,
  FIXTURES,
  IR_CODES,
  LINK_PROTOCOLS,
  PLAN,
  tileSize,
  type Area,
  type BoxKind,
  type Brand,
  type Control,
  type Fixture,
  type FixtureKind,
  type IrCodes,
  type LinkProtocol,
  type NearbyTv,
  type ScreenInput,
  type ScreenView,
  type Snapshot,
  type TabletRow,
  type TvLinkRow,
} from '../shared/types.ts';
import { api } from './api.ts';
import { PictureDialog } from './PlanPicture.tsx';
import { TrustedAddressCard } from './TrustedAddress.tsx';
import { FixtureShape, pictureUrl, PlanImage } from './Tvs.tsx';
import { Check, Dialog, Field, Icon, useAction, useApp } from './ui.tsx';

type Spot = Pick<ScreenView, 'id' | 'areaId' | 'x' | 'y'>;
/** `data` is there only for a picture that hasn't been saved yet. */
interface Picture { url: string; shown: boolean; data?: string }
/** `removed` holds the TVs to take away on save. Until then, undo brings them back. */
interface Draft { areas: Area[]; fixtures: Fixture[]; screens: Spot[]; removed: string[]; picture: Picture | null }
type Tool = 'room' | FixtureKind;
interface Rect { x: number; y: number; w: number; h: number }
type Target = { kind: 'screen' | 'area' | 'fixture'; id: string };

const snap = (n: number) => Math.round(n * 2) / 2;
const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(max, snap(n)));
const pct = (n: number, of: number) => `${(n / of) * 100}%`;
const box = (r: { x: number; y: number; w: number; h: number }) => ({ left: pct(r.x, PLAN.w), top: pct(r.y, PLAN.h), width: pct(r.w, PLAN.w), height: pct(r.h, PLAN.h) });
const tempId = (prefix: string) => `${prefix}_${crypto.getRandomValues(new Uint32Array(2)).join('')}`;
const listed = (names: string[]) => new Intl.ListFormat('en').format(names);
const toolLabel = (tool: Tool) => (tool === 'room' ? 'Room' : FIXTURES[tool].label);
const same = (a: Draft, b: Draft) =>
  a.picture === b.picture && JSON.stringify([a.areas, a.fixtures, a.screens, a.removed]) === JSON.stringify([b.areas, b.fixtures, b.screens, b.removed]);

/** The room under the middle of a TV. When one room is drawn inside another, the smaller one wins. */
function roomAt(areas: Area[], spot: { x: number; y: number }, size: { w: number; h: number }) {
  const cx = spot.x + size.w / 2;
  const cy = spot.y + size.h / 2;
  return areas
    .filter((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h)
    .sort((a, b) => a.w * a.h - b.w * b.h)[0];
}

/** The room a TV falls to when its own is gone: the one it hangs in, or else the nearest. */
function homeFor(areas: Area[], spot: { x: number; y: number }, size: { w: number; h: number }) {
  const cx = spot.x + size.w / 2;
  const cy = spot.y + size.h / 2;
  const away = (a: Area) => Math.hypot(Math.max(a.x - cx, 0, cx - a.x - a.w), Math.max(a.y - cy, 0, cy - a.y - a.h));
  return roomAt(areas, spot, size) ?? areas.toSorted((a, b) => away(a) - away(b))[0]!;
}

/** TVs added while someone is editing still need a spot, and every TV needs a room that's still there. */
const withAll = (draft: Draft, snapshot: Snapshot): Draft => ({
  ...draft,
  screens: snapshot.screens.filter((s) => !draft.removed.includes(s.id)).map((s) => {
    const spot = draft.screens.find((d) => d.id === s.id) ?? { id: s.id, areaId: s.areaId, x: s.x, y: s.y };
    if (draft.areas.some((a) => a.id === spot.areaId)) return spot;
    return { ...spot, areaId: homeFor(draft.areas, spot, tileSize(s.kind, snapshot.channels)).id };
  }),
});

/** Turns a drag into a shape. A plain tap gives the usual size, centered on the tap. */
function drawn(tool: Tool, x1: number, y1: number, x2: number, y2: number): Rect {
  const usual = tool === 'room' ? { w: 30, h: 20 } : FIXTURES[tool];
  const min = tool === 'room' ? 8 : 1;
  const [dx, dy] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  let r: Rect;
  if (dx < 1.5 && dy < 1.5) r = { x: x1 - usual.w / 2, y: y1 - usual.h / 2, w: usual.w, h: usual.h };
  else r = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: dx, h: dy };
  // Walls and doors are lines: only the longer direction of the drag counts.
  if ((tool === 'wall' || tool === 'door') && (dx >= 1.5 || dy >= 1.5)) {
    r = dx >= dy ? { ...r, y: y1 - 0.5, h: 1 } : { ...r, x: x1 - 0.5, w: 1 };
  }
  const w = clamp(r.w, PLAN.w, min);
  const h = clamp(r.h, PLAN.h, min);
  return { w, h, x: clamp(r.x, PLAN.w - w), y: clamp(r.y, PLAN.h - h) };
}

export function SetupPage() {
  const { me, snapshot, notify } = useApp();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [picked, setPicked] = useState<Target | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [past, setPast] = useState<Draft[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<ScreenView | 'new' | null>(null);
  const { busy, note, run } = useAction();
  const current = editing === 'new' ? null : snapshot.screens.find((s) => s.id === editing?.id) ?? null;
  /** Remembers how things are now. Call it before each change, not during a drag. */
  const mark = () => { if (draft) setPast((p) => [...p.slice(-49), draft]); };
  const before = draft ? past.findLastIndex((d) => !same(d, draft)) : -1;
  const undo = () => {
    setDraft(past[before]!);
    setPast(past.slice(0, before));
    setPicked(null);
    setTool(null);
  };
  const start = () => {
    setPicked(null);
    setTool(null);
    setPast([]);
    setDraft({
      areas: snapshot.areas.map((a) => ({ ...a })),
      fixtures: snapshot.fixtures.map((f) => ({ ...f })),
      screens: snapshot.screens.map(({ id, areaId, x, y }) => ({ id, areaId, x, y })),
      removed: [],
      picture: snapshot.picture && { url: pictureUrl(snapshot.picture), shown: snapshot.picture.shown },
    });
  };
  const save = () => {
    const { picture, removed, ...rest } = withAll(draft!, snapshot);
    const names = snapshot.screens.filter((s) => removed.includes(s.id)).map((s) => s.name);
    if (names.length && !confirm(`Save and remove ${listed(names)} from Viewpoint? ${names.length === 1 ? 'Its' : 'Their'} inputs and connection are removed too. This can\u2019t be undone.`)) return;
    void run(async () => {
      await api('PUT', '/api/layout', { ...rest, removedScreens: removed, picture: picture && { shown: picture.shown, data: picture.data } });
      setDraft(null);
      notify('Saved the layout.');
    });
  };
  const usePicture = (url: string, startOver: boolean) => {
    mark();
    const picture = { url, shown: true, data: url.slice(url.indexOf(',') + 1) };
    if (startOver) {
      const room: Area = { id: tempId('a'), name: 'Main room', x: 0, y: 0, w: PLAN.w, h: PLAN.h };
      setDraft({ ...draft!, areas: [room], fixtures: [], screens: withAll(draft!, snapshot).screens.map((s) => ({ ...s, areaId: room.id })), picture });
    } else setDraft({ ...draft!, picture });
    setPicked(null);
    setTool(null);
    setChoosing(false);
  };
  const clear = () => {
    if (!confirm('Remove every TV, room, drawing, picture and preset, and start with an empty floor plan? This can\u2019t be undone. People and roles stay.')) return;
    void run(() => api('POST', '/api/layout/clear').then(() => notify('The floor plan is empty. Add a picture or draw the rooms, then add the TVs.')));
  };
  return (
    <div className="setup">
      <div className="page-head">
        <h1>Floor plan and devices</h1>
        {draft ? (
          <>
            <button type="button" disabled={before < 0} onClick={undo}><Icon name="undo" />Undo last edit</button>
            <button type="button" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="primary" disabled={busy} onClick={save}>Save layout</button>
          </>
        ) : (
          <>
            <button type="button" onClick={start}>Edit layout</button>
            <button type="button" className="primary" onClick={() => setEditing('new')}>Add a TV</button>
          </>
        )}
      </div>
      {note}
      {draft
        ? <Tools {...{ draft, setDraft, picked, setPicked, mark, tool, setTool }} onPicture={() => setChoosing(true)} onAddTv={() => setEditing('new')} />
        : <>
            {!snapshot.picture && (
              <section className="card next-step">
                <div>
                  <h2>Add your floor plan</h2>
                  <p className="muted">Start from a photo or picture of it, or draw the rooms yourself.</p>
                </div>
                <button type="button" onClick={() => { start(); setChoosing(true); }}>Use a picture</button>
                <button type="button" onClick={() => { start(); setTool('room'); }}>Draw it</button>
              </section>
            )}
            <p className="muted">Tap a TV to change its name, inputs or how it’s controlled. Use “Edit layout” to move things.</p>
          </>}
      <Editor {...{ draft, setDraft, picked, setPicked, mark, tool, setTool }} onOpen={setEditing} />
      {!draft && <button type="button" className="link start-over" disabled={busy} onClick={clear}>Start with an empty floor plan</button>}
      <Tablets />
      {me.roleId === 'admin' && me.via === 'password' && <TrustedAddressCard />}
      {editing && (editing === 'new' || current) && <ScreenForm screen={current} drawing={draft !== null} onClose={() => setEditing(null)} />}
      {choosing && draft && <PictureDialog onUse={usePicture} onClose={() => setChoosing(false)} />}
    </div>
  );
}

interface EditProps {
  setDraft: (d: Draft) => void;
  picked: Target | null;
  setPicked: (t: Target | null) => void;
  mark: () => void;
  /** What the next drag on the plan draws. */
  tool: Tool | null;
  setTool: (t: Tool | null) => void;
}

/** What you can add, and settings for whatever is selected. */
function Tools({ draft, setDraft, picked, setPicked, mark, tool, setTool, onPicture, onAddTv }: EditProps & { draft: Draft; onPicture: () => void; onAddTv: () => void }) {
  const { snapshot, notify } = useApp();
  const copy = (from: Fixture) => {
    const id = tempId('f');
    mark();
    setDraft({ ...draft, fixtures: [...draft.fixtures, { ...from, id, x: clamp(from.x + 2, PLAN.w - from.w), y: clamp(from.y + 2, PLAN.h - from.h) }] });
    setPicked({ kind: 'fixture', id });
  };
  const choose = (next: Tool, byKeyboard: boolean) => {
    if (!byKeyboard) {
      setPicked(null);
      return setTool(tool === next ? null : next);
    }
    // There's no dragging with a keyboard, so put it in the middle. Arrow keys move it from there.
    mark();
    const made = add(draft, next, drawn(next, PLAN.w / 2, PLAN.h / 2, PLAN.w / 2, PLAN.h / 2), snapshot);
    setDraft(made.draft);
    setPicked(made.target);
  };
  const fixture = picked?.kind === 'fixture' ? draft.fixtures.find((f) => f.id === picked.id) : undefined;
  const area = picked?.kind === 'area' ? draft.areas.find((a) => a.id === picked.id) : undefined;
  const screen = picked?.kind === 'screen' ? snapshot.screens.find((s) => s.id === picked.id) : undefined;
  const setFixture = (patch: Partial<Fixture>) => setDraft({ ...draft, fixtures: draft.fixtures.map((f) => (f.id === fixture!.id ? { ...f, ...patch } : f)) });
  const spots = withAll(draft, snapshot).screens;
  const roomOf = screen && draft.areas.find((a) => a.id === spots.find((s) => s.id === screen.id)?.areaId);
  const lastRoom = area !== undefined && draft.areas.length === 1;
  const remove = () => {
    if (lastRoom || !(fixture || area || screen)) return;
    mark();
    setPicked(null);
    if (fixture) return setDraft({ ...draft, fixtures: draft.fixtures.filter((f) => f.id !== fixture.id) });
    if (screen) {
      setDraft({ ...draft, removed: [...draft.removed, screen.id] });
      return notify(`${screen.name} goes away when you save. “Undo last edit” brings it back.`);
    }
    const next = withAll({ ...draft, areas: draft.areas.filter((a) => a.id !== area!.id) }, snapshot);
    setDraft(next);
    const moved = spots.filter((s) => s.areaId === area!.id).map((s) => s.id);
    const homes = next.areas.filter((a) => next.screens.some((s) => s.areaId === a.id && moved.includes(s.id))).map((a) => a.name);
    if (moved.length) notify(`Removed ${area!.name}. ${moved.length === 1 ? 'Its TV is' : 'Its TVs are'} now in ${listed(homes)}.`);
  };
  // Listens on the whole page, because Safari doesn't focus a button when it's clicked.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.repeat || tool || !picked) return;
      if ((e.target as Element).closest('input, select, textarea') || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      remove();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const removeButton = <button type="button" className="danger" disabled={lastRoom} onClick={remove}>Remove</button>;
  return (
    <div className="tools">
      <div className="add-row" role="group" aria-label="Add to the floor plan">
        {(['room', ...Object.keys(FIXTURES)] as Tool[]).map((k) => <button key={k} type="button" aria-pressed={tool === k} onClick={(e) => choose(k, e.detail === 0)}>+ {toolLabel(k)}</button>)}
        <button type="button" onClick={onAddTv}>+ TV</button>
        {!draft.picture && <button type="button" onClick={onPicture}>+ Picture</button>}
      </div>
      {draft.picture && (
        <div className="picture-row">
          <Check label="Staff see the picture too" checked={draft.picture.shown} onChange={(shown) => { mark(); setDraft({ ...draft, picture: { ...draft.picture!, shown } }); }} />
          <button type="button" onClick={onPicture}>Change picture</button>
          <button type="button" onClick={() => { mark(); setDraft({ ...draft, picture: null }); }}>Remove picture</button>
        </div>
      )}
      <div className="selected-row">
        {tool ? (
          <p role="status"><b>{toolLabel(tool)}:</b> drag across the plan to draw it{tool === 'room' ? ', corner to corner' : ''}. Or tap once to drop one.</p>
        ) : fixture ? (
          <>
            <input aria-label="Label" placeholder={`${FIXTURES[fixture.kind].label} label`} value={fixture.label} maxLength={40} onFocus={mark} onChange={(e) => setFixture({ label: e.target.value })} />
            <button type="button" onClick={() => { mark(); setFixture({ w: fixture.h, h: fixture.w, x: clamp(fixture.x, PLAN.w - fixture.h), y: clamp(fixture.y, PLAN.h - fixture.w) }); }}>Rotate</button>
            <button type="button" onClick={() => copy(fixture)}>Copy</button>
            {removeButton}
          </>
        ) : area ? (
          <>
            <input key={area.id} aria-label="Room name" autoFocus={area.name === NEW_ROOM} value={area.name} maxLength={40} onFocus={(e) => { mark(); if (area.name === NEW_ROOM) e.target.select(); }} onChange={(e) => setDraft({ ...draft, areas: draft.areas.map((a) => (a.id === area.id ? { ...a, name: e.target.value } : a)) })} />
            {removeButton}
            {lastRoom && <p className="muted">The plan needs at least one room. Draw another before removing this one.</p>}
          </>
        ) : screen ? (
          <>
            <p className="muted">{screen.name} is in {roomOf?.name}. Drag it to where it hangs.</p>
            {removeButton}
          </>
        ) : (
          <p className="muted">Pick what to add above, or drag anything to move it. Select a TV, room or drawing to remove it.</p>
        )}
      </div>
    </div>
  );
}

const NEW_ROOM = 'New room';

/** Puts a new room or drawing on the plan. TVs inside a new room belong to it. */
function add(draft: Draft, tool: Tool, r: Rect, snapshot: Snapshot, id = tempId(tool === 'room' ? 'a' : 'f')): { draft: Draft; target: Target } {
  if (tool !== 'room') {
    const fixture: Fixture = { id, kind: tool, label: tool === 'text' ? 'Text' : '', ...r };
    return { draft: { ...draft, fixtures: [...draft.fixtures, fixture] }, target: { kind: 'fixture', id } };
  }
  const areas = [...draft.areas, { id, name: NEW_ROOM, ...r }];
  return { draft: claim({ ...draft, areas }, id, snapshot), target: { kind: 'area', id } };
}

/** After a room was drawn, moved or resized, the TVs now inside it are its own. */
function claim(draft: Draft, areaId: string, snapshot: Snapshot): Draft {
  const all = withAll(draft, snapshot);
  return {
    ...all,
    screens: all.screens.map((s) => {
      const kind = snapshot.screens.find((x) => x.id === s.id)?.kind ?? 'single';
      return roomAt(all.areas, s, tileSize(kind, snapshot.channels))?.id === areaId ? { ...s, areaId } : s;
    }),
  };
}

function Editor({ draft, setDraft, picked, setPicked, mark, tool, setTool, onOpen }: EditProps & { draft: Draft | null; onOpen: (s: ScreenView) => void }) {
  const { snapshot } = useApp();
  const plan = useRef<HTMLDivElement>(null);
  const areas = draft?.areas ?? snapshot.areas;

  const place = (from: Draft, t: Target, dx: number, dy: number) => {
    const move = <T extends { id: string; x: number; y: number; w: number; h: number }>(r: T): T =>
      r.id === t.id ? { ...r, x: clamp(r.x + dx, PLAN.w - r.w), y: clamp(r.y + dy, PLAN.h - r.h) } : r;
    if (t.kind === 'area') return setDraft(claim({ ...from, areas: from.areas.map(move) }, t.id, snapshot));
    if (t.kind === 'fixture') return setDraft({ ...from, fixtures: from.fixtures.map(move) });
    const size = tileSize(snapshot.screens.find((s) => s.id === t.id)!.kind, snapshot.channels);
    setDraft({
      ...from,
      screens: from.screens.map((s) => {
        if (s.id !== t.id) return s;
        const x = clamp(s.x + dx, PLAN.w - size.w);
        const y = clamp(s.y + dy, PLAN.h - size.h);
        return { ...s, x, y, areaId: roomAt(from.areas, { x, y }, size)?.id ?? s.areaId };
      }),
    });
  };
  const resize = (from: Draft, t: Target, dx: number, dy: number) => {
    const min = t.kind === 'area' ? 8 : 1;
    const grow = <T extends { id: string; x: number; y: number; w: number; h: number }>(r: T): T =>
      r.id === t.id ? { ...r, w: clamp(r.w + dx, PLAN.w - r.x, min), h: clamp(r.h + dy, PLAN.h - r.y, min) } : r;
    setDraft(t.kind === 'area' ? claim({ ...from, areas: from.areas.map(grow) }, t.id, snapshot) : { ...from, fixtures: from.fixtures.map(grow) });
  };
  const handlers = (t: Target, change: typeof place) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!draft) return;
      e.stopPropagation();
      mark();
      setPicked(t);
      const el = e.currentTarget;
      const rect = plan.current!.getBoundingClientRect();
      const { clientX, clientY } = e;
      const from = withAll(draft, snapshot);
      el.setPointerCapture(e.pointerId);
      const move = (m: globalThis.PointerEvent) =>
        change(from, t, ((m.clientX - clientX) / rect.width) * PLAN.w, ((m.clientY - clientY) / rect.height) * PLAN.h);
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
      mark();
      setPicked(t);
      change(withAll(draft, snapshot), t, step[0]!, step[1]!);
    },
    onFocus: () => { if (draft) setPicked(t); },
  });
  /** A tap on the empty floor of a room selects it, so nobody has to find its name first. */
  const pickRoom = (e: PointerEvent<HTMLElement>) => {
    if (!draft) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const at = { x: ((e.clientX - rect.left) / rect.width) * PLAN.w, y: ((e.clientY - rect.top) / rect.height) * PLAN.h };
    const room = roomAt(draft.areas, at, { w: 0, h: 0 });
    setPicked(room ? { kind: 'area', id: room.id } : null);
  };
  /** Draws with the chosen tool, over the top of everything else. */
  const onDraw = (e: PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    const rect = plan.current!.getBoundingClientRect();
    const at = (p: { clientX: number; clientY: number }) =>
      [((p.clientX - rect.left) / rect.width) * PLAN.w, ((p.clientY - rect.top) / rect.height) * PLAN.h] as const;
    const from = withAll(draft!, snapshot);
    const [x, y] = at(e);
    const id = tempId(tool === 'room' ? 'a' : 'f');
    const show = (p: globalThis.PointerEvent) => {
      const made = add(from, tool!, drawn(tool!, x, y, ...at(p)), snapshot, id);
      setDraft(made.draft);
      return made.target;
    };
    const stop = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; };
    mark();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = show;
    el.onpointerup = (p) => { stop(); setPicked(show(p)); setTool(null); };
    el.onpointercancel = () => { stop(); setDraft(from); };
  };
  const picture = draft ? draft.picture : snapshot.picture && { url: pictureUrl(snapshot.picture) };
  const isPicked = (t: Target) => draft !== null && picked?.kind === t.kind && picked.id === t.id;
  const chosen = draft && (picked?.kind === 'area' ? draft.areas : picked?.kind === 'fixture' ? draft.fixtures : []).find((r) => r.id === picked?.id);

  return (
    <div className="plan-fit">
      <div ref={plan} className={`plan${snapshot.channels ? '' : ' small'}${draft ? ' editing' : ''}${picture ? ' pictured' : ''}`} onPointerDown={pickRoom}>
        {picture && <PlanImage src={picture.url} />}
        {areas.map((a) => {
          const t: Target = { kind: 'area', id: a.id };
          return (
            <div key={a.id} className={isPicked(t) ? 'area picked' : 'area'} style={box(a)}>
              {draft ? <button type="button" className="area-grip" {...handlers(t, place)}>{a.name}</button> : <h2>{a.name}</h2>}
            </div>
          );
        })}
        {!draft && snapshot.fixtures.map((f) => <FixtureShape key={f.id} f={f} />)}
        {draft?.fixtures.map((f) => {
          const t: Target = { kind: 'fixture', id: f.id };
          return (
            <button key={f.id} type="button" className={`fixture fixture-${f.kind}${isPicked(t) ? ' picked' : ''}`} style={box(f)} aria-label={f.label || FIXTURES[f.kind].label} {...handlers(t, place)}>
              {f.label}
            </button>
          );
        })}
        {snapshot.screens.filter((s) => !draft?.removed.includes(s.id)).map((s) => {
          const spot = draft?.screens.find((d) => d.id === s.id) ?? s;
          const t: Target = { kind: 'screen', id: s.id };
          return (
            <button
              key={s.id}
              type="button"
              className={`tile setup-tile ${s.kind}${isPicked(t) ? ' picked' : ''}`}
              style={box({ x: spot.x, y: spot.y, ...tileSize(s.kind, snapshot.channels) })}
              {...handlers(t, place)}
              onClick={() => { if (!draft) onOpen(s); }}
            >
              <span className="tile-title">{s.name}</span>
              <span className="tile-foot">{s.kind === 'group' ? `${s.tvs.length} TVs` : `${s.tvs[0]!.brand}${s.tvs[0]!.control === 'ir' ? ', IR' : ''}`}</span>
            </button>
          );
        })}
        {chosen && (
          <button
            type="button"
            className="resize"
            aria-label="Resize"
            style={{ left: pct(chosen.x + chosen.w, PLAN.w), top: pct(chosen.y + chosen.h, PLAN.h) }}
            {...handlers(picked!, resize)}
          />
        )}
        {draft && tool && <div className="draw-layer" onPointerDown={onDraw} />}
      </div>
    </div>
  );
}

const BRANDS: Brand[] = ['LG', 'Samsung', 'Hisense', 'Other'];
const CONTROL_LABEL: Record<Control, string> = { network: 'Network', cloud: 'Cloud', ir: 'Infrared (one-way)' };

function ScreenForm({ screen, drawing, onClose }: { screen: ScreenView | null; drawing: boolean; onClose: () => void }) {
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
  const done = (text: string) => { onClose(); notify(drawing ? `Added ${form.name}. Drag it to where it hangs.` : text); };
  const freeInput = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !form.boxes.some((b) => b.input === n)) ?? 1;

  return (
    <Dialog wide title={screen ? `Set up ${screen.name}` : 'Add a TV'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => (screen ? api('PUT', `/api/screens/${screen.id}`, form) : api('POST', '/api/screens', form)).then(() => done(screen ? `Saved ${form.name}.` : `Added ${form.name}. Tap it to connect the real TV, or use “Edit layout” to drag it to where it hangs.`))); }}>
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
              <select aria-label="TV control" value={t.control} disabled={screen?.tvs.some((x) => x.id === t.id && !x.simulated)} onChange={(e) => setTv(i, { control: e.target.value as 'network' | 'ir' })}>
                <option value="network">{CONTROL_LABEL.network}</option><option value="ir">{CONTROL_LABEL.ir}</option>
              </select>
              {form.tvs.length > 1 && <button type="button" className="icon-button" aria-label={`Remove ${t.name}`} onClick={() => set({ tvs: form.tvs.filter((_, n) => n !== i) })}><Icon name="close" /></button>}
            </div>
          ))}
          {form.kind === 'group' && form.tvs.length < 16 && <button type="button" onClick={() => set({ tvs: [...form.tvs, { name: `TV ${form.tvs.length + 1}`, brand: 'LG', control: 'network' }] })}>Add a TV to the group</button>}
        </fieldset>
        <fieldset>
          <legend>{snapshot.channels ? 'Sources' : 'Inputs'}</legend>
          {form.boxes.map((b, i) => (
            <div className="row" key={b.id ?? `new-${i}`}>
              <select aria-label="Source" value={b.kind} onChange={(e) => { const kind = e.target.value as BoxKind; setBox(i, { kind, control: ({ directv: 'network', everpass: 'cloud', roku: 'ir' } as const)[kind] }); }}>
                {(Object.keys(BOX_LABEL) as BoxKind[]).map((k) => <option key={k} value={k}>{BOX_LABEL[k]}</option>)}
              </select>
              <select aria-label="Input" value={b.input} onChange={(e) => setBox(i, { input: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>HDMI {n}</option>)}</select>
              {snapshot.channels && (b.kind === 'directv' ? (
                <select aria-label="Source control" value={b.control} onChange={(e) => setBox(i, { control: e.target.value as Control })}><option value="network">{CONTROL_LABEL.network}</option><option value="ir">{CONTROL_LABEL.ir}</option></select>
              ) : <span className="muted">{CONTROL_LABEL[b.control]}</span>)}
              <button type="button" className="icon-button" aria-label={`Remove ${BOX_LABEL[b.kind]}`} onClick={() => set({ boxes: form.boxes.filter((_, n) => n !== i) })}><Icon name="close" /></button>
            </div>
          ))}
          {form.boxes.length < 8 && <button type="button" onClick={() => set({ boxes: [...form.boxes, { kind: 'directv', input: freeInput, control: 'network' }] })}>{snapshot.channels ? 'Add a source' : 'Add an input'}</button>}
        </fieldset>
        {screen && <Connect screen={screen} onLinked={(tvId, control) => setForm((f) => ({ ...f, tvs: f.tvs.map((t) => (t.id === tvId ? { ...t, control } : t)) }))} />}
        {screen?.tvs.some((t) => t.simulated) && <Practice screen={screen} />}
        {note}
        <footer>
          {screen && <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(`Remove ${screen.name} from Viewpoint?`)) void run(() => api('DELETE', `/api/screens/${screen.id}`).then(() => done(`Removed ${screen.name}.`))); }}>Remove</button>}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

const PREPARE: Record<LinkProtocol | 'ir', { steps: string; code: string | null }> = {
  lg: {
    steps: 'Turn the TV on and stand in front of it. After you press Connect, it asks whether to allow the connection. Choose Yes. So Viewpoint can turn it on later, also allow turning it on over the network in its settings, often called “TV On With Mobile” or “Mobile TV On”.',
    code: null,
  },
  samsung: {
    steps: 'Only Samsung business displays work, not home TVs. In the display’s settings, turn on network standby so Viewpoint can turn it on.',
    code: 'PIN, if the display has one',
  },
  sony: {
    steps: 'In the TV’s network settings, open IP control, turn on Pre-Shared Key and make one up. Also turn on “Control remotely” so Viewpoint can turn it on.',
    code: 'Pre-Shared Key',
  },
  ir: {
    steps: 'You need a Global Caché infrared sender (iTach, Flex or Global Connect). Stick one of its emitters over the TV’s remote sensor. Infrared can’t report back, so Viewpoint only shows what it last sent.',
    code: null,
  },
};

/** Swaps a pretend TV for the real one on the network. */
function Connect({ screen, onLinked }: { screen: ScreenView; onLinked: (tvId: string, control: 'network' | 'ir') => void }) {
  const [links, setLinks] = useState<TvLinkRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<TvLinkRow[]>('GET', '/api/tv-links').then(setLinks, (e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  if (!links) return error && <p className="error">{error}</p>;
  return (
    <fieldset>
      <legend>Connection</legend>
      {screen.tvs.map((t) => (
        <ConnectOne key={t.id} tvId={t.id} name={screen.kind === 'group' ? t.name : screen.name} link={links.find((l) => l.tvId === t.id) ?? null} onChange={(control) => { if (control) onLinked(t.id, control); return load(); }} />
      ))}
    </fieldset>
  );
}

function ConnectOne({ tvId, name, link, onChange }: { tvId: string; name: string; link: TvLinkRow | null; onChange: (control: 'network' | 'ir' | null) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [protocol, setProtocol] = useState<LinkProtocol | 'ir'>(link?.protocol ?? 'lg');
  const [host, setHost] = useState(link?.host ?? '');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<IrCodes>(link?.codes ?? 'samsung');
  const [output, setOutput] = useState(link?.output ?? 1);
  const [tvOn, setTvOn] = useState(false);
  const { busy, note, run } = useAction();
  const prepare = PREPARE[protocol];
  const pick = (tv: NearbyTv) => {
    setCode('');
    if (tv.controllable) {
      setProtocol(tv.brand);
      setHost(tv.host);
    } else {
      setProtocol('ir');
      setCodes('samsung');
      setHost('');
    }
  };
  const connect = () => run(() => (protocol === 'ir'
    ? api('POST', `/api/tvs/${tvId}/infrared`, { codes, host, output, on: tvOn })
    : api('POST', `/api/tvs/${tvId}/link`, { protocol, host, code })
  ).then(() => { setOpen(false); setCode(''); return onChange(protocol === 'ir' ? 'ir' : 'network'); }));
  // This sits inside the TV's own form, so Enter must not save that one.
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void connect(); } };
  return (
    <div>
      <div className="row">
        <span>{name}: {link ? `connected to ${link.model} at ${link.host}${link.output ? `, output ${link.output}` : ''}` : 'practice only, no real TV'}</span>
        {!open && <button type="button" onClick={() => setOpen(true)}>{link ? 'Connect again' : 'Connect a real TV'}</button>}
        {link && !open && <button type="button" disabled={busy} onClick={() => void run(() => api('DELETE', `/api/tvs/${tvId}/link`).then(() => onChange(null)))}>Disconnect</button>}
      </div>
      {link && !link.canWake && <p className="muted">Viewpoint couldn’t find this TV’s hardware address, so it may not be able to turn it on.</p>}
      {open && (
        <div style={{ display: 'grid', gap: 10 }}>
          <Nearby host={host} disabled={busy} onPick={pick} />
          <Field label="Kind of TV">
            <select value={protocol} disabled={busy} onChange={(e) => { setProtocol(e.target.value as LinkProtocol | 'ir'); setCode(''); }}>
              {(Object.keys(LINK_PROTOCOLS) as LinkProtocol[]).map((p) => <option key={p} value={p}>{LINK_PROTOCOLS[p]}</option>)}
              <option value="ir">Another TV, by infrared</option>
            </select>
          </Field>
          <div className="row">
            <Field label={protocol === 'ir' ? 'Sender’s address' : 'Address on the network'}><input value={host} disabled={busy} placeholder="192.168.1.50" inputMode="decimal" autoComplete="off" onChange={(e) => setHost(e.target.value)} onKeyDown={onKeyDown} /></Field>
            {prepare.code && <Field label={prepare.code}><input type="password" value={code} disabled={busy} autoComplete="off" onChange={(e) => setCode(e.target.value)} onKeyDown={onKeyDown} /></Field>}
          </div>
          {protocol === 'ir' && (
            <>
              <div className="row">
                <Field label="Brand"><select value={codes} disabled={busy} onChange={(e) => setCodes(e.target.value as IrCodes)}>{(Object.keys(IR_CODES) as IrCodes[]).map((c) => <option key={c} value={c}>{IR_CODES[c]}</option>)}</select></Field>
                <Field label="Output"><select value={output} disabled={busy} onChange={(e) => setOutput(Number(e.target.value))}>{[1, 2, 3].map((n) => <option key={n}>{n}</option>)}</select></Field>
              </div>
              <Check label="The TV is on right now" checked={tvOn} disabled={busy} onChange={setTvOn} />
            </>
          )}
          <p className="muted">{prepare.steps}</p>
          {busy && <p role="status">{protocol === 'lg' ? 'Look at the TV and choose Yes when it asks.' : 'Connecting.'}</p>}
          <div className="row">
            <button type="button" disabled={busy || !host.trim()} onClick={() => void connect()}>Connect</button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
      {note}
    </div>
  );
}

/** Real TVs that answered on the network, to pick from instead of typing an address. */
function Nearby({ host, disabled, onPick }: { host: string; disabled: boolean; onPick: (tv: NearbyTv) => void }) {
  const [found, setFound] = useState<NearbyTv[] | null>(null);
  const { busy, note, run } = useAction();
  const search = () => run(async () => setFound(await api<NearbyTv[]>('POST', '/api/tv-links/search')));
  useEffect(() => { void search(); }, []);
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {busy && <p role="status">Looking for TVs on your network.</p>}
      {!busy && found && (
        <p className="muted">
          {found.length
            ? 'Pick the TV, or fill in the details below. TVs you already connected aren’t listed.'
            : 'No new TVs answered. Check that the TV is on and on the same network as the Viewpoint server, or enter its address below. Not every model answers, and a firewall on the server can block the answers.'}
        </p>
      )}
      {!busy && !!found?.length && <div className="templates">{found.map((tv) => (
        <button key={tv.host} type="button" disabled={disabled} aria-pressed={tv.controllable && tv.host === host} onClick={() => onPick(tv)}>
          {tv.name}{tv.model && tv.model !== tv.name ? `, ${tv.model}` : ''} ({tv.controllable ? `${LINK_PROTOCOLS[tv.brand]} at ${tv.host}` : `Samsung home TV at ${tv.host}, needs infrared`})
        </button>
      ))}</div>}
      {!busy && <div className="row"><button type="button" disabled={disabled} onClick={() => void search()}>Look again</button></div>}
      {note}
    </div>
  );
}

/** Lets you see how Viewpoint reacts to everyday trouble, using the simulated devices. */
function Practice({ screen }: { screen: ScreenView }) {
  const { busy, note, run } = useAction();
  const [unplugged, setUnplugged] = useState<ReadonlySet<string>>(new Set(screen.tvs.filter((t) => !t.online).map((t) => t.id)));
  return (
    <details>
      <summary>Practice: pretend something goes wrong</summary>
      {screen.tvs.filter((t) => t.simulated).map((t) => (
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
