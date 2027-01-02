import { useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  BOX_LABEL,
  PLAN,
  tileSize,
  type Area,
  type BoxKind,
  type Catalog,
  type Change,
  type Fixture,
  type PlanPicture,
  type ScreenView,
} from '../shared/types.ts';
import { clock, Icon, SourceTag, useApp } from './ui.tsx';

/** Something to put on TVs, and each way of getting it there. */
interface Pick {
  key: string;
  title: string;
  sub: string;
  options: { kind: BoxKind; contentId: string; label: string }[];
}

/** Phones, upright or sideways. Keep it the same as the phone rules in styles.css. */
const phoneQuery = matchMedia('(max-width: 719px), (max-width: 1023px) and (max-height: 500px)');
export const usePhone = () =>
  useSyncExternalStore(
    (fn) => {
      phoneQuery.addEventListener('change', fn);
      return () => phoneQuery.removeEventListener('change', fn);
    },
    () => phoneQuery.matches,
  );

export const isOn = (s: ScreenView) => s.tvs.some((t) => t.power);
/** Whether there's a real TV behind this yet. A group counts once one of its TVs is connected. */
export const isConnected = (s: ScreenView) => s.tvs.some((t) => t.connected);
const activeBox = (s: ScreenView) => s.boxes.find((b) => b.id === s.activeBoxId) ?? null;
export const isGuess = (s: ScreenView) => !s.inputSure || activeBox(s)?.sure === false;

function optionFor(pick: Pick, s: ScreenView) {
  return pick.options.find((o) => s.boxes.some((b) => b.kind === o.kind)) ?? null;
}

/** Why this pick can't go on this screen, or null when it can. */
function blocked(pick: Pick, s: ScreenView): string | null {
  if (!s.can.change) return 'Not yours to change';
  if (!optionFor(pick, s)) return `No ${pick.options.map((o) => BOX_LABEL[o.kind]).join(' or ')}`;
  if (!isOn(s) && !s.can.power) return 'Off';
  return null;
}

function gamesIn(catalog: Catalog): Pick[] {
  const games = new Map<string, Pick>();
  const add = (title: string, sub: string, option: Pick['options'][number]) => {
    const game = games.get(title) ?? { key: title, title, sub, options: [] };
    game.options.push(option);
    games.set(title, game);
  };
  for (const c of catalog.channels) {
    if (c.now.game) add(c.now.title, `${c.now.league}, ends ${clock(c.now.endsAt)}`, { kind: 'directv', contentId: c.id, label: `${c.number} ${c.name}` });
  }
  for (const e of catalog.events) {
    if (e.live) add(e.title, `${e.league}, ends ${clock(e.endsAt)}`, { kind: 'everpass', contentId: e.id, label: '' });
  }
  return [...games.values()];
}

const channelsIn = (catalog: Catalog): Pick[] =>
  catalog.channels.map((c) => ({
    key: c.id,
    title: `${c.number} ${c.name}`,
    sub: c.now.title,
    options: [{ kind: 'directv', contentId: c.id, label: '' }],
  }));

/** A few words for a tile. The full story is in the panel. */
function trouble(s: ScreenView): string | null {
  if (s.error && !s.error.startsWith('No answer')) return 'Check this TV';
  return s.error || s.tvs.some((t) => !t.online) ? 'No answer' : null;
}

/** What a tile says, in the order staff need it. */
function describe(s: ScreenView) {
  const box = activeBox(s);
  if (!isOn(s)) return { title: 'Off', detail: '', alert: trouble(s) };
  if (!box) return { title: 'No source', detail: '', alert: trouble(s) };
  if (box.kind === 'roku') return { title: 'Roku', detail: 'Pick with remote', alert: trouble(s) };
  const alert = trouble(s) ?? (box.playing?.ended ? 'Event ended' : null);
  return { title: box.playing?.title ?? `Pick an ${BOX_LABEL[box.kind]} event`, detail: box.playing?.detail ?? '', alert };
}

