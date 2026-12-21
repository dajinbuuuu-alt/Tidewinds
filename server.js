import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req, limit = 50000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 6) return null;
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') return null;
    if (!['system', 'user', 'assistant'].includes(m.role)) return null;
    if (typeof m.content !== 'string' || m.content.length < 1 || m.content.length > 6000) return null;
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

function parseChatPayload(rawBody) {
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { error: 'The request was not valid JSON.', status: 400 };
  }
  const messages = cleanMessages(payload?.messages);
  const model = typeof payload?.model === 'string' ? payload.model.trim() : '';
  if (!model || model.length > 200 || !messages) {
    return { error: 'A model name and 1 to 6 chat messages are required.', status: 400 };
  }
  return {
    payload: {
      model,
      messages,
      think: typeof payload.think === 'boolean' ? payload.think : undefined,
      jsonMode: payload.jsonMode !== false,
    },
  };
}

// Build the Ollama /api/chat request body. Thinking models get room for both their reasoning and
// the JSON answer. Models without a thinking channel get room to write their plan out loud.
function ollamaBody(payload, stream) {
  const body = {
    model: payload.model,
    messages: payload.messages,
    stream,
  };
  if (payload.jsonMode !== false) body.format = 'json';
  if (typeof payload.think === 'boolean') body.think = payload.think;
  if (payload.think === true) {
    // Thinking models need room for a long reasoning stream and then the JSON answer.
    body.options = { temperature: 0.6, num_predict: 4096, num_ctx: 8192 };
  } else if (payload.jsonMode === false) {
    body.options = { temperature: 0.6, num_predict: 900, num_ctx: 4096 };
  } else {
    body.options = { temperature: 0.6, num_predict: 400, num_ctx: 2048 };
  }
  return body;
}

