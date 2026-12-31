import { X509Certificate, createPrivateKey } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';
import type { DnsMethod, TrustedAddress } from '../shared/types.ts';
import { Acme, type Order } from './acme.ts';
import { addCloudflareRecord } from './cloudflare.ts';
import { UserError } from './errors.ts';
import { certificateRequest, isLocalName, newKey, pem, save } from './tls.ts';

/**
 * A certificate from Let's Encrypt for a real domain name, so no device has to be told to trust Viewpoint.
 *
 * Let's Encrypt never connects to this server. It looks for a record in the domain's public DNS instead,
 * so the name can point at a private address and nothing has to be opened to the internet.
 */

const LETS_ENCRYPT = 'https://acme-v02.api.letsencrypt.org/directory';
const HOUR = 3600_000;
const RETRY = 6 * HOUR;
/** Trouble on the way to Let's Encrypt. The DNS record was never judged, so it can be checked again. */
const NOT_JUDGED = ['unreachable', 'inspected', 'slow'];

interface State {
  /** Identifies this install to Let's Encrypt. */
  account: string;
  name: string | null;
  method: DnsMethod;
  token?: string | undefined;
  order?: Order | undefined;
  problem?: string | undefined;
  tryAfter?: number | undefined;
  /** Kept until its replacement is ready, even when that is for another name. */
  current?: { name: string; key: string; cert: string } | undefined;
  /** The name a device has already opened. */
  opened?: string | undefined;
}

export interface TrustedOptions {
  dir: string;
  log: (what: string, ok: boolean) => void;
  /** Shown to the admin as the address the name should point to. */
  serverAddress?: string | undefined;
  acme?: string;
  cloudflare?: string;
  /** How long a new record gets to reach all of the DNS company's servers. */
  settle?: number;
  pollEvery?: number;
  /** Looks the record up on the public internet. */
  lookup?: (name: string) => Promise<string[]>;
}

/** Asks public DNS directly, because the bar's own DNS server may answer for this domain itself. */
async function publicLookup(name: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  return (await resolver.resolveTxt(name)).map((parts) => parts.join(''));
}

export function publicName(raw: string): string {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[:/].*$/, '').replace(/\.$/, '');
  const labels = host.split('.');
  if (host.length > 230 || labels.length < 3 || !labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) || !/[a-z]/.test(labels.at(-1)!)) {
    throw new UserError(400, 'invalid', 'Enter a full name on a domain you own, such as viewpoint.example.com.');
  }
  if (isLocalName(host)) throw new UserError(400, 'invalid', "Names like that only exist inside a building, so nobody can vouch for them. Use a domain you own.");
  return host;
}

