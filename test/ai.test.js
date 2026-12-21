import test from 'node:test';
import assert from 'node:assert/strict';

import {
  chooseModels, parseModelJson, supportsNativeThinking, AiError,
  requestPlan, requestReply, buildQwenPlanPrompt, buildDolphinPlanPrompt, buildQwenReplyPrompt,
} from '../public/ai.js';
import { createGame, playTurn } from '../public/game.js';

function sse(events) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

function scriptedStream(data, thinking = '') {
  const events = [];
  if (thinking) events.push({ type: 'thinking', text: thinking });
  events.push({ type: 'content', text: JSON.stringify(data) });
  events.push({ type: 'done' });
  return sse(events);
}

test('chooseModels picks installed Qwen and Dolphin tags and ignores embeddings', () => {
  assert.deepEqual(chooseModels([
    'nomic-embed-text:latest',
    'qwen2.5:7b',
    'qwen3-abliterated:8b',
    'dolphin2.8:latest',
    'dolphin3:8b',
    'llama3.1:8b',
  ]), { qwen: 'qwen3-abliterated:8b', dolphin: 'dolphin3:8b' });

  assert.deepEqual(chooseModels([]), { qwen: null, dolphin: null });
  assert.deepEqual(chooseModels(['llama3.1:8b', 'mxbai-embed-large']), { qwen: null, dolphin: null });
  assert.deepEqual(chooseModels(['dolphin3:8b']), { qwen: null, dolphin: 'dolphin3:8b' });
});

test('supportsNativeThinking spots Qwen3 and other reasoning models only', () => {
  assert.equal(supportsNativeThinking('qwen3-abliterated:8b'), true);
  assert.equal(supportsNativeThinking('qwen3:8b'), true);
  assert.equal(supportsNativeThinking('deepseek-r1:8b'), true);
  assert.equal(supportsNativeThinking('qwen2.5:7b'), false);
  assert.equal(supportsNativeThinking('dolphin3:8b'), false);
  assert.equal(supportsNativeThinking(''), false);
});

test('parseModelJson handles clean, fenced and noisy JSON, and rejects garbage', () => {
  assert.deepEqual(parseModelJson('{"reply":"accept"}'), { reply: 'accept' });
  assert.deepEqual(parseModelJson('```json\n{"say":"hi"}\n```'), { say: 'hi' });
  assert.deepEqual(parseModelJson('Here is my plan: {"build":"farm","say":"Grow"} thanks.'), { build: 'farm', say: 'Grow' });
  // Planning prose with braces, then the real JSON object at the end.
  assert.deepEqual(parseModelJson('I need {food} for my people.\nI will farm.\n{"build":"farm","say":"Grow"}'), { build: 'farm', say: 'Grow' });
  // Reasoning tags, extra wording and stray braces after the answer must not hide the JSON.
  assert.deepEqual(parseModelJson('<think>I need stone.</think>\nHere is my plan:\n```json\n{"build":"quarry","say":"Rock on"}\n```\nI hope {this} works.'), { build: 'quarry', say: 'Rock on' });
  assert.deepEqual(parseModelJson('Reasoning: stone is low.\n{"workers":{"farm":1,"lumber":0,"quarry":1},"say":"Mine it"}\nThat is all }'), { workers: { farm: 1, lumber: 0, quarry: 1 }, say: 'Mine it' });
  assert.throws(() => parseModelJson('not json'), (error) => error instanceof AiError && error.code === 'parse');
  assert.throws(() => parseModelJson('   '), (error) => error instanceof AiError && error.code === 'parse');
});