/** With inputs only, Viewpoint knows which box a TV shows but not what's playing on it. */
function describeInput(s: ScreenView) {
  const box = activeBox(s);
  const alert = trouble(s);
  if (!isConnected(s)) return { title: 'Not connected', detail: '', alert };
  if (!isOn(s)) return { title: 'Off', detail: '', alert };
  if (!box) return { title: 'Another input', detail: '', alert };
  return { title: BOX_LABEL[box.kind], detail: `HDMI ${box.input}`, alert };
}

export function Channels({ view }: { view: 'tvs' | 'games' }) {
  const { snapshot, command } = useApp();
  const phone = usePhone();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [targets, setTargets] = useState<ReadonlySet<string>>(new Set());

  const selected = snapshot.screens.find((s) => s.id === selectedId) ?? null;
  const chosen = pick ? snapshot.screens.filter((s) => targets.has(s.id) && !blocked(pick, s)) : [];

  const arm = (next: Pick | null) => {
    setPick(next);
    setTargets(new Set());
    setSelectedId(null);
    if (phone && next) location.hash = '#tvs';
  };
  const tap = (s: ScreenView) => {
    if (!pick) return setSelectedId((id) => (id === s.id ? null : s.id));
    if (blocked(pick, s)) return;
    const next = new Set(targets);
    if (!next.delete(s.id)) next.add(s.id);
    setTargets(next);
  };
  const tapArea = (area: Area) => {
    if (!pick) return;
    const ids = snapshot.screens.filter((s) => s.areaId === area.id && !blocked(pick, s)).map((s) => s.id);
    const next = new Set(targets);
    const all = ids.every((id) => next.has(id));
    for (const id of ids) all ? next.delete(id) : next.add(id);
    setTargets(next);
  };
  const showPick = async () => {
    if (!pick || !chosen.length) return;
    const changes: Change[] = chosen.map((s) => ({ screenId: s.id, contentId: optionFor(pick, s)!.contentId }));
    const where = chosen.length === 1 ? chosen[0]!.name : `${chosen.length} screens`;
    if (await command('/api/apply', { changes }, `${pick.title} is going on ${where}.`)) arm(null);
  };

  const tiles: TileProps = {
    isActive: (s) => (pick ? targets.has(s.id) && !blocked(pick, s) : selectedId === s.id),
    reason: (s) => pick && blocked(pick, s),
    pickArea: pick ? () => true : null,
    onTap: tap,
    onArea: tapArea,
  };
  const showList = !phone || view === 'games';

  return (
    <div className="tvs">
      {(!phone || view === 'tvs') && (
        <section className="stage" aria-label="TVs">
          {phone ? <List {...tiles} /> : <><PresetStrip /><Plan {...tiles} /></>}
        </section>
      )}
      {selected && !pick ? (
        <aside className="rail sheet" aria-label={selected.name}>
          <Controls key={selected.id} screen={selected} onClose={() => setSelectedId(null)} />
        </aside>
      ) : (
        showList && <aside className="rail" aria-label="On now"><OnNow pick={pick} onPick={arm} /></aside>
      )}
      {pick && (
        <div className="action-bar">
          <p>
            <b>{pick.title}</b>
            <span>{chosen.length ? `On ${chosen.map((s) => s.name).join(', ')}` : 'Tap the TVs that should show it, or a room name for all of them.'}</span>
          </p>
          <button type="button" onClick={() => arm(null)}>Cancel</button>
          <button type="button" className="primary" disabled={!chosen.length} onClick={() => void showPick()}>
            {chosen.length ? `Show on ${chosen.length === 1 ? chosen[0]!.name : `${chosen.length} screens`}` : 'Show'}
          </button>
        </div>
      )}
    </div>
  );
}

export interface TileProps {
  isActive: (s: ScreenView) => boolean;
  /** Why this TV can't be picked right now, if it can't. */
  reason: (s: ScreenView) => string | null;
  /** Which room names work as buttons. Null when none do. */
  pickArea: ((a: Area) => boolean) | null;
  onTap: (s: ScreenView) => void;
  onArea: (a: Area) => void;
}

