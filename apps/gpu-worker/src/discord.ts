/**
 * The Discord status (docs/design/discord-status.md): asks the server what is being read and
 * hands it to Discord's app on this PC over its local connection. A loop of its own beside the
 * jobs: whatever happens here is logged and never reaches them. Works while the worker is
 * paused and without Docker.
 */
import { randomUUID } from 'crypto';
import net from 'net';
import type { DiscordAnswer, ServerApi } from './api';
import type { Logger } from './log';

export const DISCORD_PIPE = '\\\\?\\pipe\\discord-ipc-';
/** How long the server may hold a request open (s). */
const WAIT_SECONDS = 25;
/** Between tries while Discord is closed or the server is away (ms). */
const RETRY_MS = 15_000;
/** The same book's clock is set again only when it is off by more than this. */
const START_TOLERANCE_MS = 2000;
const ANSWER_MS = 10_000;
/** No Discord answer is anywhere near this; more means it isn't Discord speaking. */
const MAX_FRAME = 1024 * 1024;

export class BadIdError extends Error {}
/** Discord answered, and refused this status: trying the same one again won't help. */
export class RefusedError extends Error {}

export interface DiscordActivityInput {
  details: string;
  state?: string;
  /** A picture's public address (Discord makes its own copy); none: the application's icon. */
  cover?: string;
  /** By this PC's clock, in whole seconds: the unit Discord documents. */
  startSeconds: number;
}

/** One connection to Discord's app for one application ID. */
export class DiscordConnection {
  private buffer = Buffer.alloc(0);
  private readonly waiting = new Map<string, (err: Error | null) => void>();
  private open = true;

  private constructor(private readonly socket: net.Socket) {
    socket.on('data', (d) => {
      try {
        this.read(d);
      } catch (err) {
        this.fail(err as Error);
      }
    });
    socket.on('error', (err) => this.fail(err));
    socket.on('close', () => this.fail(new Error('Discord closed the connection')));
  }

  get alive(): boolean {
    return this.open;
  }

  /** Null when Discord isn't open; throws BadIdError when it doesn't know the ID. */
  static async connect(
    applicationId: string,
    pipe = DISCORD_PIPE,
  ): Promise<DiscordConnection | null> {
    for (let i = 0; i < 10; i++) {
      const socket = await new Promise<net.Socket | null>((resolve) => {
        const s = net.connect(pipe + i);
        s.once('connect', () => resolve(s));
        s.once('error', () => resolve(null));
      });
      if (!socket) continue;
      const c = new DiscordConnection(socket);
      try {
        const ready = c.answer('ready');
        c.send(0, { v: 1, client_id: applicationId });
        await ready;
        return c;
      } catch (err) {
        c.close();
        throw err;
      }
    }
    return null;
  }

  async set(activity: DiscordActivityInput | null): Promise<void> {
    const nonce = randomUUID();
    const done = this.answer(nonce);
    this.send(1, {
      cmd: 'SET_ACTIVITY',
      nonce,
      args: {
        pid: process.pid,
        ...(activity && {
          activity: {
            details: activity.details,
            ...(activity.state ? { state: activity.state } : {}),
            timestamps: { start: activity.startSeconds },
            ...(activity.cover ? { assets: { large_image: activity.cover } } : {}),
            // The short line (member list) shows the title, not the app's name.
            status_display_type: 2,
          },
        }),
      },
    });
    await done;
  }

  close(): void {
    this.fail(new Error('closed'));
  }

  private answer(key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error('Discord did not answer');
        this.fail(err);
        reject(err);
      }, ANSWER_MS);
      this.waiting.set(key, (err) => {
        clearTimeout(timer);
        this.waiting.delete(key);
        if (err) reject(err);
        else resolve();
      });
    });
  }

  private send(op: number, body: unknown): void {
    if (!this.open) return;
    const json = Buffer.from(JSON.stringify(body));
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(json.length, 4);
    this.socket.write(Buffer.concat([head, json]));
  }

  private read(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.buffer.length >= 8) {
      const op = this.buffer.readInt32LE(0);
      const length = this.buffer.readInt32LE(4);
      if (length < 0 || length > MAX_FRAME) throw new Error('Not an answer from Discord');
      if (this.buffer.length < 8 + length) return;
      const m = JSON.parse(this.buffer.subarray(8, 8 + length).toString('utf8')) as {
        evt?: string | null;
        nonce?: string | null;
        code?: number;
        message?: string;
        data?: { message?: string };
      };
      this.buffer = this.buffer.subarray(8 + length);
      if (op === 3) this.send(4, m);
      else if (op === 2) {
        const text = `Discord refused: ${m.code} ${m.message}`;
        this.fail(m.code === 4000 ? new BadIdError(text) : new Error(text));
      } else if (m.evt === 'READY') this.waiting.get('ready')?.(null);
      else if (m.nonce) {
        this.waiting.get(m.nonce)?.(
          m.evt === 'ERROR' ? new RefusedError(m.data?.message ?? 'refused') : null,
        );
      }
    }
  }

  private fail(err: Error): void {
    this.open = false;
    for (const f of [...this.waiting.values()]) f(err);
    this.socket.destroy();
  }
}