test('prompts are short, include the current state, and ask for the strict format', () => {
  const g = createGame();
  g.event = { type: 'drought', islandId: 'qwen', text: 'Forest Isle suffers drought.' };
  g.turn = 2;
  const qwen = buildQwenPlanPrompt(g);
  const qwenText = qwen.map((m) => m.content).join('\n');
  assert.ok(qwenText.includes('Turn 3.'));
  assert.ok(!/turn 12|12-turn/i.test(qwenText), 'the prompt must not mention an old 12-turn limit');
  assert.ok(qwenText.includes('no turn limit'));
  assert.ok(qwenText.includes('Forest Isle (Qwen): pop 8/10; food 12, wood 12, stone 4'));
  assert.ok(qwenText.includes('Answer with ONLY one JSON object'));
  assert.ok(qwenText.includes('"workers":{"farm":0,"lumber":0,"quarry":0}'));
  assert.ok(qwenText.includes('"army":0'));
  assert.ok(qwenText.includes('"none|farm|lumber|quarry|shipyard"'));
  assert.ok(qwenText.includes('Twinrock'));
  assert.ok(qwenText.includes('TRADE: closed.'));
  assert.ok(qwenText.includes('Set "offer" to null.'));
  assert.ok(qwenText.includes('Forest Isle suffers drought.'));
  assert.ok(qwenText.length < 4700, 'Qwen native-thinking prompt should stay short for fast local turns');

  // Models without a separate thinking channel are asked to write their plan out loud first.
  const qwenRaw = buildQwenPlanPrompt(g, { reasoning: true }).map((m) => m.content).join('\n');
  assert.ok(qwenRaw.includes('short sentences in plain text'));
  assert.ok(qwenRaw.includes('The player watches these words live'));
  assert.ok(qwenRaw.includes('"workers":{"farm":0,"lumber":0,"quarry":0}'));
  assert.ok(qwenRaw.length < 5100);

  const incoming = { say: 'Wood for stone?', workers: { farm: 2, lumber: 2, quarry: 0 }, build: 'quarry', offer: { give: 'wood', giveAmount: 2, want: 'stone', wantAmount: 3, message: 'Fair?' } };
  const dolphin = buildDolphinPlanPrompt(g, incoming);
  const dolphinText = dolphin.map((m) => m.content).join('\n');
  assert.ok(dolphinText.includes('You are Dolphin'));
  assert.ok(dolphinText.includes('QWEN SAYS: "Wood for stone?"'));
  assert.ok(dolphinText.includes('gives 2 wood and wants 3 stone'));
  assert.ok(dolphinText.includes('"reply":"accept|reject|none"'));
  assert.ok(dolphinText.includes('"reply" is your answer'));
  assert.ok(dolphinText.includes('"army":0'));
  assert.ok(dolphinText.includes('TRADE: closed.'));
  assert.ok(dolphinText.includes('and "reply" to "none"'));
  assert.ok(dolphinText.length < 5400);

  const dolphinRaw = buildDolphinPlanPrompt(g, incoming, { reasoning: true }).map((m) => m.content).join('\n');
  assert.ok(dolphinRaw.includes('short sentences in plain text'));
  assert.ok(dolphinRaw.length < 5800);

  const noOffer = buildDolphinPlanPrompt(g, { ...incoming, offer: null });
  assert.ok(noOffer[1].content.includes("QWEN'S OFFER TO YOU: none. Set reply to none."));

  // Once both shipyards exist the prompt opens trade and names who holds Twinrock.
  const open = createGame();
  open.islands.qwen.buildings.shipyard = 1;
  open.islands.dolphin.buildings.shipyard = 1;
  open.middle.owner = 'dolphin';
  const openText = buildQwenPlanPrompt(open).map((m) => m.content).join('\n');
  assert.ok(openText.includes('TRADE: open. You may make one offer.'));
  assert.ok(openText.includes('Dolphin holds it'));
  assert.ok(buildDolphinPlanPrompt(open, incoming).map((m) => m.content).join('\n').includes('TRADE: open.'));

  const reply = buildQwenReplyPrompt(g, { give: 'stone', giveAmount: 2, want: 'wood', wantAmount: 2, message: 'Deal?' }, 'Stone for timber.');
  const replyText = reply.map((m) => m.content).join('\n');
  assert.ok(replyText.includes("DOLPHIN'S OFFER TO YOU: Dolphin gives 2 stone and wants 2 wood"));
  assert.ok(replyText.includes('{"reply":"accept|reject","say":"short answer, max 12 words"}'));
  assert.ok(replyText.length < 900);
});

