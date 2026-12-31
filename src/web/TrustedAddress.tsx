import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { DnsMethod, TrustedAddress } from '../shared/types.ts';
import { ApiError, api } from './api.ts';
import { Dialog, Field, Icon, useAction, useApp } from './ui.tsx';

const day = (at: number) => new Date(at).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
const link = (name: string) => `https://${name}${location.port ? `:${location.port}` : ''}`;
const parent = (name: string) => name.split('.').slice(1).join('.');

/** Where the request stands, in words an admin can act on. */
function statusOf(d: TrustedAddress): { text: string; icon: 'check' | 'alert' | null } {
  if (d.working) return { text: 'Request sent. Waiting for the certificate.', icon: null };
  if (d.validUntil !== null && d.validUntil <= Date.now()) return { text: `The certificate ran out on ${day(d.validUntil)}.`, icon: 'alert' };
  if (d.record) return { text: 'Waiting for you to add a DNS record.', icon: 'alert' };
  if (d.problem) return { text: d.validUntil === null ? 'The request didn’t go through.' : 'The last renewal didn’t go through.', icon: 'alert' };
  if (d.validUntil === null) return { text: 'Not requested yet.', icon: null };
  if (d.method === 'manual' && Date.now() >= d.renewFrom!) return { text: `Time to renew. It runs out on ${day(d.validUntil)}.`, icon: 'alert' };
  if (!d.opened) return { text: 'Installed. Nobody has opened the address yet.', icon: 'alert' };
  return {
    text: `Installed until ${day(d.validUntil)}. ${d.method === 'cloudflare' ? 'Renews by itself.' : `Renew it from ${day(d.renewFrom!)}.`}`,
    icon: 'check',
  };
}

/** The certificate for a real name, on the Setup page. */
export function TrustedAddressCard() {
  const { notify, refreshSession } = useApp();
  const [data, setData] = useState<TrustedAddress | null>(null);
  const [open, setOpen] = useState(false);
  const { busy, note, run } = useAction();
  const load = useCallback(() => api<TrustedAddress | null>('GET', '/api/trusted-address').then(setData), []);
  // Copies that don't encrypt for themselves, such as the demo, have nothing to set up here.
  useEffect(() => { load().catch(() => {}); }, [load]);

  const watching = data !== null && (data.working || (open && data.validUntil !== null && !data.opened));
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void load().catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [watching, load]);

  if (!data) return null;
  const { name } = data;
  const status = statusOf(data);
  const finished = data.validUntil !== null && data.opened && status.icon === 'check';
  const close = () => { setOpen(false); refreshSession(); };
  const remove = () => {
    if (!confirm(`Remove ${name}? Anyone who opens Viewpoint at that address will see a warning.`)) return;
    void run(() => api<TrustedAddress>('DELETE', '/api/trusted-address').then((d) => { setData(d); refreshSession(); notify('Removed the certificate.'); }));
  };
  return (
    <section className="address">
      <h2>Certificate</h2>
      <p className="muted">Request a free certificate for a name you own, and phones open Viewpoint without a warning and with nothing to install.</p>
      {!name && data.problem && <p className="error" role="alert">{data.problem}</p>}
      {name && (
        <div className="card">
          <div>
            <h2>{data.validUntil === null ? name : <a href={link(name)}>{link(name)}</a>}</h2>
            <p className="muted" role="status">{status.text}</p>
          </div>
          {status.icon && <Icon name={status.icon} />}
        </div>
      )}
      <div className="add-row">
        <button type="button" className={finished ? '' : 'primary'} onClick={() => setOpen(true)}>{!name ? 'Request a certificate' : finished ? 'See the request' : 'Continue'}</button>
        {name && !data.working && <button type="button" disabled={busy} onClick={remove}>Remove</button>}
      </div>
      {note}
      {open && <Request data={data} setData={setData} onClose={close} />}
    </section>
  );
}

const STEPS = ['Choose a name', 'Prove it’s yours', 'Get the certificate', 'Connect your network'];

