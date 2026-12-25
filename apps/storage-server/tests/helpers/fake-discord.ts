import { randomUUID } from 'crypto';
import net from 'net';
import os from 'os';
import path from 'path';

/** A stand-in for Discord's app on its local connection, with the limits the real one has. */
export async function fakeDiscord(
  mode: 'normal' | 'garbage' | 'no pictures' = 'normal',
  at?: string,
) {
  const pipe =
    at ??
    (process.platform === 'win32'
      ? `\\\\?\\pipe\\ttsu-test-${randomUUID()}-`
      : path.join(os.tmpdir(), `ttsu-test-${randomUUID().slice(0, 8)}-`));
  const known = '123456789012345678';
  const state = {
    pipe,
    known,
    connections: 0,
    /** Every status set, in order (null: cleared, or its connection went). */
    statuses: [] as (null | {
      details: string;
      state?: string;
      timestamps: { start: number };
      status_display_type: number;
      assets?: { large_image: string };
    })[],
    now: () => state.statuses.at(-1) ?? null,
    close: async () => {},
  };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    state.connections += 1;
    sockets.add(s);
    let shown = false;
    let buffer = Buffer.alloc(0);
    const send = (op: number, body: unknown) => {
      const json = Buffer.from(JSON.stringify(body));
      const head = Buffer.alloc(8);
      head.writeInt32LE(op, 0);
      head.writeInt32LE(json.length, 4);
      s.write(Buffer.concat([head, json]));
    };
    s.on('error', () => {});
    s.on('close', () => {
      sockets.delete(s);
      if (shown) state.statuses.push(null);
    });
    s.on('data', (d) => {
      if (mode === 'garbage') {
        s.write(Buffer.from('this is not Discord at all, not at all'));
        return;
      }
      buffer = Buffer.concat([buffer, d]);
      while (buffer.length >= 8 && buffer.length >= 8 + buffer.readInt32LE(4)) {
        const op = buffer.readInt32LE(0);
        const n = buffer.readInt32LE(4);
        const m = JSON.parse(buffer.subarray(8, 8 + n).toString('utf8'));
        buffer = buffer.subarray(8 + n);
        if (op === 0) {
          if (m.client_id === known) send(1, { cmd: 'DISPATCH', evt: 'READY', data: {} });
          else send(2, { code: 4000, message: 'Invalid Client ID' });
        } else if (op === 1) {
          const a = m.args.activity ?? null;
          const bad =
            a &&
            ([a.details, a.state].some(
              (v) => v !== undefined && (v.length < 2 || v.length > 128),
            ) ||
              (mode === 'no pictures' && a.assets));
          if (!bad) {
            shown = a !== null;
            state.statuses.push(a);
          }
          send(1, {
            nonce: m.nonce,
            evt: bad ? 'ERROR' : null,
            data: bad ? { message: 'length' } : a,
          });
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(`${pipe}0`, r));
  state.close = () =>
    new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    });
  return state;
}
