import type { LinkProtocol } from '../../shared/types.ts';
import type { TvDriver } from '../devices.ts';
import { LanTv, macFromNeighbors, type Paired, type Protocol } from './lan.ts';
import { LgWebos } from './lg.ts';
import { SamsungMdc } from './samsung.ts';
import { Sony } from './sony.ts';

/** How to reach one real TV. Kept on the server: `secret` is as good as its remote control. */
export interface TvLink {
  protocol: LinkProtocol;
  host: string;
  secret: string | null;
  macs: string[];
}

const PROTOCOLS: Record<LinkProtocol, (host: string, secret: string | null) => Protocol & { pair(): Promise<Paired> }> = {
  lg: (host, secret) => new LgWebos(host, secret),
  samsung: (host, secret) => new SamsungMdc(host, secret),
  sony: (host, secret) => new Sony(host, secret ?? ''),
};

/** Talks to real TVs. Tests swap it for pretend ones. */
export interface TvNetwork {
  driver(link: TvLink, asleep: boolean): TvDriver;
  /** `code` is the Pre-Shared Key or PIN, for the brands that have one. */
  pair(protocol: LinkProtocol, host: string, code: string): Promise<Paired>;
}

export const lan: TvNetwork = {
  driver: ({ protocol, host, secret, macs }, asleep) => new LanTv(host, PROTOCOLS[protocol](host, secret), { macs, asleep }),
  async pair(protocol, host, code) {
    const tv = PROTOCOLS[protocol](host, protocol === 'samsung' ? `0:${code}` : code);
    try {
      const paired = await tv.pair();
      if (paired.macs.length) return paired;
      const mac = await macFromNeighbors(host);
      return { ...paired, macs: mac ? [mac] : [] };
    } finally {
      tv.close();
    }
  },
};

