import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { LogLevel, Overview, Problem, ServerLogEntry, UpdateCheck, Updates } from '../../shared/console.ts';
import type { SessionInfo } from '../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { ForcedPassword, ForcedTwoStep, SignIn } from '../SignIn.tsx';
import { Icon, useAction } from '../ui.tsx';
import { Chart } from './Chart.tsx';
import { bytes, exactly, lasting, percent, when } from './format.ts';

const PAGES = { overview: 'Overview', errors: 'Errors', logs: 'Logs', updates: 'Updates' } as const;
type Page = keyof typeof PAGES;
const pageFromHash = (): Page => (Object.keys(PAGES) as Page[]).find((p) => `#${p}` === location.hash) ?? 'overview';

const Gate = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="gate"><div className="gate-card"><h1>{title}</h1>{children}</div></main>
);

export function Console() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    api<SessionInfo>('GET', '/api/session').then((s) => { setSession(s); setError(null); }, (e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  if (!session) return error ? <Gate title="Server console"><p className="error">{error}</p><button type="button" onClick={refresh}>Try again</button></Gate> : <main className="gate" />;
  const { me } = session;
  if (session.needsSetup) return <Gate title="Set up Viewpoint first"><p>The console opens once there is an admin account.</p><a className="button" href="/">Go to setup</a></Gate>;
  if (!me) return <SignIn session={session} onDone={refresh} />;
  if (me.mustChangePassword) return <ForcedPassword onDone={refresh} />;
  if (me.mustSetUpTwoStep) return <ForcedTwoStep onDone={refresh} />;
  const signOut = () => void api('POST', '/api/logout').finally(refresh);
  if (me.roleId !== 'admin' || me.via !== 'password') {
    return (
      <Gate title="Only for admins">
        <p>{me.roleId === 'admin' ? 'You used a PIN. Sign in with your password to open the server console.' : 'The server console needs an admin account.'}</p>
        <a className="button primary" href="/">Go to the TVs</a>
        <button type="button" onClick={signOut}>Sign in as someone else</button>
      </Gate>
    );
  }
  return <Shell name={me.name} siteName={session.siteName} signOut={signOut} refresh={refresh} />;
}

/** Loads something, and keeps showing the last answer when the server stops replying. */
function useServer<T>(url: string, onSignedOut: () => void, every?: number) {
  const [data, setData] = useState<{ url: string; value: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let current = true;
    const load = () => {
      if (document.hidden) return;
      api<T>('GET', url).then(
        (value) => { if (current) { setData({ url, value }); setError(null); } },
        (e: Error) => {
          if (!current) return;
          setError(e.message);
          if (e instanceof ApiError && e.status === 401) onSignedOut();
        },
      );
    };
    load();
    const timer = every ? setInterval(load, every) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => { current = false; clearInterval(timer); document.removeEventListener('visibilitychange', load); };
  }, [url, every, onSignedOut, tries]);
  return { data: data?.value ?? null, stale: data !== null && data.url !== url, error, reload: () => setTries((n) => n + 1) };
}

const Trouble = ({ error, old }: { error: string | null; old: boolean }) =>
  error && <p className="notice error-level" role="alert"><Icon name="alert" /><span><b>{error}</b>{old && ' What you see below may be out of date.'}</span></p>;

function Shell({ name, siteName, signOut, refresh }: { name: string; siteName: string; signOut: () => void; refresh: () => void }) {
  const [page, setPage] = useState(pageFromHash);
  const [hours, setHours] = useState<1 | 24>(1);
  const overview = useServer<Overview>(`/api/console/overview?hours=${hours}`, refresh, 10_000);
  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  const errors = overview.data?.errorsToday ?? 0;
  return (
    <div className="console">
      <aside>
        <a className="brand" href="#overview"><img src="/icon.svg" alt="" /><span>Viewpoint<small>Server console</small></span></a>
        <nav aria-label="Console pages">
          {(Object.keys(PAGES) as Page[]).map((p) => (
            <a key={p} href={`#${p}`} aria-current={page === p ? 'page' : undefined}>
              {PAGES[p]}
              {p === 'errors' && errors > 0 && <span className="count" aria-label={`${errors} in the last 24 hours`}>{errors}</span>}
            </a>
          ))}
        </nav>
        <div className="aside-foot">
          <p className="muted">{siteName}<br />Signed in as {name}</p>
          <a className="button" href="/">Back to the TVs</a>
          <button type="button" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main>
        {page === 'overview' && <OverviewPage {...overview} hours={hours} setHours={setHours} />}
        {page === 'errors' && <Errors onSignedOut={refresh} />}
        {page === 'logs' && <Logs onSignedOut={refresh} />}
        {page === 'updates' && <UpdatesPage onSignedOut={refresh} />}
      </main>
    </div>
  );
}

