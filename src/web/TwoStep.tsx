import { useEffect, useMemo, useState } from 'react';
import { encode } from 'uqr';
import type { Role } from '../shared/types.ts';
import { ApiError, api } from './api.ts';
import { Check, Field, useAction } from './ui.tsx';

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 3 });
    const dots = qr.data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : [])));
    return { size: qr.size, path: dots.join('') };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

const CodeInput = ({ value, onChange, recovery = false }: { value: string; onChange: (v: string) => void; recovery?: boolean }) => (
  <input
    className={recovery ? undefined : 'code'}
    inputMode={recovery ? 'text' : 'numeric'}
    autoComplete="one-time-code"
    autoCapitalize="characters"
    spellCheck={false}
    maxLength={recovery ? 24 : 7}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    required
    autoFocus
  />
);

/** The second step of signing in. */
export function CodeStep({ ticket, onDone, onBack }: { ticket: string; onDone: () => void; onBack: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const { busy, note, run } = useAction();
  const submit = () => api('POST', '/api/login-code', { ticket, code }).then(onDone, (err) => { setCode(''); throw err; });
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); void run(submit); }}>
        <Field
          label={recovery ? 'Recovery code' : '6-digit code'}
          hint={recovery ? 'One of the codes you saved when you turned on two-step sign-in. Each works once.' : 'From your authenticator app.'}
        >
          <CodeInput key={String(recovery)} value={code} onChange={setCode} recovery={recovery} />
        </Field>
        {note}
        <button className="primary big" disabled={busy}>Sign in</button>
      </form>
      <button type="button" className="link" onClick={() => { setRecovery(!recovery); setCode(''); }}>{recovery ? 'Use my authenticator app' : 'Use a recovery code instead'}</button>
      <button type="button" className="link" onClick={onBack}>Start over</button>
    </>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const file = useMemo(() => `data:text/plain;charset=utf-8,${encodeURIComponent(`Viewpoint recovery codes. Each works once.\n\n${codes.join('\n')}\n`)}`, [codes]);
  return (
    <div className="two-step">
      <p>Save these recovery codes somewhere safe, away from this phone. Each one signs you in once if you lose your authenticator app. <b>They won't be shown again.</b></p>
      <ul className="recovery-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <a className="button" href={file} download="viewpoint-recovery-codes.txt">Download</a>
      <Check label="I saved my recovery codes" checked={saved} onChange={setSaved} />
      <button type="button" className="primary big" disabled={!saved} onClick={onDone}>Done</button>
    </div>
  );
}

