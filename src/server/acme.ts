import { createHash, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { UserError } from './errors.ts';

/** The part of ACME (RFC 8555) needed to get one certificate for one name, proven with a DNS record. */

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What has to be remembered between showing someone a DNS record and checking it. */
export interface Order {
  url: string;
  finalize: string;
  authorization: string;
  /** The value of the DNS record. Null when the authority still remembers an earlier check. */
  value: string | null;
}

interface Problem { type?: string; detail?: string }
interface Authorization { status: string; challenges: { type: string; url: string; token: string; status: string; error?: Problem }[] }
interface OrderBody { status: string; finalize: string; authorizations: string[]; certificate?: string; error?: Problem }
interface Directory { newNonce: string; newAccount: string; newOrder: string }

const INSPECTED = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

const WRONG_TIME = new Set(['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID']);

/** `fetch` that says what is wrong in words an admin can act on. */
export async function reach(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    const { host } = new URL(url);
    const code = ((err as Error).cause as { code?: string } | undefined)?.code ?? '';
    if (INSPECTED.has(code)) {
      throw new UserError(502, 'inspected', `Something on your network, probably the firewall, is opening encrypted traffic to ${host}. Exempt ${host} from SSL inspection for this server, then try again.`);
    }
    if (WRONG_TIME.has(code)) {
      throw new UserError(502, 'unreachable', `This server can't trust ${host} because the dates don't add up. Check that the server's clock is right.`);
    }
    throw new UserError(502, 'unreachable', `This server can't reach ${host}. Check that it has internet access and that the firewall allows it.`);
  }
}

export class Acme {
  private directoryUrl: string;
  private key: KeyObject;
  private directory: Directory | null = null;
  private account = '';
  private nonce = '';
  private pollEvery: number;

  constructor(directoryUrl: string, key: KeyObject, pollEvery = 2000) {
    this.directoryUrl = directoryUrl;
    this.key = key;
    this.pollEvery = pollEvery;
  }

  private jwk() {
    const { crv, kty, x, y } = createPublicKey(this.key).export({ format: 'jwk' });
    // This order is part of the standard: the fingerprint of the key is made from it.
    return { crv, kty, x, y };
  }

  private async post(url: string, payload: object | null, again = 3): Promise<Response> {
    if (!this.nonce) this.nonce = (await reach(this.directory!.newNonce, { method: 'HEAD' })).headers.get('replay-nonce') ?? '';
    const head = { alg: 'ES256', nonce: this.nonce, url, ...(this.account ? { kid: this.account } : { jwk: this.jwk() }) };
    this.nonce = '';
    const body = { protected: b64(JSON.stringify(head)), payload: payload ? b64(JSON.stringify(payload)) : '' };
    const signature = sign('sha256', Buffer.from(`${body.protected}.${body.payload}`), { key: this.key, dsaEncoding: 'ieee-p1363' });
    const res = await reach(url, {
      method: 'POST',
      headers: { 'content-type': 'application/jose+json' },
      body: JSON.stringify({ ...body, signature: b64(signature) }),
    });
    this.nonce = res.headers.get('replay-nonce') ?? '';
    if (res.ok) return res;
    if (res.status >= 500) throw unwell();
    const problem = (await res.json().catch(() => ({}))) as Problem;
    if (problem.type?.endsWith(':badNonce') && again > 0) return this.post(url, payload, again - 1);
    throw refused(problem);
  }

  private async get<T>(url: string) {
    return (await (await this.post(url, null)).json()) as T;
  }

  /** Makes the account the first time, and finds it again after that. */
  private async open() {
    if (this.account) return;
    const res = await reach(this.directoryUrl);
    if (!res.ok) throw unwell();
    this.directory = (await res.json()) as Directory;
    this.account = (await this.post(this.directory.newAccount, { termsOfServiceAgreed: true })).headers.get('location') ?? '';
  }

  async begin(name: string): Promise<Order> {
    await this.open();
    const res = await this.post(this.directory!.newOrder, { identifiers: [{ type: 'dns', value: name }] });
    const body = (await res.json()) as OrderBody;
    const authorization = body.authorizations[0]!;
    const { status, challenges } = await this.get<Authorization>(authorization);
    const challenge = challenges.find((c) => c.type === 'dns-01');
    if (status !== 'valid' && !challenge) throw refused({ detail: 'It offered no DNS check for this name.' });
    const thumbprint = createHash('sha256').update(JSON.stringify(this.jwk())).digest('base64url');
    return {
      url: res.headers.get('location') ?? '',
      finalize: body.finalize,
      authorization,
      value: status === 'valid' ? null : createHash('sha256').update(`${challenge!.token}.${thumbprint}`).digest('base64url'),
    };
  }

  /** Has the record checked, then returns the certificate chain. */
  async finish(order: Order, request: Buffer): Promise<string> {
    await this.open();
    let auth = await this.get<Authorization>(order.authorization);
    const waiting = auth.challenges.find((c) => c.type === 'dns-01' && c.status === 'pending');
    if (auth.status === 'pending' && waiting) await this.post(waiting.url, {});
    auth = await this.until(order.authorization, auth, (a) => a.status !== 'pending');
    if (auth.status !== 'valid') throw refused(auth.challenges.find((c) => c.error)?.error ?? { detail: 'The check of the DNS record failed.' });

    let body = await this.until(order.url, null as OrderBody | null, (o) => o.status !== 'pending');
    if (body.status === 'ready') {
      await this.post(order.finalize, { csr: b64(request) });
      body = await this.until(order.url, null as OrderBody | null, (o) => o.status !== 'ready' && o.status !== 'processing');
    }
    if (body.status !== 'valid' || !body.certificate) throw refused(body.error ?? { detail: 'The request is no longer open.' });
    return (await this.post(body.certificate, null)).text();
  }

  private async until<T>(url: string, first: T | null, done: (body: T) => boolean): Promise<T> {
    if (first && done(first)) return first;
    const deadline = Date.now() + 120_000;
    for (;;) {
      const body = await this.get<T>(url);
      if (done(body)) return body;
      if (Date.now() > deadline) throw new UserError(504, 'slow', "Let's Encrypt is taking too long. Try again later.");
      await pause(this.pollEvery);
    }
  }
}

const unwell = () => new UserError(502, 'unreachable', "Let's Encrypt isn't answering properly right now. Try again later.");
const refused = (p: Problem) => new UserError(502, 'refused', `Let's Encrypt said no: ${(p.detail ?? 'it gave no reason.').slice(0, 400)}`);
