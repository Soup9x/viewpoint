import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Encrypts small secrets before they go in the database, so a copied database alone doesn't give them away. */
export class Vault {
  private key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The secret key file is damaged.');
    this.key = key;
  }

  /** `owner` ties the secret to one person or device, so it can't be moved to another row. */
  seal(secret: Buffer, owner: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv).setAAD(Buffer.from(owner));
    const body = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  open(sealed: string, owner: string): Buffer {
    const all = Buffer.from(sealed, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', this.key, all.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(owner))
      .setAuthTag(all.subarray(12, 28));
    return Buffer.concat([cipher.update(all.subarray(28)), cipher.final()]);
  }
}

/** Uses the key file in `dir`, making it the first time. */
export function openVault(dir: string): Vault {
  const file = join(dir, 'secrets.key');
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  return new Vault(Buffer.from(readFileSync(file, 'utf8').trim(), 'base64'));
}
