import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/** Addresses only a local network uses, so a device can't be set to something on the internet. */
export function isLocalAddress(ip: string): boolean {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some((p) => Number(p) > 255 || String(Number(p)) !== p)) return false;
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Every search repeats the question, because a lost packet is normal on busy Wi-Fi. */
const ASK_AT = [0, 700, 1500];
const LISTEN_FOR = 3500;

/** This computer's own addresses, with the broadcast address of each network. */
export function networks(): { address: string; broadcast: string }[] {
  const bytes = (ip: string) => ip.split('.').map(Number);
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((n) => n.family === 'IPv4' && !n.internal)
    .map((n) => {
      const mask = bytes(n.netmask);
      return { address: n.address, broadcast: bytes(n.address).map((b, i) => b | (~mask[i]! & 255)).join('.') };
    });
}

/** Opens a socket, asks a few times, and hands over every answer until time is up. */
export function listen(
  bind: { port: number; address?: string },
  ask: (socket: Socket) => void,
  heard: (packet: Buffer, from: RemoteInfo) => void,
  time = LISTEN_FOR,
): Promise<void> {
  return new Promise((done) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    const timers: NodeJS.Timeout[] = [];
    let open = true;
    const finish = () => {
      if (!open) return;
      open = false;
      timers.forEach(clearTimeout);
      socket.close();
      done();
    };
    timers.push(setTimeout(finish, time));
    // No network, or the port is taken. The person can still type an address.
    socket.on('error', finish);
    socket.on('message', heard);
    socket.bind({ ...bind, exclusive: false }, () => {
      for (const at of ASK_AT) {
        timers.push(setTimeout(() => {
          try {
            ask(socket);
          } catch {
            finish();
          }
        }, at));
      }
    });
  });
}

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
