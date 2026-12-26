/**
 * Season 2 Phase 12 session 5 tests: stands in for llama.cpp's server on 127.0.0.1:<port>.
 *   GET  /health          503 for the first "load-ms" ms (file in FAKE_DOCKER_STATE, default 200)
 *   POST /apply-template  { prompt }: the messages' text, one per line
 *   POST /completion      the stand-in model's answer (fake-model.cjs); "request-ms" (file)
 *                         is waited after the request is kept in requests.jsonl
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const fake = require('./fake-model.cjs');

const port = Number(process.argv[2]);
const state = process.env.FAKE_DOCKER_STATE;
const num = (file, d) => {
  const f = state && path.join(state, file);
  return f && fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : d;
};
const started = Date.now();
const loadMs = num('load-ms', 200);

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/health') {
      return Date.now() - started < loadMs
        ? send(503, { error: { message: 'Loading model' } })
        : send(200, { status: 'ok' });
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/apply-template') {
      return send(200, { prompt: body.messages.map((m) => m.content).join('\n') });
    }
    if (req.url === '/completion') {
      if (state) {
        fs.appendFileSync(
          path.join(state, 'requests.jsonl'),
          JSON.stringify({
            n_probs: body.n_probs,
            temperature: body.temperature,
            grammar: !!body.grammar,
            schema: !!body.json_schema,
            prompt: body.prompt,
          }) + '\n',
        );
      }
      // "hold-from" n: the nth request and later ones are never finished (until it is removed);
      // "hold-after": the part of the answer they get (0 to 1); once it is sent, the file
      // "held-<n>" is there. "finish-held": the held ones get the rest and end.
      const asked = fs.readFileSync(path.join(state, 'requests.jsonl'), 'utf8').trim().split('\n');
      await new Promise((r) => setTimeout(r, num('request-ms', 0)));
      const a = fake.answer({
        prompt: body.prompt,
        grammar: body.grammar,
        json_schema: body.json_schema,
      });
      // Streamed as llama.cpp does: one event per token, then the end.
      const held = asked.length >= num('hold-from', Infinity);
      const tokens = Array.from(a.content);
      const sent = held
        ? tokens.slice(0, Math.floor(tokens.length * num('hold-after', 0)))
        : tokens;
      const event = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const token = (content, i) => {
        const p = body.n_probs > 0 ? a.completion_probabilities[i] : undefined;
        event({ content, stop: false, ...(p ? { completion_probabilities: [p] } : {}) });
      };
      sent.forEach(token);
      if (held) {
        // An empty comment line (as in any event stream): its callback comes after all of it left.
        res.write(':\n\n', () => fs.writeFileSync(path.join(state, `held-${asked.length}`), ''));
        while (!fs.existsSync(path.join(state, 'finish-held'))) {
          if (res.destroyed) return;
          await new Promise((r) => setTimeout(r, 20));
        }
        tokens.slice(sent.length).forEach((content, i) => token(content, sent.length + i));
      }
      event({ content: '', stop: true, tokens_predicted: tokens.length });
      return res.end();
    }
    send(404, { error: { message: 'not found' } });
  });
});
server.listen(port, '127.0.0.1');
