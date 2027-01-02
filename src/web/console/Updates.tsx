import { useEffect, useRef, useState, type FormEvent } from 'react';
import { UPDATE_STEPS, type UpdateCheck, type UpdateRun, type Updates } from '../../shared/console.ts';
import { api } from '../api.ts';
import { Dialog, Field, Icon, useAction } from '../ui.tsx';
import { Trouble, useServer } from './Console.tsx';
import { bytes, when } from './format.ts';

const STEPS = { download: 'Downloading from GitHub', build: 'Preparing the new version', install: 'Backing up and restarting' } as const;
const ENDED = {
  installed: { text: 'Installed', level: 'good', icon: 'check' },
  failed: { text: 'Not installed', level: 'error', icon: 'alert' },
  stopped: { text: 'Never finished', level: 'warning', icon: 'alert' },
} as const;
const short = (commit: string) => commit.slice(0, 7);
const TERMINAL = `cd /opt/viewpoint
sudo git pull
sudo docker run --rm -v "$PWD":/src -w /src node:24-bookworm sh -c 'git config --global --add safe.directory /src && npm run package'
sudo bash viewpoint-install.sh`;

export function UpdatesPage({ onSignedOut }: { onSignedOut: () => void }) {
  const [watching, setWatching] = useState(false);
  const { data, error, reload } = useServer<Updates>('/api/console/updates', onSignedOut, watching ? 3000 : 60_000);
  const [tab, setTab] = useState<'version' | 'history'>('version');
  const last = data?.runs[0];
  const working = last?.state === 'working';
  useEffect(() => setWatching(working), [working]);
  // This page itself came from the old version, so it loads again once the new one is in.
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!data?.commit || working) return;
    first.current ??= data.commit;
    if (first.current !== data.commit) location.reload();
  }, [data, working]);

  if (!data) return <><h1>Updates</h1><Trouble error={error} old={false} /></>;
  return (
    <>
      <div className="page-head">
        <h1>Updates</h1>
        <div className="segmented" role="group" aria-label="Show">
          <button type="button" aria-pressed={tab === 'version'} onClick={() => setTab('version')}>Version</button>
          <button type="button" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>History</button>
        </div>
      </div>
      {working && error
        ? <p className="notice warning-level" role="status"><Icon name="alert" /><span><b>Viewpoint is restarting.</b> This page comes back by itself.</span></p>
        : <Trouble error={error} old />}
      {tab === 'version' ? <Version data={data} working={working} reload={reload} /> : <History data={data} />}
    </>
  );
}

function Version({ data, working, reload }: { data: Updates; working: boolean; reload: () => void }) {
  const { busy, note, run } = useAction();
  const [asking, setAsking] = useState(false);
  const { commit, found, repo } = data;
  const last = data.runs[0];
  const newer = commit !== null && found !== null && found.behind > 0 && found.commit !== commit;
  const github = `https://github.com/${repo}`;
  return (
    <>
      <section className="panel stack">
        <div className="page-head">
          <h2>Viewpoint version</h2>
          {found && (newer
            ? <span className="level warning-level"><Icon name="alert" size={16} />Update available</span>
            : <span className="level good-level"><Icon name="check" size={16} />Up to date</span>)}
          {commit && (
            <button type="button" disabled={busy || working} onClick={() => void run(() => api<UpdateCheck>('POST', '/api/console/updates/check').then(reload))}>
              {busy ? 'Checking' : 'Check now'}
            </button>
          )}
        </div>
        <dl className="facts">
          <dt>Running</dt>
          <dd>{commit ? <a href={`${github}/commit/${commit}`} target="_blank" rel="noreferrer"><code>{data.version}</code></a> : <code>{data.version}</code>}{data.builtAt ? ` made ${when(data.builtAt)}` : ', straight from the code'}. Started {when(data.startedAt)}.</dd>
          <dt>Checks</dt>
          <dd><a href={github} target="_blank" rel="noreferrer">{repo}</a>, main branch. {found ? `Last checked ${when(found.at)}.` : 'Not checked since Viewpoint started.'}</dd>
        </dl>
        {note}
        {commit
          ? <p className="muted">Viewpoint asks GitHub only when you press Check now. Nothing about your business is sent.</p>
          : <p className="muted">This copy wasn’t made by the installer, so there’s nothing to compare.</p>}
        {found && !newer && <p className="notice good-level" role="status"><Icon name="check" /><span><b>This is the newest version.</b></span></p>}
      </section>

      {working && last && <Progress run={last} />}

      {newer && !working && (
        <section className="panel stack">
          <div className="page-head">
            <h2>What’s new in {short(found.commit)}</h2>
            <a href={`${github}/compare/${commit}...${found.commit}`} target="_blank" rel="noreferrer">See the code on GitHub</a>
          </div>
          <p>{found.behind} {found.behind === 1 ? 'change' : 'changes'} this server doesn’t have{found.changes.length < found.behind ? `. The newest ${found.changes.length}:` : ':'}</p>
          <ul className="changes">{found.changes.map((c, i) => <li key={i}><span>{c.title}</span><time className="muted">{c.at ? when(c.at) : ''}</time></li>)}</ul>
          {found.apart
            ? <p className="notice warning-level"><Icon name="alert" /><span><b>This server can’t update from here.</b> It has changes that aren’t on the main branch. Use the terminal.</span></p>
            : data.canInstall && <button type="button" className="primary" onClick={() => setAsking(true)}>Install {short(found.commit)}</button>}
        </section>
      )}

      {last && !working && (
        <section className="panel stack">
          <h2>Last update from this page</h2>
          <Run run={last} />
        </section>
      )}

      {commit && (
        <section className="panel stack">
          <h2>Update in a terminal</h2>
          {!data.canInstall && <p className="notice warning-level"><Icon name="alert" /><span><b>This server isn’t set up to update from this page.</b> Updating once in a terminal usually sets it up.</span></p>}
          <p>On the server, in the folder you downloaded Viewpoint to:</p>
          <Commands text={TERMINAL} />
          <p className="muted">Your data is backed up first. If the new version doesn’t start, the old one comes back.</p>
        </section>
      )}
      {asking && found && <Install found={found} onClose={() => setAsking(false)} onStarted={() => { setAsking(false); reload(); }} />}
    </>
  );
}

