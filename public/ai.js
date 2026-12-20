// Local Ollama connector. The browser talks to our own server, which forwards
// requests to Ollama so the game works without changing Ollama's CORS settings.
// Model answers stream back word for word so the thinking panels can show them live.

export class AiError extends Error {
  constructor(message, code = 'error') {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

const CHAT_TIMEOUT_MS = 260000;

export async function fetchInstalledModels() {
  let res;
  try {
    res = await fetch('/api/ollama/tags', { signal: AbortSignal.timeout(6000) });
  } catch {
    return { ok: false, error: 'Could not reach the game server.', code: 'server' };
  }
  let data;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: 'The game server sent an unreadable answer.', code: 'server' };
  }
  return data.ok ? { ok: true, models: data.models || [] } : { ok: false, error: data.error || 'Ollama is not available.', code: data.code || 'offline' };
}

const EMBEDDING = /embed|nomic|mxbai|bge-|snowflake|all-minilm/i;

function modelScore(name, family) {
  let score = 1;
  if (family === 'qwen') {
    if (/qwen3/i.test(name)) score += 5;
    else if (/qwen2\.5/i.test(name)) score += 3;
    if (/:(8b|7b|4b|3b)\b/i.test(name)) score += 2;
    if (/coder|math|vl|audio/i.test(name)) score -= 2;
  } else {
    if (/dolphin3/i.test(name)) score += 4;
    else if (/dolphin2\.5|dolphin2/i.test(name)) score += 2;
    if (/:(8b|7b|2\.8b|2b)\b/i.test(name)) score += 1;
    if (/coder|math|vl|vision/i.test(name)) score -= 2;
  }
  return score;
}

// Pick the best installed Qwen and Dolphin tags. The player can override both in the Models panel.
export function chooseModels(models) {
  const usable = (models || []).filter((name) => typeof name === 'string' && !EMBEDDING.test(name));
  const pick = (family) => {
    const matches = usable.filter((name) => new RegExp(family, 'i').test(name));
    matches.sort((a, b) => modelScore(b, family) - modelScore(a, family) || a.localeCompare(b));
    return matches[0] || null;
  };
  return { qwen: pick('qwen'), dolphin: pick('dolphin') };
}

// Models with a separate reasoning channel in Ollama. For these, the reasoning arrives in
// message.thinking, apart from the JSON answer. Other models write their plan out loud first.
export function supportsNativeThinking(model) {
  return /qwen3|deepseek-r1|qwq|magistral/i.test(String(model || ''));
}

export function parseModelJson(text) {
  if (typeof text !== 'string' || !text.trim()) throw new AiError('The model returned an empty reply.', 'parse');
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [trimmed];
  if (fenced) candidates.push(fenced[1].trim());
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next shape below.
    }
  }
  // Models without a native thinking channel write a few sentences, then the JSON.
  // Check each opening brace from the last one backwards so prose with braces is skipped.
  const source = fenced ? fenced[1].trim() : trimmed;
  const end = source.lastIndexOf('}');
  if (end !== -1) {
    for (let start = source.lastIndexOf('{', end); start !== -1; start = start > 0 ? source.lastIndexOf('{', start - 1) : -1) {
      try {
        return JSON.parse(source.slice(start, end + 1));
      } catch {
        // Keep moving back to the previous opening brace.
      }
    }
  }
  throw new AiError('The model did not answer in valid JSON.', 'parse');
}

function parseSseEvent(raw) {
  const dataLines = raw
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
  if (!dataLines.length) return null;
  try {
    return JSON.parse(dataLines.join('\n'));
  } catch {
    return null;
  }
}