function Tile({ screen: s, style, ...p }: TileProps & { screen: ScreenView; style?: CSSProperties }) {
  const { snapshot } = useApp();
  const { title, detail, alert } = snapshot.channels ? describe(s) : describeInput(s);
  const box = activeBox(s);
  const on = isOn(s);
  const reason = p.reason(s);
  const active = p.isActive(s);
  const classes = ['tile', !isConnected(s) && 'unconnected', on ? 'on' : 'off', s.kind, active && 'active', reason && 'blocked', alert && 'alert', s.busy && 'busy'];
  const onCount = s.tvs.filter((t) => t.power).length;
  return (
    <button
      type="button"
      className={classes.filter(Boolean).join(' ')}
      style={style}
      aria-pressed={active}
      aria-disabled={Boolean(reason)}
      onClick={() => p.onTap(s)}
    >
      <span className="tile-top">
        <span className="tile-name">{s.name}</span>
        {active && <Icon name="check" size={16} />}
      </span>
      <span className={snapshot.channels || !box || !on ? 'tile-title' : `tile-title tile-input source-${box.kind}`}>
        {!snapshot.channels && on && box && <Icon name={box.kind} size={18} />}
        {title}
      </span>
      {snapshot.channels && on && box && !reason && !s.busy && !alert && (
        <span className="tile-foot">
          <span className={`tile-source source-${box.kind}`}><Icon name={box.kind} size={14} />{BOX_LABEL[box.kind]}</span>
        </span>
      )}
      <span className="tile-foot">
        {reason ? reason
          : s.busy ? 'Sending'
          : alert ? <><Icon name="alert" size={14} />{alert}</>
          : <>
              <span className="tile-detail">{detail}</span>
              {s.kind === 'group' && isConnected(s) && <span>{onCount} of {s.tvs.filter((t) => t.connected).length} on</span>}
            </>}
      </span>
      {!reason && !s.busy && !alert && (on ? isGuess(s) : s.tvs.some((t) => t.connected && !t.sure)) && <span className="guess">Last sent</span>}
    </button>
  );
}

const pct = (n: number, of: number) => `${(n / of) * 100}%`;

export const FixtureShape = ({ f }: { f: Fixture }) => (
  <span className={`fixture fixture-${f.kind}`} style={{ left: pct(f.x, PLAN.w), top: pct(f.y, PLAN.h), width: pct(f.w, PLAN.w), height: pct(f.h, PLAN.h) }}>
    {f.label}
  </span>
);

export const pictureUrl = (p: PlanPicture) => `/api/plan-picture/${p.id}`;
export const PlanImage = ({ src }: { src: string }) => <img className="plan-picture" src={src} alt="" draggable={false} />;

export function Plan(p: TileProps) {
  const { snapshot } = useApp();
  return (
    <div className="plan-fit">
      <div className={`plan${snapshot.channels ? '' : ' small'}${snapshot.picture?.shown ? ' pictured' : ''}`}>
        {snapshot.picture?.shown && <PlanImage src={pictureUrl(snapshot.picture)} />}
        {snapshot.areas.map((a) => (
          <div key={a.id} className="area" style={{ left: pct(a.x, PLAN.w), top: pct(a.y, PLAN.h), width: pct(a.w, PLAN.w), height: pct(a.h, PLAN.h) }}>
            {p.pickArea?.(a) ? <button type="button" onClick={() => p.onArea(a)}>{a.name}: all</button> : <h2>{a.name}</h2>}
          </div>
        ))}
        {snapshot.fixtures.map((f) => <FixtureShape key={f.id} f={f} />)}
        {snapshot.screens.map((s) => (
          <Tile
            key={s.id}
            screen={s}
            {...p}
            style={{ left: pct(s.x, PLAN.w), top: pct(s.y, PLAN.h), width: pct(tileSize(s.kind, snapshot.channels).w, PLAN.w), height: pct(tileSize(s.kind, snapshot.channels).h, PLAN.h) }}
          />
        ))}
      </div>
    </div>
  );
}