function OverviewPage({ data, stale, error, hours, setHours }: { data: Overview | null; stale: boolean; error: string | null; hours: 1 | 24; setHours: (h: 1 | 24) => void }) {
  if (!data) return <><h1>Overview</h1><Trouble error={error} old={false} />{!error && <p role="status">Checking the server</p>}</>;
  const { disk, tvs } = data;
  const watched = tvs.answering + tvs.silent.length;
  const used = disk ? ((disk.total - disk.free) / disk.total) * 100 : 0;
  const biggest = Math.max(...data.history.map((s) => s.app), 1);
  const step = 128 * 1024 * 1024;
  return (
    <>
      <div className="page-head"><h1>Overview</h1><p className="muted">Updated {exactly(data.now)}</p></div>
      <Trouble error={error} old />
      {data.simulated && <p className="muted">Practice mode: the TVs are simulated. The server numbers are real.</p>}
      {data.notices.length
        ? (
          <ul className="notices" aria-label="Needs attention">
            {data.notices.map((n) => (
              <li key={n.text} className={`notice ${n.level}-level`}><Icon name="alert" /><span><b>{n.text}.</b> {n.help}</span></li>
            ))}
          </ul>
        )
        : !error && <p className="notice good-level"><Icon name="check" /><span><b>No problems found.</b> The server is running normally.</span></p>}
      <dl className="tiles">
        <div className="panel"><dt>Running for</dt><dd>{lasting(data.now - data.startedAt)}</dd><dd className="muted">Since {when(data.startedAt)}</dd></div>
        <div className="panel">
          <dt>TVs answering</dt>
          <dd>{watched ? `${tvs.answering} of ${watched}` : 'None to check'}</dd>
          <dd className="muted">{tvs.lastSent ? `${tvs.lastSent} more use infrared and can’t report back` : watched ? 'All of them can report back' : ''}</dd>
          {tvs.practice > 0 && <dd className="muted">{tvs.practice} practice {tvs.practice === 1 ? 'TV isn’t' : 'TVs aren’t'} counted</dd>}
        </div>
        <div className="panel"><dt>Screens using Viewpoint</dt><dd>{data.openScreens}</dd><dd className="muted">Phones, tablets and computers open now</dd></div>
        <div className="panel">
          <dt>Disk space free</dt>
          <dd>{disk ? bytes(disk.free) : 'Not used'}</dd>
          {disk
            ? <><dd><meter min={0} max={100} low={90} high={97} optimum={0} value={used} aria-label="Disk space used">{percent(used)}</meter></dd><dd className="muted">{percent(used)} of {bytes(disk.total)} used. Viewpoint’s data: {bytes(data.databaseSize)}</dd></>
            : <dd className="muted">The demo saves nothing</dd>}
        </div>
      </dl>
      <div className="page-head">
        <h2>Server usage</h2>
        <div className="segmented" role="group" aria-label="Time shown">
          <button type="button" aria-pressed={hours === 1} onClick={() => setHours(1)}>Last hour</button>
          <button type="button" aria-pressed={hours === 24} onClick={() => setHours(24)}>Last 24 hours</button>
        </div>
      </div>
      <div className={stale ? 'charts stale' : 'charts'}>
        <Chart title="Processor" note={`Everything on this server, ${data.cores} core${data.cores === 1 ? '' : 's'}`} points={data.history.map((s) => ({ at: s.at, value: s.cpu }))} max={100} format={percent} />
        <Chart title="Memory" note={`Everything on this server, of ${bytes(data.memoryTotal)}`} points={data.history.map((s) => ({ at: s.at, value: s.memory }))} max={100} format={percent} />
        <Chart title="Viewpoint’s memory" note="Used by this app alone" points={data.history.map((s) => ({ at: s.at, value: s.app }))} max={Math.ceil(biggest / step) * step} format={bytes} />
      </div>
      <details>
        <summary>Show these numbers as a table</summary>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Time</th><th>Processor</th><th>Memory</th><th>Viewpoint</th></tr></thead>
            <tbody>{data.history.toReversed().map((s) => <tr key={s.at}><td>{exactly(s.at)}</td><td>{percent(s.cpu)}</td><td>{percent(s.memory)}</td><td>{bytes(s.app)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
      <p className="muted">Measured every 30 seconds since Viewpoint started. Version {data.version}, Node {data.node}, {data.system}.</p>
    </>
  );
}

const LEVEL: Record<LogLevel, string> = { error: 'Error', warning: 'Warning', info: 'Info' };
const Level = ({ level }: { level: LogLevel }) => (
  <span className={`level ${level}-level`}>{level !== 'info' && <Icon name="alert" size={16} />}{LEVEL[level]}</span>
);

function Errors({ onSignedOut }: { onSignedOut: () => void }) {
  const { data, error, reload } = useServer<Problem[]>('/api/console/problems', onSignedOut, 15_000);
  return (
    <>
      <div className="page-head"><h1>Errors</h1><button type="button" onClick={reload}>Refresh</button></div>
      <p className="muted">The last 7 days, newest first. The same problem is shown once, and repeats within a minute count as one.</p>
      <Trouble error={error} old={data !== null} />
      {data?.length === 0 && <p className="notice good-level"><Icon name="check" /><span><b>Nothing went wrong.</b> No errors or warnings in the last 7 days.</span></p>}
      <ul className="problems">
        {data?.map((p) => (
          <li key={`${p.level} ${p.message}`} className="panel">
            <div className="problem-head"><Level level={p.level} /><b>{p.message}</b></div>
            <p className="muted">{p.count === 1 ? when(p.lastAt) : `${p.count} times. Last ${when(p.lastAt)}, first ${when(p.firstAt)}`}</p>
            {p.detail && <details><summary>Technical details</summary><pre>{p.detail}</pre></details>}
          </li>
        ))}
      </ul>
    </>
  );
}

function Logs({ onSignedOut }: { onSignedOut: () => void }) {
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [older, setOlder] = useState<{ url: string; rows: ServerLogEntry[]; done: boolean } | null>(null);
  const { busy, note, run } = useAction();
  useEffect(() => {
    const wait = setTimeout(() => setSearch(typed), 250);
    return () => clearTimeout(wait);
  }, [typed]);
  const url = `/api/console/logs?level=${level}&search=${encodeURIComponent(search)}`;
  const { data, stale, error } = useServer<ServerLogEntry[]>(url, onSignedOut, 10_000);
  const extra = older?.url === url ? older : null;
  // New lines push the first page along, so older rows are joined on by id, never by position.
  const oldest = extra?.rows[0]?.id ?? 0;
  const rows = [...(data ?? []).filter((r) => r.id > oldest), ...(extra?.rows ?? [])];
  const more = data !== null && !stale && (extra ? !extra.done : data.length === 200);
  const showOlder = () => run(async () => {
    const next = await api<ServerLogEntry[]>('GET', `${url}&before=${rows.at(-1)!.id}`);
    setOlder({ url, rows: extra ? [...extra.rows, ...next] : [...rows, ...next], done: next.length < 200 });
  });
  return (
    <>
      <div className="page-head"><h1>Logs</h1><a className="button" href="/api/console/logs.txt" download>Download</a></div>
      <p className="muted">What the server itself did. Passwords, codes and keys are taken out. Who changed which TV is under Activity in the app.</p>
      <div className="filters">
        <div className="segmented" role="group" aria-label="Show">
          {(['all', 'error', 'warning', 'info'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={level === l} onClick={() => setLevel(l)}>{l === 'all' ? 'Everything' : LEVEL[l]}</button>
          ))}
        </div>
        <div className="search"><Icon name="search" /><input type="search" aria-label="Search the log" placeholder="Search the log" value={typed} maxLength={100} onChange={(e) => setTyped(e.target.value)} /></div>
      </div>
      <Trouble error={error} old={data !== null} />
      {data && rows.length === 0 && <p className="muted">Nothing matches.</p>}
      <ol className={stale ? 'lines stale' : 'lines'}>
        {rows.map((r) => (
          <li key={r.id}>
            <time dateTime={new Date(r.at).toISOString()}>{exactly(r.at)}</time>
            <Level level={r.level} />
            {r.detail ? <details><summary>{r.message}</summary><pre>{r.detail}</pre></details> : <span>{r.message}</span>}
          </li>
        ))}
      </ol>
      {note}
      {more && <button type="button" disabled={busy} onClick={() => void showOlder()}>Show older</button>}
    </>
  );
}

function UpdatesPage({ onSignedOut }: { onSignedOut: () => void }) {
  const { data, error } = useServer<Updates>('/api/console/updates', onSignedOut);
  const [found, setFound] = useState<UpdateCheck | null>(null);
  const { busy, note, run } = useAction();
  if (!data) return <><h1>Updates</h1><Trouble error={error} old={false} /></>;
  return (
    <>
      <h1>Updates</h1>
      <Trouble error={error} old />
      <section className="panel stack">
        <h2>This version</h2>
        <p className="big-value">{data.version}</p>
        <p className="muted">{data.builtAt ? `Made ${when(data.builtAt)}. ` : 'Run straight from the code, not made by the installer. '}Started {when(data.startedAt)}.</p>
        {data.commit && (
          <>
            <div className="check-row">
              <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api<UpdateCheck>('POST', '/api/console/updates/check').then(setFound))}>{busy ? 'Checking' : 'Check for updates'}</button>
              <span className="muted">Asks GitHub, only when you press it. Nothing about your business is sent.</span>
            </div>
            {note}
          </>
        )}
        {found && (found.behind === 0
          ? <p className="notice good-level" role="status"><Icon name="check" /><span><b>You have the newest version.</b> Checked {when(found.at)}.</span></p>
          : (
            <div role="status" className="stack">
              <p className="notice warning-level"><Icon name="alert" /><span><b>A newer version is available.</b> It has {found.behind} {found.behind === 1 ? 'change' : 'changes'} this server doesn’t. Checked {when(found.at)}.</span></p>
              {found.changes.length > 0 && <><h3>What’s new</h3><ul className="changes">{found.changes.map((c, i) => <li key={i}><span>{c.title}</span><time className="muted">{c.at ? when(c.at) : ''}</time></li>)}</ul></>}
            </div>
          ))}
      </section>
      <section className="panel stack">
        <h2>How to update</h2>
        <p>Updates are installed on the server, not from this page.</p>
        <ol className="steps">
          <li>Get the newer <code>viewpoint-install.sh</code>, or make it with <code>npm run package</code>.</li>
          <li>Copy it to the server and run <code>bash viewpoint-install.sh</code>.</li>
          <li>It backs up your data first. If the new version doesn’t start, the old one comes back.</li>
        </ol>
      </section>
      <section className="panel stack">
        <h2>Backups on this server</h2>
        <p className="muted">Made before each update. The newest five are kept. They are on the same server, so they don’t help if its disk fails.</p>
        {data.backups.length === 0
          ? <p>None yet. The first one is made the next time you update.</p>
          : (
            <table>
              <thead><tr><th>Made</th><th>Size</th><th>File</th></tr></thead>
              <tbody>{data.backups.map((b) => <tr key={b.name}><td>{when(b.at)}</td><td>{bytes(b.size)}</td><td className="muted">{b.name}</td></tr>)}</tbody>
            </table>
          )}
      </section>
    </>
  );
}