/** One step at a time. The server remembers the request, so it can be closed and picked up later, on any device. */
function Request({ data, setData, onClose }: { data: TrustedAddress; setData: (d: TrustedAddress) => void; onClose: () => void }) {
  const [form, setForm] = useState({ name: data.name ?? '', method: data.method, token: '' });
  /** Set while filling in a new request. Otherwise the server's answer decides which step this is. */
  const [filling, setFilling] = useState<1 | 2 | null>(data.name ? null : 1);
  const [unseen, setUnseen] = useState(false);
  const { busy, note, run } = useAction();
  const { name, record, problem, working, validUntil } = data;

  const request = (body: object) => run(() => api<TrustedAddress>('POST', '/api/trusted-address', body).then((d) => { setData(d); setFilling(null); setUnseen(false); }));
  const check = (anyway: boolean) => run(async () => {
    try {
      setData(await api<TrustedAddress>('POST', '/api/trusted-address/check', { anyway }));
      setUnseen(false);
    } catch (err) {
      setUnseen(err instanceof ApiError && err.code === 'not_seen');
      throw err;
    }
  });
  const change = <button type="button" disabled={busy} onClick={() => { setForm({ name: name ?? '', method: data.method, token: '' }); setFilling(1); }}>Change the request</button>;

  const due = validUntil !== null && data.method === 'manual' && Date.now() >= data.renewFrom!;
  let step: number;
  let body: ReactNode;
  if (filling === 1) {
    step = 1;
    body = (
      <form onSubmit={(e) => { e.preventDefault(); setFilling(2); }}>
        <p>This is the address people will open. Put any word in front of a domain you own.</p>
        <ul className="needs muted">
          <li>You need a domain, such as example.com, and access to its DNS settings.</li>
          <li>Your website and email on that domain aren’t affected.</li>
          <li>Viewpoint stays on your own network. Nothing is opened to the internet.</li>
        </ul>
        <Field label="Name"><input value={form.name} placeholder="viewpoint.example.com" onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={253} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus /></Field>
        <p className="muted">No domain? Close this and use <b>Trust this device</b> under your name instead. It does the same for one device at a time.</p>
        <footer><button className="primary">Next</button></footer>
      </form>
    );
  } else if (filling === 2) {
    step = 2;
    body = (
      <form onSubmit={(e) => { e.preventDefault(); void request({ name: form.name, method: form.method, ...(form.method === 'cloudflare' && form.token && { token: form.token }) }); }}>
        <p>Let’s Encrypt, a free public service, gives out the certificate. It checks that the domain is yours by looking for a record in its public DNS.</p>
        <Field label="Where is the domain’s DNS managed?" hint="Often the company you bought the domain from.">
          <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value as DnsMethod })}>
            <option value="cloudflare">Cloudflare</option>
            <option value="manual">Somewhere else, or I’m not sure</option>
          </select>
        </Field>
        {form.method === 'cloudflare' ? (
          <>
            <p className="muted">Viewpoint adds the record for you and renews the certificate by itself.</p>
            <Field label="Cloudflare token" hint={data.hasToken ? 'Leave empty to keep the current one.' : 'It’s kept on this server and never shown again.'}>
              <input type="password" autoComplete="off" value={form.token} maxLength={300} onChange={(e) => setForm({ ...form, token: e.target.value })} required={!data.hasToken} />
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
        ) : (
          <p className="muted">This works with every DNS company. Viewpoint shows you a record to add there. You do it again at each renewal, about every two months, and Viewpoint reminds you.</p>
        )}
        <p className="muted">By sending the request, you accept Let’s Encrypt’s <a href="https://letsencrypt.org/repository/" target="_blank" rel="noreferrer">subscriber agreement</a>. The name will appear in public certificate lists.</p>
        {note}
        <footer>
          <button type="button" onClick={() => setFilling(1)}>Back</button>
          <button className="primary" disabled={busy}>Send the request</button>
        </footer>
      </form>
    );
  } else if (working) {
    step = 3;
    body = <p role="status">Request sent for <b>{name}</b>. Waiting for Let’s Encrypt. This takes a minute or two, and you can close this and come back.</p>;
  } else if (record) {
    step = 2;
    body = (
      <>
        <p>Where the DNS of <b>{parent(name!)}</b> is managed, add this record. It has to be the public DNS, not a DNS server inside your building.</p>
        <Field label="Type"><input readOnly value="TXT" /></Field>
        <Field label="Name" hint="Some companies add your domain by themselves. If so, leave the domain off the end."><input readOnly value={record.name} onFocus={(e) => e.target.select()} /></Field>
        <Field label="Value"><input readOnly value={record.value} onFocus={(e) => e.target.select()} /></Field>
        {problem && <p className="error" role="alert">{problem}</p>}
        {note}
        <footer>
          {change}
          {unseen && <button type="button" disabled={busy} onClick={() => void check(true)}>Check anyway</button>}
          <button type="button" className="primary" disabled={busy} onClick={() => void check(false)}>I added the record</button>
        </footer>
      </>
    );
  } else if (validUntil === null || problem || due) {
    step = 3;
    body = (
      <>
        {problem ? <p className="error" role="alert">{problem}</p> : <p>{due ? `The certificate for ${name} runs out on ${day(validUntil)}.` : `The request for ${name} was interrupted.`}</p>}
        {validUntil !== null && validUntil > Date.now() && <p className="muted">The current certificate keeps working until {day(validUntil)}.</p>}
        {note}
        <footer>
          {change}
          <button type="button" className="primary" disabled={busy} onClick={() => void request({ name, method: data.method })}>{due ? 'Renew now' : 'Send it again'}</button>
        </footer>
      </>
    );
  } else {
    step = data.opened ? 5 : 4;
    body = data.opened ? (
      <>
        <p role="status">All done. A device has opened Viewpoint at this address.</p>
        <a className="button" href={link(name!)}>Go to the new address</a>
        <p className="muted">
          {data.method === 'cloudflare' ? 'The certificate renews by itself.' : `Renew it by hand from ${day(data.renewFrom!)}. Viewpoint reminds you.`} At the new address, people sign in again and shared tablets need approving again.
        </p>
        <Network name={name!} address={data.serverAddress} folded />
        <footer>{change}<button type="button" className="primary" onClick={onClose}>Done</button></footer>
      </>
    ) : (
      <>
        <p>The certificate is installed. Now tell your network where to find <b>{name}</b>.</p>
        <Network name={name!} address={data.serverAddress} />
        <a className="button" href={link(name!)} target="_blank" rel="noreferrer">Try the address</a>
        <p className="muted" role="status">This page notices by itself when a device opens it.</p>
        <footer>{change}<button type="button" onClick={onClose}>Finish later</button></footer>
      </>
    );
  }

  return (
    <Dialog wide title="Request a certificate" onClose={onClose}>
      <div className="request">
        <ol className="request-steps">
          {STEPS.map((label, i) => (
            <li key={label} aria-current={step === i + 1 ? 'step' : undefined}>
              {step > i + 1 ? <Icon name="check" /> : <span className="number">{i + 1}</span>}
              <span>{label}{step > i + 1 && ' (done)'}</span>
            </li>
          ))}
        </ol>
        {body}
      </div>
    </Dialog>
  );
}

