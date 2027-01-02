import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Me, Permission, SessionInfo } from '../shared/types.ts';
import { Activity } from './Activity.tsx';
import { api } from './api.ts';
import { Games } from './Games.tsx';
import { useLive } from './live.ts';
import { People } from './People.tsx';
import { Presets } from './Presets.tsx';
import { Schedules } from './Schedules.tsx';
import { SetupPage } from './SetupPage.tsx';
import { Sound } from './Sound.tsx';
import { ForcedPassword, ForcedTwoStep, PasswordForm, Setup, SignIn } from './SignIn.tsx';
import { OnPhone } from './Phone.tsx';
import { Remote } from './Remote.tsx';
import { TrustDevice } from './TrustDevice.tsx';
import { Channels } from './Tvs.tsx';
import { TwoStepManage, TwoStepSetup } from './TwoStep.tsx';
import { Ctx, Dialog, Field, Icon, useAction, useCommands, type IconName } from './ui.tsx';

type Page = 'tvs' | 'games' | 'presets' | 'schedules' | 'sound' | 'activity' | 'people' | 'setup';
const PAGES: { id: Page; label: string; icon: IconName; needs?: Permission; phoneOnly?: boolean }[] = [
  { id: 'tvs', label: 'TVs', icon: 'tv' },
  { id: 'games', label: 'Games', icon: 'games' },
  { id: 'presets', label: 'Presets', icon: 'presets', needs: 'presets.use' },
  { id: 'sound', label: 'Sound', icon: 'speaker', needs: 'audio.control' },
  { id: 'schedules', label: 'Schedules', icon: 'more', needs: 'schedules.edit' },
  { id: 'activity', label: 'Activity', icon: 'more', needs: 'log.view' },
  { id: 'people', label: 'People', icon: 'more', needs: 'users.manage' },
  { id: 'setup', label: 'Setup', icon: 'more', needs: 'layout.edit' },
];

const pageFromHash = (): Page => PAGES.find((p) => `#${p.id}` === location.hash)?.id ?? 'tvs';

export function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    api<SessionInfo>('GET', '/api/session').then(
      (s) => { setSession(s); setError(null); },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(refresh, [refresh]);

  if (!session) {
    return (
      <main className="gate">
        {error && <div className="gate-card"><p className="error">{error}</p><button type="button" onClick={refresh}>Try again</button></div>}
      </main>
    );
  }
  if (session.needsSetup) return <Setup onDone={refresh} />;
  if (!session.me) return <SignIn session={session} onDone={refresh} />;
  if (session.me.mustChangePassword) return <ForcedPassword onDone={refresh} />;
  if (session.me.mustSetUpTwoStep) return <ForcedTwoStep onDone={refresh} />;
  return <Shell key={session.me.id} me={session.me} onTablet={session.tablet !== null} fingerprint={session.certificate?.fingerprint ?? null} addressProblem={session.addressProblem} trustedName={session.trustedName} refresh={refresh} />;
}

