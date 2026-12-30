/** One launcher and one worker on the PC, and neither inside the Claude app (1.13.0). */
import { createHash } from 'crypto';
import net from 'net';
import os from 'os';
import path from 'path';

/**
 * Takes a name that only one process on the PC can hold; false: another has it. Windows
 * frees it however that process ends, so nothing is left behind as a lock file would be.
 */
export function takeName(what: string, workDir: string): Promise<boolean> {
  const of = `${what} ${path.resolve(workDir)}`.toLowerCase();
  const name = `ttsu-${createHash('sha1').update(of).digest('hex').slice(0, 16)}`;
  const at = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), name);
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', (err: NodeJS.ErrnoException) =>
      err.code === 'EADDRINUSE' || err.code === 'EACCES' ? resolve(false) : reject(err),
    );
    server.listen(at, () => {
      server.unref();
      resolve(true);
    });
  });
}

/** Claude Code marks what its sessions start; such programs end with the Claude app. */
export const startedByClaude = (env: NodeJS.ProcessEnv = process.env) => env.CLAUDECODE === '1';