export function List(p: TileProps) {
  const { snapshot } = useApp();
  return (
    <div className="tv-list">
      {snapshot.areas.map((a) => {
        const screens = snapshot.screens.filter((s) => s.areaId === a.id);
        if (!screens.length) return null;
        return (
          <section key={a.id}>
            <div className="list-head">
              <h2>{a.name}</h2>
              {p.pickArea?.(a) && <button type="button" aria-label={`All in ${a.name}`} onClick={() => p.onArea(a)}>All</button>}
            </div>
            <div className="list-tiles">{screens.map((s) => <Tile key={s.id} screen={s} {...p} />)}</div>
          </section>
        );
      })}
    </div>
  );
}

export function PresetStrip() {
  const { me, snapshot, command } = useApp();
  if (!me.permissions.includes('presets.use') || !snapshot.presets.length) return null;
  return (
    <div className="preset-strip" role="group" aria-label="Presets">
      {snapshot.presets.map((p) => (
        <button key={p.id} type="button" onClick={() => void command(`/api/presets/${p.id}/apply`, {}, `${p.name} is on its way.`)}>
          {p.name}
        </button>
      ))}
    </div>
  );
}

/** Which screens are showing something right now. */
function useShowing(pick: Pick) {
  const { snapshot } = useApp();
  return snapshot.screens.filter((s) => isOn(s) && pick.options.some((o) => activeBox(s)?.playing?.contentId === o.contentId));
}

function PickRow({ pick, active, onClick }: { pick: Pick; active: boolean; onClick: () => void }) {
  const showing = useShowing(pick);
  return (
    <button type="button" className={active ? 'pick active' : 'pick'} aria-pressed={active} onClick={onClick}>
      <b>{pick.title}</b>
      <span>{pick.sub}</span>
      <span className="pick-foot">
        {pick.options.map((o) => <SourceTag key={o.contentId} kind={o.kind} extra={o.label} />)}
      </span>
      {showing.length > 0 && <span className="showing">On {showing.map((s) => s.name).join(', ')}</span>}
    </button>
  );
}