/** Two ways to point the name at this server. Between them they fit any network. */
function Network({ name, address, folded = false }: { name: string; address: string | null; folded?: boolean }) {
  const target = address ?? 'this server’s own address';
  const ways = (
    <>
      <details>
        <summary>I run a DNS server here, such as a firewall, router or Pi-hole</summary>
        <ol>
          <li>On it, add an address (A) record: {name}, pointing to {target}.</li>
          <li>If it makes you add all of {parent(name)}, set it to pass on names it doesn’t know (non-authoritative). Otherwise the rest of that domain stops opening here.</li>
          <li>Make sure the staff Wi-Fi hands out that DNS server. Then reconnect a phone.</li>
        </ol>
      </details>
      <details>
        <summary>I don’t, or I’m not sure</summary>
        <ol>
          <li>Where the DNS of {parent(name)} is managed, add an address (A) record: {name}, pointing to {target}. At Cloudflare, set it to “DNS only”.</li>
          <li>Wait a few minutes, then try the address on the staff Wi-Fi.</li>
        </ol>
        <p className="muted">Anyone can look up that record and see the server’s private address, but they can’t reach it from outside. Some routers block names that point inside the building. If yours does, allow {name} in its settings, often called DNS rebind protection.</p>
      </details>
      <details>
        <summary>It works on some devices only</summary>
        <p>On the ones that fail, turn off Private DNS, iCloud Private Relay or a VPN. Those skip your network’s DNS server.</p>
      </details>
    </>
  );
  return folded ? <details><summary>Doesn’t open on a device?</summary>{ways}</details> : ways;
}
