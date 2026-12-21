import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createAppServer } from '../server.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function startMockOllama() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const send = (status, data) => {
        const text = JSON.stringify(data);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(text);
      };
      if (req.url === '/api/tags') return send(200, { models: [{ name: 'qwen3-abliterated:8b' }, { name: 'dolphin3:8b' }, { name: 'nomic-embed-text:latest' }] });
      if (req.url === '/api/chat') {
        const parsed = JSON.parse(body || '{}');
        seen.push(parsed);
        if (parsed.model === 'missing:1b') return send(404, { error: 'model "missing:1b" not found, try pulling it first' });
        if (parsed.stream === true) {
          if (parsed.model === 'stream-fail:1b') {
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
            res.end(JSON.stringify({ error: 'stream broke' }) + '\n');
            return;
          }
          if (parsed.model === 'reasoning-only:1b') {
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
            res.write(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: '', reasoning: 'Reasoning step. ' }, done: false }) + '\n');
            res.write(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: '', reasoning_content: 'More reasoning.' }, done: false }) + '\n');
            res.end(JSON.stringify({ model: parsed.model, done: true }) + '\n');
            return;
          }
          if (parsed.model === 'empty-stream:1b') {
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
            res.end(JSON.stringify({ model: parsed.model, done: true }) + '\n');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: '', thinking: 'Step one. ' }, done: false }) + '\n');
          res.write(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: '', thinking: 'Step two.' }, done: false }) + '\n');
          res.write(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: '{"say":"hello","workers":{"farm":2,"lumber":2,"quarry":0},"build":"none","offer":null}' }, done: false }) + '\n');
          res.end(JSON.stringify({ model: parsed.model, done: true, done_reason: 'stop' }) + '\n');
          return;
        }
        if (parsed.model === 'empty:1b') return send(200, { message: { role: 'assistant', content: '' } });
        if (parsed.model === 'reasoning:1b') return send(200, { message: { role: 'assistant', content: '', thinking: 'I think {"say":"from thinking"}' } });
        if (parsed.model === 'broken:1b') return send(500, { error: 'boom' });
        return send(200, { model: parsed.model, message: { role: 'assistant', content: '{"say":"hello","workers":{"farm":2,"lumber":2,"quarry":0},"build":"none","offer":null}' } });
      }
      send(404, { error: 'not found' });
    });
  });
  const port = await listen(server);
  return { server, port, seen };
}

