import { reach } from './acme.ts';
import { UserError } from './errors.ts';

const API = 'https://api.cloudflare.com/client/v4';

/** Adds the DNS record to a domain hosted at Cloudflare. Returns a function that takes it away again. */
export async function addCloudflareRecord(token: string, name: string, value: string, api = API): Promise<() => Promise<void>> {
  const call = async <T>(method: string, path: string, body?: object): Promise<T> => {
    const res = await reach(`${api}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const answer = (await res.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { message?: string }[] };
    if (res.ok && answer.success) return answer.result as T;
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new UserError(400, 'bad_token', "Cloudflare didn't accept the token. It needs Zone Read and DNS Edit for this domain.");
    }
    throw new UserError(502, 'cloudflare', `Cloudflare said no: ${(answer.errors?.[0]?.message ?? `error ${res.status}`).slice(0, 300)}`);
  };

  // The domain Cloudflare knows is some ending of the name, such as example.com for tv.bar.example.com.
  const labels = name.split('.');
  let zone: string | undefined;
  for (let i = 0; i < labels.length - 1 && !zone; i++) {
    zone = (await call<{ id: string }[]>('GET', `/zones?name=${encodeURIComponent(labels.slice(i).join('.'))}`))[0]?.id;
  }
  if (!zone) throw new UserError(400, 'no_zone', 'That token has no access to this domain. Check the name, and that the token covers its domain.');
  const { id } = await call<{ id: string }>('POST', `/zones/${zone}/dns_records`, { type: 'TXT', name, content: `"${value}"`, ttl: 60 });
  return async () => void (await call('DELETE', `/zones/${zone}/dns_records/${id}`));
}