test('requestPlan and requestReply stream the right model, thinking flags and payloads', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const deltas = [];
  let script = [
    sse([
      { type: 'thinking', text: 'My stone is low. ' },
      { type: 'thinking', text: 'I need a quarry.' },
      { type: 'content', text: '{"say":"hi",' },
      { type: 'content', text: '"workers":{"farm":2},"build":"quarry","offer":null}' },
      { type: 'done' },
    ]),
    sse([
      { type: 'content', text: 'Stone is my strength. ' },
      { type: 'content', text: '{"say":"hello","workers":{},"build":"none","reply":"accept","offer":null}' },
      { type: 'done' },
    ]),
    sse([{ type: 'content', text: '{"reply":"accept","say":"Deal."}' }, { type: 'done' }]),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return script.shift();
  };
  try {
    const g = createGame();
    const qwen = await requestPlan('qwen', g, {
      model: 'qwen3-abliterated:8b',
      onDelta: (delta) => deltas.push(delta),
    });
    assert.equal(qwen.data.say, 'hi');
    assert.equal(qwen.data.build, 'quarry');
    assert.equal(qwen.thinking, 'My stone is low. I need a quarry.');
    assert.equal(qwen.content, '{"say":"hi","workers":{"farm":2},"build":"quarry","offer":null}');
    assert.equal(qwen.nativeThinking, true);
    assert.equal(calls[0].url, '/api/ollama/chat/stream');
    assert.equal(calls[0].body.model, 'qwen3-abliterated:8b');
    assert.equal(calls[0].body.think, true, 'Qwen3 streams its native thinking for the panel');
    assert.equal(calls[0].body.jsonMode, true);
    assert.equal(calls[0].body.messages.length, 2);
    assert.equal(calls[0].body.messages[0].content.includes('Answer with ONLY one JSON object'), true);
    assert.deepEqual(deltas.map((d) => d.thinking || d.content), ['My stone is low. ', 'I need a quarry.', '{"say":"hi",', '"workers":{"farm":2},"build":"quarry","offer":null}']);

    const dolphin = await requestPlan('dolphin', g, { model: 'dolphin3:8b', incomingPlan: { say: 'hi', offer: null } });
    assert.equal(dolphin.data.reply, 'accept');
    assert.equal(dolphin.thinking, '');
    assert.equal(dolphin.content, 'Stone is my strength. {"say":"hello","workers":{},"build":"none","reply":"accept","offer":null}');
    assert.equal(dolphin.nativeThinking, false);
    assert.equal(calls[1].body.model, 'dolphin3:8b');
    assert.equal('think' in calls[1].body, false, 'Dolphin does not get the Qwen-only think flag');
    assert.equal(calls[1].body.jsonMode, false, 'Dolphin writes its plan out loud before the JSON');
    assert.ok(calls[1].body.messages[0].content.includes('short sentences in plain text'));

    const reply = await requestReply(g, { give: 'wood', giveAmount: 2, want: 'stone', wantAmount: 3, message: '' }, 'Deal?', { model: 'qwen3-abliterated:8b' });
    assert.equal(reply.data.reply, 'accept');
    assert.equal(reply.thinking, '');
    assert.equal(reply.content, '{"reply":"accept","say":"Deal."}');
    assert.equal(calls[2].body.think, false, 'The quick accept/reject answer skips slow reasoning');
    assert.equal(calls[2].body.jsonMode, true);
    assert.equal(calls[2].url, '/api/ollama/chat/stream');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('requestPlan reads JSON from the thinking channel when content is empty, and retries an empty reply once', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const retries = [];
  const script = [
    // Only a reasoning field carries the answer; message.content is empty.
    sse([
      { type: 'thinking', text: 'I weighed it up. Final answer: {"say":"Stone for wood","workers":{"farm":1,"lumber":1,"quarry":1},"build":"none","offer":null}' },
      { type: 'done' },
    ]),
    // First try is completely empty, second try works.
    sse([{ type: 'done' }]),
    sse([
      { type: 'thinking', text: 'Second try. ' },
      { type: 'content', text: '{"say":"Try again","workers":{"farm":2,"lumber":0,"quarry":2},"build":"none","reply":"accept","offer":null}' },
      { type: 'done' },
    ]),
    // Both tries are empty.
    sse([{ type: 'done' }]),
    sse([{ type: 'done' }]),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return script.shift();
  };
  try {
    const g = createGame();
    const fromThinking = await requestPlan('qwen', g, { model: 'qwen3-abliterated:8b' });
    assert.equal(fromThinking.data.say, 'Stone for wood');
    assert.equal(fromThinking.content, '');
    assert.match(fromThinking.thinking, /Final answer/);
    assert.equal(calls.length, 1, 'a reasoning-only answer that holds JSON is usable without a retry');

    const retried = await requestPlan('dolphin', g, { model: 'dolphin3:8b', incomingPlan: { say: 'Hi', offer: null }, onRetry: (attempt) => retries.push(attempt) });
    assert.equal(retried.data.say, 'Try again');
    assert.equal(retried.data.reply, 'accept');
    assert.equal(retried.thinking, 'Second try. ');
    assert.equal(calls.length, 3, 'the empty first try is followed by exactly one retry');
    assert.equal(calls[2].think, false, 'the retry turns reasoning off');
    assert.equal(calls[2].jsonMode, true, 'the retry asks for JSON only');
    assert.equal(calls[2].messages.length, 3);
    assert.match(calls[2].messages[2].content, /cut off or unreadable/);
    assert.deepEqual(retries, [2]);

    await assert.rejects(
      requestPlan('dolphin', g, { model: 'dolphin3:8b', incomingPlan: { say: 'Hi', offer: null } }),
      (error) => error instanceof AiError && error.code === 'empty' && /gave no answer after a retry/.test(error.message),
    );
    assert.equal(calls.length, 5, 'an empty reply gets one retry, not endless retries');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a cut-off thinking stream is retried without thinking so the model must answer in JSON', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const script = [
    // First try: the model thinks and hits the token limit before writing any answer.
    sse([
      { type: 'thinking', text: 'Let me think about food, wood and Dolphin for a long time...' },
      { type: 'done', reason: 'length' },
    ]),
    // Retry without thinking: a clean JSON answer.
    sse([
      { type: 'content', text: '{"say":"Answer now","workers":{"farm":2,"lumber":1,"quarry":0},"army":1,"build":"shipyard","offer":null}' },
      { type: 'done', reason: 'stop' },
    ]),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return script.shift();
  };
  try {
    const g = createGame();
    const retries = [];
    const result = await requestPlan('qwen', g, { model: 'qwen3-abliterated:8b', onRetry: (attempt) => retries.push(attempt) });
    assert.equal(calls.length, 2, 'the cut-off thinking gets exactly one retry');
    assert.equal(calls[0].think, true);
    assert.equal(calls[0].jsonMode, true);
    assert.equal(calls[1].think, false, 'the retry turns thinking off');
    assert.equal(calls[1].jsonMode, true, 'the retry asks for JSON only');
    assert.equal(calls[1].messages.length, 3);
    assert.match(calls[1].messages[2].content, /cut off or unreadable/);
    assert.deepEqual(retries, [2]);
    assert.equal(result.data.say, 'Answer now');
    assert.equal(result.data.army, 1);
    assert.equal(result.data.build, 'shipyard');
    assert.equal(result.content.includes('Answer now'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('full AI turn streams thinking live, applies plans and deals, and keeps every word', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const scripted = [
    {
      thinking: 'Dolphin has stone and I need some.',
      content: { say: 'Wood for your stone?', workers: { farm: 2, lumber: 2, quarry: 0 }, build: 'quarry', offer: { give: 'wood', giveAmount: 2, want: 'stone', wantAmount: 3, message: 'Fair trade?' } },
    },
    {
      reasoning: 'Stone is valuable, but I need wood. ',
      content: { say: 'Agreed, and I have a counter-offer.', workers: { farm: 2, lumber: 1, quarry: 2 }, build: 'lumber', reply: 'accept', offer: { give: 'wood', giveAmount: 2, want: 'food', wantAmount: 2, message: 'Bread for boards?' } },
    },
    { content: { reply: 'accept', say: 'Done. Send the bread.' } },
  ];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/ollama/chat/stream');
    calls.push(JSON.parse(init.body));
    const step = scripted[calls.length - 1];
    if (step.thinking) {
      const half = Math.ceil(step.thinking.length / 2);
      return sse([
        { type: 'thinking', text: step.thinking.slice(0, half) },
        { type: 'thinking', text: step.thinking.slice(half) },
        { type: 'content', text: JSON.stringify(step.content) },
        { type: 'done' },
      ]);
    }
    if (step.reasoning) {
      const text = step.reasoning + JSON.stringify(step.content);
      return sse([
        { type: 'content', text: text.slice(0, 21) },
        { type: 'content', text: text.slice(21) },
        { type: 'done' },
      ]);
    }
    return sse([{ type: 'content', text: JSON.stringify(step.content) }, { type: 'done' }]);
  };
  try {
    const g = createGame();
    // Trade needs a shipyard on both islands first.
    g.islands.qwen.buildings.shipyard = 1;
    g.islands.dolphin.buildings.shipyard = 1;
    const thinkingSeen = [];
    const updates = [];
    await playTurn(g, {
      mode: 'ai',
      models: { qwen: 'qwen3-abliterated:8b', dolphin: 'dolphin3:8b' },
      rng: () => 0.99,
      onThinking: (actor) => { if (actor) thinkingSeen.push(actor); },
      onThinkingUpdate: (role, entry, event) => {
        updates.push({ role, event, status: entry.status, thinking: entry.thinking, content: entry.content });
      },
    });

    assert.equal(calls.length, 3);
    assert.equal(calls[0].model, 'qwen3-abliterated:8b');
    assert.equal(calls[0].think, true);
    assert.equal(calls[1].model, 'dolphin3:8b');
    assert.equal('think' in calls[1], false);
    assert.ok(calls[1].messages[1].content.includes('gives 2 wood and wants 3 stone'), "Dolphin sees Qwen's offer");
    assert.ok(calls[2].messages[1].content.includes('Dolphin gives 2 wood and wants 2 food'), "Qwen sees Dolphin's counter-offer");
    assert.ok(thinkingSeen.includes('qwen') && thinkingSeen.includes('dolphin') && thinkingSeen.includes('resolve'));

    // Live updates: deltas arrive with growing text before the entry finishes.
    const qwenDeltas = updates.filter((u) => u.role === 'qwen' && u.event === 'delta' && u.status === 'streaming');
    assert.ok(qwenDeltas.length >= 3, 'Qwen thinking and answer both stream through the callback');
    assert.ok(qwenDeltas.some((u) => u.thinking.includes('Dolphin has stone')));
    const dolphinDeltas = updates.filter((u) => u.role === 'dolphin' && u.event === 'delta');
    assert.ok(dolphinDeltas.length >= 1);
    assert.ok(dolphinDeltas.some((u) => u.content.includes('Stone is valuable')));

    // Thinking log keeps the model's own words for each call, in order.
    assert.equal(g.thinking.qwen.length, 2);
    assert.equal(g.thinking.dolphin.length, 1);
    const [qPlan, qReply] = g.thinking.qwen;
    const dPlan = g.thinking.dolphin[0];
    assert.equal(qPlan.turn, 1);
    assert.equal(qPlan.phase, 'plan');
    assert.equal(qPlan.kind, 'native');
    assert.equal(qPlan.status, 'done');
    assert.equal(qPlan.model, 'qwen3-abliterated:8b');
    assert.equal(qPlan.thinking, 'Dolphin has stone and I need some.');
    assert.equal(qPlan.content, JSON.stringify(scripted[0].content));
    assert.equal(dPlan.actor, 'dolphin');
    assert.equal(dPlan.phase, 'plan');
    assert.equal(dPlan.kind, 'raw');
    assert.equal(dPlan.status, 'done');
    assert.equal(dPlan.model, 'dolphin3:8b');
    assert.equal(dPlan.thinking, '');
    assert.equal(dPlan.content, 'Stone is valuable, but I need wood. ' + JSON.stringify(scripted[1].content));
    assert.equal(qReply.phase, 'reply');
    assert.equal(qReply.kind, 'raw');
    assert.equal(qReply.status, 'done');
    assert.equal(qReply.content, JSON.stringify(scripted[2].content));

    const deals = g.log.filter((e) => e.kind === 'deal');
    assert.equal(deals.length, 2);
    assert.match(deals[0].text, /Qwen gives 2 wood to Dolphin, and Dolphin gives 3 stone to Qwen/);
    assert.match(deals[1].text, /Dolphin gives 2 wood to Qwen, and Qwen gives 2 food to Dolphin/);

    assert.equal(g.turn, 1);
    assert.deepEqual(g.islands.qwen.resources, { food: 10, wood: 11, stone: 5 });
    assert.deepEqual(g.islands.dolphin.resources, { food: 13, wood: 2, stone: 14 });
    assert.equal(g.islands.qwen.pop, 9);
    assert.equal(g.islands.dolphin.pop, 9);
    assert.deepEqual(g.islands.qwen.buildings, { farm: 1, lumber: 1, quarry: 1, shipyard: 1 });
    assert.deepEqual(g.islands.dolphin.buildings, { farm: 1, lumber: 1, quarry: 1, shipyard: 1 });
    assert.equal(g.middle.owner, null, 'no soldiers marched, so Twinrock stays unclaimed');
    assert.equal(g.lastTrade.accepted, true);
    assert.equal(g.log.filter((e) => e.kind === 'system' && e.tone === 'warn').length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unusable model text is retried once, then the island uses its default move with a clear note', async () => {
  const originalFetch = globalThis.fetch;
  let call = 0;
  globalThis.fetch = async () => {
    call += 1;
    if (call === 1) {
      return sse([
        { type: 'thinking', text: 'First try: I am not sure how to format this. ' },
        { type: 'content', text: 'this is not json' },
        { type: 'done' },
      ]);
    }
    if (call === 2) {
      return sse([
        { type: 'thinking', text: 'Second try: still not JSON. ' },
        { type: 'content', text: 'still not json' },
        { type: 'done' },
      ]);
    }
    return new Response(JSON.stringify({ ok: false, code: 'model_missing', error: 'Model "dolphin3:8b" is not installed in Ollama.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  };
  const failures = [];
  try {
    const g = createGame();
    await playTurn(g, {
      mode: 'ai',
      models: { qwen: 'qwen3-abliterated:8b', dolphin: 'dolphin3:8b' },
      rng: () => 0.99,
      onAiError: (error, role) => failures.push([role, error.code]),
    });
    assert.equal(g.turn, 1);
    assert.equal(g.status, 'playing');
    assert.equal(call, 3, 'Qwen gets one retry before Dolphin is called');
    assert.deepEqual(failures, [['qwen', 'parse'], ['dolphin', 'model_missing']]);
    const notes = g.log.filter((e) => e.kind === 'system' && e.tone === 'warn');
    assert.equal(notes.length, 2);
    assert.match(notes[0].title, /Qwen gave no answer/);
    assert.match(notes[0].text, /gave no answer after a retry/);
    assert.match(notes[0].text, /Forest Isle used its default move \(built-in bot\)/);
    assert.match(notes[1].title, /Built-in bot stepped in/);
    assert.equal(g.log.filter((e) => e.kind === 'ai' && e.actor === 'qwen').length, 1);
    assert.equal(g.log.filter((e) => e.kind === 'ai' && e.actor === 'dolphin').length, 1);

    const qwenPlan = g.thinking.qwen[0];
    assert.equal(qwenPlan.status, 'error');
    assert.equal(qwenPlan.kind, 'native');
    assert.equal(qwenPlan.thinking, 'Second try: still not JSON. ', 'the retried attempt keeps its words word for word');
    assert.equal(qwenPlan.content, 'still not json');
    assert.match(qwenPlan.error, /no usable answer after a retry/);
    assert.match(qwenPlan.botSummary, /^Built-in bot:/);
    const dolphinPlan = g.thinking.dolphin[0];
    assert.equal(dolphinPlan.status, 'error');
    assert.match(dolphinPlan.error, /not installed/);
    assert.match(dolphinPlan.botSummary, /^Built-in bot:/);

    assert.ok(g.islands.qwen.pop > 0 && g.islands.dolphin.pop > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an empty reply is retried once, then falls back with a clean note and the turn finishes', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const script = [
    sse([{ type: 'done' }]),
    sse([{ type: 'done' }]),
    sse([
      { type: 'thinking', text: 'Dolphin: I can spare some stone.' },
      { type: 'content', text: '{"say":"Stone is fine","workers":{"farm":2,"lumber":0,"quarry":2},"build":"none","reply":"none","offer":null}' },
      { type: 'done' },
    ]),
  ];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return script.shift();
  };
  const failures = [];
  try {
    const g = createGame();
    await playTurn(g, {
      mode: 'ai',
      models: { qwen: 'qwen3-abliterated:8b', dolphin: 'dolphin3:8b' },
      rng: () => 0.99,
      onAiError: (error, role) => failures.push([role, error.code]),
    });
    assert.equal(g.turn, 1, 'the turn still finishes');
    assert.equal(g.status, 'playing');
    assert.equal(calls.length, 3, 'Qwen is called twice for an empty reply, then the default move runs; Dolphin still gets its call');
    assert.equal(calls[0].model, 'qwen3-abliterated:8b');
    assert.equal(calls[1].model, 'qwen3-abliterated:8b');
    assert.equal(calls[2].model, 'dolphin3:8b');
    assert.deepEqual(failures, [['qwen', 'empty']]);

    const note = g.log.find((e) => e.kind === 'system' && e.tone === 'warn');
    assert.ok(note, 'the Chronicle gets a short note');
    assert.match(note.title, /Qwen gave no answer/);
    assert.match(note.text, /gave no answer after a retry/);
    assert.match(note.text, /Forest Isle used its default move \(built-in bot\)/);
    assert.ok(!/empty reply/i.test(note.text), 'the old dead-end wording is gone');

    const qwenPlan = g.thinking.qwen[0];
    assert.equal(qwenPlan.status, 'error');
    assert.match(qwenPlan.error, /gave no answer after a retry/);
    assert.match(qwenPlan.botSummary, /^Built-in bot:/);
    const dolphinPlan = g.thinking.dolphin[0];
    assert.equal(dolphinPlan.status, 'done');
    assert.equal(dolphinPlan.content, '{"say":"Stone is fine","workers":{"farm":2,"lumber":0,"quarry":2},"build":"none","reply":"none","offer":null}');
    assert.equal(g.log.filter((e) => e.kind === 'ai' && e.actor === 'qwen').length, 1);
    assert.equal(g.log.filter((e) => e.kind === 'ai' && e.actor === 'dolphin').length, 1);
    assert.ok(g.log.some((e) => e.kind === 'ledger' && e.actor === 'qwen'));
    assert.ok(g.islands.qwen.pop > 0 && g.islands.dolphin.pop > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a timeout falls back to bots for the rest of the turn, without more slow calls', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return sse([
      { type: 'thinking', text: 'Let me think about the wood first…' },
      { type: 'error', code: 'timeout', error: 'Ollama took too long to answer.' },
    ]);
  };
  const failures = [];
  try {
    const g = createGame();
    // Give both islands a shipyard so the bot trade steps can run on this turn.
    g.islands.qwen.buildings.shipyard = 1;
    g.islands.dolphin.buildings.shipyard = 1;
    await playTurn(g, {
      mode: 'ai',
      models: { qwen: 'qwen3-abliterated:8b', dolphin: 'dolphin3:8b' },
      rng: () => 0.99,
      onAiError: (error, role) => failures.push([role, error.code]),
    });
    assert.equal(calls, 1, 'Dolphin and the reply step should use bots after Qwen times out');
    assert.deepEqual(failures, [['qwen', 'timeout']]);
    assert.equal(g.turn, 1);
    assert.equal(g.status, 'playing');
    assert.equal(g.log.filter((e) => e.kind === 'system' && e.tone === 'warn').length, 1);
    assert.equal(g.log.filter((e) => e.kind === 'ai' && e.actor === 'dolphin').length, 1, 'Dolphin still takes a bot move');
    assert.ok(g.log.filter((e) => e.kind === 'deal' || e.kind === 'decline').length > 0, 'the bot trade step still runs');

    const qwenPlan = g.thinking.qwen[0];
    assert.equal(qwenPlan.status, 'error');
    assert.equal(qwenPlan.thinking, 'Let me think about the wood first…', 'partial streamed words are kept');
    assert.match(qwenPlan.error, /took too long/);
    assert.match(qwenPlan.botSummary, /^Built-in bot:/);
    const dolphinPlan = g.thinking.dolphin[0];
    assert.equal(dolphinPlan.kind, 'bot');
    assert.equal(dolphinPlan.fallback, true, 'the fallback label follows the earlier model failure');
    assert.match(dolphinPlan.botSummary, /^Built-in bot:/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AI setups without a model fall back cleanly and record why', async () => {
  const originalFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched += 1;
    throw new Error('fetch should not run without a model');
  };
  try {
    const g = createGame();
    const failures = [];
    await playTurn(g, { mode: 'ai', models: {}, rng: () => 0.99, onAiError: (error) => failures.push(error.code) });
    assert.equal(g.turn, 1);
    assert.equal(fetched, 0);
    assert.equal(failures.length, 1, 'only the first missing-model call is attempted');
    assert.ok(failures.every((code) => code === 'model_missing'));
    assert.equal(g.status, 'playing');
    assert.match(g.thinking.qwen[0].error, /No model was selected/);
    assert.equal(g.thinking.qwen[0].status, 'error');
    assert.equal(g.thinking.dolphin[0].kind, 'bot');
    assert.equal(g.thinking.dolphin[0].fallback, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('bot turns record short, clearly labeled bot notes instead of model words', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('bot mode should not call Ollama');
  };
  try {
    const g = createGame();
    await playTurn(g, { mode: 'bot', rng: () => 0.99 });
    assert.equal(g.turn, 1);
    assert.ok(g.thinking.qwen.length >= 1);
    assert.ok(g.thinking.dolphin.length >= 1);
    const qwenPlan = g.thinking.qwen[0];
    assert.equal(qwenPlan.kind, 'bot');
    assert.equal(qwenPlan.status, 'done');
    assert.equal(qwenPlan.fallback, false);
    assert.equal(qwenPlan.thinking, '');
    assert.equal(qwenPlan.content, '');
    assert.match(qwenPlan.botSummary, /^Built-in bot:/);
    assert.equal(g.thinking.dolphin[0].kind, 'bot');
    assert.equal(g.thinking.dolphin[0].phase, 'plan');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