// POST to the streaming proxy and collect the model's words as they arrive.
// onDelta({ thinking, content }) gets the new text only; the return value has the full text.
async function streamChat(model, messages, { think, jsonMode = true, onDelta } = {}) {
  if (!model) throw new AiError('No model was selected for this island.', 'model_missing');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CHAT_TIMEOUT_MS);

  const emit = (delta) => {
    if (typeof onDelta !== 'function') return;
    try {
      onDelta(delta);
    } catch {
      // A display problem must never break the model call.
    }
  };

  let res;
  try {
    res = await fetch('/api/ollama/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        jsonMode: jsonMode !== false,
        ...(typeof think === 'boolean' ? { think } : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    if (timedOut) throw new AiError('The local model took too long to answer.', 'timeout');
    throw new AiError('Could not reach the game server.', 'server');
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    clearTimeout(timer);
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Handled below.
    }
    throw new AiError(data?.error || 'Ollama could not answer.', data?.code || 'server');
  }

  let thinking = '';
  let content = '';
  let fatal = null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleBlock = (raw) => {
    if (fatal) return;
    const event = parseSseEvent(raw);
    if (!event) return;
    if (event.type === 'thinking' && typeof event.text === 'string' && event.text) {
      thinking += event.text;
      emit({ thinking: event.text, content: '' });
    } else if (event.type === 'content' && typeof event.text === 'string' && event.text) {
      content += event.text;
      emit({ thinking: '', content: event.text });
    } else if (event.type === 'error') {
      fatal = new AiError(event.error || 'Ollama could not answer.', event.code || 'ollama');
    }
  };

  try {
    while (!fatal) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        handleBlock(buffer.slice(0, split));
        buffer = buffer.slice(split + 2);
        if (fatal) break;
      }
    }
    if (!fatal) {
      buffer += decoder.decode();
      for (const block of buffer.split('\n\n')) handleBlock(block);
    }
    if (fatal) reader.cancel().catch(() => {});
  } catch {
    if (fatal) {
      // Keep the error from the stream.
    } else if (timedOut) {
      fatal = new AiError('The local model took too long to answer.', 'timeout');
    } else {
      fatal = new AiError('Ollama stopped answering.', 'offline');
    }
  } finally {
    clearTimeout(timer);
  }

  if (fatal) throw fatal;
  if (!content.trim()) throw new AiError('The model returned an empty reply.', 'empty');
  return { thinking, content };
}

const RULES = `RULES:
- Every turn each villager eats 1 food. The island also burns 1 wood per 2 villagers (round up).
- Jobs: farm worker makes 2 food (only 1 in a drought); lumber worker makes 3 wood; quarry worker makes 2 stone. Each idle villager forages 1 food.
- Each building has 2 job slots. Build costs: farm 4 wood + 2 stone (also +2 homes); lumber camp 2 wood + 3 stone; quarry 3 wood + 2 stone. A farm adds 2 homes; each farm adds 2 to the population cap. Base homes are 8.
- If pop is under the cap, at least 6 food is left after eating, and nobody died, 1 new villager arrives.
- Missing food or wood kills villagers. Zero villagers loses the game.
- You get one trade offer per turn. Trades happen before building and production, and the other ruler must accept.
- After turn 12, score = 10 per villager + all food, wood and stone + 6 per building. Highest score wins.`;

const SCHEMA_QWEN = `{"say":"message to Dolphin, max 15 words","workers":{"farm":0,"lumber":0,"quarry":0},"build":"none|farm|lumber|quarry","offer":null}`;
const SCHEMA_OFFER = `{"give":"food|wood|stone","giveAmount":2,"want":"food|wood|stone","wantAmount":2,"message":"max 12 words"}`;
const SCHEMA_DOLPHIN = `{"say":"message to Qwen, max 15 words","workers":{"farm":0,"lumber":0,"quarry":0},"build":"none|farm|lumber|quarry","reply":"accept|reject|none","offer":null}`;
const SCHEMA_REPLY = `{"reply":"accept|reject","say":"short answer, max 12 words"}`;

function islandLine(state, id) {
  const isl = state.islands[id];
  const b = isl.buildings;
  const cap = 8 + 2 * b.farm;
  const r = isl.resources;
  return `${isl.island} (${isl.ruler}): pop ${isl.pop}/${cap}; food ${r.food}, wood ${r.wood}, stone ${r.stone}; buildings: farm ${b.farm}, lumber camp ${b.lumber}, quarry ${b.quarry}; open job slots: farm ${b.farm * 2}, lumber ${b.lumber * 2}, quarry ${b.quarry * 2}.`;
}

function eventLine(state) {
  return state.event?.text || 'Nothing unusual.';
}

function offerLine(offer) {
  if (!offer) return 'none.';
  return `gives ${offer.giveAmount} ${offer.give} and wants ${offer.wantAmount} ${offer.want}${offer.message ? ` ("${offer.message}")` : ''}.`;
}

const REASONING_NOTE = 'Show your thinking word for word: first write 2 to 4 short sentences in plain text, in first person, about what you notice, what you need and what you plan. The player watches these words live. Then, on a new line, write ONLY one JSON object, no markdown:';
const JSON_ONLY_NOTE = 'Answer with ONLY one JSON object, no markdown:';

