import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/** Both searches repeat the question, because a lost packet is normal on busy Wi-Fi. */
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

const LSDP_PORT = 11430;
const LSDP_HEADER = Buffer.from([6, ...Buffer.from('LSDP'), 1]);
/** "Which BluOS players are there?" 1 is a player, 3 is a further zone of a multi-zone player. */
const LSDP_QUERY = Buffer.concat([LSDP_HEADER, Buffer.from([7, 0x51, 2, 0, 1, 0, 3])]);

/** The ports of the BluOS players announced in one packet. */
export function readAnnounce(packet: Buffer): number[] {
  const ports: number[] = [];
  try {
    if (packet.toString('latin1', 1, 5) !== 'LSDP') return [];
    let start = packet.readUInt8(0);
    while (start < packet.length) {
      const length = packet.readUInt8(start);
      if (length < 2) break;
      if (packet.readUInt8(start + 1) === 0x41) {
        let at = start + 2;
        const text = () => {
          const size = packet.readUInt8(at);
          const value = packet.toString('utf8', at + 1, at + 1 + size);
          at += 1 + size;
          return value;
        };
        text(); // node ID
        text(); // address: the sender's own is used instead, so an answer can't point elsewhere
        for (let records = packet.readUInt8(at++); records > 0; records--) {
          const kind = packet.readUInt16BE(at);
          at += 2;
          let port = 11000;
          for (let texts = packet.readUInt8(at++); texts > 0; texts--) {
            const key = text();
            const value = text();
            if (key === 'port' && /^110[0-3]\d$/.test(value)) port = Number(value);
          }
          if (kind === 1 || kind === 3) ports.push(port);
        }
      }
      start += length;
    }
  } catch {
    // Cut short or not what we expected. Keep what was readable.
  }
  return ports;
}

/** Addresses of BluOS players, using Lenbrook's own LSDP broadcast. */
export async function searchBluos(targets = networks().map((n) => n.broadcast), port = LSDP_PORT, bind = LSDP_PORT, time?: number): Promise<string[]> {
  const found = new Set<string>();
  await listen(
    { port: bind },
    (socket) => {
      socket.setBroadcast(true);
      for (const t of targets) socket.send(LSDP_QUERY, port, t, () => {});
    },
    (packet, from) => {
      for (const p of readAnnounce(packet)) found.add(p === 11000 ? from.address : `${from.address}:${p}`);
    },
    time,
  );
  return [...found];
}

const HEOS = 'urn:schemas-denon-com:device:ACT-Denon:1';

/** Addresses of HEOS speakers, using the UPnP search their document describes. */
export async function searchHeos(from = networks().map((n) => n.address), target = '239.255.255.250', port = 1900, time?: number): Promise<string[]> {
  const found = new Set<string>();
  const question = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${HEOS}\r\n\r\n`;
  await Promise.all(
    from.map((address) =>
      listen(
        { port: 0, address },
        (socket) => socket.send(question, port, target, () => {}),
        // Other UPnP devices sometimes answer everything, so check it's really HEOS.
        (packet, sender) => {
          if (packet.includes(HEOS)) found.add(sender.address);
        },
        time,
      ),
    ),
  );
  return [...found];
}
