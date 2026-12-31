import { useCallback, useEffect, useState } from 'react';
import { DAY_START, type ScheduleInput, type SchedulePage, type ScheduleView, type SpecialDay } from '../shared/types.ts';
import { api } from './api.ts';
import { Check, Dialog, Field, useAction, useApp } from './ui.tsx';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const short = (d: number) => DAYS[d]!.slice(0, 3);
const weekday = (date: string) => new Date(date).getUTCDay();
const showTime = (time: string) => new Date(`2000-01-01T${time}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const showDate = (date: string) => new Date(date).toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const showMoment = (at: number, timeZone: string) =>
  new Date(at).toLocaleString([], { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function showDays(days: number[]): string {
  if (days.length === 7) return 'Every day';
  if (days.join() === '1,2,3,4,5') return 'Monday to Friday';
  return days.map(short).join(', ');
}

type Open = { kind: 'schedule'; schedule: ScheduleView | null } | { kind: 'once'; schedule: ScheduleView } | { kind: 'day'; day: SpecialDay | null } | { kind: 'zone' };

export function Schedules() {
  const { snapshot, notify } = useApp();
  const [page, setPage] = useState<SchedulePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const load = useCallback(() => api<SchedulePage>('GET', '/api/schedules').then(
    (p) => { setPage(p); setError(null); },
    (e: Error) => setError(e.message),
  ), []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);
  const done = (text: string) => { setOpen(null); notify(text); void load(); };
  const close = () => setOpen(null);

  if (!page) return <div className="narrow"><h1>Schedules</h1>{error ? <p className="error" role="alert">{error}</p> : <p role="status">Loading</p>}</div>;
  const action = (s: ScheduleView) => (s.presetId === null ? 'Turns every TV off' : `Uses ${snapshot.presets.find((p) => p.id === s.presetId)?.name ?? 'a preset'}`);
  const zone = page.timeZone.replaceAll('_', ' ');
  return (
    <div className="narrow">
      <div className="page-head">
        <h1>Schedules</h1>
        <button type="button" className="primary" onClick={() => setOpen({ kind: 'schedule', schedule: null })}>New schedule</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!page.schedules.length && <p className="muted">No schedules yet. Add one to open the bar with a preset, and another to turn every TV off at closing.</p>}
      <ul className="cards">
        {page.schedules.map((s) => (
          <li key={s.id} className={s.active ? 'card schedule' : 'card schedule faded'}>
            <div>
              <h2>{s.name}</h2>
              <p>{showTime(s.time)}, {showDays(s.days)}</p>
              <p className="muted">{action(s)}. {!s.active ? 'Paused' : s.next ? `Next: ${showMoment(s.next.at, page.timeZone)}${s.next.changed ? ' (changed)' : ''}` : 'Nothing coming up'}</p>
            </div>
            {s.next && <button type="button" onClick={() => setOpen({ kind: 'once', schedule: s })} aria-label={`Change ${s.name} once`}>Change once</button>}
            <button type="button" onClick={() => setOpen({ kind: 'schedule', schedule: s })} aria-label={`Edit ${s.name}`}>Edit</button>
          </li>
        ))}
      </ul>
      {(page.schedules.length > 0 || page.specialDays.length > 0) && (
        <>
          <div className="section-head">
            <h2>Holidays and late nights</h2>
            <button type="button" onClick={() => setOpen({ kind: 'day', day: null })}>Add a day</button>
          </div>
          {!page.specialDays.length && <p className="muted">Close for a holiday, or stay open later on one night.</p>}
          <ul className="cards">
            {page.specialDays.map((d) => (
              <li key={d.date} className="card">
                <div>
                  <h3>{showDate(d.date)}{d.name && `, ${d.name}`}</h3>
                  <p className="muted">{describeDay(d, page.schedules)}</p>
                </div>
                <button type="button" onClick={() => setOpen({ kind: 'day', day: d })} aria-label={`Edit ${showDate(d.date)}`}>Edit</button>
              </li>
            ))}
          </ul>
          <p className="muted">
            Times are for {zone}. <button type="button" className="link" onClick={() => setOpen({ kind: 'zone' })}>Change time zone</button>
          </p>
        </>
      )}
      {open?.kind === 'schedule' && <ScheduleForm schedule={open.schedule} page={page} onDone={done} onClose={close} />}
      {open?.kind === 'once' && <OnceForm schedule={open.schedule} page={page} onDone={done} onClose={close} />}
      {open?.kind === 'day' && <DayForm day={open.day} page={page} onDone={done} onClose={close} />}
      {open?.kind === 'zone' && <ZoneForm current={page.timeZone} onDone={done} onClose={close} />}
    </div>
  );
}

function describeDay(day: SpecialDay, schedules: ScheduleView[]): string {
  const changes = schedules.filter((s) => s.id in day.changes).map((s) => {
    const time = day.changes[s.id]!;
    return time === null ? `${s.name} skipped` : `${s.name} at ${showTime(time)}`;
  });
  return [day.closed ? 'Closed. Nothing runs' : '', ...changes].filter(Boolean).join(', ') || 'As usual';
}

const EARLY = `Times before ${showTime(DAY_START)} count as the night before.`;

interface FormProps {
  onDone: (text: string) => void;
  onClose: () => void;
}

function ScheduleForm({ schedule, page, onDone, onClose }: { schedule: ScheduleView | null; page: SchedulePage } & FormProps) {
  const { snapshot } = useApp();
  const [form, setForm] = useState<ScheduleInput>(() => {
    const { name, presetId, days, time, active } = schedule ?? { name: '', presetId: snapshot.presets[0]?.id ?? null, days: [0, 1, 2, 3, 4, 5, 6], time: '10:00', active: true };
    return { name, presetId, days, time, active };
  });
  const set = (patch: Partial<ScheduleInput>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, note, run } = useAction();
  const save = () => (schedule
    ? api('PUT', `/api/schedules/${schedule.id}`, form)
    : api('POST', '/api/schedules', { ...form, timeZone: myZone() })).then(() => onDone(`Saved ${form.name}.`));
  const toggle = (d: number) => set({ days: form.days.includes(d) ? form.days.filter((x) => x !== d) : [...form.days, d].sort() });
  const early = form.time !== '' && form.time < DAY_START;
  const first = form.days[0] ?? 5;
  // The group can feed the building's speakers, and at a set time nobody is asked first.
  const loud = snapshot.screens.some((s) => s.houseAudio && (form.presetId === null || snapshot.presets.find((p) => p.id === form.presetId)?.items.some((i) => i.screenId === s.id)));
  return (
    <Dialog title={schedule ? `Edit ${schedule.name}` : 'New schedule'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        <Field label="Name"><input value={form.name} placeholder="Opening" onChange={(e) => set({ name: e.target.value })} required maxLength={40} autoFocus /></Field>
        <Field label="What it does" hint={loud ? 'This can change what the building’s speakers play. It won’t ask first.' : 'A preset sets the TVs, their inputs and the sound.'}>
          <select value={form.presetId ?? ''} onChange={(e) => set({ presetId: e.target.value || null })}>
            {snapshot.presets.map((p) => <option key={p.id} value={p.id}>Use {p.name}</option>)}
            <option value="">Turn every TV off</option>
          </select>
        </Field>
        <Field label="Time" hint={early ? `${EARLY} ${DAYS[first]} runs early on ${DAYS[(first + 1) % 7]}.` : page.timeZoneSet ? `In ${page.timeZone.replaceAll('_', ' ')} time.` : `In ${myZone().replaceAll('_', ' ')} time, from this device.`}>
          <input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} required />
        </Field>
        <fieldset>
          <legend>Days</legend>
          <div className="days">
            {DAYS.map((d, i) => <button key={d} type="button" aria-label={d} aria-pressed={form.days.includes(i)} onClick={() => toggle(i)}>{short(i)}</button>)}
          </div>
        </fieldset>
        {schedule && <Check label="Paused" checked={!form.active} onChange={(paused) => set({ active: !paused })} />}
        {note}
        <footer>
          {schedule && (
            <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(`Delete ${schedule.name}?`)) void run(() => api('DELETE', `/api/schedules/${schedule.id}`).then(() => onDone(`Deleted ${schedule.name}.`))); }}>Delete</button>
          )}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

/** The quick way to stay open late: one new time, one night. */
function OnceForm({ schedule, page, onDone, onClose }: { schedule: ScheduleView; page: SchedulePage } & FormProps) {
  const { date } = schedule.next!;
  const [time, setTime] = useState(page.specialDays.find((d) => d.date === date)?.changes[schedule.id] ?? schedule.time);
  const { busy, note, run } = useAction();
  const send = (to: string | null, text: string) => run(() => api('POST', `/api/schedules/${schedule.id}/once`, { date, time: to }).then(() => onDone(text)));
  return (
    <Dialog title={`${schedule.name}, ${showDate(date)}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void send(time, `${schedule.name} moved to ${showTime(time)} for ${showDate(date)}.`); }}>
        <Field label="New time" hint={`Only for this day. ${EARLY}`}><input type="time" value={time} onChange={(e) => setTime(e.target.value)} required autoFocus /></Field>
        {note}
        <footer>
          <button type="button" className="danger" disabled={busy} onClick={() => void send(null, `${schedule.name} won’t run on ${showDate(date)}.`)}>Skip it</button>
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