export function buildQwenPlanPrompt(state, { reasoning = false } = {}) {
  return [
    {
      role: 'system',
      content: `You are Qwen, ruler of Forest Isle in Tidewinds, a 12-turn survival and trading game. Dolphin rules Stonehaven. Keep your villagers alive and beat Dolphin's score.\n${RULES}\n${reasoning ? REASONING_NOTE : JSON_ONLY_NOTE}\n${SCHEMA_QWEN}\nFor "offer", either use null or this shape: ${SCHEMA_OFFER}. "workers" are how many villagers you assign to each job; the rest forage. Do not assign more workers than open job slots (after your build) or more than your population.`,
    },
    {
      role: 'user',
      content: `Turn ${state.turn + 1} of ${state.maxTurns}. You are Qwen.\nYOUR ISLAND: ${islandLine(state, 'qwen')}\nDOLPHIN'S ISLAND: ${islandLine(state, 'dolphin')}\nTODAY'S EVENT: ${eventLine(state)}\nDecide your workers, build, message, and optional trade offer.`,
    },
  ];
}

export function buildDolphinPlanPrompt(state, qwenPlan, { reasoning = false } = {}) {
  const offer = qwenPlan.offer;
  return [
    {
      role: 'system',
      content: `You are Dolphin, ruler of Stonehaven in Tidewinds, a 12-turn survival and trading game. Qwen rules Forest Isle. Keep your villagers alive and beat Qwen's score.\n${RULES}\n${reasoning ? REASONING_NOTE : JSON_ONLY_NOTE}\n${SCHEMA_DOLPHIN}\nFor "offer", either use null or this shape: ${SCHEMA_OFFER}. "workers" are how many villagers you assign to each job; the rest forage. Do not assign more workers than open job slots (after your build) or more than your population. "reply" is your answer to Qwen's offer ("none" if Qwen made no offer). "offer" is your own offer: if you reject Qwen's offer, it works as your counteroffer.`,
    },
    {
      role: 'user',
      content: `Turn ${state.turn + 1} of ${state.maxTurns}. You are Dolphin.\nYOUR ISLAND: ${islandLine(state, 'dolphin')}\nQWEN'S ISLAND: ${islandLine(state, 'qwen')}\nTODAY'S EVENT: ${eventLine(state)}\nQWEN SAYS: "${qwenPlan.say || '...'}"\nQWEN'S OFFER TO YOU: ${offer ? `Qwen ${offerLine(offer)} Set reply to accept or reject.` : 'none. Set reply to none.'}\nDecide your workers, build, reply, message, and optional offer.`,
    },
  ];
}

export function buildQwenReplyPrompt(state, offer, dolphinSay) {
  return [
    {
      role: 'system',
      content: `You are Qwen, ruler of Forest Isle in Tidewinds. Dolphin has made you a trade offer. Accept only if you can spare what Dolphin wants and the deal helps you. Answer with ONLY one JSON object, no markdown:\n${SCHEMA_REPLY}`,
    },
    {
      role: 'user',
      content: `Turn ${state.turn + 1} of ${state.maxTurns}.\nYOUR ISLAND NOW: ${islandLine(state, 'qwen')}\nDOLPHIN'S OFFER TO YOU: Dolphin ${offerLine(offer)}\nDOLPHIN SAYS: "${dolphinSay || '...'}"\nReply accept or reject.`,
    },
  ];
}

// Returns { data, thinking, content, nativeThinking }. thinking/content are the model's exact words.
export async function requestPlan(role, state, { model, incomingPlan = null, onDelta } = {}) {
  const nativeThinking = supportsNativeThinking(model);
  const messages = role === 'qwen'
    ? buildQwenPlanPrompt(state, { reasoning: !nativeThinking })
    : buildDolphinPlanPrompt(state, incomingPlan, { reasoning: !nativeThinking });
  const result = await streamChat(model, messages, {
    think: nativeThinking ? true : undefined,
    jsonMode: nativeThinking,
    onDelta,
  });
  return {
    data: parseModelJson(result.content),
    thinking: result.thinking,
    content: result.content,
    nativeThinking,
  };
}

export async function requestReply(state, offer, dolphinSay, { model, onDelta } = {}) {
  const messages = buildQwenReplyPrompt(state, offer, dolphinSay);
  const native = supportsNativeThinking(model);
  const result = await streamChat(model, messages, {
    think: native ? false : undefined,
    jsonMode: true,
    onDelta,
  });
  return {
    data: parseModelJson(result.content),
    thinking: result.thinking,
    content: result.content,
    nativeThinking: false,
  };
}