export interface DiscordDeps {
  api: Pick<ServerApi, 'discordNext' | 'discordChecked'>;
  log: Logger;
  pipe?: string;
  retryMs?: number;
  waitSeconds?: number;
}

type State = 'idle' | 'shown' | 'discord_closed' | 'bad_id' | 'refused';

export class DiscordPresence {
  private stopping = false;
  private wake: (() => void) | null = null;
  private connection: DiscordConnection | null = null;
  private connectedId = '';
  /** The clock Discord shows now. */
  private clock: { details: string; startSeconds: number } | null = null;
  private state: State = 'idle';
  private lastProblem = '';

  constructor(private readonly d: DiscordDeps) {}

  /** Runs until stop(). Never throws. */
  async run(): Promise<void> {
    const retryMs = this.d.retryMs ?? RETRY_MS;
    let known: string | null = null;
    let reachedAt = Date.now();
    let expireMs = 180_000;
    while (!this.stopping) {
      try {
        const retrying = this.state === 'discord_closed';
        const lost = this.connection !== null && !this.connection.alive;
        const a: DiscordAnswer = await this.d.api.discordNext({
          // Discord closed or just gone: the same status is asked for and tried again.
          known: retrying || lost ? null : known,
          state: this.state,
          covers: true,
          wait: retrying || lost ? 0 : (this.d.waitSeconds ?? WAIT_SECONDS),
        });
        if (this.stopping) break;
        reachedAt = Date.now();
        expireMs = a.expireSeconds * 1000;
        if (a.check) await this.check(a.check);
        if (a.rev !== known || retrying || lost) {
          known = a.rev;
          await this.show(a);
          if (this.state === 'discord_closed') await this.sleep(retryMs);
        }
      } catch (err) {
        this.problem(`Discord status: ${(err as Error).message}`);
        // An unreachable server: what shows goes once a silent device would be forgotten.
        if (Date.now() - reachedAt >= expireMs) {
          this.drop();
          known = null;
        }
        await this.sleep(retryMs);
      }
    }
    this.drop();
  }

  /** Clears the status (Discord drops it with the connection). */
  stop(): void {
    this.stopping = true;
    this.drop();
    this.wake?.();
  }

  private async show(a: DiscordAnswer): Promise<void> {
    if (!a.activity) {
      this.drop();
      this.state = 'idle';
      return;
    }
    try {
      if (!this.connection?.alive || this.connectedId !== a.applicationId) {
        this.drop();
        this.connection = await DiscordConnection.connect(a.applicationId, this.d.pipe);
        this.connectedId = a.applicationId;
      }
      if (!this.connection) {
        this.state = 'discord_closed';
        return;
      }
      // Each answer's start differs a little (the timer's rounding, the network): the clock keeps
      // the one it has, or it would step by a second with every new speed.
      const start = a.activity.startedAt + (Date.now() - a.serverNow);
      const kept = this.clock;
      if (
        !kept ||
        kept.details !== a.activity.details ||
        Math.abs(start - kept.startSeconds * 1000) > START_TOLERANCE_MS
      ) {
        this.clock = { details: a.activity.details, startSeconds: Math.floor(start / 1000) };
      }
      const { details, state, cover } = a.activity;
      const status = { details, state, startSeconds: this.clock!.startSeconds };
      try {
        await this.connection.set({ ...status, cover });
      } catch (err) {
        // Never lose the status over its picture.
        if (!cover || !(err instanceof RefusedError)) throw err;
        this.d.log.info(`Discord status: shown without the cover: ${err.message}`);
        await this.connection.set(status);
      }
      this.state = 'shown';
      this.lastProblem = '';
    } catch (err) {
      this.drop();
      this.state =
        err instanceof BadIdError
          ? 'bad_id'
          : err instanceof RefusedError
            ? 'refused'
            : 'discord_closed';
      this.problem(`Discord status: ${(err as Error).message}`);
    }
  }

  /** Connects with the ID and closes: nothing is shown in Discord. */
  private async check(c: { id: string; applicationId: string }): Promise<void> {
    let result = 'failed';
    try {
      const made = await DiscordConnection.connect(c.applicationId, this.d.pipe);
      result = made ? 'ok' : 'discord_closed';
      made?.close();
    } catch (err) {
      if (err instanceof BadIdError) result = 'bad_id';
    }
    await this.d.api.discordChecked(c.id, result);
  }

  private drop(): void {
    this.clock = null;
    this.connection?.close();
    this.connection = null;
  }

  private problem(text: string): void {
    if (text === this.lastProblem) return;
    this.lastProblem = text;
    this.d.log.info(text);
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopping) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }
}
