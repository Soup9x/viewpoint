import { DeviceProblem, NoAnswer } from '../devices.ts';
import { cleanMac, type Paired, type Protocol } from './lan.ts';

const BAD_KEY = 'needs its Pre-Shared Key entered again in Setup';

/**
 * Sony BRAVIA over its official REST API, unlocked by a Pre-Shared Key set on the TV.
 * https://pro-bravia.sony.net/remote-display-control/rest-api/reference
 */
export class Sony implements Protocol {
  private base: string;
  private key: string;

  constructor(host: string, key: string, port = 80) {
    this.base = `http://${host}:${port}/sony`;
    this.key = key;
  }

  /** Null when the TV answered that it can't do this right now. */
  private async call(service: 'system' | 'avContent', method: string, params: object[] = []): Promise<Record<string, unknown> | null> {
    let status: number;
    let body: { result?: unknown[]; error?: [number, string] };
    try {
      const res = await fetch(`${this.base}/${service}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-auth-psk': this.key },
        body: JSON.stringify({ method, id: 1, params, version: '1.0' }),
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      status = res.status;
      body = status === 401 || status === 403 ? {} : ((await res.json()) as typeof body);
    } catch {
      throw new NoAnswer();
    }
    if (status === 401 || status === 403 || body.error?.[0] === 401 || body.error?.[0] === 403) throw new DeviceProblem(BAD_KEY);
    if (body.error || !Array.isArray(body.result)) return null;
    return (body.result[0] ?? {}) as Record<string, unknown>;
  }

  async read() {
    const status = (await this.call('system', 'getPowerStatus'))?.status;
    if (typeof status !== 'string') throw new NoAnswer();
    if (status !== 'active') return { power: false, input: null };
    // On its home screen or in an app the TV reports an error or some other address.
    const playing = await this.call('avContent', 'getPlayingContentInfo');
    const port = /^extInput:hdmi\?port=(\d+)/.exec(String(playing?.uri ?? ''));
    return { power: true, input: port ? Number(port[1]) : 0 };
  }

  async power(on: boolean) {
    await this.call('system', 'setPowerStatus', [{ status: on }]);
  }

  async input(hdmi: number) {
    await this.call('avContent', 'setPlayContent', [{ uri: `extInput:hdmi?port=${hdmi}` }]);
  }

  close() {}

  async pair(): Promise<Paired> {
    // The power status needs no key, so ask for something that does.
    const info = await this.call('system', 'getSystemInformation');
    if (!info) throw new NoAnswer();
    const mac = cleanMac(info.macAddr);
    return { secret: this.key, macs: mac ? [mac] : [], model: `Sony ${String(info.model ?? 'TV')}` };
  }
}
