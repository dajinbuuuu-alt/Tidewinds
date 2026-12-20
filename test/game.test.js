import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createGame, playTurn, rollEvent, forecastIsland, productionFor, clampWorkers, transferForOffer,
  sanitizePlan, sanitizeOffer, sanitizeReply, scoreParts, jobCaps, popCap, addSystemEntry, other, MAX_TURNS,
} from '../public/game.js';

function seeded(seed) {
  return function rng() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scripted(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

test('new game sets up two asymmetric islands', () => {
  const g = createGame();
  assert.equal(g.turn, 0);
  assert.equal(g.status, 'playing');
  assert.equal(g.islands.qwen.pop, 8);
  assert.equal(g.islands.dolphin.pop, 8);
  assert.ok(g.islands.qwen.resources.wood > g.islands.dolphin.resources.wood, 'Qwen should start rich in wood');
  assert.ok(g.islands.dolphin.resources.stone > g.islands.qwen.resources.stone, 'Dolphin should start rich in stone');
  assert.deepEqual(g.islands.qwen.buildings, { farm: 1, lumber: 1, quarry: 0 });
  assert.deepEqual(g.islands.dolphin.buildings, { farm: 1, lumber: 0, quarry: 1 });
  assert.deepEqual(jobCaps(g.islands.qwen), { farm: 2, lumber: 2, quarry: 0 });
  assert.equal(popCap(g.islands.qwen), 10);
  assert.equal(g.log.length, 0);
  assert.deepEqual(g.scores, { qwen: 120, dolphin: 125 });
});

test('worker counts are clamped to jobs and population, taking overflow from the least vital jobs first', () => {
  const caps = { farm: 2, lumber: 2, quarry: 2 };
  assert.deepEqual(clampWorkers({ farm: 2, lumber: 2, quarry: 2 }, 3, caps), { farm: 2, lumber: 1, quarry: 0 });
  assert.deepEqual(clampWorkers({ farm: 9, lumber: -3, quarry: '2' }, 10, caps), { farm: 2, lumber: 0, quarry: 2 });
  assert.deepEqual(clampWorkers({ farm: 'abc', lumber: 1.6, quarry: null }, 10, caps), { farm: 0, lumber: 2, quarry: 0 });
});

test('production follows job rates, foraging and drought', () => {
  const workers = { farm: 2, lumber: 2, quarry: 0 };
  const normal = productionFor('qwen', 8, workers, null);
  assert.equal(normal.food, 8); // 4 foragers + 2 farm workers * 2
  assert.equal(normal.wood, 6);
  assert.equal(normal.stone, 0);
  assert.equal(normal.foragers, 4);

  const drought = productionFor('qwen', 8, workers, { type: 'drought', islandId: 'qwen' });
  assert.equal(drought.food, 6); // 4 foragers + 2 farm workers * 1
  assert.equal(drought.drought, true);

  const otherIsland = productionFor('qwen', 8, workers, { type: 'drought', islandId: 'dolphin' });
  assert.equal(otherIsland.food, 8);
});

test('a normal turn produces, eats, burns wood and welcomes one new villager', () => {
  const g = createGame();
  const f = forecastIsland(g, 'qwen', { workers: { farm: 2, lumber: 2, quarry: 0 }, build: 'none' });
  assert.deepEqual(f.resources, { food: 12, wood: 14, stone: 4 }); // +8 food -8, +6 wood -4
  assert.equal(f.deaths.total, 0);
  assert.equal(f.grew, true);
  assert.equal(f.popAfter, 9);
  assert.equal(f.built, null);
});

test('food and wood shortages kill villagers', () => {
  const g = createGame();
  const q = g.islands.qwen;
  q.pop = 13;
  q.resources = { food: 0, wood: 0, stone: 0 };
  g.event = { type: 'drought', islandId: 'qwen', text: 'Drought.' };
  const f = forecastIsland(g, 'qwen', { workers: { farm: 2, lumber: 2, quarry: 0 }, build: 'none' });
  // Drought farms make 1 food per worker: 9 foragers + 2 farm workers = 11 food, 2 short => 1 death.
  // 2 lumber workers make 6 wood; 13 villagers need 7 wood, 1 short => 1 death.
  assert.deepEqual(f.deficits, { food: 2, wood: 1 });
  assert.deepEqual(f.deaths, { food: 1, wood: 1, total: 2 });
  assert.equal(f.popAfter, 11);
  assert.equal(f.grew, false);
  assert.deepEqual(f.resources, { food: 0, wood: 0, stone: 0 });
});

test('a building is only built when its cost can be paid', () => {
  const g = createGame();
  const ok = forecastIsland(g, 'qwen', { workers: { farm: 2, lumber: 0, quarry: 0 }, build: 'quarry' });
  assert.equal(ok.built, 'quarry');
  assert.equal(ok.buildings.quarry, 1);
  assert.equal(ok.resources.stone, 2); // 4 - 2, no quarry workers yet
  assert.equal(ok.resources.wood, 5); // 12 - 3 for the quarry - 4 burned, with no lumber workers

  g.islands.qwen.resources.wood = 1;
  const fail = forecastIsland(g, 'qwen', { workers: { farm: 0, lumber: 0, quarry: 0 }, build: 'lumber' });
  assert.equal(fail.built, null);
  assert.equal(fail.buildFailed, 'lumber');
  assert.equal(fail.buildings.lumber, 1);
});

test('trades move resources only when both sides can pay', () => {
  const g = createGame();
  const offer = { give: 'wood', giveAmount: 2, want: 'stone', wantAmount: 3, message: '' };
  assert.equal(transferForOffer(g, 'qwen', offer).ok, true);
  assert.deepEqual(g.islands.qwen.resources, { food: 12, wood: 10, stone: 7 });
  assert.deepEqual(g.islands.dolphin.resources, { food: 12, wood: 7, stone: 13 });

  const before = JSON.stringify(g.islands);
  const poorQwen = transferForOffer(g, 'qwen', { give: 'wood', giveAmount: 999, want: 'stone', wantAmount: 1 });
  assert.equal(poorQwen.ok, false);
  assert.equal(poorQwen.code, 'proposer_short');
  g.islands.dolphin.resources.stone = 1;
  const poorDolphin = transferForOffer(g, 'qwen', { give: 'wood', giveAmount: 1, want: 'stone', wantAmount: 3 });
  assert.equal(poorDolphin.ok, false);
  assert.equal(poorDolphin.code, 'receiver_short');
  assert.equal(g.islands.qwen.resources.wood, 10, 'failed trades must not move resources');
  assert.equal(JSON.stringify(g.islands).includes('"wood":7'), before.includes('"wood":7'));
});

test('model plan clean-up accepts good JSON and repairs or rejects bad fields', () => {
  const good = sanitizePlan({
    say: '  Wood for stone?  ',
    workers: { farm: 2, lumber: 2, quarry: 0 },
    build: 'quarry',
    offer: { give: 'wood', giveAmount: '2', want: 'stone', wantAmount: 3.2, message: '  Fair swap.  ' },
  }, 'qwen');
  assert.deepEqual(good.issues, []);
  assert.deepEqual(good.plan, {
    say: 'Wood for stone?',
    workers: { farm: 2, lumber: 2, quarry: 0 },
    build: 'quarry',
    offer: { give: 'wood', giveAmount: 2, want: 'stone', wantAmount: 3, message: 'Fair swap.' },
  });

  const bad = sanitizePlan({ say: '', workers: { farm: -4, lumber: 'lots', quarry: 99 }, build: 'castle', offer: { give: 'wood', giveAmount: 2, want: 'wood', wantAmount: 1 } }, 'dolphin', { give: 'wood', giveAmount: 1, want: 'stone', wantAmount: 1 });
  assert.equal(bad.plan.build, 'none');
  assert.deepEqual(bad.plan.workers, { farm: 0, lumber: 0, quarry: 30 });
  assert.equal(bad.plan.offer, null);
  assert.equal(bad.plan.reply, 'none');
  assert.ok(bad.issues.length >= 4);

  const accepted = sanitizePlan({ say: 'Yes', workers: {}, build: 'none', reply: 'ACCEPT', offer: null }, 'dolphin', { give: 'wood', giveAmount: 1, want: 'stone', wantAmount: 1 });
  assert.equal(accepted.plan.reply, 'accept');

  const noOffer = sanitizePlan({ say: 'Hi', workers: {}, build: 'none', reply: 'accept' }, 'dolphin', null);
  assert.equal(noOffer.plan.reply, 'none');
  assert.ok(noOffer.issues.some((i) => i.includes('no offer')));

  assert.equal(sanitizePlan(null, 'qwen').plan.workers.farm, 0);
  assert.equal(sanitizeOffer({ give: 'food', giveAmount: 0, want: 'wood', wantAmount: 1 }), null);
  assert.equal(sanitizeOffer({ give: 'gold', giveAmount: 1, want: 'wood', wantAmount: 1 }), null);
});

test('model trade replies only accept or reject', () => {
  assert.deepEqual(sanitizeReply({ reply: 'Accept', say: '  A fair deal. ' }), { reply: 'accept', say: 'A fair deal.', issues: [] });
  const unsure = sanitizeReply({ reply: 'maybe', say: 'Hmm' });
  assert.equal(unsure.reply, 'reject');
  assert.equal(unsure.issues.length, 1);
  assert.equal(sanitizeReply(null).reply, 'reject');
});

test('random events use the rng for chance, type and target', () => {
  const q = createGame();
  assert.equal(rollEvent(q, () => 0.99).type, 'calm');

  const storm = rollEvent(q, scripted([0, 0, 0.1]));
  assert.equal(storm.type, 'storm');
  assert.equal(storm.islandId, 'qwen');
  assert.deepEqual(q.islands.qwen.resources, { food: 10, wood: 8, stone: 4 });
  assert.match(storm.text, /−2 food and −4 wood/);

  q.lastEventType = null;
  const blight = rollEvent(q, scripted([0, 0.4, 0.8]));
  assert.equal(blight.type, 'blight');
  assert.equal(blight.islandId, 'dolphin');
  assert.deepEqual(q.islands.dolphin.resources, { food: 8, wood: 5, stone: 16 });

  const droughtGame = createGame();
  const drought = rollEvent(droughtGame, scripted([0, 0.3, 0.1]));
  assert.equal(drought.type, 'drought');
  assert.equal(drought.islandId, 'qwen');
  assert.deepEqual(droughtGame.islands.qwen.resources, { food: 12, wood: 12, stone: 4 }, 'drought changes output, not stock');

  const rock = createGame();
  const rockslide = rollEvent(rock, scripted([0, 0.6, 0.9]));
  assert.equal(rockslide.type, 'rockslide');
  assert.equal(rockslide.islandId, 'dolphin');
  assert.deepEqual(rock.islands.dolphin.resources, { food: 12, wood: 4, stone: 10 });

  const boom = createGame();
  const boomEvent = rollEvent(boom, scripted([0, 0.8, 0.1]));
  assert.equal(boomEvent.type, 'boom');
  assert.equal(boomEvent.islandId, 'qwen');
  assert.equal(boom.islands.qwen.resources.wood, 16);

  const wreck = createGame();
  const wreckEvent = rollEvent(wreck, scripted([0, 0.9, 0.9]));
  assert.equal(wreckEvent.type, 'shipwreck');
  assert.equal(wreckEvent.islandId, 'dolphin');
  assert.equal(wreck.islands.dolphin.resources.food, 15);
  assert.equal(wreck.islands.dolphin.resources.wood, 7);
});

test('a calm bot turn writes a complete, readable log and keeps deltas accurate', async () => {
  const g = createGame();
  const start = { qwen: { ...g.islands.qwen.resources }, dolphin: { ...g.islands.dolphin.resources } };
  await playTurn(g, { mode: 'bot', rng: () => 0.99 });
  assert.equal(g.turn, 1);
  assert.equal(g.status, 'playing');
  assert.equal(g.log[0].kind, 'event');
  assert.equal(g.log[0].eventType, 'calm');
  assert.equal(g.log[1].kind, 'ai');
  assert.equal(g.log[1].actor, 'qwen');
  assert.ok(g.log.some((e) => e.kind === 'ai' && e.actor === 'dolphin'));
  assert.ok(g.log.some((e) => e.kind === 'ledger' && e.actor === 'qwen'));
  assert.ok(g.log.some((e) => e.kind === 'ledger' && e.actor === 'dolphin'));
  assert.ok(g.log.filter((e) => e.kind === 'ai').every((e) => e.text.length > 0));
  for (const id of ['qwen', 'dolphin']) {
    const isl = g.islands[id];
    for (const r of ['food', 'wood', 'stone']) {
      assert.equal(isl.lastDelta[r], isl.resources[r] - start[id][r]);
      assert.ok(isl.resources[r] >= 0);
    }
    assert.ok(isl.pop >= 0);
    assert.ok(isl.lastReport.workers.farm <= isl.lastReport.caps.farm);
    assert.equal(g.log.filter((e) => e.kind === 'ledger' && e.actor === id).length, 1);
  }
});

test('zero villagers ends the game at once by collapse', async () => {
  const g = createGame();
  g.islands.qwen.pop = 1;
  g.islands.qwen.resources = { food: 0, wood: 0, stone: 0 };
  await playTurn(g, { mode: 'bot', rng: () => 0.99 });
  assert.equal(g.status, 'ended');
  assert.equal(g.turn, 1);
  assert.equal(g.islands.qwen.pop, 0);
  assert.equal(g.result.reason, 'collapse');
  assert.equal(g.winner, 'dolphin');
  assert.match(g.result.title, /Dolphin wins as Forest Isle falls/);
  assert.ok(g.log.some((e) => e.kind === 'system' && e.tone === 'final'));
  assert.equal(g.log.filter((e) => e.kind === 'event').length, 1, 'no new turn can run after the end');
  const lastLength = g.log.length;
  await playTurn(g, { mode: 'bot', rng: () => 0.99 });
  assert.equal(g.log.length, lastLength);
});

test('a full bot season plays to turn 12 with valid scoring and trade activity', async () => {
  const g = createGame();
  const rng = seeded(7);
  let guard = 0;
  while (g.status === 'playing' && guard++ < 20) await playTurn(g, { mode: 'bot', rng });
  assert.equal(g.status, 'ended');
  assert.ok(g.turn <= MAX_TURNS);
  assert.ok(['qwen', 'dolphin', 'tie'].includes(g.winner));
  assert.equal(g.scores.qwen, scoreParts(g.islands.qwen).total);
  assert.equal(g.scores.dolphin, scoreParts(g.islands.dolphin).total);
  assert.equal(g.result.scores.qwen, g.scores.qwen);
  assert.equal(g.log.filter((e) => e.kind === 'event').length, g.turn);
  assert.ok(g.log.filter((e) => e.kind === 'ai' && e.actor === 'qwen').length >= g.turn);
  assert.ok(g.log.filter((e) => e.kind === 'ai' && e.actor === 'dolphin').length >= g.turn);
  assert.ok(g.log.some((e) => e.kind === 'deal'), 'bots should agree to at least one deal in a season');
  for (const id of ['qwen', 'dolphin']) {
    const isl = g.islands[id];
    assert.ok(isl.pop >= 0);
    assert.ok(isl.pop <= popCap(isl));
    assert.equal(scoreParts(isl).total, isl.pop * 10 + isl.resources.food + isl.resources.wood + isl.resources.stone + 6 * (isl.buildings.farm + isl.buildings.lumber + isl.buildings.quarry));
  }
});

test('many bot seasons never produce negative stock, invalid workers or missing logs', async () => {
  let deals = 0;
  let events = 0;
  const winners = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const g = createGame();
    const rng = seeded(seed);
    let guard = 0;
    while (g.status === 'playing' && guard++ < 20) await playTurn(g, { mode: 'bot', rng });
    assert.equal(g.status, 'ended', `seed ${seed} should end`);
    assert.ok(g.turn >= 1 && g.turn <= MAX_TURNS);
    winners.add(g.winner);
    for (const e of g.log) {
      assert.ok(e.id > 0 && e.turn >= 1 && e.turn <= g.turn, `seed ${seed}: bad log turn`);
    }
    for (const id of ['qwen', 'dolphin']) {
      const isl = g.islands[id];
      for (const r of ['food', 'wood', 'stone']) assert.ok(Number.isInteger(isl.resources[r]) && isl.resources[r] >= 0, `seed ${seed}: bad ${id} ${r}`);
      assert.ok(Number.isInteger(isl.pop) && isl.pop >= 0 && isl.pop <= popCap(isl));
      assert.ok(isl.lastReport, `seed ${seed}: missing report`);
      for (const key of ['farm', 'lumber', 'quarry']) {
        assert.ok(isl.lastReport.workers[key] >= 0 && isl.lastReport.workers[key] <= isl.lastReport.caps[key]);
      }
    }
    deals += g.log.filter((e) => e.kind === 'deal').length;
    events += g.log.filter((e) => e.kind === 'event' && e.tone !== 'calm').length;
  }
  assert.ok(deals > 0, 'bots should trade across seasons');
  assert.ok(events > 0, 'random events should happen across seasons');
  assert.ok(winners.size >= 2, 'both rulers (or a tie) should be able to win');
});

test('system notes get a valid id and turn, and helper utilities behave', () => {
  const g = createGame();
  const note = addSystemEntry(g, { title: 'Control changed', text: 'Bots took over.' });
  assert.equal(note.id, 1);
  assert.equal(note.turn, 1);
  assert.equal(g.log.length, 1);
  const next = addSystemEntry(g, { title: 'Offline', text: 'No models.', tone: 'warn' });
  assert.equal(next.id, 2);
  assert.equal(other('qwen'), 'dolphin');
  assert.equal(other('dolphin'), 'qwen');
});