/** Walks someone through connecting their authenticator app. */
export function TwoStepSetup({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<'intro' | 'password' | 'scan'>('intro');
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<{ secret: string; link: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, note, run } = useAction();

  const start = () =>
    api<{ secret: string; link: string }>('POST', '/api/me/two-step/start', stage === 'password' ? { password } : {}).then(
      (s) => { setSetup(s); setPassword(''); setStage('scan'); },
      (err) => {
        if (stage === 'intro' && err instanceof ApiError && err.code === 'confirm_password') setStage('password');
        else throw err;
      },
    );
  const confirm = () =>
    api<{ codes: string[] }>('POST', '/api/me/two-step/confirm', { code }).then(
      (r) => setCodes(r.codes),
      (err) => {
        setCode('');
        if (err instanceof ApiError && err.code === 'expired') setStage('intro');
        throw err;
      },
    );

  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  if (stage === 'scan' && setup) {
    return (
      <form className="two-step" onSubmit={(e) => { e.preventDefault(); void run(confirm); }}>
        <p>Scan this with your authenticator app.</p>
        <QrCode text={setup.link} label="QR code for your authenticator app" />
        <a className="button" href={setup.link}>Open my authenticator app on this device</a>
        <details>
          <summary>Can't scan it?</summary>
          <p className="muted">Add an account by hand with this key:</p>
          <code className="setup-key">{setup.secret.match(/.{1,4}/g)!.join(' ')}</code>
        </details>
        <Field label="6-digit code" hint="From the app, to check that it works."><CodeInput value={code} onChange={setCode} /></Field>
        {note}
        <button className="primary big" disabled={busy}>Turn on</button>
      </form>
    );
  }
  return (
    <form className="two-step" onSubmit={(e) => { e.preventDefault(); void run(start); }}>
      <p>After your password, you'll enter a code from an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password. A stolen password won't be enough to get in.</p>
      {stage === 'password' && (
        <Field label="Your password"><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus /></Field>
      )}
      {note}
      <button className="primary big" disabled={busy}>{stage === 'password' ? 'Continue' : 'Set up'}</button>
    </form>
  );
}

/** For someone who already uses it: new recovery codes, or turning it off. */
export function TwoStepManage({ onDone }: { onDone: (text: string) => void }) {
  const [info, setInfo] = useState<{ codesLeft: number; required: boolean } | null>(null);
  const [open, setOpen] = useState<'codes' | 'off' | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, note, run } = useAction();
  useEffect(() => { void run(() => api<{ codesLeft: number; required: boolean }>('GET', '/api/me/two-step').then(setInfo)); }, []);

  if (codes) return <RecoveryCodes codes={codes} onDone={() => onDone('New recovery codes saved. The old ones stopped working.')} />;
  if (!info) return <>{note}</>;
  if (!open) {
    return (
      <div className="two-step">
        <p>Two-step sign-in is on. You have {info.codesLeft} recovery {info.codesLeft === 1 ? 'code' : 'codes'} left.</p>
        <button type="button" onClick={() => setOpen('codes')}>Get new recovery codes</button>
        <button type="button" onClick={() => setOpen('off')}>{info.required ? 'Move to a new phone' : 'Turn off or move to a new phone'}</button>
      </div>
    );
  }
  const submit = () =>
    open === 'codes'
      ? api<{ codes: string[] }>('POST', '/api/me/two-step/codes', { code }).then((r) => setCodes(r.codes))
      : api('POST', '/api/me/two-step/off', { password, code }).then(() => onDone(info.required ? 'Now set it up on your new phone.' : 'Two-step sign-in is off.'));
  return (
    <form className="two-step" onSubmit={(e) => { e.preventDefault(); void run(submit); }}>
      {open === 'off' && (
        <>
          <p>{info.required ? 'This turns it off here, then asks you to set it up again straight away.' : 'To move it to a new phone, turn it off here, then turn it on again with the new phone.'}</p>
          <Field label="Your password"><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
        </>
      )}
      <Field label="Code from your app" hint="Or a recovery code."><CodeInput value={code} onChange={setCode} recovery /></Field>
      {note}
      <button className="primary big" disabled={busy}>{open === 'codes' ? 'Get new codes' : 'Turn off'}</button>
    </form>
  );
}

/** Lets an admin decide who has to use it. */
export function TwoStepPolicy({ roles, requiredFor, onDone }: { roles: Role[]; requiredFor: 'all' | string[]; onDone: (text: string) => void }) {
  const [who, setWho] = useState(requiredFor);
  const { busy, note, run } = useAction();
  const mode = who === 'all' ? 'all' : who.length ? 'some' : 'none';
  const [picking, setPicking] = useState(mode === 'some');
  const changed = JSON.stringify(who) !== JSON.stringify(requiredFor);
  const option = (id: 'none' | 'some' | 'all', label: string) => (
    <label className="check">
      <input
        type="radio"
        name="two-step-policy"
        checked={(picking ? 'some' : mode) === id}
        onChange={() => { setPicking(id === 'some'); setWho(id === 'all' ? 'all' : id === 'some' ? ['admin'] : []); }}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <form className="card policy" onSubmit={(e) => { e.preventDefault(); void run(() => api('PUT', '/api/two-step-policy', { requiredFor: who }).then(() => onDone('Saved who must use two-step sign-in.'))); }}>
      <h2>Two-step sign-in</h2>
      <p className="muted">Asks for a code from an authenticator app after the password. Anyone can turn it on from their own menu. Here you can require it. PINs on approved tablets keep working without a code.</p>
      <fieldset>
        <legend>Required for</legend>
        {option('none', 'Nobody. Each person decides')}
        {option('some', 'Some roles')}
        {picking && who !== 'all' && (
          <div className="policy-roles">
            {roles.map((r) => <Check key={r.id} label={r.name} checked={who.includes(r.id)} onChange={(on) => setWho(on ? [...who, r.id] : who.filter((x) => x !== r.id))} />)}
          </div>
        )}
        {option('all', 'Everyone')}
      </fieldset>
      {changed && who.length > 0 && <p className="muted">People without it set it up before they can continue. That includes anyone signed in now.</p>}
      {note}
      <button className="primary" disabled={busy || !changed}>Save</button>
    </form>
  );
}
