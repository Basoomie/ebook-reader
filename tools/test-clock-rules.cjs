// Tests never depend on how busy the PC is (the user, 2026-12-14/15: "tests should not depend on
// how busy my PC is"; a test fails if and only if there is a bug). These lint rules refuse, in
// test files, what makes a test's answer depend on the PC's load: reading a clock to time
// something, a wait that gives up after a set time, and a check on a measured duration.
//
// What to write instead (tests/helpers in apps/storage-server):
// - wait for a condition with no deadline of its own: `until()` (wait.ts); only a hang reaches the
//   test's hang limit; never a loop of N tries with a sleep between them;
// - give the code under test long time limits (an hour) so only a real hang reaches them;
// - count what happened (calls, claims, steps) instead of timing it, or pass the time in;
// - work that must not grow too fast: `growth()` (growth.ts, CPU time at n and 8n);
// - the server never freezing: `watchMainThread()` (stall.ts, the thread's own CPU time);
// - a wait or a time limit happening: `watchWaits()` (timers.ts) sees every timer set, fires the
//   chosen ones at once or when the test says, and can move the clock the code reads.
// A test that expects a time limit to pass may set a short one (a busy PC only makes it pass
// sooner): mark that line `// eslint-disable-next-line no-restricted-syntax -- <why>`.
const now = "CallExpression[callee.object.name='Date'][callee.property.name='now']";
const DURATION = '/(Ms|ms|Seconds|seconds|Millis|millis|Duration|duration|Elapsed|elapsed)$/';
const msg = (what) =>
  `${what}: a test may not depend on how busy the PC is (tools/test-clock-rules.cjs says what to write instead).`;

module.exports = [
  {
    // A loop that counts its tries and sleeps between them gives up after tries x sleep: a
    // deadline a busy PC can reach (2026-12-21: 200 x 25 ms let a worker's first request miss its
    // 5 s, and a test failed with no bug). Wait for the thing with until() instead.
    selector: "ForStatement[update]:has(CallExpression[callee.name='setTimeout'])",
    message: msg('A loop that counts its tries and sleeps between them is a deadline')
  },
  {
    selector:
      'CallExpression[callee.name=/^(it|test|beforeAll|beforeEach|afterAll|afterEach)$/][arguments.length>=2] > Literal[value>0][value<3600000]',
    message: msg("A test limit under an hour (only a hang may reach a test's limit)")
  },
  {
    selector:
      'CallExpression[callee.object.name=/^(it|test|describe)$/][arguments.length>=2] > Literal[value>0][value<3600000]',
    message: msg("A test limit under an hour (only a hang may reach a test's limit)")
  },
  {
    // An hour is the hang limit inside a test too (a test's own limit is an hour), e.g. for vi.waitFor:
    // a heavy test took over 5 minutes on a busy PC with no bug (2026-12-21).
    selector:
      "Property[key.name='timeout'][value.type='Literal'][value.value>0][value.value<3600000]",
    message: msg('A time limit under an hour (only a hang may reach it)')
  },
  {
    selector:
      "CallExpression[callee.object.name='vi'][callee.property.name=/^(waitFor|waitUntil)$/][arguments.length<2]",
    message: msg('vi.waitFor gives up after 1 s unless given { timeout: 3_600_000 }')
  },
  {
    selector:
      "CallExpression[callee.object.name='expect'][callee.property.name='poll'][arguments.length<2]",
    message: msg('expect.poll gives up after 1 s unless given { timeout: 3_600_000 }')
  },
  {
    selector: "CallExpression[callee.object.name='performance'][callee.property.name='now']",
    message: msg('performance.now() times something')
  },
  {
    selector: "MemberExpression[object.name='process'][property.name='hrtime']",
    message: msg('process.hrtime times something')
  },
  {
    selector: "Identifier[name='monitorEventLoopDelay']",
    message: msg('An event-loop delay is wall time')
  },
  {
    selector: `BinaryExpression[operator=/^[<>]=?$/] > ${now}`,
    message: msg('Comparing Date.now() is a deadline or a timing')
  },
  {
    selector: `BinaryExpression[operator='-'][left.callee.object.name='Date'][left.callee.property.name='now'][right.type=/^(Identifier|MemberExpression)$/]`,
    message: msg('Date.now() minus a time is an elapsed time')
  },
  {
    selector: `BinaryExpression[operator='-'][right.callee.object.name='Date'][right.callee.property.name='now'][left.type=/^(Identifier|MemberExpression)$/]`,
    message: msg('A time minus Date.now() is a time left')
  },
  {
    selector: `CallExpression[callee.property.name=/^toBeLessThan(OrEqual)?$/][callee.object.callee.name='expect'][callee.object.arguments.0.property.name=${DURATION}]`,
    message: msg('A measured duration checked against a limit')
  },
  {
    selector: `CallExpression[callee.property.name=/^toBeLessThan(OrEqual)?$/][callee.object.callee.name='expect'][callee.object.arguments.0.name=${DURATION}]`,
    message: msg('A measured duration checked against a limit')
  },
  {
    selector: `Property[key.name=/([tT]imeoutSeconds|WaitSeconds|waitSeconds|[sS]tallSeconds|[lL]easeSeconds)$/]:not([key.name=/^(idle|lockWait)/])[value.type='Literal'][value.value>0][value.value<600]`,
    message: msg(
      'A time limit under 10 minutes given to the code under test (give it an hour unless the test expects it to pass)'
    )
  },
  {
    selector: `Property[key.name=/([tT]imeoutMs|WaitMs|deadlineMs|[sS]tallMs)$/]:not([key.name=/^(idle|lockWait)/])[value.type='Literal'][value.value>0][value.value<600000]`,
    message: msg(
      'A time limit under 10 minutes given to the code under test (give it an hour unless the test expects it to pass)'
    )
  },
  {
    selector: `Property[key.name=/([tT]imeoutMinutes|[sS]tallMinutes|WaitMinutes)$/]:not([key.name=/^(idle|lockWait)/])[value.type='Literal'][value.value>0][value.value<10]`,
    message: msg(
      'A time limit under 10 minutes given to the code under test (give it an hour unless the test expects it to pass)'
    )
  }
];
