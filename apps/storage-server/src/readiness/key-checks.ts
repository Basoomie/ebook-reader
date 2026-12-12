import type Database from 'better-sqlite3';

/*
 * The last read-only Check of each stored key (Settings › Setup, 2026-12-12: every stored key
 * gets a read-only Check). A Check only reads: it signs in or asks who the key belongs to, and
 * never sends a message, writes or spends. The result is kept with the key's own save time, so a
 * key saved again counts as unchecked until it is checked again.
 *
 * The AI keys keep theirs in ai_model_checks (Settings › AI › Check models); every other stored
 * key keeps it here, by the name in readiness/registry.ts CREDENTIALS.
 */

export interface CheckResult {
  ok: boolean;
  /** What the check found, in plain words (never the key itself). */
  message: string;
}

export interface KeyCheckState {
  passed: boolean;
  message: string;
  checkedAt: number;
}

export class KeyChecks {
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
  ) {}

  record(name: string, keyUpdatedAt: number, result: CheckResult): KeyCheckState {
    const checkedAt = this.now();
    this.db
      .prepare(
        `INSERT INTO key_checks (name, key_updated_at, passed, message, checked_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET key_updated_at = excluded.key_updated_at,
           passed = excluded.passed, message = excluded.message, checked_at = excluded.checked_at`,
      )
      .run(name, keyUpdatedAt, result.ok ? 1 : 0, result.message.slice(0, 500), checkedAt);
    return { passed: result.ok, message: result.message.slice(0, 500), checkedAt };
  }

  /** The last check of the key saved at `keyUpdatedAt`; null when this key was never checked. */
  state(name: string, keyUpdatedAt: number | null): KeyCheckState | null {
    if (keyUpdatedAt === null) return null;
    const r = this.db
      .prepare('SELECT key_updated_at, passed, message, checked_at FROM key_checks WHERE name = ?')
      .get(name) as
      | { key_updated_at: number; passed: number; message: string; checked_at: number }
      | undefined;
    if (!r || r.key_updated_at !== keyUpdatedAt) return null;
    return { passed: r.passed === 1, message: r.message, checkedAt: r.checked_at };
  }

  forget(name: string): void {
    this.db.prepare('DELETE FROM key_checks WHERE name = ?').run(name);
  }
}

/** A check that took too long or couldn't connect, in plain words. */
export function unreachable(service: string, err: unknown, timeoutMs: number): CheckResult {
  const name = (err as Error)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return {
      ok: false,
      message: `${service} did not answer within ${Math.round(timeoutMs / 1000)} s.`,
    };
  }
  return {
    ok: false,
    message: `${service} could not be reached (no connection, or the address is wrong).`,
  };
}