// Ollama models put reasoning in message.thinking (Qwen3), and some put it in message.reasoning,
// message.reasoning_content or a top-level field. Read all of them so no model words are dropped.
function reasoningOf(message, root) {
  const candidates = [message?.thinking, message?.reasoning, message?.reasoning_content, root?.thinking, root?.reasoning, root?.reasoning_content];
  for (const value of candidates) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

function contentOf(message, root) {
  if (typeof message?.content === 'string' && message.content.length > 0) return message.content;
  if (typeof root?.response === 'string' && root.response.length > 0) return root.response;
  return '';
}

function modelError(payload, status, detail) {
  const missing = status === 404 || /not found|try pulling/i.test(detail);
  return {
    ok: false,
    code: missing ? 'model_missing' : 'ollama',
    error: missing ? `Model "${payload.model}" is not installed in Ollama.` : `Ollama error: ${String(detail).slice(0, 160)}`,
  };
}

export function createAppServer({ ollamaUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA, chatTimeoutMs = 300000 } = {}) {
  const base = String(ollamaUrl).replace(/\/+$/, '');

  async function ollamaTags() {
    try {
      const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3500) });
      if (!response.ok) {
        return { ok: false, code: 'ollama', error: `Ollama answered with HTTP ${response.status}.` };
      }
      const data = await response.json();
      const models = (Array.isArray(data.models) ? data.models : [])
        .map((m) => m?.name || m?.model)
        .filter((name) => typeof name === 'string' && name.length > 0);
      return { ok: true, models };
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      return {
        ok: false,
        code: 'offline',
        error: timedOut ? 'Ollama did not answer in time.' : 'Ollama is not running at localhost:11434.',
      };
    }
  }

  async function ollamaChat(payload) {
    const body = ollamaBody(payload, false);
    let response;
    try {
      response = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(chatTimeoutMs),
      });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      return {
        ok: false,
        code: timedOut ? 'timeout' : 'offline',
        error: timedOut ? 'Ollama took too long to answer.' : 'Ollama is not running at localhost:11434.',
      };
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Handled below as a bad response.
    }
    if (!response.ok) {
      const detail = typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`;
      return modelError(payload, response.status, detail);
    }
    const content = contentOf(data?.message, data).trim();
    const thinking = reasoningOf(data?.message, data).trim();
    if (!content && !thinking) {
      return { ok: false, code: 'empty', error: 'The model gave no answer.' };
    }
    return { ok: true, content: content || thinking, thinking };
  }

  // Forward Ollama's streamed chat chunks to the browser as Server-Sent Events.
  // Each event is: data: {"type":"thinking"|"content"|"error"|"done", ...text}\n\n
  async function ollamaChatStream(payload, req, res) {
    const controller = new AbortController();
    let timedOut = false;
    let clientClosed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, chatTimeoutMs);

    const abortOnClose = () => {
      clientClosed = true;
      controller.abort();
    };
    res.on('close', abortOnClose);

    let upstream;
    try {
      upstream = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ollamaBody(payload, true)),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      res.off('close', abortOnClose);
      const wasTimeout = timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError';
      sendJson(res, 200, {
        ok: false,
        code: wasTimeout ? 'timeout' : 'offline',
        error: wasTimeout ? 'Ollama took too long to answer.' : 'Ollama is not running at localhost:11434.',
      });
      return;
    }

    if (!upstream.ok) {
      clearTimeout(timer);
      res.off('close', abortOnClose);
      let detail = `HTTP ${upstream.status}`;
      try {
        const data = await upstream.json();
        if (typeof data?.error === 'string') detail = data.error;
      } catch {
        // Keep the HTTP status as the detail.
      }
      sendJson(res, 200, modelError(payload, upstream.status, detail));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let sentAny = false;
    let failed = false;
    const sendEvent = (event) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const handleLine = (line) => {
      if (!line || failed) return;
      let chunk;
      try {
        chunk = JSON.parse(line);
      } catch {
        return;
      }
      if (chunk?.error) {
        failed = true;
        sendEvent({ type: 'error', code: 'ollama', error: `Ollama error: ${String(chunk.error).slice(0, 160)}` });
        return;
      }
      const thinking = reasoningOf(chunk?.message, chunk);
      const content = contentOf(chunk?.message, chunk);
      if (thinking.length > 0) {
        sentAny = true;
        sendEvent({ type: 'thinking', text: thinking });
      }
      if (content.length > 0) {
        sentAny = true;
        sendEvent({ type: 'content', text: content });
      }
      if (chunk?.done === true) sendEvent({ type: 'done', reason: typeof chunk.done_reason === 'string' ? chunk.done_reason : '' });
    };

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!failed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          handleLine(buffer.slice(0, newline).trim());
          buffer = buffer.slice(newline + 1);
          if (failed) break;
        }
      }
      if (!failed) {
        buffer += decoder.decode();
        for (const line of buffer.split('\n')) handleLine(line.trim());
      }
      if (!failed && !sentAny) {
        sendEvent({ type: 'error', code: 'empty', error: 'The model gave no answer.' });
      }
      if (failed) reader.cancel().catch(() => {});
    } catch (err) {
      if (!failed) {
        if (timedOut) sendEvent({ type: 'error', code: 'timeout', error: 'Ollama took too long to answer.' });
        else if (!clientClosed) sendEvent({ type: 'error', code: 'offline', error: 'Ollama stopped answering.' });
      }
    } finally {
      clearTimeout(timer);
      res.off('close', abortOnClose);
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }

  async function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (rel === '/') rel = '/index.html';
    const filePath = path.resolve(PUBLIC_DIR, `.${rel}`);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    try {
      const data = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  }

  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/api/ollama/tags') {
        sendJson(res, 200, await ollamaTags());
        return;
      }

      if (req.method === 'POST' && (url.pathname === '/api/ollama/chat' || url.pathname === '/api/ollama/chat/stream')) {
        let rawBody;
        try {
          rawBody = await readBody(req);
        } catch (err) {
          sendJson(res, err.status || 400, { ok: false, code: 'bad_request', error: 'The request could not be read.' });
          return;
        }
        const parsed = parseChatPayload(rawBody);
        if (parsed.error) {
          sendJson(res, parsed.status || 400, { ok: false, code: 'bad_request', error: parsed.error });
          return;
        }
        if (url.pathname === '/api/ollama/chat/stream') {
          await ollamaChatStream(parsed.payload, req, res);
        } else {
          sendJson(res, 200, await ollamaChat(parsed.payload));
        }
        return;
      }

      if (url.pathname === '/api/ollama/tags' || url.pathname === '/api/ollama/chat' || url.pathname === '/api/ollama/chat/stream') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(req, res, url.pathname);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found.' });
    } catch (err) {
      console.error('Server error:', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'The game server hit an unexpected error.' });
      else if (!res.writableEnded) res.end();
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Close the other app or start with PORT=3001 node server.js`);
    else console.error(err.message);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`Tidewinds is running at http://localhost:${port}`);
    console.log('Press Ctrl+C to stop.');
  });
}
