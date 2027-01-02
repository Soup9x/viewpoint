import { useEffect, useState, type ReactNode } from 'react';
import { BOX_LABEL, type Area, type BoxKind, type Change, type ScreenView } from '../shared/types.ts';
import { isConnected, isGuess, isOn, List, Plan, PresetStrip, usePhone, type TileProps } from './Tvs.tsx';
import { Icon, useApp } from './ui.tsx';

const mine = (s: ScreenView) => s.can.power || s.can.change;
const KINDS = Object.keys(BOX_LABEL) as BoxKind[];

/** Pick TVs, then turn them on or off or switch their input. */
export function Remote() {
  const { snapshot } = useApp();
  const phone = usePhone();
  const [map, setMap] = useState(() => localStorage.getItem('phone-map') === '1');
  const showMap = (on: boolean) => { setMap(on); localStorage.setItem('phone-map', on ? '1' : '0'); };
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const chosen = snapshot.screens.filter((s) => ids.has(s.id));

  const toggleAll = (screens: ScreenView[]) => {
    const own = screens.filter(mine);
    const next = new Set(ids);
    const all = own.every((s) => next.has(s.id));
    for (const s of own) all ? next.delete(s.id) : next.add(s.id);
    setIds(next);
  };
  const tap = (s: ScreenView) => {
    const next = new Set(ids);
    if (!next.delete(s.id)) next.add(s.id);
    setIds(next);
  };
  const inArea = (a: Area) => snapshot.screens.filter((s) => s.areaId === a.id);
  const tiles: TileProps = {
    isActive: (s) => ids.has(s.id),
    reason: () => null,
    pickArea: (a) => inArea(a).some(mine),
    onTap: tap,
    onArea: (a) => toggleAll(inArea(a)),
  };
  const own = snapshot.screens.filter(mine);
  const everything = own.length > 0 && own.every((s) => ids.has(s.id));

  // The remote covers the bottom of a phone, so keep the TV that opened it in sight.
  const only = ids.size === 1;
  useEffect(() => {
    if (!phone || !only) return;
    const tile = document.querySelector('.tile.active')?.getBoundingClientRect();
    const dock = document.querySelector('.dock')?.getBoundingClientRect();
    if (tile && dock && tile.bottom + 12 > dock.top) scrollBy({ top: tile.bottom + 12 - dock.top });
  }, [phone, only]);

  const selectAll = own.length > 1 && (
    <button type="button" className="select-all" aria-pressed={everything} onClick={() => toggleAll(own)}>
      {everything ? 'Clear all' : 'Select all'}
    </button>
  );

  if (phone) {
    return (
      <div className="tvs">
        <section className="stage" aria-label="TVs">
          <Overview action={selectAll} />
          {snapshot.screens.length > 0 && (
            <div className="segmented" role="group" aria-label="View">
              <button type="button" aria-pressed={!map} onClick={() => showMap(false)}>List</button>
              <button type="button" aria-pressed={map} onClick={() => showMap(true)}>Map</button>
            </div>
          )}
          {map ? <Plan {...tiles} /> : <List {...tiles} />}
        </section>
        {chosen.length > 0 && <aside className="rail dock" aria-label="Remote"><Panel chosen={chosen} onClear={() => setIds(new Set())} /></aside>}
      </div>
    );
  }
  return (
    <div className="tvs">
      <section className="stage" aria-label="TVs">
        <div className="strip">{selectAll}<PresetStrip /></div>
        <Plan {...tiles} />
      </section>
      <aside className={chosen.length ? 'rail dock' : 'rail dock empty'} aria-label="Remote">
        {chosen.length ? <Panel chosen={chosen} onClear={() => setIds(new Set())} /> : <Overview />}
      </aside>
    </div>
  );
}

/** How many TVs are on, and which ones need attention. Phones put a button beside it instead of the how-to. */
function Overview({ action }: { action?: ReactNode }) {
  const { me, snapshot } = useApp();
  const every = snapshot.screens.flatMap((s) => s.tvs);
  const tvs = every.filter((t) => t.connected);
  const waiting = every.length - tvs.length;
  const canSetUp = me.permissions.includes('layout.edit');
  if (!every.length) {
    return (
      <div className="rail-head">
        <h2>No TVs yet</h2>
        {canSetUp ? <p><a href="#setup">Add them in Setup</a></p> : <p className="muted">Someone who can edit the floor plan can add them in Setup.</p>}
      </div>
    );
  }
  if (!tvs.length) {
    return (
      <div className="rail-head">
        <h2>No TVs connected yet</h2>
        {canSetUp ? <p>Viewpoint can’t control these TVs until you <a href="#setup">connect them in Setup</a>.</p> : <p className="muted">Someone who can edit the floor plan can connect them in Setup.</p>}
      </div>
    );
  }
  const trouble = snapshot.screens.filter((s) => s.error || s.tvs.some((t) => !t.online));
  return (
    <div className="rail-head">
      <div className="controls-title">
        <h2>{tvs.filter((t) => t.power).length} of {tvs.length} TVs on</h2>
        {action}
      </div>
      {action === undefined && <p className="muted">Tap one or more TVs, or a room name, to turn them on or off or switch their input.</p>}
      {waiting > 0 && <p className="muted">{waiting} more {waiting === 1 ? 'isn’t' : 'aren’t'} connected yet.</p>}
      {trouble.length > 0 && <p className="note bad"><Icon name="alert" />Check: {trouble.map((s) => s.name).join(', ')}</p>}
    </div>
  );
}

