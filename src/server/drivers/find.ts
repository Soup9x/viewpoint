import { connect } from 'node:net';
import type { LinkProtocol, NearbyTv } from '../../shared/types.ts';
import { searchUpnp } from '../discover.ts';
import { isLocalAddress } from './lan.ts';

/**
 * What each brand's TVs call themselves. Asking for exactly these keeps the search
 * away from the DIRECTV, EverPass and Roku boxes. It's also why it never tries
 * addresses one by one.
 */
const KINDS: Record<string, LinkProtocol> = {
  'urn:lge-com:service:webos-second-screen:1': 'lg',
  'urn:schemas-sony-com:service:ScalarWebAPI:1': 'sony',
  'urn:samsung.com:device:RemoteControlReceiver:1': 'samsung',
  'urn:samsung.com:service:MainTVAgent2:1': 'samsung',
};
const MAX_DESCRIPTION = 64 * 1024;

export interface FindOptions {
  search?: Parameters<typeof searchUpnp>[1];
  mdcPort?: number;
  allowed?: (host: string) => boolean;
}

/** TVs that are on and announce themselves, leaving out the addresses in `skip`. */
export async function findTvs(skip: ReadonlySet<string>, { search, mdcPort = 1515, allowed = isLocalAddress }: FindOptions = {}): Promise<NearbyTv[]> {
  const byHost = new Map<string, { protocol: LinkProtocol; location: string | null }>();
  for (const { kind, host, location } of await searchUpnp(Object.keys(KINDS), search)) {
    if (skip.has(host) || !allowed(host)) continue;
    byHost.set(host, { protocol: KINDS[kind]!, location: location ?? byHost.get(host)?.location ?? null });
  }
  const found = await Promise.all(
    [...byHost].map(async ([host, { protocol, location }]): Promise<NearbyTv | null> => {
      const [text, controllable] = await Promise.all([
        location ? describe(location) : '',
        protocol === 'samsung' ? answers(host, mdcPort) : true,
      ]);
      // Sony speakers and receivers announce the same service, but have no screen.
      if (protocol === 'sony' && text && !text.includes('videoScreen')) return null;
      const model = tag(text, 'modelName');
      return {
        host,
        name: tag(text, 'friendlyName').replace(/^\[(LG|TV)\]\s*/, '') || model || 'TV',
        model,
        brand: protocol,
        controllable,
      };
    }),
  );
  return found.filter((tv) => tv !== null).sort((a, b) => a.name.localeCompare(b.name) || a.host.localeCompare(b.host));
}

/** The device's own description of itself, or nothing when it can't be read. */
async function describe(location: string): Promise<string> {
  try {
    const res = await fetch(location, { redirect: 'error', signal: AbortSignal.timeout(2500) });
    if (!res.ok || !res.body) return '';
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body) {
      parts.push(part);
      size += part.length;
      if (size > MAX_DESCRIPTION) return '';
    }
    return Buffer.concat(parts).toString('utf8');
  } catch {
    return '';
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function tag(xml: string, name: string): string {
  const raw = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? '';
  return raw
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\p{C}/gu, '')
    .trim()
    .slice(0, 60);
}

/** Tells Samsung's business displays from its home TVs, which don't have this port. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const finish = (yes: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      done(yes);
    };
    const timer = setTimeout(() => finish(false), 2000);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
