/** Tells Docker whether Viewpoint answers, checking its certificate like any other visitor. */
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { dirname, join } from 'node:path';

const file = join(dirname(process.env.VIEWPOINT_DB ?? 'data/viewpoint.db'), 'keys', 'authority.pem');
const ca = new X509Certificate(readFileSync(file)).toString();
get({ host: 'localhost', port: process.env.PORT ?? 8080, path: '/api/session', ca, timeout: 4000 }, (res) => process.exit(res.statusCode === 200 ? 0 : 1))
  .on('timeout', () => process.exit(1))
  .on('error', () => process.exit(1));
