/**
 * The Hardcover token (2026-12-08, design goodreads-hardcover.md part C), stored like the AI keys:
 * AES-256-GCM in ttsu.db hardcover_secrets, the key in its own file beside it
 * (DB_DIR/hardcover-secrets.key, mode 0600), so a copy of ttsu.db alone reveals nothing. The
 * browser can only write it and learn whether one is set and its last four characters; it is
 * never shown again and never logged. A lost key file makes it unreadable (paste it again).
 */
import type Database from 'better-sqlite3';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';

export const HARDCOVER_KEY_FILE = 'hardcover-secrets.key';
const NAME = 'token';
export const MAX_TOKEN_LENGTH = 4096;

export interface TokenInfo {
  set: boolean;
  /** The last four characters (none for a value under 12 characters). */
  hint: string | null;
  updatedAt: number | null;
  /** Stored, but the key file is missing or another one: paste it again. */
  unreadable?: boolean;
}

/** Reads the token (tests give their own). */
export interface TokenReader {
  read(): string | null;
}

/** "Bearer abc", "abc" and a pasted header line all become the bare token. */
export function bareToken(value: string): string {
  return value
    .trim()
    .replace(/^authorization\s*:\s*/i, '')
    .replace(/^bearer\s+/i, '')
    .trim();
}

export class HardcoverTokenStore implements TokenReader {
  private readonly keyPath: string;
  private cachedKey: Buffer | null = null;

  constructor(
    private readonly db: Database.Database,
    dbDir: string,
  ) {
    this.keyPath = path.join(dbDir, HARDCOVER_KEY_FILE);
  }

  private key(create: boolean): Buffer | null {
    if (this.cachedKey) return this.cachedKey;
    try {
      const key = fs.readFileSync(this.keyPath);
      if (key.length === 32) return (this.cachedKey = key);
      return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || !create) return null;
    }
    const key = randomBytes(32);
    try {
      fs.writeFileSync(this.keyPath, key, { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return this.key(false);
      throw err;
    }
    return (this.cachedKey = key);
  }

  put(value: string, now = Date.now()): TokenInfo {
    if (typeof value !== 'string') throw new Error('The token must be text');
    const token = bareToken(value);
    if (!token) throw new Error('The token must not be empty');
    if (token.length > MAX_TOKEN_LENGTH) throw new Error('The token is too long');
    if (/\s/.test(token)) throw new Error('The token has spaces in it: paste it again');
    const key = this.key(true);
    if (!key) throw new Error('The key file for the Hardcover token is unusable');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(NAME, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const hint = token.length < 12 ? null : token.slice(-4);
    this.db
      .prepare(
        `INSERT INTO hardcover_secrets (name, ciphertext, nonce, tag, hint, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, nonce = excluded.nonce,
           tag = excluded.tag, hint = excluded.hint, updated_at = excluded.updated_at`,
      )
      .run(NAME, ciphertext, nonce, tag, hint, now);
    return { set: true, hint, updatedAt: now };
  }

  remove(): void {
    this.db.prepare('DELETE FROM hardcover_secrets WHERE name = ?').run(NAME);
  }

  info(): TokenInfo {
    const r = this.db
      .prepare('SELECT hint, updated_at FROM hardcover_secrets WHERE name = ?')
      .get(NAME) as { hint: string | null; updated_at: number } | undefined;
    if (!r) return { set: false, hint: null, updatedAt: null };
    return this.read() !== null
      ? { set: true, hint: r.hint, updatedAt: r.updated_at }
      : { set: false, hint: null, updatedAt: null, unreadable: true };
  }

  /** The plain token, for the server's own requests. null when unset or unreadable. */
  read(): string | null {
    const row = this.db
      .prepare('SELECT ciphertext, nonce, tag FROM hardcover_secrets WHERE name = ?')
      .get(NAME) as { ciphertext: Buffer; nonce: Buffer; tag: Buffer } | undefined;
    if (!row) return null;
    const key = this.key(false);
    if (!key) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, row.nonce);
      decipher.setAAD(Buffer.from(NAME, 'utf8'));
      decipher.setAuthTag(row.tag);
      return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