function Shell({ me, onTablet, fingerprint, addressProblem, trustedName, refresh }: { me: Me; onTablet: boolean; fingerprint: string | null; addressProblem: string | null; trustedName: string | null; refresh: () => void }) {
  const { snapshot, connected } = useLive(refresh);
  const { command, notify, layer } = useCommands();
  const [page, setPage] = useState(pageFromHash);
  const [menu, setMenu] = useState(false);
  const [onPhone, setOnPhone] = useState(false);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // Tells the server someone is here, so a shared tablet only locks when it's left alone.
  useEffect(() => {
    let last = 0;
    const onTouch = () => {
      if (Date.now() - last < 60_000) return;
      last = Date.now();
      api('POST', '/api/touch').catch(() => {});
    };
    addEventListener('pointerdown', onTouch);
    addEventListener('keydown', onTouch);
    return () => {
      removeEventListener('pointerdown', onTouch);
      removeEventListener('keydown', onTouch);
    };
  }, []);

  if (!snapshot) return <main className="gate"><p role="status">Loading the TVs</p></main>;

  const pages = PAGES.filter((p) => (!p.needs || me.permissions.includes(p.needs)) && (p.id !== 'games' || snapshot.channels || snapshot.gamesOn || me.permissions.includes('layout.edit')));
  const current = pages.some((p) => p.id === page) ? page : 'tvs';
  const signOut = () => api('POST', '/api/logout').finally(refresh);
  const content: Record<Page, ReactNode> = {
    tvs: snapshot.channels ? <Channels view="tvs" /> : <Remote />,
    games: snapshot.channels ? <Channels view="games" /> : <Games />,
    presets: <Presets />,
    schedules: <Schedules />,
    sound: <Sound />,
    activity: <Activity />,
    people: <People />,
    setup: <SetupPage />,
  };
  const link = (p: (typeof PAGES)[number], extra = '') => (
    <a key={p.id} href={`#${p.id}`} className={extra} aria-current={current === p.id ? 'page' : undefined}>
      <Icon name={p.icon} />
      {p.label}
    </a>
  );

  return (
    <Ctx value={{ me, snapshot, command, notify, refreshSession: refresh }}>
      <div className="shell">
        <header className="topbar">
          <a className="brand" href="#tvs"><img src="/icon.svg" alt="" /><span>Viewpoint</span></a>
          <nav className="topnav" aria-label="Pages">{pages.filter((p) => p.id !== 'games' || !snapshot.channels).map((p) => link(p))}</nav>
          {snapshot.undo && (
            <button
              type="button"
              className="undo"
              title={snapshot.undo.label}
              onClick={() => void command(`/api/undo/${snapshot.undo!.batchId}`, {}, 'Undone.')}
            >
              <Icon name="undo" />
              Undo
            </button>
          )}
          <button type="button" className="who" onClick={() => setMenu(true)}>
            {me.name}
            <small>{me.roleName}</small>
          </button>
        </header>
        {!connected && <p className="banner bad" role="alert">Lost the connection to Viewpoint. What you see may be out of date. Reconnecting.</p>}
        {addressProblem && <p className="banner bad" role="alert"><a href="#setup">{addressProblem}</a></p>}
        {snapshot.demo && <p className="banner">This is the demo. Nothing here controls a real TV.</p>}
        <main className={`page page-${current}`}>{content[current]}</main>
        <nav className="tabbar" aria-label="Pages">
          {pages.filter((p) => p.icon !== 'more').map((p) => link(p))}
          <button type="button" onClick={() => setMenu(true)}><Icon name="more" />More</button>
        </nav>
      </div>
      {layer}
      {menu && (
        <Dialog title={me.name} onClose={() => setMenu(false)}>
          <nav className="menu-links" onClick={() => setMenu(false)}>
            {pages.filter((p) => p.icon === 'more').map((p) => link(p))}
            <button type="button" onClick={() => setOnPhone(true)}>Open on a phone</button>
          </nav>
          <Account me={me} fingerprint={fingerprint} notify={(t) => { setMenu(false); notify(t); refresh(); }} />
          <footer>
            <button type="button" className="big" onClick={() => void signOut()}>{onTablet ? 'Switch person' : 'Sign out'}</button>
          </footer>
        </Dialog>
      )}
      {onPhone && <OnPhone trustedName={trustedName} ownCertificate={fingerprint !== null} onClose={() => setOnPhone(false)} />}
    </Ctx>
  );
}

function Account({ me, fingerprint, notify }: { me: Me; fingerprint: string | null; notify: (text: string) => void }) {
  const [open, setOpen] = useState<'password' | 'pin' | 'two-step' | 'trust' | null>(null);
  const [pin, setPin] = useState('');
  const { busy, note, run } = useAction();
  if (me.via === 'pin') return <p className="muted">Sign in with your password to change it or your PIN.</p>;
  if (open === 'password') return <PasswordForm onDone={() => notify('Password saved. Other devices were signed out.')} />;
  if (open === 'trust' && fingerprint) return <TrustDevice fingerprint={fingerprint} />;
  if (open === 'two-step') return me.twoStep ? <TwoStepManage onDone={notify} /> : <TwoStepSetup onDone={() => notify('Two-step sign-in is on.')} />;
  if (open === 'pin') {
    return (
      <form onSubmit={(e) => { e.preventDefault(); void run(() => api('POST', '/api/me/pin', { pin }).then(() => notify('PIN saved.'))); }}>
        <Field label="New PIN" hint="4 to 8 digits. It only works on approved tablets.">
          <input type="password" inputMode="numeric" autoComplete="off" value={pin} maxLength={8} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoFocus />
        </Field>
        {note}
        <button className="primary big" disabled={busy || pin.length < 4}>Save PIN</button>
      </form>
    );
  }
  return (
    <div className="add-row">
      <button type="button" onClick={() => setOpen('password')}>Change password</button>
      <button type="button" onClick={() => setOpen('pin')}>{me.hasPin ? 'Change PIN' : 'Set a PIN'}</button>
      <button type="button" onClick={() => setOpen('two-step')}>{me.twoStep ? 'Two-step sign-in: on' : 'Turn on two-step sign-in'}</button>
      {fingerprint && <button type="button" onClick={() => setOpen('trust')}>Trust this device</button>}
      {me.roleId === 'admin' && matchMedia('(min-width: 1024px)').matches && <a href="/console">Server console</a>}
    </div>
  );
}
