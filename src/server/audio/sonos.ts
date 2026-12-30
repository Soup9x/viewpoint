import { randomBytes } from 'node:crypto';
import type { FoundSpeaker, SonosStatus } from '../../shared/types.ts';
import { getSetting, setSetting, type Db } from '../db.ts';
import { UserError } from '../errors.ts';
import { ANSWER_WITHIN, AudioError, type AudioDriver } from './driver.ts';

const LOGIN = 'https://api.sonos.com/login/v3/oauth';
const CONTROL = 'https://api.ws.sonos.com/control/api/v1';
const SETTING = 'sonos';

interface Account {
  clientId: string;
  secret: string;
  redirectUri: string;
  /** Proves that the pasted address answers the sign-in we started. */
  state: string | null;
  refreshToken: string | null;
}
interface Group {
  id: string;
  playbackState: string;
  playerIds: string[];
}
interface Player {
  id: string;
  name: string;
}

/**
 * Sonos through its official cloud Control API: https://docs.sonos.com/docs/control-sonos-players
 * Sonos's developer terms rule out local UPnP control, and its local API needs a separate agreement.
 */
export class Sonos {
  private db: Db;
  private fetch: typeof fetch;
  private access: { token: string; until: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private groups: { at: number; list: Promise<{ groups: Group[]; players: Player[] }> } | null = null;

  constructor(db: Db, fetcher: typeof fetch = fetch) {
    this.db = db;
    this.fetch = fetcher;
  }

  private account(): Account | null {
    const saved = getSetting(this.db, SETTING);
    return saved ? (JSON.parse(saved) as Account) : null;
  }

  private save(account: Account) {
    setSetting(this.db, SETTING, JSON.stringify(account));
  }

  /** Never includes the secret or tokens. */
  status(): SonosStatus {
    const a = this.account();
    return { connected: Boolean(a?.refreshToken), clientId: a?.clientId ?? '', redirectUri: a?.redirectUri ?? '' };
  }

  /** Saves the key and returns the Sonos page where the owner approves access. */
  start(input: { clientId: string; secret: string; redirectUri: string }): string {
    const state = randomBytes(16).toString('hex');
    this.forget();
    this.save({ ...input, state, refreshToken: null });
    const query = new URLSearchParams({
      client_id: input.clientId,
      response_type: 'code',
      state,
      scope: 'playback-control-all',
      redirect_uri: input.redirectUri,
    });
    return `${LOGIN}?${query}`;
  }

  /** Takes the address Sonos sent the browser to, which carries a one-time code. */
  async finish(pasted: string) {
    const account = this.account();
    const query = URL.canParse(pasted) ? new URL(pasted).searchParams : null;
    const code = query?.get('code');
    if (!account?.state || !code || query?.get('state') !== account.state) {
      throw new UserError(400, 'invalid', "That address isn't from this sign-in. Start again, then copy the whole address.");
    }
    let refreshToken: string;
    try {
      refreshToken = await this.token(account, { grant_type: 'authorization_code', code, redirect_uri: account.redirectUri });
    } catch {
      throw new UserError(502, 'sonos', "Sonos didn't accept that. Check the key and secret, then start again.");
    }
    this.save({ ...account, state: null, refreshToken });
  }

  disconnect() {
    this.forget();
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(SETTING);
  }

  private forget() {
    this.access = null;
    this.refreshing = null;
    this.groups = null;
  }

  /** Swaps a code or refresh token for an access token. Returns the refresh token to keep. */
  private async token(account: Account, body: Record<string, string>): Promise<string> {
    const res = await this.fetch(`${LOGIN}/access`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
        authorization: `Basic ${Buffer.from(`${account.clientId}:${account.secret}`).toString('base64')}`,
      },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(ANSWER_WITHIN * 2),
    });
    if (res.status === 400 || res.status === 401) throw new AudioError('Sonos needs to be connected again');
    if (!res.ok) throw new Error(`Sonos sign-in answered ${res.status}`);
    const data = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
    this.access = { token: data.access_token, until: Date.now() + (data.expires_in - 300) * 1000 };
    return data.refresh_token;
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.until > Date.now()) return this.access.token;
    // Several speakers can need this at once, so they share one refresh.
    this.refreshing ??= (async () => {
      const account = this.account();
      if (!account?.refreshToken) throw new AudioError("Sonos isn't connected yet");
      const refreshToken = await this.token(account, { grant_type: 'refresh_token', refresh_token: account.refreshToken });
      if (refreshToken && refreshToken !== account.refreshToken) this.save({ ...account, refreshToken });
      return this.access!.token;
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async call<T>(path: string, body?: object, retry = true): Promise<T> {
    const token = await this.accessToken();
    const res = await this.fetch(`${CONTROL}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        'X-Sonos-Api-Key': this.account()?.clientId ?? '',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(ANSWER_WITHIN * 2),
    });
    if (res.status === 401 && retry) {
      if (this.access?.token === token) this.access = null;
      return this.call(path, body, false);
    }
    if (res.status === 429) throw new AudioError('Sonos asked Viewpoint to slow down. Try again in a minute');
    if (!res.ok) throw new Error(`Sonos answered ${res.status}`);
    return (await res.json().catch(() => ({}))) as T;
  }

  /** Every group and player. Shared briefly, so checking ten speakers doesn't ask ten times. */
  private everything(fresh = false) {
    if (!fresh && this.groups && Date.now() - this.groups.at < 5000) return this.groups.list;
    const list = (async () => {
      const { households } = await this.call<{ households: { id: string }[] }>('/households');
      const all = await Promise.all(
        households.map((h) => this.call<{ groups: Group[]; players: Player[] }>(`/households/${encodeURIComponent(h.id)}/groups`)),
      );
      return { groups: all.flatMap((x) => x.groups), players: all.flatMap((x) => x.players) };
    })();
    this.groups = { at: Date.now(), list };
    list.catch(() => {
      if (this.groups?.list === list) this.groups = null;
    });
    return list;
  }

  async find(): Promise<FoundSpeaker[]> {
    return (await this.everything(true)).players.map((p) => ({ ref: p.id, name: p.name }));
  }

  driver(playerId: string): AudioDriver {
    const player = `/players/${encodeURIComponent(playerId)}/playerVolume`;
    // Groups change whenever someone regroups in the Sonos app, so look it up each time.
    const group = async (fresh = false) => {
      const found = (await this.everything(fresh)).groups.find((g) => g.playerIds.includes(playerId));
      if (!found) throw new Error('That Sonos player is gone');
      return found;
    };
    return {
      read: async () => {
        const [v, g] = await Promise.all([this.call<{ volume: number; muted: boolean; fixed: boolean }>(player), group()]);
        if (typeof v.volume !== 'number') throw new Error('Unexpected Sonos volume');
        return {
          volume: v.fixed ? null : v.volume,
          muted: v.muted,
          playing: g.playbackState === 'PLAYBACK_STATE_PLAYING' || g.playbackState === 'PLAYBACK_STATE_BUFFERING',
        };
      },
      setVolume: async (volume) => {
        await this.call(player, { volume });
      },
      setMuted: async (muted) => {
        await this.call(`${player}/mute`, { muted });
      },
      setPlaying: async (playing) => {
        const { id } = await group(true);
        await this.call(`/groups/${encodeURIComponent(id)}/playback/${playing ? 'play' : 'pause'}`, {});
        this.groups = null;
      },
    };
  }
}