const matches = (p: Pick, query: string) => `${p.title} ${p.sub} ${p.options.map((o) => o.label).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase());

const Search = ({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) => (
  <div className="search">
    <Icon name="search" />
    <input type="search" placeholder={label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
);

function OnNow({ pick, onPick }: { pick: Pick | null; onPick: (p: Pick | null) => void }) {
  const { snapshot } = useApp();
  const [tab, setTab] = useState<'games' | 'channels'>('games');
  const [query, setQuery] = useState('');
  const all = useMemo(() => (tab === 'games' ? gamesIn(snapshot.catalog) : channelsIn(snapshot.catalog)), [tab, snapshot.catalog]);
  const list = all.filter((p) => matches(p, query));
  const later = snapshot.catalog.events.filter((e) => !e.live);
  return (
    <>
      <div className="rail-head">
        <div className="segmented" role="group" aria-label="Show">
          <button type="button" aria-pressed={tab === 'games'} onClick={() => setTab('games')}>Games on now</button>
          <button type="button" aria-pressed={tab === 'channels'} onClick={() => setTab('channels')}>Channels</button>
        </div>
        <Search value={query} onChange={setQuery} label={tab === 'games' ? 'Find a team or league' : 'Find a channel'} />
      </div>
      <div className="rail-body">
        {list.map((p) => <PickRow key={p.key} pick={p} active={pick?.key === p.key} onClick={() => onPick(pick?.key === p.key ? null : p)} />)}
        {!list.length && <p className="muted">Nothing matches “{query}”.</p>}
        {tab === 'games' && !query && later.length > 0 && (
          <>
            <h3>Later on EverPass</h3>
            <ul className="later">{later.map((e) => <li key={e.id}><time>{clock(e.startsAt)}</time>{e.title}</li>)}</ul>
          </>
        )}
      </div>
    </>
  );
}

function Controls({ screen: s, onClose }: { screen: ScreenView; onClose: () => void }) {
  const { snapshot, command } = useApp();
  const [boxId, setBoxId] = useState(s.activeBoxId ?? s.boxes[0]?.id ?? null);
  const [query, setQuery] = useState('');
  const on = isOn(s);
  const box = s.boxes.find((b) => b.id === boxId) ?? null;
  const send = (change: Omit<Change, 'screenId'>, done: string) => command('/api/apply', { changes: [{ screenId: s.id, ...change }] }, done);

  const choices = useMemo(() => {
    if (box?.kind === 'directv') return channelsIn(snapshot.catalog);
    if (box?.kind === 'everpass') return gamesIn(snapshot.catalog).filter((p) => p.options.some((o) => o.kind === 'everpass'));
    return [];
  }, [box?.kind, snapshot.catalog]);
  const offline = [...s.tvs, ...s.boxes].some((d) => !d.online);

  return (
    <>
      <div className="rail-head">
        <div className="controls-title">
          <h2>{s.name}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        {(s.error || offline) && (
          <p className="note bad"><Icon name="alert" />{s.error ?? 'One of the devices here is not answering'}. Check that it has power and a network connection, or use its own remote.</p>
        )}
        {on && isGuess(s) && <p className="note">This uses infrared, which can't report back. You're seeing the last thing Viewpoint sent.</p>}
        {s.houseAudio && <p className="note"><Icon name="speaker" />This can feed the speakers around the building.</p>}
        <div className="power-row">
          <button
            type="button"
            className={on ? 'power is-on' : 'power'}
            disabled={!s.can.power}
            onClick={() => void send({ power: !on }, `${s.name} is turning ${on ? 'off' : 'on'}.`)}
          >
            <Icon name="power" />
            {on ? 'Turn off' : 'Turn on'}{s.kind === 'group' ? ' all' : ''}
          </button>
          {s.kind === 'group' && s.tvs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={t.power ? 'power is-on' : 'power'}
              aria-pressed={t.power}
              disabled={!s.can.power}
              onClick={() => void send({ power: !t.power, tvIds: [t.id] }, `${t.name} is turning ${t.power ? 'off' : 'on'}.`)}
            >
              {t.name}
              <small>{t.power ? 'On' : 'Off'}</small>
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Source">
          {s.boxes.map((b) => (
            <button key={b.id} type="button" className={`source-${b.kind}`} aria-pressed={b.id === boxId} onClick={() => { setBoxId(b.id); setQuery(''); }}>
              <Icon name={b.kind} size={18} />
              {BOX_LABEL[b.kind]}
            </button>
          ))}
        </div>
        {box && (box.id !== s.activeBoxId || !on) && (
          <button
            type="button"
            className="primary"
            disabled={!s.can.change || (!on && !s.can.power)}
            onClick={() => void send({ boxId: box.id }, `${s.name} is switching to ${BOX_LABEL[box.kind]}.`)}
          >
            Switch to {BOX_LABEL[box.kind]}{box.playing && !box.playing.ended ? `: ${box.playing.title}` : ''}
          </button>
        )}
        {!s.can.change && <p className="muted">You can look, but your role can't change this TV.</p>}
        {choices.length > 0 && <Search value={query} onChange={setQuery} label={box?.kind === 'directv' ? 'Find a channel or show' : 'Find an event'} />}
      </div>
      <div className="rail-body">
        {box?.kind === 'roku' && <p className="muted">Viewpoint can switch this TV to the Roku. Pick the app or game with the Roku's own remote.</p>}
        {choices.filter((p) => matches(p, query)).map((p) => {
          const option = p.options.find((o) => o.kind === box!.kind)!;
          const current = on && box!.id === s.activeBoxId && box!.playing?.contentId === option.contentId;
          return (
            <button
              key={p.key}
              type="button"
              className={current ? 'pick current' : 'pick'}
              aria-current={current || undefined}
              disabled={!s.can.change || (!on && !s.can.power)}
              onClick={() => void send({ boxId: box!.id, contentId: option.contentId }, `${p.title} is going on ${s.name}.`)}
            >
              <b>{p.title}</b>
              <span>{p.sub}</span>
              {current && <span className="showing">On now</span>}
            </button>
          );
        })}
      </div>
    </>
  );
}
