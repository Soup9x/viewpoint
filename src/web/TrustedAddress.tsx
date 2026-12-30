import { useCallback, useEffect, useState } from 'react';
import type { DnsMethod, TrustedAddress } from '../shared/types.ts';
import { ApiError, api } from './api.ts';
import { Field, Icon, useAction, useApp } from './ui.tsx';

const day = (at: number) => new Date(at).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
const link = (name: string) => `https://${name}${location.port ? `:${location.port}` : ''}`;

/** Gives Viewpoint a real name, with a certificate every phone trusts without installing anything. */
export function TrustedAddressCard() {
  const { notify, refreshSession } = useApp();
  const [data, setData] = useState<TrustedAddress | null>(null);
  const [editing, setEditing] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const { busy, note, run } = useAction();
  const load = useCallback(() => api<TrustedAddress>('GET', '/api/trusted-address').then(setData), []);
  // Copies that don't encrypt for themselves, such as the demo, have nothing to set up here.
  useEffect(() => { load().catch(() => {}); }, [load]);

  const working = data?.working ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void load().then(refreshSession, () => {}), 2000);
    return () => clearInterval(timer);
  }, [working, load, refreshSession]);

  if (!data) return null;
  const { name, validUntil, renewFrom, record, problem } = data;
  const due = renewFrom !== null && Date.now() >= renewFrom;
  const start = (body: object) => run(() => api<TrustedAddress>('POST', '/api/trusted-address', body).then((d) => { setData(d); setEditing(false); setUnseen(false); }));
  const check = (anyway: boolean) => run(async () => {
    try {
      setData(await api<TrustedAddress>('POST', '/api/trusted-address/check', { anyway }));
      setUnseen(false);
    } catch (err) {
      setUnseen(err instanceof ApiError && err.code === 'not_seen');
      throw err;
    }
  });
  const remove = () => {
    if (!confirm(`Stop using ${name}? Anyone who opens Viewpoint at that address will see a warning.`)) return;
    void run(() => api<TrustedAddress>('DELETE', '/api/trusted-address').then((d) => { setData(d); setEditing(false); refreshSession(); notify('Removed the trusted address.'); }));
  };

  return (
    <section className="address">
      <h2>Trusted web address</h2>
      {name && !editing ? (
        <>
          {validUntil !== null && (
            <div className="card">
              <div>
                <h2><a href={link(name)}>{link(name)}</a></h2>
                <p className="muted">
                  {validUntil > Date.now() ? `Trusted by every device until ${day(validUntil)}. ` : `Ran out on ${day(validUntil)}. `}
                  {data.method === 'cloudflare' ? 'Renews by itself.' : `Renew it by hand from ${day(renewFrom!)}.`}
                </p>
              </div>
              {validUntil > Date.now() && <Icon name="check" />}
            </div>
          )}
          {working && <p role="status">Getting a certificate for {name}. This takes a minute or two. You can leave this page.</p>}
          {!working && problem && <p className="error" role="alert">{problem}</p>}
          {!working && record && (
            <>
              <p>At the company that runs your domain’s public DNS, add this record. Don’t add it on the FortiGate or another DNS server inside the building, because Let’s Encrypt can’t see those.</p>
              <Field label="Type"><input readOnly value="TXT" /></Field>
              <Field label="Name" hint="Some companies add your domain by themselves. If so, leave the domain off the end."><input readOnly value={record.name} onFocus={(e) => e.target.select()} /></Field>
              <Field label="Value"><input readOnly value={record.value} onFocus={(e) => e.target.select()} /></Field>
              <button type="button" className="primary" disabled={busy} onClick={() => void check(false)}>I added it, get the certificate</button>
              {unseen && <button type="button" disabled={busy} onClick={() => void check(true)}>Check with Let’s Encrypt anyway</button>}
            </>
          )}
          {!working && !record && (problem || validUntil === null || due) && (
            <button type="button" className="primary" disabled={busy} onClick={() => void start({ name, method: data.method })}>{validUntil === null ? 'Try again' : 'Renew now'}</button>
          )}
          {note}
          {validUntil !== null && <PointName name={name} />}
          {!working && (
            <div className="add-row">
              <button type="button" disabled={busy} onClick={() => setEditing(true)}>Change</button>
              <button type="button" disabled={busy} onClick={remove}>Remove</button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted">Give Viewpoint a name on a domain you own, and phones open it without a warning and with nothing to install. Viewpoint stays on your own network.</p>
          {!name && problem && <p className="error" role="alert">{problem}</p>}
          <AddressForm data={data} busy={busy} onStart={start} />
          {note}
          {editing && <button type="button" className="link" onClick={() => setEditing(false)}>Cancel</button>}
        </>
      )}
    </section>
  );
}

function AddressForm({ data, busy, onStart }: { data: TrustedAddress; busy: boolean; onStart: (body: object) => Promise<void> }) {
  const [name, setName] = useState(data.name ?? '');
  const [method, setMethod] = useState<DnsMethod>(data.method);
  const [token, setToken] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); void onStart({ name, method, ...(token && { token }) }); }}>
      <Field label="Name"><input value={name} placeholder="viewpoint.example.com" onChange={(e) => setName(e.target.value)} required maxLength={253} autoCapitalize="none" autoCorrect="off" spellCheck={false} /></Field>
      <Field label="Who runs the domain’s public DNS?">
        <select value={method} onChange={(e) => setMethod(e.target.value as DnsMethod)}>
          <option value="cloudflare">Cloudflare (renews by itself)</option>
          <option value="manual">Another company (add a record by hand each time)</option>
        </select>
      </Field>
      {method === 'cloudflare' && (
        <>
          <Field label="Cloudflare token" hint={data.hasToken ? 'Leave empty to keep the current one.' : 'It’s kept on this server and never shown again.'}>
            <input type="password" autoComplete="off" value={token} maxLength={300} onChange={(e) => setToken(e.target.value)} required={!data.hasToken} />
          </Field>
          <details>
            <summary>How to make the token</summary>
            <ol>
              <li>In Cloudflare, open your profile, then API Tokens, and create a token.</li>
              <li>Give it two permissions: Zone, Zone, Read and Zone, DNS, Edit.</li>
              <li>Limit it to this one domain, so it can’t change anything else.</li>
            </ol>
          </details>
        </>
      )}
      <p className="muted">The certificate comes from Let’s Encrypt, a free public service. By continuing, you accept its <a href="https://letsencrypt.org/repository/" target="_blank" rel="noreferrer">subscriber agreement</a>. The name will appear in public certificate lists.</p>
      <button className="primary" disabled={busy}>Get the certificate</button>
    </form>
  );
}

const PointName = ({ name }: { name: string }) => (
  <details>
    <summary>Can’t open it? Point the name at this server</summary>
    <ol>
      <li>On the FortiGate, open Network, DNS Servers. If it isn’t there, turn on DNS Database under System, Feature Visibility.</li>
      <li>Create a DNS database: Type Primary, View Shadow, Domain Name {name.split('.').slice(1).join('.')}, Authoritative off.</li>
      <li>Add an Address (A) entry: Hostname {name.split('.')[0]}, and this server’s own address{/^[\d.]+$/.test(location.hostname) ? `, ${location.hostname}` : ''}.</li>
      <li>Under DNS Service on Interface, add the staff network and set Mode to Recursive.</li>
      <li>In that network’s DHCP settings, make the FortiGate the DNS server. Then reconnect a phone to the Wi-Fi.</li>
    </ol>
    <p>If one phone still can’t open it, turn off Private DNS, iCloud Private Relay or a VPN on that phone. Those skip the FortiGate.</p>
  </details>
);