function Panel({ chosen, onClear }: { chosen: ScreenView[]; onClear: () => void }) {
  const { me, command } = useApp();
  const one = chosen.length === 1 ? chosen[0]! : null;
  const where = one ? one.name : `${chosen.length} screens`;
  const powerable = chosen.filter((s) => s.can.power);
  const switchable = chosen.filter((s) => s.can.change && (isOn(s) || s.can.power));
  const send = (changes: Change[], done: string) => void command('/api/apply', { changes }, done);
  const power = (on: boolean) =>
    send(powerable.map((s) => ({ screenId: s.id, power: on })), `${name(powerable)} turning ${on ? 'on' : 'off'}.`);
  const name = (screens: ScreenView[]) => (screens.length === 1 ? `${screens[0]!.name} is` : `${screens.length} screens are`);
  const allOn = powerable.every((s) => s.tvs.every((t) => t.power || !t.connected));
  const noneOn = powerable.every((s) => !isOn(s));

  return (
    <div className="rail-head">
      <div className="controls-title">
        <h2>{where}</h2>
        <button type="button" onClick={onClear}>Done</button>
      </div>
      {!one && <p className="muted names">{chosen.map((s) => s.name).join(', ')}</p>}
      {one && (one.error || one.tvs.some((t) => !t.online)) && (
        <p className="note bad"><Icon name="alert" />{one.error ?? 'This TV is not answering'}. {!one.error || one.error.startsWith('No answer') ? 'Check that it has power and a network connection, or use its own remote.' : 'Try again, or use its own remote.'}</p>
      )}
      {!chosen.some(isConnected) ? (
        <p>{one ? 'This TV isn’t' : 'These TVs aren’t'} connected yet, so Viewpoint can’t control {one ? 'it' : 'them'}. {me.permissions.includes('layout.edit') ? <a href="#setup">Connect {one ? 'it' : 'them'} in Setup</a> : 'Someone who can edit the floor plan can connect it in Setup.'}</p>
      ) : !powerable.length && !switchable.length ? (
        <p className="muted">You can look, but your role can't change {one ? 'this TV' : 'these TVs'}.</p>
      ) : (
        <>
          <div className="on-off" role="group" aria-label="Power">
            <button type="button" className="power" disabled={!powerable.length || (allOn && Boolean(one))} onClick={() => power(true)}><Icon name="power" />Turn on</button>
            <button type="button" className="power" disabled={!powerable.length || (noneOn && Boolean(one))} onClick={() => power(false)}><Icon name="power" />Turn off</button>
          </div>
          {one?.kind === 'group' && (
            <div className="on-off" role="group" aria-label="Each TV">
              {one.tvs.map((t) => (
                <button key={t.id} type="button" className={t.power ? 'power is-on' : 'power'} aria-pressed={t.power} disabled={!one.can.power || !t.connected}
                  onClick={() => send([{ screenId: one.id, power: !t.power, tvIds: [t.id] }], `${t.name} is turning ${t.power ? 'off' : 'on'}.`)}>
                  {t.name}<small>{!t.connected ? 'Not connected' : t.power ? 'On' : 'Off'}</small>
                </button>
              ))}
            </div>
          )}
          <h3>Input</h3>
          <div className="inputs" role="group" aria-label="Input">
            {KINDS.filter((k) => chosen.some((s) => s.boxes.some((b) => b.kind === k))).map((kind) => {
              const targets = switchable.flatMap((s) => {
                const box = s.boxes.find((b) => b.kind === kind);
                return box ? [{ s, box }] : [];
              });
              const ports = new Set(targets.map((t) => t.box.input));
              const current = targets.length > 0 && targets.length === chosen.length && targets.every(({ s, box }) => isOn(s) && s.activeBoxId === box.id);
              const missing = chosen.filter((s) => !s.boxes.some((b) => b.kind === kind));
              return (
                <button
                  key={kind}
                  type="button"
                  className={current ? 'input current' : 'input'}
                  aria-pressed={current}
                  disabled={!targets.length}
                  onClick={() => send(targets.map(({ s, box }) => ({ screenId: s.id, boxId: box.id })), `${name(targets.map((t) => t.s))} switching to ${BOX_LABEL[kind]}.`)}
                >
                  <span className={`source-${kind}`}><Icon name={kind} size={24} /></span>
                  <b>{BOX_LABEL[kind]}</b>
                  <small>
                    {missing.length ? `${chosen.length - missing.length} of ${chosen.length} have it`
                      : ports.size === 1 ? `HDMI ${[...ports][0]}` : ''}
                  </small>
                </button>
              );
            })}
          </div>
          {switchable.some((s) => !isOn(s)) && <p className="note">Switching the input also turns on TVs that are off.</p>}
          {one && isOn(one) && isGuess(one) && <p className="note guess-note">{one.tvs.some((t) => t.control === 'ir') ? "This TV uses infrared, which can't report back." : "This TV hasn't reported back yet."} You're seeing the last thing Viewpoint sent.</p>}
          {chosen.some((s) => s.houseAudio) && <p className="note"><Icon name="speaker" />{one ? 'This' : chosen.find((s) => s.houseAudio)!.name} can feed the speakers around the building.</p>}
        </>
      )}
    </div>
  );
}
