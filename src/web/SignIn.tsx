import { useState, type FormEvent, type ReactNode } from 'react';
import type { SessionInfo } from '../shared/types.ts';
import { api } from './api.ts';
import { TrustDevice } from './TrustDevice.tsx';
import { CodeStep, TwoStepSetup } from './TwoStep.tsx';
import { Field, Icon, useAction } from './ui.tsx';

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="gate">
    <div className="gate-card">
      <div className="gate-brand">
        <img src="/icon.svg" alt="" />
        <span>Viewpoint</span>
      </div>
      <h1>{title}</h1>
      {children}
      <img className="maker" src="/havron-logo.svg" alt="Havron Technology" />
    </div>
  </main>
);

const values = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
};

export function Setup({ onDone }: { onDone: () => void }) {
  const { busy, note, run } = useAction();
  return (
    <Card title="Set up Viewpoint">
      <p className="muted">This creates the one admin account. After this, the admin adds roles and people.</p>
      <form onSubmit={(e) => { const v = values(e); void run(() => api('POST', '/api/setup', v).then(() => { location.hash = '#people'; onDone(); })); }}>
        <Field label="Setup code" hint="Shown at the end of the install, or where the server was started.">
          <input name="code" autoComplete="off" required />
        </Field>
        <Field label="Name of the business"><input name="siteName" required /></Field>
        <Field label="Your name"><input name="name" autoComplete="name" required /></Field>
        <Field label="Username"><input name="username" autoComplete="username" autoCapitalize="none" required /></Field>
        <Field label="Password" hint="At least 10 characters.">
          <input name="password" type="password" autoComplete="new-password" minLength={10} required />
        </Field>
        {note}
        <button className="primary big" disabled={busy}>Create the admin account</button>
      </form>
    </Card>
  );
}

export function SignIn({ session, onDone }: { session: SessionInfo; onDone: () => void }) {
  const people = session.tablet?.people ?? [];
  const [mode, setMode] = useState<'pin' | 'password'>(people.length ? 'pin' : 'password');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [trusting, setTrusting] = useState(false);
  const { busy, note, run } = useAction();

  if (mode === 'pin' && !person) {
    return (
      <Card title="Who's using this tablet?">
        <div className="people-grid">
          {people.map((p) => <button key={p.id} type="button" className="big" onClick={() => setPerson(p)}>{p.name}</button>)}
        </div>
        <button type="button" className="link" onClick={() => setMode('password')}>Use a password instead</button>
      </Card>
    );
  }
  if (mode === 'pin' && person) {
    const submit = () =>
      run(() =>
        api('POST', '/api/login-pin', { userId: person.id, pin }).then(onDone, (err) => {
          setPin('');
          throw err;
        }),
      );
    return (
      <Card title={`PIN for ${person.name}`}>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input
            className="pin"
            aria-label="PIN"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            autoFocus
          />
          <div className="keypad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
              <button key={n} type="button" onClick={() => setPin((p) => (p + n).slice(0, 8))}>{n}</button>
            ))}
            <button type="button" aria-label="Delete last digit" onClick={() => setPin((p) => p.slice(0, -1))}><Icon name="back" /></button>
            <button type="button" onClick={() => setPin((p) => (p + '0').slice(0, 8))}>0</button>
            <button className="primary" aria-label="Sign in" disabled={busy || pin.length < 4}><Icon name="check" /></button>
          </div>
          {note}
        </form>
        <button type="button" className="link" onClick={() => { setPerson(null); setPin(''); }}>Someone else</button>
      </Card>
    );
  }
  if (ticket) return <Card title="Enter your code"><CodeStep ticket={ticket} onDone={onDone} onBack={() => setTicket(null)} /></Card>;
  if (trusting && session.certificate) {
    return (
      <Card title="Trust this device">
        <TrustDevice fingerprint={session.certificate.fingerprint} />
        <button type="button" className="link" onClick={() => setTrusting(false)}>Back to sign in</button>
      </Card>
    );
  }
  return (
    <Card title={`Sign in to ${session.siteName}`}>
      <form onSubmit={(e) => { const v = values(e); void run(() => api<{ ticket?: string }>('POST', '/api/login', v).then((r) => (r.ticket ? setTicket(r.ticket) : onDone()))); }}>
        <Field label="Username"><input name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" required autoFocus /></Field>
        <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
        {note}
        <button className="primary big" disabled={busy}>Sign in</button>
      </form>
      {session.demo && (
        <p className="demo-note">Demo accounts: <b>admin</b>, <b>manager</b>, <b>shift</b>, <b>staff</b>. The password is <b>viewpoint-demo</b>.</p>
      )}
      {people.length > 0 && <button type="button" className="link" onClick={() => setMode('pin')}>Use a PIN instead</button>}
      {session.certificate && <button type="button" className="link" onClick={() => setTrusting(true)}>Browser says this isn't secure?</button>}
    </Card>
  );
}

export function PasswordForm({ onDone }: { onDone: () => void }) {
  const { busy, note, run } = useAction();
  return (
    <form onSubmit={(e) => { const v = values(e); void run(() => api('POST', '/api/me/password', v).then(onDone)); }}>
      <Field label="Current password"><input name="current" type="password" autoComplete="current-password" required /></Field>
      <Field label="New password" hint="At least 10 characters.">
        <input name="password" type="password" autoComplete="new-password" minLength={10} required />
      </Field>
      {note}
      <button className="primary big" disabled={busy}>Save password</button>
    </form>
  );
}

export const ForcedPassword = ({ onDone }: { onDone: () => void }) => (
  <Card title="Choose your own password"><PasswordForm onDone={onDone} /></Card>
);

export const ForcedTwoStep = ({ onDone }: { onDone: () => void }) => (
  <Card title="Set up two-step sign-in">
    <p className="muted">Your admin requires this. It takes about a minute.</p>
    <TwoStepSetup onDone={onDone} />
    <button type="button" className="link" onClick={() => void api('POST', '/api/logout').finally(onDone)}>Sign out</button>
  </Card>
);
