/**
 * The way back in when the only admin loses both their phone and their recovery codes.
 * It needs access to the server itself: docker exec -u node viewpoint node src/server/reset-two-step.ts <username>
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const file = process.env.VIEWPOINT_DB ?? 'data/viewpoint.db';
const username = process.argv[2];
if (!username || !existsSync(file)) {
  console.error(username ? `There is no Viewpoint database at ${file}.` : 'Add the username, for example: reset-two-step.ts alex');
  process.exit(1);
}
const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
const user = db.prepare('SELECT id, name FROM users WHERE username = ?').get(username) as { id: string; name: string } | undefined;
if (!user) {
  console.error(`Nobody has the username ${username}.`);
  process.exit(1);
}
for (const table of ['two_step', 'recovery_codes', 'sessions']) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(user.id);
db.prepare('INSERT INTO log (at, user_id, who, what, ok) VALUES (?, NULL, ?, ?, 1)').run(Date.now(), 'Viewpoint', `Two-step sign-in for ${user.name} was reset on the server`);
db.exec('COMMIT');
db.close();
console.log(`Two-step sign-in is off for ${user.name}, and they are signed out everywhere. Their password still works.`);