test('server proxies Ollama tags, chat and model errors', async (t) => {
  const mock = await startMockOllama();
  const appServer = createAppServer({ ollamaUrl: `http://127.0.0.1:${mock.port}`, chatTimeoutMs: 5000 });
  const port = await listen(appServer);
  t.after(async () => { await close(appServer); await close(mock.server); });
  const base = `http://127.0.0.1:${port}`;

  const tags = await (await fetch(`${base}/api/ollama/tags`)).json();
  assert.equal(tags.ok, true);
  assert.deepEqual(tags.models, ['qwen3-abliterated:8b', 'dolphin3:8b', 'nomic-embed-text:latest']);

  const payload = {
    model: 'qwen3-abliterated:8b',
    think: false,
    messages: [{ role: 'system', content: 'Answer in JSON.' }, { role: 'user', content: 'Turn 1' }],
  };
  const chat = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })).json();
  assert.equal(chat.ok, true);
  assert.match(chat.content, /"say":"hello"/);
  assert.equal(mock.seen.length, 1);
  assert.equal(mock.seen[0].stream, false);
  assert.equal(mock.seen[0].format, 'json');
  assert.equal(mock.seen[0].think, false);
  assert.equal(mock.seen[0].model, 'qwen3-abliterated:8b');
  assert.equal(mock.seen[0].options.temperature, 0.6);
  assert.equal(mock.seen[0].options.num_predict, 400);
  assert.deepEqual(mock.seen[0].options.num_ctx, 2048);

  // Dolphin does not request the Qwen-only "think" flag.
  const dolphin = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'dolphin3:8b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(dolphin.ok, true);
  assert.equal('think' in mock.seen[1], false);

  const missing = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'missing:1b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'model_missing');
  assert.match(missing.error, /not installed/);

  const empty = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'empty:1b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'empty');
  assert.equal(empty.error, 'The model gave no answer.');

  // A model that puts its words only in the reasoning field is not an empty reply.
  const reasoningChat = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'reasoning:1b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(reasoningChat.ok, true);
  assert.match(reasoningChat.content, /from thinking/);

  const broken = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'broken:1b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'ollama');

  // Streaming proxy: forwards thinking and content as Server-Sent Events.
  const streamRes = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3-abliterated:8b', think: true, messages: [{ role: 'user', content: 'Go' }] }),
  });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.headers.get('content-type'), /text\/event-stream/);
  const streamBody = await streamRes.text();
  assert.ok(streamBody.includes('"type":"thinking","text":"Step one. "'));
  assert.ok(streamBody.includes('"type":"thinking","text":"Step two."'));
  assert.ok(streamBody.includes('"type":"content","text":"{\\"say\\":\\"hello\\"'));
  assert.ok(streamBody.includes('"type":"done","reason":"stop"'), 'the finish reason is forwarded so a cut-off answer can be spotted');
  const qwenStreamCall = mock.seen.at(-1);
  assert.equal(qwenStreamCall.stream, true);
  assert.equal(qwenStreamCall.think, true);
  assert.equal(qwenStreamCall.format, 'json');
  assert.equal(qwenStreamCall.options.num_predict, 4096, 'thinking models get room for reasoning and the JSON answer');
  assert.equal(qwenStreamCall.options.num_ctx, 8192);

  // Non-thinking models stream raw prose + JSON, so no JSON-only format flag and more room to write.
  const rawRes = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'dolphin3:8b', jsonMode: false, messages: [{ role: 'user', content: 'Go' }] }),
  });
  await rawRes.text();
  const rawCall = mock.seen.at(-1);
  assert.equal(rawCall.stream, true);
  assert.equal('format' in rawCall, false);
  assert.equal('think' in rawCall, false);
  assert.equal(rawCall.options.num_ctx, 4096);
  assert.equal(rawCall.options.num_predict, 900);

  // Reasoning fields other than message.thinking are forwarded as thinking, and a reasoning-only
  // stream is not treated as an empty reply by the server.
  const reasoningRes = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'reasoning-only:1b', jsonMode: false, messages: [{ role: 'user', content: 'Go' }] }),
  });
  const reasoningBody = await reasoningRes.text();
  assert.ok(reasoningBody.includes('"type":"thinking","text":"Reasoning step. "'));
  assert.ok(reasoningBody.includes('"type":"thinking","text":"More reasoning."'));
  assert.ok(!reasoningBody.includes('"type":"error"'));

  const emptyStreamRes = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'empty-stream:1b', messages: [{ role: 'user', content: 'Go' }] }),
  });
  const emptyStreamBody = await emptyStreamRes.text();
  assert.ok(emptyStreamBody.includes('"type":"error","code":"empty","error":"The model gave no answer."'));
  assert.ok(!emptyStreamBody.includes('returned an empty reply'));

  const streamErr = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'stream-fail:1b', messages: [{ role: 'user', content: 'Go' }] }),
  });
  const streamErrBody = await streamErr.text();
  assert.ok(streamErrBody.includes('"type":"error"'));
  assert.ok(streamErrBody.includes('stream broke'));

  const missingStream = await fetch(`${base}/api/ollama/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'missing:1b', messages: [{ role: 'user', content: 'Go' }] }),
  });
  const missingStreamData = await missingStream.json();
  assert.equal(missingStreamData.ok, false);
  assert.equal(missingStreamData.code, 'model_missing');
});

test('server validates chat input and serves only files in public', async (t) => {
  const mock = await startMockOllama();
  const appServer = createAppServer({ ollamaUrl: `http://127.0.0.1:${mock.port}` });
  const port = await listen(appServer);
  t.after(async () => { await close(appServer); await close(mock.server); });
  const base = `http://127.0.0.1:${port}`;

  const badJson = await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(badJson.status, 400);

  const noMessages = await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'dolphin3:8b', messages: [] }) });
  assert.equal(noMessages.status, 400);

  const badRole = await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'dolphin3:8b', messages: [{ role: 'tool', content: 'x' }] }) });
  assert.equal(badRole.status, 400);

  const wrongMethod = await fetch(`${base}/api/ollama/chat`);
  assert.equal(wrongMethod.status, 405);

  const wrongStreamMethod = await fetch(`${base}/api/ollama/chat/stream`);
  assert.equal(wrongStreamMethod.status, 405);

  const badStream = await fetch(`${base}/api/ollama/chat/stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(badStream.status, 400);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Tidewinds/);

  const css = await fetch(`${base}/styles.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const js = await fetch(`${base}/game.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);

  const worldJs = await fetch(`${base}/world.js`);
  assert.equal(worldJs.status, 200);
  assert.match(worldJs.headers.get('content-type'), /text\/javascript/);

  const worldCss = await fetch(`${base}/world.css`);
  assert.equal(worldCss.status, 200);
  assert.match(worldCss.headers.get('content-type'), /text\/css/);

  const three = await fetch(`${base}/vendor/three-bundle.js`);
  assert.equal(three.status, 200);
  assert.match(three.headers.get('content-type'), /text\/javascript/);

  const font = await fetch(`${base}/fonts/dm-sans-400.woff2`);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');

  const missing = await fetch(`${base}/nope.html`);
  assert.equal(missing.status, 404);

  const traversal = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/..%2fserver.js', method: 'GET' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.end();
  });
  assert.equal(traversal, 403);
});

test('server reports a friendly offline error when Ollama is not reachable', async (t) => {
  const appServer = createAppServer({ ollamaUrl: 'http://127.0.0.1:1' });
  const port = await listen(appServer);
  t.after(async () => close(appServer));
  const base = `http://127.0.0.1:${port}`;

  const tags = await (await fetch(`${base}/api/ollama/tags`)).json();
  assert.equal(tags.ok, false);
  assert.equal(tags.code, 'offline');
  assert.match(tags.error, /Ollama is not running at localhost:11434/);

  const chat = await (await fetch(`${base}/api/ollama/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'dolphin3:8b', messages: [{ role: 'user', content: 'Go' }] }) })).json();
  assert.equal(chat.ok, false);
  assert.equal(chat.code, 'offline');

  const stream = await fetch(`${base}/api/ollama/chat/stream`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'dolphin3:8b', messages: [{ role: 'user', content: 'Go' }] }) });
  assert.match(stream.headers.get('content-type'), /application\/json/);
  const streamData = await stream.json();
  assert.equal(streamData.ok, false);
  assert.equal(streamData.code, 'offline');
});
