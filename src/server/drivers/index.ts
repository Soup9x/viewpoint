import type { LinkProtocol, NearbyTv } from '../../shared/types.ts';
import type { TvDriver } from '../devices.ts';
import { findTvs } from './find.ts';
import { checkGateway, InfraredTv, type IrLink } from './infrared.ts';
import { LanTv, macFromNeighbors, type Paired, type Protocol } from './lan.ts';
import { LgWebos } from './lg.ts';
import { SamsungMdc } from './samsung.ts';
import { Sony } from './sony.ts';

/** How to reach one real TV over the network. Kept on the server: `secret` is as good as its remote control. */
export interface LanLink {
  protocol: LinkProtocol;
  host: string;
  secret: string | null;
  macs: string[];
}

export type TvLink = LanLink | IrLink;

const PROTOCOLS: Record<LinkProtocol, (host: string, secret: string | null) => Protocol & { pair(): Promise<Paired> }> = {
  lg: (host, secret) => new LgWebos(host, secret),
  samsung: (host, secret) => new SamsungMdc(host, secret),
  sony: (host, secret) => new Sony(host, secret ?? ''),
};

/** Talks to real TVs. Tests swap it for pretend ones. */
export interface TvNetwork {
  /** `off`: the last known state, which some brands need to make sense of silence. */
  driver(link: TvLink, off: boolean): TvDriver;
  /** `code` is the Pre-Shared Key or PIN, for the brands that have one. */
  pair(protocol: LinkProtocol, host: string, code: string): Promise<Paired>;
  checkGateway(host: string): Promise<void>;
  /** `skip`: addresses already connected, which are left alone. */
  find(skip: ReadonlySet<string>): Promise<NearbyTv[]>;
}

export const lan: TvNetwork = {
  driver(link, off) {
    if (link.protocol === 'ir') return new InfraredTv(link, !off);
    const { protocol, host, secret, macs } = link;
    return new LanTv(host, PROTOCOLS[protocol](host, secret), { macs, asleep: off });
  },
  checkGateway: (host) => checkGateway(host),
  find: (skip) => findTvs(skip),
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

