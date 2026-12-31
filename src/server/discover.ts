import { listen, networks } from './audio/discover.ts';

export interface UpnpAnswer {
  /** Which of the things asked for this is. */
  kind: string;
  /** Where the answer came from, never what it claims. */
  host: string;
  /** The web address of its description, when that is on the same device. */
  location: string | null;
}

/**
 * Asks every network this computer is on for the given kinds of UPnP device.
 * Only devices of those kinds should answer, so nothing else is disturbed.
 */
export async function searchUpnp(
  kinds: string[],
  { from = networks().map((n) => n.address), target = '239.255.255.250', port = 1900, time }: { from?: string[]; target?: string; port?: number; time?: number } = {},
): Promise<UpnpAnswer[]> {
  const found = new Map<string, UpnpAnswer>();
  await Promise.all(
    from.map((address) =>
      listen(
        { port: 0, address },
        (socket) => {
          socket.setMulticastInterface(address);
          for (const kind of kinds) {
            socket.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${kind}\r\n\r\n`, port, target, () => {});
          }
        },
        (packet, sender) => {
          const text = packet.toString('latin1');
          const header = (name: string) => new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'im').exec(text)?.[1];
          // Some devices answer every question, so go by what each says it is.
          const kind = kinds.find((k) => k === header('ST'));
          if (!kind) return;
          const url = URL.parse(header('LOCATION') ?? '');
          const location = url?.protocol === 'http:' && url.hostname === sender.address ? url.href : null;
          const key = `${sender.address} ${kind}`;
          if (location || !found.has(key)) found.set(key, { kind, host: sender.address, location });
        },
        time,
      ),
    ),
  );
  return [...found.values()];
}
