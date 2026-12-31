import { afterEach, expect, test, vi } from 'vitest';
import { DeviceProblem, NoAnswer } from '../src/server/devices.ts';
import { checkGateway, InfraredTv } from '../src/server/drivers/infrared.ts';
import { isLocalAddress } from '../src/server/discover.ts';
import { cleanMac, LanTv, wakeOnLan, type Protocol } from '../src/server/drivers/lan.ts';
import { LgWebos } from '../src/server/drivers/lg.ts';
import { SamsungMdc } from '../src/server/drivers/samsung.ts';
import { Sony } from '../src/server/drivers/sony.ts';
import { fakeLg, fakeSamsung, fakeSender, fakeSony, selfSigned } from './tvs.ts';

const HOST = '127.0.0.1';
const quick = { step: 5, powerWait: 300, inputWait: 300, wake: async () => {} };
const cleanup: (() => unknown)[] = [];
const later = <T extends { close(): unknown }>(x: T): T => {
  cleanup.push(() => x.close());
  return x;
};
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** The same everyday use on every brand. */
async function everyday(tv: { power: boolean; input: number }, protocol: Protocol) {
  const driver = new LanTv(HOST, protocol, quick);
  expect(await driver.read()).toEqual({ power: true, input: 1, sure: true });
  await driver.setInput(3);
  expect(tv.input).toBe(3);
  await driver.setPower(false);
  expect(tv.power).toBe(false);
  expect(await driver.read()).toMatchObject({ power: false, input: null });
  await driver.setPower(true);
  expect(tv.power).toBe(true);
  // An app or home screen is on, but on none of the inputs.
  tv.input = 0;
  expect(await driver.read()).toEqual({ power: true, input: 0, sure: true });
}

test.each([
  ['with a certificate it signed itself', true, false],
  ['on older software', false, false],
  ['that refuses the shared test signature', true, true],
])('LG TV %s: allow it once, then control it', async (_, secure, refusesSigned) => {
  const tv = later(await fakeLg({ refusesSigned, ...(secure ? { tls: selfSigned() } : {}) }));
  const ports = secure ? { secure: tv.port, plain: 1 } : { secure: 1, plain: tv.port };
  const paired = await later(new LgWebos(HOST, null, ports)).pair();
  expect(paired).toEqual({ secret: 'key-1', macs: ['aa:bb:cc:00:11:22'], model: 'LG 55TEST' });
  await everyday(tv, later(new LgWebos(HOST, paired.secret, ports)));
});

test('LG TV: saying no on the screen, or forgetting the key, is explained', async () => {
  const strict = later(await fakeLg({ allow: false }));
  await expect(later(new LgWebos(HOST, null, { secure: 1, plain: strict.port })).pair()).rejects.toThrow("wasn't allowed");
  const tv = later(await fakeLg());
  await expect(later(new LgWebos(HOST, 'old-key', { secure: 1, plain: tv.port })).read()).rejects.toThrow('connected again in Setup');
});

test('LG TV: reconnects by itself, and older ones without a power reading still work', async () => {
  const tv = later(await fakeLg({ noPowerState: true }));
  tv.keys.add('key-1');
  const lg = later(new LgWebos(HOST, 'key-1', { secure: 1, plain: tv.port }));
  expect(await lg.read()).toEqual({ power: true, input: 1 });
  tv.drop();
  await vi.waitFor(async () => expect(await lg.read()).toEqual({ power: true, input: 1 }));
});

test('an off TV is never sent the off command, which would turn some on', async () => {
  const tv = later(await fakeLg());
  tv.keys.add('key-1');
  tv.power = false;
  await new LanTv(HOST, later(new LgWebos(HOST, 'key-1', { secure: 1, plain: tv.port })), quick).setPower(false);
  expect(tv.heard).toEqual([]);
  expect(tv.power).toBe(false);
});

test('Sony TV: works with the right key only', async () => {
  const tv = later(await fakeSony('made-up-key'));
  await expect(new Sony(HOST, 'wrong', tv.port).pair()).rejects.toThrow('Pre-Shared Key');
  const sony = new Sony(HOST, 'made-up-key', tv.port);
  expect(await sony.pair()).toEqual({ secret: 'made-up-key', macs: ['aa:bb:cc:00:11:33'], model: 'Sony FW-55TEST' });
  await everyday(tv, sony);
  expect(tv.heard).toContain('setPlayContent [{"uri":"extInput:hdmi?port=3"}]');
});

test.each([0, 1])('Samsung display with ID %i', async (id) => {
  const tv = later(await fakeSamsung({ id }));
  const paired = await new SamsungMdc(HOST, null, tv.port).pair();
  expect(paired).toMatchObject({ secret: `${id}:`, model: 'Samsung QM55TEST' });
  await everyday(tv, new SamsungMdc(HOST, paired.secret, tv.port));
  // HDMI 3, exactly as Samsung's protocol document spells it.
  expect(tv.heard).toContain(id ? 'aa1401013147' : 'aa1400013146');
}, 15_000);