export class Trusted {
  private file: string;
  private options: TrustedOptions;
  private state: State;
  private working = false;
  private context: SecureContext | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: TrustedOptions) {
    this.options = options;
    this.file = join(options.dir, 'trusted.json');
    this.state = { account: pem(newKey()), name: null, method: 'cloudflare' };
    if (!existsSync(this.file)) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as State;
      createPrivateKey(saved.account);
      this.use(saved.current);
      this.state = saved;
    } catch (err) {
      // Staff still need to control the TVs, so a damaged file must not stop Viewpoint from starting.
      console.error(err);
      this.context = undefined;
      try {
        renameSync(this.file, `${this.file}.damaged`);
      } catch (failed) {
        console.error(failed);
      }
      this.state.problem = 'The saved certificate was damaged, so Viewpoint set it aside. Enter the name again to get a new one.';
      options.log('The trusted certificate was damaged and has to be set up again in Setup', false);
    }
  }

  // ---- Using it ----

  covers(host: string) {
    return this.state.current?.name === host.toLowerCase();
  }

  contextFor(host: string): SecureContext | undefined {
    return this.covers(host) ? this.context : undefined;
  }

  /** Someone's browser accepted the certificate at this name. Proves more than looking the name up from here would. */
  visited(host: string) {
    if (!this.covers(host) || this.state.opened === host.toLowerCase()) return;
    try {
      this.update({ opened: host.toLowerCase() });
    } catch (err) {
      console.error(err);
    }
  }

  /** The name people can open without a warning today, even while a certificate for a new one is on its way. */
  liveName(): string | null {
    const { current } = this.state;
    return current && Date.parse(new X509Certificate(current.cert).validTo) > Date.now() ? current.name : null;
  }

  private use(current: State['current']) {
    this.context = current && createSecureContext({ key: current.key, cert: current.cert, minVersion: 'TLSv1.2' });
  }

  // ---- Looking at it ----

  /** Null when there is no certificate for the chosen name yet. */
  private dates() {
    const { current, name } = this.state;
    if (!current || current.name !== name) return null;
    const cert = new X509Certificate(current.cert);
    const from = Date.parse(cert.validFrom);
    const until = Date.parse(cert.validTo);
    // Lifetimes are getting shorter, so this is a share of the lifetime and not a number of days.
    return { until, renew: until - (until - from) / 3 };
  }

  view(): TrustedAddress {
    const { name, method, token, order, problem } = this.state;
    const dates = this.dates();
    return {
      name,
      method,
      hasToken: Boolean(token),
      working: this.working,
      validUntil: dates?.until ?? null,
      renewFrom: dates?.renew ?? null,
      opened: name !== null && this.state.opened === name,
      serverAddress: this.options.serverAddress ?? null,
      record: name && method === 'manual' && order?.value ? { name: `_acme-challenge.${name}`, value: order.value } : null,
      problem: problem ?? null,
    };
  }

  /** Only once renewal is overdue, so a single bad night doesn't worry anyone. */
  warning(): string | null {
    const dates = this.dates();
    const { name, method, problem } = this.state;
    if (!dates) return !name && problem ? `${problem} It's in Setup, under Certificate.` : null;
    const now = Date.now();
    if (now >= dates.until) return `The certificate for ${name} has run out, so devices will refuse to open it. Renew it in Setup.`;
    const grace = method === 'manual' ? 0 : (dates.until - dates.renew) / 3;
    if (now < dates.renew + grace) return null;
    const days = Math.max(1, Math.floor((dates.until - now) / (24 * HOUR)));
    return `The certificate for ${name} runs out in ${days} ${days === 1 ? 'day' : 'days'}. Renew it in Setup.`;
  }

  // ---- Changing it ----

  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    save(this.file, JSON.stringify(this.state));
  }

  private notBusy() {
    if (this.working) throw new UserError(409, 'busy', 'Viewpoint is already getting a certificate. Give it a minute.');
  }

  /** Begins in the background, because it takes up to a few minutes. Watch `view()` for the result. */
  start(rawName: string, method: DnsMethod, token?: string): string {
    this.notBusy();
    const name = publicName(rawName);
    const kept = method === 'cloudflare' ? token || this.state.token : undefined;
    if (method === 'cloudflare' && !kept) throw new UserError(400, 'invalid', 'Paste the Cloudflare token.');
    this.update({ name, method, token: kept, order: undefined, problem: undefined, tryAfter: undefined });
    void this.work(() => this.obtain());
    return name;
  }

  /** Someone says they have added the record by hand. */
  async check(anyway: boolean) {
    this.notBusy();
    const { name, order } = this.state;
    if (!name || !order?.value) throw new UserError(409, 'stale', 'There is no record waiting to be checked. Start again.');
    if (!anyway) {
      this.working = true;
      try {
        // A wrong answer uses up the value, so look first.
        const seen = await (this.options.lookup ?? publicLookup)(`_acme-challenge.${name}`).catch((err: { code?: string }): string[] | null =>
          // Null means public DNS couldn't be asked, which a firewall may forbid. Let's Encrypt can still look.
          err.code === 'ENOTFOUND' || err.code === 'ENODATA' ? [] : null,
        );
        if (seen && !seen.includes(order.value)) {
          throw new UserError(409, 'not_seen', "The record isn't visible on the internet yet. It can take a few minutes, sometimes an hour. Check the name and value, then try again.");
        }
      } finally {
        this.working = false;
      }
    }
    void this.work(() => this.collect(order));
  }

  remove(): string | null {
    this.notBusy();
    const { name } = this.state;
    this.update({ name: null, token: undefined, order: undefined, problem: undefined, tryAfter: undefined, current: undefined, opened: undefined });
    this.use(undefined);
    return name;
  }

  // ---- Doing it ----

  private acme() {
    return new Acme(this.options.acme ?? process.env.VIEWPOINT_ACME ?? LETS_ENCRYPT, createPrivateKey(this.state.account), this.options.pollEvery);
  }

  private async obtain() {
    const { name, method, token } = this.state;
    const order = await this.acme().begin(name!);
    if (!order.value) return this.collect(order);
    if (method === 'manual') return this.update({ order });
    const removeRecord = await addCloudflareRecord(token!, `_acme-challenge.${name}`, order.value, this.options.cloudflare);
    try {
      await new Promise((r) => setTimeout(r, this.options.settle ?? 20_000));
      await this.collect(order);
    } finally {
      // A record left behind does no harm, so it isn't worth failing over.
      await removeRecord().catch((err: unknown) => console.error(err));
    }
  }

  private async collect(order: Order) {
    const name = this.state.name!;
    const key = newKey();
    let cert: string;
    try {
      cert = await this.acme().finish(order, certificateRequest(name, key));
    } catch (err) {
      if (!(err instanceof UserError && NOT_JUDGED.includes(err.code))) this.update({ order: undefined });
      throw err;
    }
    if (!new X509Certificate(cert).checkHost(name)) throw new UserError(502, 'refused', "Let's Encrypt sent a certificate for a different name.");
    const current = { name, key: pem(key), cert };
    this.use(current);
    this.update({ current, order: undefined, problem: undefined, tryAfter: undefined });
    this.options.log(`Got a trusted certificate for ${name}`, true);
  }

  private async work(fn: () => Promise<void>) {
    this.working = true;
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof UserError)) console.error(err);
      const problem = err instanceof UserError ? err.message : 'Something went wrong while getting the certificate. Try again.';
      // Nothing waits for this, so an error in here, such as a full disk, would take the whole app down.
      try {
        this.update({ problem, tryAfter: Date.now() + RETRY });
        this.options.log(`Could not get a trusted certificate for ${this.state.name}. ${problem}`, false);
        if (err instanceof UserError) console.warn(`Could not get a trusted certificate. ${problem}`);
      } catch (failed) {
        console.error(failed);
      }
    } finally {
      this.working = false;
    }
  }

  /** Renews when a third of the lifetime is left. Records added by hand need a person, so those only warn. */
  async tick() {
    const { name, method, tryAfter = 0 } = this.state;
    if (!name || method !== 'cloudflare' || this.working || Date.now() < tryAfter) return;
    if (Date.now() < (this.dates()?.renew ?? 0)) return;
    await this.work(() => this.obtain());
  }

  watch() {
    const tick = () => void this.tick().catch((err: unknown) => console.error(err));
    tick();
    this.timer = setInterval(tick, HOUR);
  }

  close() {
    clearInterval(this.timer);
  }
}
