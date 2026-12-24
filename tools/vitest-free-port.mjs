// Loaded into every worker of the storage server's tests (vitest.config.ts).
//
// Asked for "any free port", Windows sometimes answers ENOBUFS ("no buffer space available")
// although thousands are free: when its next pick, which follows the last one, is a port another
// program has a connection on. On 2026-12-23 a program held 65534 from 16:55, every pick
// after 65533 failed, and pushes with every test right were refused three times (proven by
// opening 38,000 ports one by one: 3 errors, each right after 65533). A test must never fail
// because of what else the PC does (the user, 2026-12-14), so the socket asks again, as the next
// pick is another port. Any other error, and one that stays, is passed on as it is.

if (process.platform === 'win32') {
  const { TCP } = process.binding('tcp_wrap');
  const { UV_ENOBUFS } = process.binding('uv');
  for (const name of ['bind', 'bind6', 'listen', 'connect', 'connect6']) {
    const original = TCP.prototype[name];
    TCP.prototype[name] = function askAgain(...args) {
      let err = original.apply(this, args);
      for (let i = 0; err === UV_ENOBUFS && i < 5; i++) err = original.apply(this, args);
      return err;
    };
  }
}