test('Samsung display with a PIN: encrypted, and only with the right one', async () => {
  const tv = later(await fakeSamsung({ pin: '123456', tls: selfSigned() }));
  await expect(new SamsungMdc(HOST, '0:', tv.port).pair()).rejects.toThrow('PIN entered in Setup');
  await expect(new SamsungMdc(HOST, '0:000000', tv.port).pair()).rejects.toThrow('PIN entered again');
  const paired = await new SamsungMdc(HOST, '0:123456', tv.port).pair();
  await everyday(tv, new SamsungMdc(HOST, paired.secret, tv.port));
});

/** A TV with no network manners at all, to test the waiting and checking on its own. */
function stubborn(state: { reachable: boolean; power: boolean; input: number }) {
  const sent: string[] = [];
  const protocol: Protocol = {
    read: async () => {
      if (!state.reachable) throw new NoAnswer();
      return { power: state.power, input: state.input };
    },
    power: async (on) => void sent.push(on ? 'on' : 'off'),
    input: async (n) => void sent.push(`input ${n}`),
    close() {},
  };
  return { sent, protocol };
}

test('a sleeping TV is woken over the network', async () => {
  const state = { reachable: false, power: false, input: 1 };
  const wake = vi.fn(async () => {
    if (wake.mock.calls.length === 3) Object.assign(state, { reachable: true, power: true });
  });
  const driver = new LanTv(HOST, stubborn(state).protocol, { ...quick, asleep: true, macs: ['aa:bb:cc:00:11:22'], wake });
  await driver.setPower(true);
  expect(wake).toHaveBeenCalledTimes(3);
});

test('a TV that accepts a command and ignores it is reported, not believed', async () => {
  const { protocol } = stubborn({ reachable: true, power: true, input: 1 });
  const driver = new LanTv(HOST, protocol, quick);
  await expect(driver.setInput(2)).rejects.toThrow("didn't switch to HDMI 2");
  await expect(driver.setPower(false)).rejects.toThrow(DeviceProblem);
});

test('silence means off only after Viewpoint turned it off, and never for sure', async () => {
  const state = { reachable: false, power: true, input: 1 };
  const driver = new LanTv(HOST, stubborn(state).protocol, quick);
  await expect(driver.read()).rejects.toThrow(NoAnswer);
  await expect(driver.setPower(false)).rejects.toThrow(NoAnswer);
  state.reachable = true;
  const off = driver.setPower(false);
  state.reachable = false;
  await off;
  expect(await driver.read()).toEqual({ power: false, input: null, sure: false });
});

test('only addresses on a local network are accepted', () => {
  for (const ok of ['192.168.1.50', '10.0.0.9', '172.16.4.4']) expect(isLocalAddress(ok), ok).toBe(true);
  for (const bad of ['8.8.8.8', '127.0.0.1', '169.254.3.3', '172.32.0.1', 'tv.example.com', '192.168.1.256', '192.168.1.050', '10.1.1.1/x', '0.0.0.0', '']) {
    expect(isLocalAddress(bad), bad).toBe(false);
  }
  expect(cleanMac('AA-BB-CC-00-11-22')).toBe('aa:bb:cc:00:11:22');
  expect(cleanMac('00:00:00:00:00:00')).toBeNull();
});

test('the wake-up packet can be sent from here', async () => {
  await expect(wakeOnLan(['aa:bb:cc:00:11:22'], '192.168.255.254')).resolves.toBeUndefined();
});

test('infrared: waits for a TV to start, tries again when the sender is busy, and never guesses', async () => {
  const sender = later(await fakeSender({ busy: 1 }));
  const tv = new InfraredTv({ protocol: 'ir', host: HOST, output: 1, codes: 'roku' }, false, { port: sender.port, starting: 200 });
  const began = Date.now();
  await tv.setPower(true);
  await tv.setInput(1);
  expect(Date.now() - began).toBeGreaterThanOrEqual(195);
  expect(sender.sent).toEqual(['1:1 57e36897', '1:1 57e3847b']);
  expect(await tv.read()).toBeNull();
  await expect(tv.setInput(4)).rejects.toThrow('no infrared code for HDMI 4');
});

test('infrared: a gateway without infrared outputs is refused', async () => {
  const wrong = later(await fakeSender({ outputs: 'SERIAL' }));
  await expect(checkGateway(HOST, wrong.port)).rejects.toThrow('no infrared outputs');
  await expect(checkGateway(HOST, 1)).rejects.toThrow("didn't answer");
});