function Install({ found, onClose, onStarted }: { found: UpdateCheck; onClose: () => void; onStarted: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, note, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api('POST', '/api/console/updates/install', { commit: found.commit, password }).then(onStarted));
  };
  return (
    <Dialog title={`Install ${short(found.commit)}?`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p>This takes a few minutes. Near the end Viewpoint restarts, and nobody can control TVs or speakers from it for a moment. What’s playing isn’t touched. Best done when the bar is quiet.</p>
        <p>Your data is backed up first. If the new version doesn’t start, the old one comes back.</p>
        <Field label="Your password"><input type="password" autoComplete="current-password" required maxLength={200} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {note}
        <div className="check-row">
          <button type="submit" className="primary" disabled={busy || !password}>{busy ? 'Starting' : 'Install update'}</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function Progress({ run }: { run: UpdateRun }) {
  const at = run.step ? UPDATE_STEPS.indexOf(run.step) : -1;
  return (
    <section className="panel stack" role="status">
      <h2>Installing {short(run.to)}</h2>
      <ol className="progress">
        {UPDATE_STEPS.map((s, i) => (
          <li key={s} className={i > at ? 'muted' : undefined}>
            {i < at ? <span className="good-level"><Icon name="check" size={16} /></span> : <span aria-hidden="true">{i + 1}</span>}
            {STEPS[s]}{i < at ? ', done' : i === at ? ', now' : ''}
          </li>
        ))}
      </ol>
      <p className="muted">{run.step ? 'You can leave this page. The update carries on.' : 'Waiting for the server to start.'}</p>
    </section>
  );
}

function Run({ run }: { run: UpdateRun }) {
  const end = run.state === 'working' ? null : ENDED[run.state];
  return (
    <div className="run">
      <p>
        {end ? <span className={`level ${end.level}-level`}><Icon name={end.icon} size={16} />{end.text}</span> : <span className="level">Installing</span>}
        <span><code>{short(run.from)}</code> to <code>{short(run.to)}</code></span>
        <span className="muted">{when(run.endedAt ?? run.at)}, {run.by}</span>
      </p>
      {run.state === 'failed' && <p>The version you had is still in use.</p>}
      {run.state === 'stopped' && <p>It may have been cut off, such as by a power cut. Check for updates to see where this server stands.</p>}
      {run.log && <details><summary>Show the log</summary><pre>{run.log}</pre></details>}
    </div>
  );
}

function History({ data }: { data: Updates }) {
  return (
    <>
      <section className="panel stack">
        <h2>Updates from this page</h2>
        {data.runs.length === 0 ? <p>None yet. Updates installed in a terminal aren’t listed.</p> : data.runs.map((r) => <Run key={r.id} run={r} />)}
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

function Commands({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="commands">
      <pre>{text}</pre>
      {/* Browsers only allow copying on an address they trust. Without one, the text can still be selected. */}
      {'clipboard' in navigator && (
        <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined)}>{copied ? 'Copied' : 'Copy'}</button>
      )}
    </div>
  );
}
