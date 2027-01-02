import { useCallback, useEffect, useState } from 'react';
import type { Area, Game, GameChannel, GameSettings, GamesView, ScreenView } from '../shared/types.ts';
import { api } from './api.ts';
import { isConnected, isGuess, isOn, List, Plan, usePhone, type TileProps } from './Tvs.tsx';
import { clock, Dialog, Field, Icon, SourceTag, useAction, useApp } from './ui.tsx';

const boxOf = (s: ScreenView) => s.boxes.find((b) => b.kind === 'directv') ?? null;

function blocked(s: ScreenView): string | null {
  if (!isConnected(s)) return 'Not connected';
  if (!s.can.change) return 'Not yours to change';
  if (!boxOf(s)) return 'No DIRECTV';
  if (!isOn(s) && !s.can.power) return 'Off';
  return null;
}

const numbered = (g: Game) => g.channels.filter((c) => c.number);
const channelText = (g: Game) => numbered(g).map((c) => `${c.number} ${c.name}`).join(' or ');
const matches = (g: Game, query: string) => `${g.title} ${g.sport} ${g.channels.map((c) => `${c.number ?? ''} ${c.name}`).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase());

function useGames() {
  const [view, setView] = useState<GamesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<GamesView>('GET', '/api/games').then((v) => { setView(v); setError(null); }, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);
  return { view, error, load };
}

/** Pick a game, then the TVs. Viewpoint switches them to DIRECTV, and a person sets the channel on the box. */
export function Games() {
  const { me, snapshot, command } = useApp();
  const phone = usePhone();
  const { view, error, load } = useGames();
  const [game, setGame] = useState<Game | null>(null);
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const [sent, setSent] = useState<{ game: Game; ids: string[] } | null>(null);
  const [settings, setSettings] = useState(false);

  const chosen = game ? snapshot.screens.filter((s) => ids.has(s.id) && !blocked(s)) : [];
  const pick = (next: Game | null) => { setGame(next); setIds(new Set()); setSent(null); if (phone) scrollTo(0, 0); };
  const toggle = (screens: ScreenView[]) => {
    const able = screens.filter((s) => !blocked(s));
    const next = new Set(ids);
    const all = able.every((s) => next.has(s.id));
    for (const s of able) all ? next.delete(s.id) : next.add(s.id);
    setIds(next);
  };
  const show = async () => {
    if (!game || !chosen.length) return;
    const changes = chosen.map((s) => ({ screenId: s.id, boxId: boxOf(s)!.id }));
    const where = chosen.length === 1 ? `${chosen[0]!.name} is` : `${chosen.length} screens are`;
    if (await command('/api/apply', { changes }, `${where} switching to DIRECTV.`)) {
      setSent({ game, ids: chosen.map((s) => s.id) });
      setGame(null);
      if (phone) scrollTo(0, 0);
    }
  };

  const inArea = (a: Area) => snapshot.screens.filter((s) => s.areaId === a.id);
  const tiles: TileProps = {
    isActive: (s) => (game ? ids.has(s.id) && !blocked(s) : sent?.ids.includes(s.id) ?? false),
    reason: (s) => (game ? blocked(s) : null),
    pickArea: game ? (a) => inArea(a).some((s) => !blocked(s)) : null,
    onTap: (s) => { if (game) toggle([s]); },
    onArea: (a) => toggle(inArea(a)),
  };

  const canSetUp = me.permissions.includes('layout.edit');
  const list = (
    <GameList view={view} error={error} game={game} onPick={pick} onSettings={canSetUp ? () => setSettings(true) : null} />
  );
  return (
    <div className="tvs">
      {(!phone || game) && (
        <section className="stage" aria-label="TVs">{phone ? <List {...tiles} /> : <Plan {...tiles} />}</section>
      )}
      {(!phone || !game) && (
        <aside className="rail" aria-label="Games">
          {sent ? <Finish game={sent.game} ids={sent.ids} onDone={() => setSent(null)} /> : list}
        </aside>
      )}
      {game && (
        <div className="action-bar">
          <p>
            <b>{game.title}</b>
            <span>{chosen.length ? `On ${chosen.map((s) => s.name).join(', ')}` : 'Tap the TVs that should show it, or a room name.'}</span>
          </p>
          <button type="button" onClick={() => pick(null)}>Cancel</button>
          <button type="button" className="primary" disabled={!chosen.length} onClick={() => void show()}>
            {chosen.length ? `Switch ${chosen.length === 1 ? chosen[0]!.name : `${chosen.length} screens`}` : 'Switch'}
          </button>
        </div>
      )}
      {settings && <Settings onClose={() => { setSettings(false); load(); }} />}
    </div>
  );
}

function GameList({ view, error, game, onPick, onSettings }: { view: GamesView | null; error: string | null; game: Game | null; onPick: (g: Game | null) => void; onSettings: (() => void) | null }) {
  const [query, setQuery] = useState('');
  const setUp = onSettings && <button type="button" onClick={onSettings}>Set up</button>;
  if (!view) return <div className="rail-head"><h2>Games</h2>{error ? <p className="error" role="alert">{error}</p> : <p role="status">Loading the games</p>}</div>;
  if (view.source === 'off') {
    return (
      <div className="rail-head">
        <h2>Games</h2>
        <p className="muted">Viewpoint needs a listings service to know which games are on and on which channel.</p>
        {onSettings && <button type="button" className="primary" onClick={onSettings}>Connect game listings</button>}
      </div>
    );
  }
  const now = Date.now();
  const found = view.games.filter((g) => matches(g, query));
  const ready = found.filter((g) => numbered(g).length);
  const other = found.filter((g) => !numbered(g).length);
  const row = (g: Game) => (
    <button key={g.id} type="button" className={game?.id === g.id ? 'pick active' : 'pick'} aria-pressed={game?.id === g.id} onClick={() => onPick(game?.id === g.id ? null : g)}>
      <b>{g.title}</b>
      <span>{[g.sport, `${g.startsAt <= now ? 'started' : 'starts'} ${clock(g.startsAt)}`].filter(Boolean).join(', ')}</span>
      <span className="pick-foot">{numbered(g).map((c) => <SourceTag key={c.name} kind="directv" extra={`${c.number} ${c.name}`} />)}</span>
    </button>
  );
  const started = ready.filter((g) => g.startsAt <= now);
  const later = ready.filter((g) => g.startsAt > now);
  return (
    <>
      <div className="rail-head">
        <div className="controls-title"><h2>Games</h2>{setUp}</div>
        {view.source === 'sample' && <p className="note">These games are made up.</p>}
        {(view.problem ?? error) && (
          <p className="note bad"><Icon name="alert" />{view.problem ?? error}{view.updatedAt ? ` This list is from ${clock(view.updatedAt)}.` : ''}</p>
        )}
        <div className="search">
          <Icon name="search" />
          <input type="search" placeholder="Find a team, sport or channel" aria-label="Find a team, sport or channel" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>
      <div className="rail-body">
        {started.length > 0 && <h3>Started</h3>}
        {started.map(row)}
        {later.length > 0 && <h3>Coming up</h3>}
        {later.map(row)}
        {!ready.length && <p className="muted">{query ? `Nothing matches “${query}”.` : 'No games on your channels right now.'}</p>}
        {other.length > 0 && (
          <details className="other-games">
            <summary>{other.length} more without a DIRECTV number</summary>
            <p className="muted">These may only be on a streaming service{onSettings ? '. If you do get the channel, add its number under Set up' : ''}.</p>
            <ul>{other.map((g) => <li key={g.id}><b>{g.title}</b><span>{clock(g.startsAt)}, {g.channels.map((c) => c.name).join(', ')}</span></li>)}</ul>
          </details>
        )}
      </div>
    </>
  );
}

/** What's left to do by hand. Says what each TV reports, never that the game is on. */
function Finish({ game, ids, onDone }: { game: Game; ids: string[]; onDone: () => void }) {
  const { snapshot } = useApp();
  const status = (s: ScreenView) => {
    if (s.busy) return { text: 'Switching', bad: false };
    if (s.error || s.tvs.some((t) => !t.online)) return { text: 'The TV isn’t answering. Use its own remote.', bad: true };
    if (!isOn(s) || s.activeBoxId !== boxOf(s)?.id) return { text: 'Not on DIRECTV', bad: true };
    return { text: isGuess(s) ? 'Last sent: DIRECTV' : 'On DIRECTV', bad: false };
  };
  return (
    <div className="rail-head" role="region" aria-label="Finish on the box">
      <h2>Now set the channel</h2>
      <p className="big-channel">{channelText(game)}</p>
      <p>Viewpoint can't change DIRECTV channels yet. Use the DIRECTV remote for each of these TVs to put on <b>{game.title}</b>.</p>
      <ul className="finish">
        {snapshot.screens.filter((s) => ids.includes(s.id)).map((s) => {
          const { text, bad } = status(s);
          return <li key={s.id}><b>{s.name}</b><span className={bad ? 'bad' : undefined}>{bad && <Icon name="alert" size={14} />}{text}</span></li>;
        })}
      </ul>
      <button type="button" className="primary big" onClick={onDone}>Done</button>
    </div>
  );
}

function Settings({ onClose }: { onClose: () => void }) {
  const { notify } = useApp();
  const [saved, setSaved] = useState<GameSettings | null>(null);
  const [key, setKey] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const { busy, note, run } = useAction();
  const load = () => api<GameSettings>('GET', '/api/games/settings').then(setSaved);
  useEffect(() => { void run(load); }, []);

  const connect = () => api('PUT', '/api/games/key', { key }).then(() => { setKey(''); notify('Game listings are connected.'); return load(); });
  const disconnect = () => api('DELETE', '/api/games/key').then(() => { notify('Game listings are disconnected.'); return load(); });
  const save = () => {
    const channels: GameChannel[] = Object.entries(edits).map(([name, number]) => ({ name, number: number.trim() || null }));
    return api('PUT', '/api/games/numbers', { channels }).then(() => { notify('Channel numbers saved.'); onClose(); });
  };
  return (
    <Dialog title="Game listings" onClose={onClose}>
      {note}
      {saved && !saved.sample && (saved.connected ? (
        <div className="row">
          <span>Connected to TheSportsDB.</span>
          <button type="button" className="danger" disabled={busy} onClick={() => void run(disconnect)}>Disconnect</button>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void run(connect); }}>
          <p className="muted">Games come from <a href="https://www.thesportsdb.com/pricing" target="_blank" rel="noreferrer">TheSportsDB</a>. A business needs one of its paid plans. Sign up there, then paste your key. Viewpoint only asks it for the day's US listings.</p>
          <Field label="TheSportsDB key"><input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required maxLength={64} /></Field>
          <button className="primary" disabled={busy || !key.trim()}>Connect</button>
        </form>
      ))}
      {saved && (
        <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
          <h3>DIRECTV channel numbers</h3>
          <p className="muted">National channels fill in by themselves once they appear in the listings. Check them on your own box, and add your local stations and any regional sports channels you get. Leave a channel empty if you don't have it.</p>
          <div className="channel-numbers">
            {saved.channels.map((c) => (
              <label key={c.name}>
                <span>{c.name}</span>
                <input inputMode="numeric" maxLength={6} value={edits[c.name] ?? c.number ?? ''} onChange={(e) => setEdits({ ...edits, [c.name]: e.target.value })} />
              </label>
            ))}
          </div>
          <footer><button className="primary" disabled={busy || !Object.keys(edits).length}>Save numbers</button></footer>
        </form>
      )}
    </Dialog>
  );
}
