import type { BoxKind, Brand, Control, FixtureKind, PresetItem } from '../shared/types.ts';
import { PLAN, ROLE_TEMPLATES } from '../shared/types.ts';
import { seedRoles, type Auth } from './auth.ts';
import { newId, openDb, setSetting, tx, type Db } from './db.ts';

/** An empty floor plan still needs one room to put TVs in. */
export function firstRoom(db: Db) {
  db.prepare('INSERT INTO areas VALUES (?, ?, 0, 0, ?, ?)').run(newId('a'), 'Main bar', PLAN.w, PLAN.h);
}

type Tv = [name: string, brand: Brand, control: 'network' | 'ir'];

/**
 * A made-up bar with 20 TVs: 16 on their own and 4 sharing one feed.
 * Names, positions, brands and sources are placeholders. Only the demo uses it, but real
 * installs began with it until January 2027, so `sampleLeft` still has to recognize it there.
 */
function seedSite(db: Db) {
  const areas: [string, string, number, number, number, number][] = [
    ['main-bar', 'Main bar', 0, 0, 62, 38],
    ['game-room', 'Game room', 64, 0, 36, 38],
    ['dining', 'Dining room', 0, 40, 62, 32],
    ['patio', 'Patio', 64, 40, 36, 32],
  ];
  const singles: [id: string, name: string, area: string, x: number, y: number, tv: Tv, boxes: BoxKind[], active: number, content: string | null, on: boolean][] = [
    ['bar-1', 'Bar 1', 'main-bar', 3, 6, ['TV', 'LG', 'network'], ['directv', 'everpass', 'roku'], 0, 'ch:206', true],
    ['bar-2', 'Bar 2', 'main-bar', 17.5, 6, ['TV', 'LG', 'network'], ['directv', 'everpass'], 0, 'ch:219', true],
    ['bar-3', 'Bar 3', 'main-bar', 32, 6, ['TV', 'Samsung', 'network'], ['directv', 'everpass'], 0, 'ch:209', true],
    ['bar-4', 'Bar 4', 'main-bar', 46.5, 6, ['TV', 'Samsung', 'ir'], ['directv', 'everpass', 'roku'], 0, 'ch:216', true],
    ['bar-5', 'Bar 5', 'main-bar', 3, 22, ['TV', 'LG', 'network'], ['directv', 'everpass'], 0, 'ch:212', true],
    ['bar-6', 'Bar 6', 'main-bar', 46.5, 22, ['TV', 'Hisense', 'network'], ['directv', 'everpass'], 0, 'ch:215', true],
    ['game-1', 'Game room 1', 'game-room', 67.5, 6, ['TV', 'Samsung', 'network'], ['directv', 'everpass'], 0, 'ch:220', true],
    ['game-2', 'Game room 2', 'game-room', 83.5, 6, ['TV', 'Hisense', 'ir'], ['directv', 'roku'], 1, null, true],
    ['game-3', 'Game room 3', 'game-room', 67.5, 22, ['TV', 'LG', 'network'], ['directv', 'everpass'], 0, 'ch:206', true],
    ['game-4', 'Game room 4', 'game-room', 83.5, 22, ['TV', 'LG', 'network'], ['directv', 'everpass'], 0, 'ch:218', false],
    ['dining-1', 'Dining 1', 'dining', 3, 49, ['TV', 'Samsung', 'network'], ['directv', 'everpass'], 0, 'ch:202', true],
    ['dining-2', 'Dining 2', 'dining', 17.5, 49, ['TV', 'LG', 'network'], ['directv'], 0, 'ch:362', true],
    ['dining-3', 'Dining 3', 'dining', 32, 49, ['TV', 'Hisense', 'network'], ['directv', 'everpass'], 0, 'ch:231', true],
    ['dining-4', 'Dining 4', 'dining', 46.5, 49, ['TV', 'Samsung', 'network'], ['directv', 'roku'], 0, 'ch:278', false],
    ['patio-1', 'Patio 1', 'patio', 67.5, 49, ['TV', 'LG', 'network'], ['directv', 'everpass'], 0, 'ch:206', false],
    ['patio-2', 'Patio 2', 'patio', 83.5, 49, ['TV', 'Hisense', 'network'], ['directv', 'everpass'], 0, 'ch:219', false],
  ];
  const boxControl: Record<BoxKind, Control> = { directv: 'network', everpass: 'cloud', roku: 'ir' };

  tx(db, () => {
    const addArea = db.prepare('INSERT INTO areas VALUES (?, ?, ?, ?, ?, ?)');
    for (const a of areas) addArea.run(...a);
    const fixtures: [FixtureKind, string, number, number, number, number][] = [
      ['bar', 'Bar counter', 14, 17.5, 34, 3.5],
      ['door', 'Entrance', 24, 37, 10, 1.5],
      ['table', 'Pool table', 74, 17.5, 14, 3.5],
      ['table', '', 5, 62, 7, 5], ['table', '', 19.5, 62, 7, 5], ['table', '', 34, 62, 7, 5],
      ['text', 'Kitchen', 47, 65, 12, 3],
      ['round', '', 70, 62, 5, 5], ['round', '', 79.5, 62, 5, 5], ['round', '', 89, 62, 5, 5],
    ];
    const addFixture = db.prepare('INSERT INTO fixtures VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    fixtures.forEach((f, i) => addFixture.run(`fixture-${i + 1}`, ...f, i));
    const addScreen = db.prepare('INSERT INTO screens VALUES (?, ?, ?, ?, ?, ?, ?)');
    const addTv = db.prepare('INSERT INTO tvs VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const addBox = db.prepare('INSERT INTO boxes VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [id, name, area, x, y, [tvName, brand, control], kinds, active, content, on] of singles) {
      addScreen.run(id, name, area, x, y, 'single', 0);
      addTv.run(`${id}-tv`, id, tvName, brand, control, on ? 1 : 0, active + 1, 0);
      kinds.forEach((kind, i) =>
        addBox.run(`${id}-${kind}`, id, kind, i + 1, boxControl[kind], kind === 'directv' ? (content ?? 'ch:206') : null, i),
      );
    }
    addScreen.run('big-four', 'Big Four', 'main-bar', 17.5, 22, 'group', 1);
    for (let i = 1; i <= 4; i++) addTv.run(`big-four-tv${i}`, 'big-four', `TV ${i}`, 'LG', 'network', 1, 1, i);
    (['directv', 'everpass', 'roku'] as const).forEach((kind, i) =>
      addBox.run(`big-four-${kind}`, 'big-four', kind, i + 1, boxControl[kind], kind === 'directv' ? 'ch:206' : null, i),
    );

    const everyone = [...singles.map((s) => s[0]), 'big-four'];
    const tvsOf = (id: string) => (id === 'big-four' ? [1, 2, 3, 4].map((i) => `big-four-tv${i}`) : [`${id}-tv`]);
    const item = (screenId: string, contentId: string): PresetItem => ({
      screenId,
      on: tvsOf(screenId),
      boxId: `${screenId}-directv`,
      contentId,
    });
    const hasEverpass = (id: string) => id === 'big-four' || singles.some((s) => s[0] === id && s[6].includes('everpass'));
    const presets: [string, PresetItem[]][] = [
      ['Opening', everyone.map((id) => item(id, id.startsWith('dining') ? 'ch:202' : 'ch:206'))],
      ['Football Sunday', everyone.map((id, i) => (i % 2 && hasEverpass(id) ? { ...item(id, ''), boxId: `${id}-everpass`, contentId: null } : item(id, 'ch:212')))],
      ['Family dinner', everyone.filter((id) => id.startsWith('dining')).map((id, i) => item(id, i % 2 ? 'ch:278' : 'ch:231'))],
      ['Closing', everyone.map((screenId) => ({ screenId, on: [], boxId: null, contentId: null }))],
    ];
    const addPreset = db.prepare('INSERT INTO presets (id, name, items, sort) VALUES (?, ?, ?, ?)');
    presets.forEach(([name, items], i) => addPreset.run(`preset-${i + 1}`, name, JSON.stringify(items), i));
  });
}

/** What's left of the made-up bar in a real install: only parts that are exactly as they came. */
export function sampleLeft(db: Db) {
  const original = openDb(':memory:');
  seedSite(original);
  const untouched = <T extends { id: string }>(sql: string) => {
    const rows = (from: Db) => from.prepare(sql).all() as unknown as T[];
    const known = new Set(rows(original).map((r) => JSON.stringify(r)));
    return rows(db).filter((r) => known.has(JSON.stringify(r)));
  };
  // A connected TV is never part of it. What a TV was last doing doesn't count as a change.
  const parts = (table: string, columns: string) =>
    `(SELECT group_concat(${columns}, '/') FROM (SELECT * FROM ${table} WHERE screen_id = s.id ORDER BY id))`;
  const screens = untouched<{ id: string; name: string }>(
    `SELECT s.*, ${parts('tvs', "id || '|' || name || '|' || brand || '|' || control")} AS tvs,
       ${parts('boxes', "id || '|' || kind || '|' || input || '|' || control")} AS boxes,
       (SELECT COUNT(*) FROM tvs t WHERE t.screen_id = s.id AND (t.id IN (SELECT tv_id FROM tv_links) OR t.id IN (SELECT tv_id FROM ir_links))) AS links
     FROM screens s ORDER BY s.y, s.x`,
  );
  const fixtures = untouched<{ id: string }>('SELECT id, kind, label, x, y, w, h FROM fixtures');
  const presets = untouched<{ id: string; name: string }>('SELECT id, name, items, sound FROM presets ORDER BY sort');
  const areas = untouched<{ id: string; name: string }>('SELECT * FROM areas');
  original.close();
  // A schedule runs this one, so someone chose it.
  const scheduled = new Set((db.prepare('SELECT preset_id FROM schedules').all() as { preset_id: string | null }[]).map((r) => r.preset_id));
  return { screens, fixtures, presets: presets.filter((p) => !scheduled.has(p.id)), areas };
}

/** Takes out what's left of the made-up bar, and nothing anyone added or changed. */
export function removeSample(db: Db) {
  tx(db, () => {
    const { screens, fixtures, presets, areas } = sampleLeft(db);
    for (const [table, rows] of [['screens', screens], ['fixtures', fixtures], ['presets', presets]] as const) {
      const remove = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
      for (const { id } of rows) remove.run(id);
    }
    // A room goes only when nothing refers to it any more.
    const people = db.prepare('SELECT area_ids FROM users').all() as { area_ids: string }[];
    const inUse = new Set([
      ...people.flatMap((p) => JSON.parse(p.area_ids) as string[]),
      ...(db.prepare('SELECT area_id FROM screens UNION SELECT area_id FROM audio_zones').all() as { area_id: string | null }[]).map((r) => r.area_id),
    ]);
    for (const { id } of areas) if (!inUse.has(id)) db.prepare('DELETE FROM areas WHERE id = ?').run(id);
    if (!db.prepare('SELECT 1 FROM areas LIMIT 1').get()) firstRoom(db);
  });
}

export const DEMO_PASSWORD = 'viewpoint-demo';
export const DEMO_PIN = '2468';

export async function seedDemo(db: Db, auth: Auth) {
  seedRoles(db);
  const addRole = db.prepare('INSERT INTO roles VALUES (?, ?, ?, ?, ?, 0)');
  for (const r of ROLE_TEMPLATES) addRole.run(r.id, r.name, r.rank, JSON.stringify(r.permissions), r.areaScoped ? 1 : 0);
  setSetting(db, 'siteName', 'Demo bar');
  seedSite(db);
  const addZone = db.prepare('INSERT INTO audio_zones (id, name, kind, area_id, address, ref, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
  addZone.run('sound-bar', 'Main bar speakers', 'bluos', 'main-bar', '', '', 1);
  addZone.run('sound-dining', 'Dining room speakers', 'sonos', 'dining', '', '', 2);
  addZone.run('sound-patio', 'Patio speakers', 'heos', 'patio', '', '', 3);
  const people = [
    { name: 'Alex Admin', username: 'admin', roleId: 'admin' },
    { name: 'Morgan Manager', username: 'manager', roleId: 'manager' },
    { name: 'Sam Shift', username: 'shift', roleId: 'shift-lead' },
    { name: 'Dee Dining', username: 'staff', roleId: 'staff', areaIds: ['dining'] },
  ];
  await Promise.all(people.map((p) => auth.createUser({ ...p, password: DEMO_PASSWORD, pin: DEMO_PIN })));
}