function DayForm({ day, page, onDone, onClose }: { day: SpecialDay | null; page: SchedulePage } & FormProps) {
  const [date, setDate] = useState(day?.date ?? '');
  const [name, setName] = useState(day?.name ?? '');
  const [closed, setClosed] = useState(day?.closed ?? false);
  const [changes, setChanges] = useState<SpecialDay['changes']>(day?.changes ?? {});
  const { busy, note, run } = useAction();
  const active = page.schedules.filter((s) => s.active);
  const usual = (s: ScheduleView) => (s.days.includes(weekday(date)) ? s.time : null);
  const timeOf = (s: ScheduleView) => (s.id in changes ? changes[s.id]! : usual(s));
  const pickDate = (next: string) => {
    setDate(next);
    // Picking a day that already has hours shows those, so saving can't quietly replace them.
    const known = page.specialDays.find((d) => d.date === next);
    setName(known?.name ?? name);
    setClosed(known?.closed ?? false);
    setChanges(known?.changes ?? {});
  };
  const save = () => {
    const kept = Object.fromEntries(closed ? [] : page.schedules.filter((s) => s.id in changes && changes[s.id] !== usual(s)).map((s) => [s.id, changes[s.id]]));
    return api('PUT', `/api/special-days/${date}`, { name, closed, changes: kept }).then(() => onDone(`Saved ${showDate(date)}.`));
  };
  return (
    <Dialog title={day ? showDate(day.date) : 'Holiday or late night'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        {!day && <Field label="Date"><input type="date" value={date} min={page.today} onChange={(e) => pickDate(e.target.value)} required autoFocus /></Field>}
        <Field label="Name (optional)"><input value={name} placeholder="New Year’s Eve" onChange={(e) => setName(e.target.value)} maxLength={40} /></Field>
        <Check label="Closed, so nothing runs" checked={closed} onChange={setClosed} />
        {!closed && date !== '' && (
          <fieldset>
            <legend>What runs that day</legend>
            {active.map((s) => {
              const time = timeOf(s);
              return (
                <div key={s.id} className="day-row">
                  <Check label={s.name} checked={time !== null} onChange={(on) => setChanges({ ...changes, [s.id]: on ? s.time : null })} />
                  {time !== null && <input type="time" value={time} aria-label={`${s.name} time`} onChange={(e) => setChanges({ ...changes, [s.id]: e.target.value })} required />}
                </div>
              );
            })}
            <p className="muted">{EARLY}</p>
          </fieldset>
        )}
        {note}
        <footer>
          {day && <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api('DELETE', `/api/special-days/${day.date}`).then(() => onDone(`${showDate(day.date)} is back to normal.`)))}>Back to normal</button>}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

function ZoneForm({ current, onDone, onClose }: { current: string } & FormProps) {
  const [zone, setZone] = useState(current);
  const { busy, note, run } = useAction();
  const zones = [...new Set([current, myZone(), ...Intl.supportedValuesOf('timeZone')])].sort();
  return (
    <Dialog title="Time zone" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => api('PUT', '/api/schedule-time-zone', { timeZone: zone }).then(() => onDone('Saved the time zone.'))); }}>
        <Field label="Where the bar is" hint="Every schedule keeps its clock time and follows this zone.">
          <select value={zone} onChange={(e) => setZone(e.target.value)}>{zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}</option>)}</select>
        </Field>
        {note}
        <footer><button className="primary" disabled={busy}>Save</button></footer>
      </form>
    </Dialog>
  );
}
