// Tidewinds game rules, bots and turn flow. Pure browser ES module; no DOM here.

import { requestPlan, requestReply, supportsNativeThinking } from './ai.js';

export const MAX_BUILDINGS = 14;
export const ROLES = ['qwen', 'dolphin'];
export const RESOURCES = ['food', 'wood', 'stone'];

export const BUILDINGS = {
  farm: { name: 'Farm', cost: { wood: 4, stone: 2 }, jobs: 2, output: '+2 food per worker (1 in drought)' },
  lumber: { name: 'Lumber camp', cost: { wood: 2, stone: 3 }, jobs: 2, output: '+3 wood per worker' },
  quarry: { name: 'Quarry', cost: { wood: 3, stone: 2 }, jobs: 2, output: '+2 stone per worker' },
  shipyard: { name: 'Shipyard', cost: { wood: 5, stone: 3 }, jobs: 0, output: 'Opens trade when both islands have one' },
};
// Buildings that take workers (job slots). The shipyard is in STRUCTURE_KEYS but has no jobs.
export const BUILDING_KEYS = ['farm', 'lumber', 'quarry'];
export const STRUCTURE_KEYS = ['farm', 'lumber', 'quarry', 'shipyard'];

export const ISLANDS = {
  qwen: {
    ruler: 'Qwen',
    island: 'Forest Isle',
    specialty: 'wood',
    tagline: 'Rich forests, little stone',
    start: { pop: 8, resources: { food: 12, wood: 12, stone: 4 }, buildings: { farm: 1, lumber: 1, quarry: 0, shipyard: 0 } },
  },
  dolphin: {
    ruler: 'Dolphin',
    island: 'Stonehaven',
    specialty: 'stone',
    tagline: 'Rich mountains, little wood',
    start: { pop: 8, resources: { food: 12, wood: 5, stone: 16 }, buildings: { farm: 1, lumber: 0, quarry: 1, shipyard: 0 } },
  },
};

// The third island sits between the two rivals. It has both wood and stone, and whoever
// holds it gets a share of both each turn.
export const TWINROCK = {
  id: 'middle',
  name: 'Twinrock',
  tagline: 'The middle island: rich in wood and stone',
  tribute: { wood: 2, stone: 2 },
};

const UNIT_VALUE = { food: 2, wood: 1.5, stone: 1.2 };
const STOCK_CAP = { food: 10, wood: 10, stone: 14 };
const SURPLUS_FACTOR = 0.5;
const FARM_FOOD = 2;
const DROUGHT_FARM_FOOD = 1;
const LUMBER_PER_WORKER = 3;
const QUARRY_PER_WORKER = 2;
const BASE_HOMES = 8;
const FARMS_HOMES = 2;
const GROWTH_FOOD = 6;
const EVENT_CHANCE = 0.4;
const EVENT_CHANCE_LATER = 0.62;
const EVENT_TYPES = ['storm', 'drought', 'blight', 'rockslide', 'boom', 'shipwreck'];

export function other(role) {
  return role === 'qwen' ? 'dolphin' : 'qwen';
}

function capsFromBuildings(buildings) {
  return { farm: buildings.farm * BUILDINGS.farm.jobs, lumber: buildings.lumber * BUILDINGS.lumber.jobs, quarry: buildings.quarry * BUILDINGS.quarry.jobs };
}

function totalBuildings(buildings) {
  return STRUCTURE_KEYS.reduce((sum, key) => sum + (buildings[key] || 0), 0);
}

export function jobCaps(island) {
  return capsFromBuildings(island.buildings);
}

export function popCap(island) {
  return BASE_HOMES + island.buildings.farm * FARMS_HOMES;
}

export function needsFor(pop) {
  return { food: pop, wood: Math.ceil(pop / 2) };
}

export function scoreParts(island) {
  const buildings = totalBuildings(island.buildings);
  const supplies = island.resources.food + island.resources.wood + island.resources.stone;
  return { villagers: island.pop * 10, supplies, buildings: buildings * 6, buildingCount: buildings, total: island.pop * 10 + supplies + buildings * 6 };
}

export function scoreOf(island) {
  return scoreParts(island).total;
}

export function refreshScores(state) {
  state.scores = { qwen: scoreOf(state.islands.qwen), dolphin: scoreOf(state.islands.dolphin) };
  return state.scores;
}

export function createGame() {
  const islands = {};
  for (const id of ROLES) {
    const def = ISLANDS[id];
    islands[id] = {
      id,
      ruler: def.ruler,
      island: def.island,
      specialty: def.specialty,
      tagline: def.tagline,
      pop: def.start.pop,
      resources: { ...def.start.resources },
      buildings: { ...def.start.buildings },
      army: 0,
      lastDelta: { food: 0, wood: 0, stone: 0 },
      lastReport: null,
    };
  }
  const state = {
    turn: 0,
    status: 'playing',
    winner: null,
    result: null,
    islands,
    middle: { id: TWINROCK.id, name: TWINROCK.name, owner: null, lastBattle: null },
    event: null,
    lastEventType: null,
    lastTrade: null,
    declinedOffers: {},
    eventTurn: null,
    log: [],
    nextLogId: 0,
    // Per-ruler live thinking log. Each entry keeps the model's own words, exactly as streamed.
    thinking: { qwen: [], dolphin: [] },
    nextThinkingId: 0,
    scores: { qwen: 0, dolphin: 0 },
  };
  refreshScores(state);
  return state;
}

function addLog(state, entry) {
  const item = { id: ++state.nextLogId, turn: entry.turn ?? state.turn + 1, ...entry };
  state.log.push(item);
  return item;
}

// Add a note from outside the turn loop (mode changes, connection trouble).
export function addSystemEntry(state, { title, text, tone = 'note' }) {
  return addLog(state, { kind: 'system', tone, title, text, turn: state.status === 'ended' ? state.turn : state.turn + 1 });
}

export function addThinkingEntry(state, role, entry, opts = {}, event = 'start') {
  const item = {
    id: ++state.nextThinkingId,
    turn: entry.turn ?? state.turn + 1,
    actor: role,
    phase: entry.phase || 'plan',
    kind: entry.kind || 'raw',
    status: entry.status || 'streaming',
    model: entry.model || '',
    thinking: '',
    content: '',
    error: '',
    botSummary: '',
    fallback: Boolean(entry.fallback),
  };
  state.thinking[role].push(item);
  notifyThinking(opts, event, item);
  return item;
}

function notifyThinking(opts, event, entry) {
  if (typeof opts.onThinkingUpdate === 'function') opts.onThinkingUpdate(entry.actor, entry, event);
}

function offerWords(offer) {
  return `${offer.giveAmount} ${offer.give} for ${offer.wantAmount} ${offer.want}`;
}

export function describeBotPlan(plan, role, state, incomingOffer = null) {
  const workers = displayWorkers(plan, state.islands[role]);
  const army = displayArmy(plan, state.islands[role]);
  const parts = [`assign ${workers.farm} to farm, ${workers.lumber} to lumber and ${workers.quarry} to quarry`];
  if (army > 0) parts.push(`send ${army} to the army`);
  parts.push(plan.build && plan.build !== 'none' ? `build a ${BUILDINGS[plan.build].name.toLowerCase()}` : 'build nothing');
  if (role === 'dolphin' && incomingOffer) {
    parts.push(plan.reply === 'accept' ? "accept Qwen's offer" : "reject Qwen's offer");
  }
  if (plan.offer) {
    const counter = role === 'dolphin' && incomingOffer && plan.reply === 'reject';
    parts.push(`${counter ? 'counter with' : 'offer'} ${offerWords(plan.offer)}`);
  } else {
    parts.push('make no offer');
  }
  return `Built-in bot: ${parts.join(', ')}.`;
}

export function describeBotReply(reply, offer) {
  return `Built-in bot: ${reply.reply === 'accept' ? 'accept' : 'reject'} Dolphin's offer of ${offerWords(offer)}. Answer: “${reply.say}”`;
}

// ---------- Small value helpers ----------

function clampInt(value, min, max, fallback = min) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function pick(list, index) {
  return list[((index % list.length) + list.length) % list.length];
}

function canAfford(resources, cost) {
  return RESOURCES.every((r) => resources[r] >= (cost[r] || 0));
}

function costText(cost) {
  return RESOURCES.filter((r) => cost[r]).map((r) => `${cost[r]} ${r}`).join(' + ');
}

// ---------- Events ----------

function take(resources, key, amount) {
  const lost = Math.min(resources[key], amount);
  resources[key] -= lost;
  return lost;
}

export function rollEvent(state, rng = Math.random) {
  const turn = state.turn + 1;
  const chance = turn === 1 ? EVENT_CHANCE : EVENT_CHANCE_LATER;
  if (rng() >= chance) {
    return { type: 'calm', tone: 'calm', islandId: null, title: 'Calm seas', text: 'Fair winds and full nets. Nothing disrupts the islands today.' };
  }
  const choices = EVENT_TYPES.filter((type) => type !== state.lastEventType);
  const type = choices[Math.min(choices.length - 1, Math.floor(rng() * choices.length))];
  const islandId = rng() < 0.5 ? 'qwen' : 'dolphin';
  const def = ISLANDS[islandId];
  const res = state.islands[islandId].resources;
  const island = def.island;
  const base = { type, islandId, tone: 'bad' };

  if (type === 'storm') {
    const foodLoss = Math.max(2, Math.round(res.food * 0.2));
    const woodLoss = Math.max(3, Math.round(res.wood * 0.3));
    const food = take(res, 'food', foodLoss);
    const wood = take(res, 'wood', woodLoss);
    return { ...base, title: `Storm batters ${island}`, text: `A storm tears across ${island}: −${food} food and −${wood} wood.` };
  }
  if (type === 'drought') {
    return { ...base, title: `Drought grips ${island}`, text: `${island} suffers drought. Its farms make only 1 food per worker this turn.` };
  }
  if (type === 'blight') {
    const food = take(res, 'food', Math.max(4, Math.round(res.food * 0.35)));
    return { ...base, title: `Blight strikes ${island}`, text: `Blight spoils ${food} food on ${island}.` };
  }
  if (type === 'rockslide') {
    const stoneLoss = Math.max(4, Math.round(res.stone * 0.35));
    const woodLoss = Math.max(1, Math.round(res.wood * 0.15));
    const stone = take(res, 'stone', stoneLoss);
    const wood = take(res, 'wood', woodLoss);
    return { ...base, title: `Rockslide hits ${island}`, text: `A rockslide buries ${stone} stone and ${wood} wood on ${island}.` };
  }
  if (type === 'boom') {
    res[def.specialty] += 4;
    return { ...base, tone: 'good', title: `Boom on ${island}`, text: `A lucky find lifts ${island}: +4 ${def.specialty}.` };
  }
  // shipwreck
  res.food += 3;
  res.wood += 2;
  return { ...base, tone: 'good', title: `Shipwreck on ${island}`, text: `A wreck washes onto ${island}: +3 food and +2 wood.` };
}

// ---------- Plans and model-answer clean-up ----------

export function sanitizeOffer(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const give = typeof raw.give === 'string' ? raw.give.trim().toLowerCase() : '';
  const want = typeof raw.want === 'string' ? raw.want.trim().toLowerCase() : '';
  if (!RESOURCES.includes(give) || !RESOURCES.includes(want) || give === want) return null;
  const amount = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1 ? Math.min(12, Math.round(n)) : null;
  };
  const giveAmount = amount(raw.giveAmount);
  const wantAmount = amount(raw.wantAmount);
  if (giveAmount === null || wantAmount === null) return null;
  return { give, giveAmount, want, wantAmount, message: cleanText(raw.message, 100) };
}

function normalizeReply(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return v === 'accept' || v === 'reject' || v === 'none' ? v : null;
}

export function sanitizePlan(raw, role, incomingOffer = null, tradeAllowed = true) {
  // "raw" is untrusted model output, so every field is checked and clamped here.
  const issues = [];
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (obj !== raw) issues.push('the answer was not a JSON object');

  const workers = { farm: 0, lumber: 0, quarry: 0 };
  const rw = obj.workers && typeof obj.workers === 'object' && !Array.isArray(obj.workers) ? obj.workers : null;
  if (!rw) issues.push('workers were missing');
  for (const key of BUILDING_KEYS) {
    const value = rw ? rw[key] : 0;
    if (rw && value !== undefined) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) issues.push(`${key} workers were unclear`);
      workers[key] = clampInt(value, 0, 30, 0);
    }
  }

  let build = 'none';
  if (typeof obj.build === 'string' && obj.build.trim()) {
    const b = obj.build.trim().toLowerCase();
    if (b === 'none' || STRUCTURE_KEYS.includes(b)) build = b;
    else issues.push('the build choice was not allowed');
  } else if (obj.build !== undefined && obj.build !== null) {
    issues.push('the build choice was not allowed');
  }

  let army = 0;
  if (obj.army !== undefined && obj.army !== null) {
    const n = Number(obj.army);
    if (!Number.isFinite(n) || n < 0) issues.push('the army count was unclear');
    army = clampInt(obj.army, 0, 30, 0);
  }

  let offer = null;
  if (obj.offer !== undefined && obj.offer !== null) {
    if (!tradeAllowed) {
      issues.push('the offer was ignored because both islands need a shipyard first');
    } else {
      offer = sanitizeOffer(obj.offer);
      if (!offer) issues.push('the offer was not valid and was ignored');
    }
  }

  let say = cleanText(obj.say, 160);
  if (!say) {
    say = 'I have made my choice.';
    issues.push('the message was empty');
  }

  const plan = { say, workers, build, army, offer };
  if (role === 'dolphin') {
    let reply = normalizeReply(obj.reply);
    if (incomingOffer) {
      if (!reply) issues.push('the trade reply was unclear');
      if (!reply || reply === 'none') reply = 'none';
    } else {
      if (reply && reply !== 'none') issues.push('a trade reply was ignored because Qwen made no offer');
      reply = 'none';
    }
    plan.reply = reply;
  }
  return { plan, issues };
}

export function sanitizeReply(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const issues = [];
  let reply = normalizeReply(obj.reply);
  if (reply === 'none' || !reply) {
    issues.push('the reply was unclear and was treated as a rejection');
    reply = 'reject';
  }
  let say = cleanText(obj.say, 160);
  if (!say) {
    say = reply === 'accept' ? 'Agreed.' : 'No deal.';
    issues.push('the message was empty');
  }
  return { reply, say, issues };
}

// ---------- Workers, production, forecast ----------

export function clampWorkers(raw, pop, caps) {
  const w = {};
  for (const key of BUILDING_KEYS) w[key] = clampInt(raw?.[key], 0, caps[key], 0);
  let over = w.farm + w.lumber + w.quarry - pop;
  for (const key of ['quarry', 'lumber', 'farm']) {
    if (over <= 0) break;
    const cut = Math.min(w[key], over);
    w[key] -= cut;
    over -= cut;
  }
  return w;
}

function plannedCapsFor(island, build) {
  const caps = jobCaps(island);
  if (build && BUILDINGS[build]) caps[build] += BUILDINGS[build].jobs;
  return caps;
}

export function displayWorkers(plan, island) {
  return clampWorkers(plan.workers, island.pop, plannedCapsFor(island, plan.build));
}

export function displayArmy(plan, island) {
  const workers = displayWorkers(plan, island);
  const used = workers.farm + workers.lumber + workers.quarry;
  return clampInt(plan?.army, 0, Math.max(0, island.pop - used), 0);
}

export function productionFor(islandId, pop, workers, event, army = 0) {
  const drought = Boolean(event && event.type === 'drought' && event.islandId === islandId);
  const farmRate = drought ? DROUGHT_FARM_FOOD : FARM_FOOD;
  const assigned = workers.farm + workers.lumber + workers.quarry;
  const foragers = Math.max(0, pop - assigned - clampInt(army, 0, pop, 0));
  return {
    food: foragers + workers.farm * farmRate,
    wood: workers.lumber * LUMBER_PER_WORKER,
    stone: workers.quarry * QUARRY_PER_WORKER,
    foragers,
    farmRate,
    drought,
  };
}

// Work out what would happen to one island this turn under a plan. Does not change state.
// resourceOverride lets trades or bots test a different starting stock.
export function forecastIsland(state, id, plan, resourceOverride = null, battle = null) {
  const island = state.islands[id];
  const res = { ...(resourceOverride || island.resources) };
  const buildings = { ...island.buildings };
  // Battle losses come out before the island works and eats. Battle never takes the last villager.
  const battleLoss = Math.max(0, Math.min(Math.trunc(Number(battle?.losses) || 0), Math.max(0, island.pop - 1)));
  const popBefore = island.pop - battleLoss;

  let built = null;
  let buildFailed = null;
  let buildFailReason = null;
  const requested = plan.build && plan.build !== 'none' ? plan.build : null;
  if (requested && BUILDINGS[requested]) {
    const cost = BUILDINGS[requested].cost;
    if (totalBuildings(buildings) >= MAX_BUILDINGS) {
      buildFailed = requested;
      buildFailReason = 'full';
    } else if (canAfford(res, cost)) {
      for (const r of RESOURCES) res[r] -= cost[r] || 0;
      buildings[requested] += 1;
      built = requested;
    } else {
      buildFailed = requested;
      buildFailReason = 'cost';
    }
  }

  const caps = capsFromBuildings(buildings);
  const workers = clampWorkers(plan.workers, popBefore, caps);
  const assignedWorkers = workers.farm + workers.lumber + workers.quarry;
  const availableForArmy = Math.max(0, popBefore - assignedWorkers);
  // With a battle, the soldiers who lived through it stay out of work for this turn.
  const army = battle && Number.isFinite(Number(battle.survivors))
    ? Math.min(clampInt(battle.survivors, 0, popBefore, 0), availableForArmy)
    : clampInt(plan.army, 0, availableForArmy, 0);
  const armySent = battle && Number.isFinite(Number(battle.sent))
    ? clampInt(battle.sent, 0, state.islands[id].pop, 0)
    : army;
  const prod = productionFor(id, popBefore, workers, state.event, army);
  res.food += prod.food;
  res.wood += prod.wood;
  res.stone += prod.stone;
  const tribute = state.middle?.owner === id ? { ...TWINROCK.tribute } : { wood: 0, stone: 0 };
  res.wood += tribute.wood;
  res.stone += tribute.stone;

  const wants = needsFor(popBefore);
  const deficits = { food: Math.max(0, wants.food - res.food), wood: Math.max(0, wants.wood - res.wood) };
  res.food = Math.max(0, res.food - wants.food);
  res.wood = Math.max(0, res.wood - wants.wood);

  const deathsFood = deficits.food > 0 ? Math.min(popBefore, Math.ceil(deficits.food / 2)) : 0;
  // Cold weakens the island, but it never takes the last villager. Only starvation can empty an island.
  let deathsWood = deficits.wood > 0 ? Math.ceil(deficits.wood / 3) : 0;
  if (deathsFood < popBefore) deathsWood = Math.min(deathsWood, Math.max(0, popBefore - deathsFood - 1));
  else deathsWood = 0;
  const deaths = { food: deathsFood, wood: deathsWood, total: deathsFood + deathsWood };
  let popAfter = popBefore - deaths.total;
  const starving = popBefore > 0 && popAfter === 0 && deathsFood > 0;

  const popCapAfter = BASE_HOMES + buildings.farm * FARMS_HOMES;
  const grew = deaths.total === 0 && popAfter > 0 && popAfter < popCapAfter && res.food >= GROWTH_FOOD;
  if (grew) popAfter += 1;

  return {
    islandId: id,
    built,
    buildFailed,
    buildFailReason,
    buildings,
    caps,
    workers,
    foragers: prod.foragers,
    army,
    armySent,
    battleLoss,
    tribute,
    prod,
    wants,
    deficits,
    deaths,
    starving,
    grew,
    popBefore,
    popAfter,
    popCap: popCapAfter,
    resources: res,
    buildingCount: totalBuildings(buildings),
    score: popAfter * 10 + res.food + res.wood + res.stone + totalBuildings(buildings) * 6,
  };
}

// ---------- Trading ----------

// Both islands need a shipyard before any trade can happen.
export function tradeOpen(state) {
  return ROLES.every((id) => (state.islands[id]?.buildings?.shipyard || 0) > 0);
}

// Move resources for an accepted offer. Proposer gives offer.give; receiver gives offer.want.
export function transferForOffer(state, proposer, offer) {
  if (!offer) return { ok: false, code: 'no_offer', error: 'There was no offer to settle.' };
  const receiverId = other(proposer);
  const a = state.islands[proposer];
  const b = state.islands[receiverId];
  const missing = [a, b].filter((island) => !(island.buildings?.shipyard > 0));
  if (missing.length) {
    const who = missing.map((island) => island.island).join(' and ');
    return { ok: false, code: 'no_shipyard', error: `${who} ${missing.length === 1 ? 'needs' : 'need'} a shipyard before trading.` };
  }
  if (a.resources[offer.give] < offer.giveAmount) {
    return { ok: false, code: 'proposer_short', error: `${a.ruler} does not have ${offer.giveAmount} ${offer.give}.` };
  }
  if (b.resources[offer.want] < offer.wantAmount) {
    return { ok: false, code: 'receiver_short', error: `${b.ruler} does not have ${offer.wantAmount} ${offer.want}.` };
  }
  a.resources[offer.give] -= offer.giveAmount;
  b.resources[offer.want] -= offer.wantAmount;
  b.resources[offer.give] += offer.giveAmount;
  a.resources[offer.want] += offer.wantAmount;
  return {
    ok: true,
    text: `${a.ruler} gives ${offer.giveAmount} ${offer.give} to ${b.ruler}, and ${b.ruler} gives ${offer.wantAmount} ${offer.want} to ${a.ruler}.`,
  };
}

function stockValue(resources) {
  let value = 0;
  for (const r of RESOURCES) {
    const kept = Math.min(resources[r], STOCK_CAP[r]);
    const extra = Math.max(0, resources[r] - STOCK_CAP[r]);
    value += (kept + extra * SURPLUS_FACTOR) * UNIT_VALUE[r];
  }
  return value;
}

function qualityOf(f) {
  let q = f.popAfter * 10 + f.buildingCount * 6 + stockValue(f.resources);
  if (f.resources.food < 3) q -= (3 - f.resources.food) * 1.5;
  if (f.resources.wood < 2) q -= (2 - f.resources.wood) * 1.5;
  return q;
}

function shouldAcceptOffer(state, id, basePlan, offer) {
  const island = state.islands[id];
  if (!tradeOpen(state)) return false;
  if (!offer || island.resources[offer.want] < offer.wantAmount) return false;
  const base = forecastIsland(state, id, basePlan);
  const adjusted = { ...island.resources };
  adjusted[offer.want] -= offer.wantAmount;
  adjusted[offer.give] += offer.giveAmount;
  const after = forecastIsland(state, id, basePlan, adjusted);
  if (after.deaths.total > base.deaths.total) return false;
  if ((after.resources.food < 1 && after.resources.food < base.resources.food) || (after.resources.wood < 1 && after.resources.wood < base.resources.wood)) return false;
  // A tiny loss is acceptable for a fair swap; a bad deal is not.
  return qualityOf(after) >= qualityOf(base) - 0.6;
}

// ---------- Built-in bots ----------

function planValue(f) {
  let value = f.popAfter * 10 + f.buildingCount * 6 + stockValue(f.resources);
  value -= Math.max(0, 3 - f.resources.food) * 1.2;
  value -= Math.max(0, 2 - f.resources.wood) * 1.5;
  value -= f.deaths.total * 30;
  return value;
}

function chooseBotAction(state, id, army = 0) {
  const island = state.islands[id];
  // Soldiers do not work, so only the villagers left after the army can take jobs or forage.
  const pop = Math.max(0, island.pop - army);
  const room = totalBuildings(island.buildings) < MAX_BUILDINGS;
  const builds = ['none', ...(room ? STRUCTURE_KEYS.filter((key) => canAfford(island.resources, BUILDINGS[key].cost)) : [])];
  let best = null;
  for (const build of builds) {
    const caps = plannedCapsFor(island, build);
    for (let farm = 0; farm <= Math.min(caps.farm, pop); farm++) {
      for (let lumber = 0; lumber <= Math.min(caps.lumber, pop - farm); lumber++) {
        for (let quarry = 0; quarry <= Math.min(caps.quarry, pop - farm - lumber); quarry++) {
          const plan = { workers: { farm, lumber, quarry }, build, army, offer: null, say: '' };
          const forecast = forecastIsland(state, id, plan);
          // First camp/quarry of a kind opens a new resource; a shipyard opens trade.
          let nudge = (build === 'quarry' && island.buildings.quarry === 0) || (build === 'lumber' && island.buildings.lumber === 0) ? 6 : 0;
          if (build === 'shipyard' && island.buildings.shipyard === 0) nudge += 28;
          const value = planValue(forecast) + nudge;
          if (!best || value > best.value + 1e-9) best = { value, plan, forecast };
        }
      }
    }
  }
  return best;
}

// Bots keep a light guard on Twinrock and challenge it in a slow rotation, so fighting
// happens without draining either island.
function chooseBotArmy(state, id, base) {
  if (!state.middle) return 0;
  const island = state.islands[id];
  const owner = state.middle.owner;
  const lastSent = state.middle.lastBattle?.sent?.[other(id)] || 0;
  let wish = 0;
  if (owner === id) wish = 1;
  else if (state.turn % 4 === (id === 'qwen' ? 0 : 2)) wish = Math.min(3, lastSent + 1);
  if (wish <= 0 || island.pop <= 2) return 0;
  wish = Math.min(wish, island.pop - 2);
  const choice = chooseBotAction(state, id, wish);
  if (choice.forecast.deaths.total > 0 || choice.forecast.resources.food < 2) return 0;
  // Taking Twinrock is worth a little more than the worker who marches.
  const bonus = owner !== id && wish > lastSent ? 7 : owner === id ? 2 : 0;
  return choice.value + bonus > base.value + 1e-9 ? wish : 0;
}

function offerMessage(want, giveAmt, give, wantAmt) {
  if (want === 'food') return `Our stores are thin. ${giveAmt} ${give} for ${wantAmt} food?`;
  if (want === 'wood') return `We need timber. ${giveAmt} ${give} for ${wantAmt} wood?`;
  return `Our builders need stone. ${giveAmt} ${give} for ${wantAmt} stone?`;
}

function createBotOffer(state, id, forecast) {
  if (!tradeOpen(state)) return null;
  const island = state.islands[id];
  const end = forecast.resources;
  // Leave a safety stock, and never promise more than the island holds before production.
  const spare = {
    food: Math.min(island.resources.food, Math.max(0, Math.floor(end.food - 3))),
    wood: Math.min(island.resources.wood, Math.max(0, Math.floor(end.wood - 2))),
    stone: Math.min(island.resources.stone, Math.max(0, Math.floor(end.stone - 4))),
  };

  let want = null;
  let wantAmt = 1;
  let calmSwap = false;
  if (end.food < 3) {
    want = 'food';
    wantAmt = Math.min(4, Math.max(1, 4 - end.food));
  } else if (end.wood < 2) {
    want = 'wood';
    wantAmt = Math.min(4, Math.max(1, 3 - end.wood));
  } else if (id === 'qwen' && end.stone < 6) {
    want = 'stone';
    wantAmt = 3;
  } else if (id === 'dolphin' && end.wood < 8) {
    want = 'wood';
    wantAmt = 3;
  } else if (id === 'qwen' && end.wood >= 9 && end.stone < 9) {
    want = 'stone';
    wantAmt = 2;
  } else if (id === 'dolphin' && end.stone >= 10 && end.wood < 12) {
    want = 'wood';
    wantAmt = 2;
  }
  const partner = state.islands[other(id)];
  if (!want) {
    // When stores are healthy, still look for a small fair swap so trade keeps going all game.
    const swaps = RESOURCES.filter((r) => partner.resources[r] >= 5 && RESOURCES.some((g) => g !== r && spare[g] >= 2));
    if (!swaps.length) return null;
    want = pick(swaps, state.turn + (id === 'qwen' ? 0 : 3));
    wantAmt = 2;
    calmSwap = true;
  }

  const givers = RESOURCES.filter((r) => r !== want && spare[r] >= 1).sort((a, b) => spare[b] * UNIT_VALUE[b] - spare[a] * UNIT_VALUE[a]);
  if (!givers.length) return null;
  // Do not ask for something the other island does not hold right now.
  if (partner.resources[want] < 1) return null;
  const give = givers[0];
  const budgetWant = Math.max(1, Math.floor((spare[give] * UNIT_VALUE[give]) / UNIT_VALUE[want]));
  let wantAmount = Math.max(1, Math.min(wantAmt, budgetWant, 6, partner.resources[want]));
  let giveAmount = Math.ceil((wantAmount * UNIT_VALUE[want]) / UNIT_VALUE[give]);
  giveAmount = Math.max(1, Math.min(spare[give], giveAmount, 10));
  // If rounding left one side short, trim the request to keep the offer fair.
  wantAmount = Math.max(1, Math.min(wantAmount, Math.floor((giveAmount * UNIT_VALUE[give]) / UNIT_VALUE[want])));
  const offer = {
    give,
    giveAmount,
    want,
    wantAmount,
    message: calmSwap ? `Fair swap? ${giveAmount} ${give} for ${wantAmount} ${want}.` : offerMessage(want, giveAmount, give, wantAmount),
  };
  // Do not repeat an offer that was already turned down; say something new or stay quiet.
  if (state.declinedOffers[id] === offerKey(offer)) return null;
  return offer;
}

function offerKey(offer) {
  return `${offer.give}:${offer.giveAmount}>${offer.want}:${offer.wantAmount}`;
}

const PLAN_LINES = {
  qwen: [
    'The forest provides, if we plan well.',
    'My people look to the woods and the sea today.',
    'Steady hands and full stores.',
    'We will make what we need and trade for the rest.',
  ],
  dolphin: [
    'The mountain is rich; our needs are simple.',
    'Stone is heavy, but so is hunger.',
    'We will work the quarries and watch our stores.',
    'A calm harbor makes for clear choices.',
  ],
};
const ACCEPT_LINES = ['A fair deal. Agreed.', 'Agreed. Send it across.', 'Done. May it help us both.'];
const REJECT_LINES = ['Not this time. I cannot spare it.', 'No deal. I need what I have.', 'I must decline, friend.'];

function createBotQwenPlan(state) {
  const base = chooseBotAction(state, 'qwen');
  const army = chooseBotArmy(state, 'qwen', base);
  const choice = army > 0 ? chooseBotAction(state, 'qwen', army) : base;
  const plan = { ...choice.plan, army };
  const offer = createBotOffer(state, 'qwen', choice.forecast);
  return { ...plan, offer, reply: undefined, say: pick(PLAN_LINES.qwen, state.turn) };
}

function createBotDolphinPlan(state, incomingOffer) {
  const base = chooseBotAction(state, 'dolphin');
  const army = chooseBotArmy(state, 'dolphin', base);
  const choice = army > 0 ? chooseBotAction(state, 'dolphin', army) : base;
  const plan = { ...choice.plan, army };
  let reply = 'none';
  let offer = null;
  if (incomingOffer) {
    reply = shouldAcceptOffer(state, 'dolphin', plan, incomingOffer) ? 'accept' : 'reject';
    if (reply === 'reject') offer = createBotOffer(state, 'dolphin', choice.forecast);
  } else {
    offer = createBotOffer(state, 'dolphin', choice.forecast);
  }
  return { ...plan, reply, offer, say: pick(PLAN_LINES.dolphin, state.turn + 1) };
}

function createBotQwenReply(state, basePlan, offer) {
  const accept = shouldAcceptOffer(state, 'qwen', basePlan, offer);
  return {
    reply: accept ? 'accept' : 'reject',
    say: accept ? pick(ACCEPT_LINES, state.turn) : pick(REJECT_LINES, state.turn + 1),
  };
}

// ---------- Twinrock and armies ----------

function armySentBy(island, plan) {
  return clampInt(plan?.army, 0, Math.max(0, island.pop), 0);
}

// Settle the marches on Twinrock. The middle island can change hands here, and battle
// never takes the last villager of an island. Only starvation can empty an island.
export function resolveBattle(state, qPlan, dPlan) {
  const sent = {
    qwen: armySentBy(state.islands.qwen, qPlan),
    dolphin: armySentBy(state.islands.dolphin, dPlan),
  };
  const prevOwner = state.middle.owner;
  const losses = { qwen: 0, dolphin: 0 };
  const fought = sent.qwen > 0 && sent.dolphin > 0;
  const someoneMarched = sent.qwen > 0 || sent.dolphin > 0;
  let owner = prevOwner;

  if (fought) {
    // Both sides lose soldiers equal to the smaller army. The larger army keeps the field.
    const low = Math.min(sent.qwen, sent.dolphin);
    losses.qwen = low;
    losses.dolphin = low;
    owner = sent.qwen === sent.dolphin ? null : sent.qwen > sent.dolphin ? 'qwen' : 'dolphin';
  } else if (someoneMarched) {
    owner = sent.qwen > 0 ? 'qwen' : 'dolphin';
  }

  for (const id of ROLES) {
    losses[id] = Math.max(0, Math.min(losses[id], Math.max(0, state.islands[id].pop - 1)));
  }
  const survivors = { qwen: sent.qwen - losses.qwen, dolphin: sent.dolphin - losses.dolphin };
  const changed = owner !== prevOwner;
  const names = { qwen: ISLANDS.qwen.ruler, dolphin: ISLANDS.dolphin.ruler };
  const soldierWord = (n) => (n === 1 ? 'soldier' : 'soldiers');

  let title;
  let text;
  if (fought) {
    const lossBits = [];
    if (losses.qwen > 0) lossBits.push(`Qwen lost ${losses.qwen}`);
    if (losses.dolphin > 0) lossBits.push(`Dolphin lost ${losses.dolphin}`);
    text = `Qwen sent ${sent.qwen} ${soldierWord(sent.qwen)} and Dolphin sent ${sent.dolphin} ${soldierWord(sent.dolphin)}.`;
    if (lossBits.length) text += ` ${lossBits.join('; ')}.`;
    if (owner === null) {
      title = 'No one holds Twinrock';
      text += ' Both armies broke, and Twinrock is unclaimed.';
    } else if (changed) {
      title = `${names[owner]} takes Twinrock in battle`;
      text += ` ${names[owner]} holds Twinrock.`;
    } else {
      title = `${names[owner]} holds Twinrock in battle`;
      text += ` ${names[owner]} still holds Twinrock.`;
    }
  } else if (changed) {
    title = `${names[owner]} takes Twinrock`;
    text = `${names[owner]} marched ${sent[owner]} ${soldierWord(sent[owner])} to Twinrock. Nobody opposed them, so ${names[owner]} takes the island.`;
  } else if (someoneMarched) {
    const holder = sent.qwen > 0 ? 'qwen' : 'dolphin';
    title = `${names[holder]} holds Twinrock`;
    text = `${names[holder]} marched ${sent[holder]} ${soldierWord(sent[holder])} to hold Twinrock.`;
  } else {
    title = owner === null ? 'Twinrock is unclaimed' : `${names[owner]} holds Twinrock`;
    text = owner === null ? 'Nobody marched on Twinrock.' : `${names[owner]} still holds Twinrock. Nobody marched against them.`;
  }

  state.middle.owner = owner;
  state.middle.lastBattle = { turn: state.turn + 1, sent, losses, survivors, owner, fought, text };
  return {
    owner,
    prevOwner,
    sent,
    losses,
    survivors,
    fought,
    changed,
    log: fought || changed,
    tone: fought ? 'bad' : 'good',
    title,
    text,
  };
}

// ---------- Turn flow ----------

function logCleanup(state, ruler, issues) {
  if (!issues.length) return;
  addLog(state, {
    kind: 'system',
    tone: 'note',
    title: `${ruler}'s answer was adjusted`,
    text: `The rules engine cleaned up the reply: ${issues.slice(0, 3).join('; ')}.`,
  });
}

function handleAiFailure(state, role, error, opts) {
  const ruler = ISLANDS[role].ruler;
  const island = ISLANDS[role].island;
  const reason = cleanText(error?.message || 'Unknown model error.', 130);
  const noAnswer = error?.code === 'empty' || error?.code === 'parse';
  addLog(state, {
    kind: 'system',
    tone: 'warn',
    title: noAnswer ? `${ruler} gave no answer` : 'Built-in bot stepped in',
    text: noAnswer
      ? `${ruler}'s local model gave no answer after a retry. ${island} used its default move (built-in bot).`
      : `${ruler} could not answer with the local model: ${reason} The built-in bot took this move.`,
  });
  if (typeof opts.onAiError === 'function') opts.onAiError(error, role);
}

function planEntry(state, role, plan, incomingOffer = null) {
  const island = state.islands[role];
  const actions = { workers: displayWorkers(plan, island), army: displayArmy(plan, island), build: plan.build };
  if (role === 'dolphin') {
    actions.reply = incomingOffer ? plan.reply : null;
    actions.counter = Boolean(incomingOffer && plan.reply === 'reject' && plan.offer);
  }
  return {
    kind: 'ai',
    actor: role,
    text: plan.say,
    actions,
    offer: plan.offer,
    offerIsCounter: Boolean(role === 'dolphin' && incomingOffer && plan.reply === 'reject' && plan.offer),
  };
}

function settleOffer(state, proposer, offer, accepted, responseKind) {
  const receiverId = other(proposer);
  const a = state.islands[proposer];
  const b = state.islands[receiverId];
  if (!accepted) {
    state.declinedOffers[proposer] = offerKey(offer);
    const title = responseKind === 'none' ? `${b.ruler} gives no answer` : `${b.ruler} rejects the offer`;
    addLog(state, {
      kind: 'decline',
      tone: 'neutral',
      title,
      text: `${a.ruler} offered ${offer.giveAmount} ${offer.give} for ${offer.wantAmount} ${offer.want}. Nothing changed hands.`,
    });
    state.lastTrade = { accepted: false, proposer, receiver: receiverId, text: `${b.ruler} declined ${a.ruler}'s offer` };
    return;
  }
  const result = transferForOffer(state, proposer, offer);
  if (!result.ok) {
    const noYard = result.code === 'no_shipyard';
    addLog(state, {
      kind: 'decline',
      tone: 'bad',
      title: noYard ? 'Trade needs shipyards' : 'The deal fell through',
      text: noYard ? `${result.error} Nothing changed hands.` : `${result.error} The trade was cancelled.`,
    });
    state.lastTrade = { accepted: false, proposer, receiver: receiverId, text: noYard ? `${result.error} No trade.` : `${a.ruler}'s deal fell through` };
    return;
  }
  delete state.declinedOffers[proposer];
  addLog(state, { kind: 'deal', tone: 'good', title: 'Deal struck', text: result.text });
  state.lastTrade = {
    accepted: true,
    proposer,
    receiver: receiverId,
    text: `${a.ruler} ${offer.giveAmount} ${offer.give} ⇄ ${b.ruler} ${offer.wantAmount} ${offer.want}`,
  };
}

function applyIslandTurn(state, id, plan, battle = null) {
  const island = state.islands[id];
  const f = forecastIsland(state, id, plan, null, battle);
  island.resources = f.resources;
  island.buildings = f.buildings;
  island.pop = f.popAfter;
  island.army = f.armySent;
  island.lastReport = {
    built: f.built,
    buildFailed: f.buildFailed,
    buildFailReason: f.buildFailReason,
    workers: f.workers,
    caps: f.caps,
    foragers: f.foragers,
    army: f.army,
    armySent: f.armySent,
    battleLoss: f.battleLoss,
    tribute: f.tribute,
    prod: f.prod,
    wants: f.wants,
    deficits: f.deficits,
    deaths: f.deaths,
    starving: f.starving,
    grew: f.grew,
    popBefore: f.popBefore,
    popAfter: f.popAfter,
    popCap: f.popCap,
    drought: f.prod.drought,
  };
  return f;
}

function ledgerEntry(state, id, f) {
  const def = ISLANDS[id];
  const lines = [];
  const alerts = [];
  if (f.built) {
    lines.push(`Built a ${BUILDINGS[f.built].name.toLowerCase()}.`);
  } else if (f.buildFailed && f.buildFailReason === 'full') {
    lines.push(`No room left for a ${BUILDINGS[f.buildFailed].name.toLowerCase()} (${MAX_BUILDINGS} buildings is the limit). No building started.`);
  } else if (f.buildFailed) {
    lines.push(`Could not afford a ${BUILDINGS[f.buildFailed].name.toLowerCase()} (needs ${costText(BUILDINGS[f.buildFailed].cost)}). No building started.`);
  } else {
    lines.push('Started no new building.');
  }
  if (f.battleLoss > 0) {
    lines.push(`Army: ${f.armySent} marched to Twinrock; ${f.battleLoss} fell in battle.`);
  } else if (f.armySent > 0) {
    lines.push(`Army: ${f.armySent} marched to Twinrock and came home safe.`);
  }
  lines.push(`Work: ${f.workers.farm}/${f.caps.farm} farm, ${f.workers.lumber}/${f.caps.lumber} lumber, ${f.workers.quarry}/${f.caps.quarry} quarry; ${f.foragers} foraging and ${f.army} in the army.`);
  lines.push(`Produced ${f.prod.food} food, ${f.prod.wood} wood, ${f.prod.stone} stone.`);
  if (f.tribute.wood || f.tribute.stone) lines.push(`Twinrock sent ${f.tribute.wood} wood and ${f.tribute.stone} stone.`);
  lines.push(`Ate ${f.wants.food} food and burned ${f.wants.wood} wood.`);

  if (f.deficits.food > 0) alerts.push(`${f.deficits.food} food short — ${f.deaths.food} villagers starved.`);
  if (f.deficits.wood > 0) alerts.push(`${f.deficits.wood} wood short — ${f.deaths.wood} villagers died of cold.`);
  if (f.starving) alerts.push(`Famine: everyone on ${def.island} has starved.`);
  if (f.grew) lines.push(`A new villager arrived. Population is now ${f.popAfter}.`);
  lines.push(`Ends with ${f.popAfter} villagers · ${f.resources.food} food · ${f.resources.wood} wood · ${f.resources.stone} stone.`);

  return {
    kind: 'ledger',
    actor: id,
    tone: f.deaths.total > 0 ? 'danger' : 'neutral',
    title: `${def.island} after the turn`,
    lines,
    alerts,
  };
}

function finishGame(state, starved) {
  const a = state.islands.qwen;
  const b = state.islands.dolphin;
  const scores = { qwen: scoreOf(a), dolphin: scoreOf(b) };
  state.scores = scores;
  const victory = starved.length === 1 ? other(starved[0]) : 'tie';
  const details = starved.map((id) => {
    const report = state.islands[id].lastReport;
    return {
      id,
      ruler: ISLANDS[id].ruler,
      island: ISLANDS[id].island,
      popBefore: report?.popBefore ?? 0,
      starved: report?.deaths?.food ?? 0,
      foodShort: report?.deficits?.food ?? 0,
    };
  });
  let title;
  let subtitle;
  if (details.length === 2) {
    title = `Both islands starve on turn ${state.turn}`;
    subtitle = 'Forest Isle and Stonehaven both ran out of food on turn ' + state.turn + '. No villagers are left.';
  } else {
    const loser = details[0];
    title = `${ISLANDS[victory].ruler} wins as ${loser.island} starves`;
    subtitle = `${loser.island} ran out of food on turn ${state.turn}. All ${loser.popBefore} ${loser.popBefore === 1 ? 'villager' : 'villagers'} starved.`;
  }

  state.status = 'ended';
  state.winner = victory;
  state.result = { winner: victory, reason: 'starvation', scores, title, subtitle, collapsed: [...starved], starved: details, turn: state.turn };
  const logTitle = details.length === 1 ? `${details[0].island} starves on turn ${state.turn}` : `Both islands starve on turn ${state.turn}`;
  addLog(state, { kind: 'system', turn: state.turn, tone: 'final', title: logTitle, text: `${title}. ${subtitle}` });
}

// Play one full turn.
// opts: { mode: 'bot'|'ai', models: {qwen, dolphin}, rng, onThinking(actor, text),
//         onThinkingUpdate(role, entry, 'start'|'delta'|'end'), onProgress, onAiError }
export async function playTurn(state, opts = {}) {
  if (state.status !== 'playing') return state;
  const mode = opts.mode === 'ai' ? 'ai' : 'bot';
  const models = opts.models || {};
  const rng = opts.rng || Math.random;
  const progress = () => {
    if (typeof opts.onProgress === 'function') opts.onProgress(state);
  };
  const thinking = (actor, text) => {
    if (typeof opts.onThinking === 'function') opts.onThinking(actor, text);
  };
  const notify = (event, item) => notifyThinking(opts, event, item);
  const startModelEntry = (role, phase, model) => addThinkingEntry(state, role, {
    phase,
    kind: phase === 'reply' ? 'raw' : supportsNativeThinking(model) ? 'native' : 'raw',
    model: model || '',
  }, opts, 'start');
  const appendDelta = (item, delta) => {
    if (delta.thinking) item.thinking += delta.thinking;
    if (delta.content) item.content += delta.content;
    notify('delta', item);
  };
  const markModelDone = (item, result) => {
    item.thinking = result.thinking || '';
    item.content = result.content || '';
    if (item.phase !== 'reply') item.kind = result.nativeThinking ? 'native' : 'raw';
    item.status = 'done';
    notify('end', item);
  };
  const markModelFailed = (item, error, botSummary) => {
    item.status = 'error';
    item.error = cleanText(error?.message || 'The model did not answer.', 180);
    if (botSummary) item.botSummary = botSummary;
    notify('end', item);
  };
  const addBotEntry = (role, phase, summary, fallback = false) => {
    const item = addThinkingEntry(state, role, { phase, kind: 'bot', status: 'done', fallback }, opts, 'start');
    item.botSummary = summary;
    notify('end', item);
    return item;
  };

  const turn = state.turn + 1;
  const turnStart = {
    qwen: { ...state.islands.qwen.resources },
    dolphin: { ...state.islands.dolphin.resources },
  };
  for (const id of ROLES) {
    state.islands[id].lastDelta = { food: 0, wood: 0, stone: 0 };
    state.islands[id].army = 0;
  }
  state.lastTrade = null;

  // 1. Event
  const event = rollEvent(state, rng);
  state.event = event;
  state.eventTurn = turn;
  state.lastEventType = event.type;
  addLog(state, { kind: 'event', tone: event.tone, title: event.title, text: event.text, eventType: event.type });
  progress();

  // If a model is unreachable or times out, use bots for the rest of this turn so one slow model
  // cannot stall the turn several times. A bad JSON answer only falls back for that one call.
  let useAi = mode === 'ai';
  let aiFailedThisTurn = false;
  const stopAiForTurn = (error) => {
    aiFailedThisTurn = true;
    if (['offline', 'timeout', 'model_missing', 'server'].includes(error?.code)) useAi = false;
  };

  // 2. Qwen plans and may make an offer
  thinking('qwen', 'Qwen is deciding…');
  let qPlan;
  if (useAi) {
    const item = startModelEntry('qwen', 'plan', models.qwen);
    try {
      const result = await requestPlan('qwen', state, {
        model: models.qwen,
        onDelta: (delta) => appendDelta(item, delta),
        onRetry: () => {
          item.thinking = '';
          item.content = '';
          notify('delta', item);
        },
      });
      markModelDone(item, result);
      const cleaned = sanitizePlan(result.data, 'qwen', null, tradeOpen(state));
      qPlan = cleaned.plan;
      logCleanup(state, 'Qwen', cleaned.issues);
    } catch (error) {
      handleAiFailure(state, 'qwen', error, opts);
      stopAiForTurn(error);
      qPlan = createBotQwenPlan(state);
      markModelFailed(item, error, describeBotPlan(qPlan, 'qwen', state));
    }
  } else {
    qPlan = createBotQwenPlan(state);
    addBotEntry('qwen', 'plan', describeBotPlan(qPlan, 'qwen', state), mode === 'ai' && aiFailedThisTurn);
  }
  addLog(state, planEntry(state, 'qwen', qPlan));
  progress();

  // 3. Dolphin plans, answers Qwen's offer, and may make its own offer
  thinking('dolphin', qPlan.offer ? "Dolphin is reading Qwen's offer…" : 'Dolphin is deciding…');
  let dPlan;
  if (useAi) {
    const item = startModelEntry('dolphin', 'plan', models.dolphin);
    try {
      const result = await requestPlan('dolphin', state, {
        model: models.dolphin,
        incomingPlan: qPlan,
        onDelta: (delta) => appendDelta(item, delta),
        onRetry: () => {
          item.thinking = '';
          item.content = '';
          notify('delta', item);
        },
      });
      markModelDone(item, result);
      const cleaned = sanitizePlan(result.data, 'dolphin', qPlan.offer, tradeOpen(state));
      dPlan = cleaned.plan;
      logCleanup(state, 'Dolphin', cleaned.issues);
    } catch (error) {
      handleAiFailure(state, 'dolphin', error, opts);
      stopAiForTurn(error);
      dPlan = createBotDolphinPlan(state, qPlan.offer);
      markModelFailed(item, error, describeBotPlan(dPlan, 'dolphin', state, qPlan.offer));
    }
  } else {
    dPlan = createBotDolphinPlan(state, qPlan.offer);
    addBotEntry('dolphin', 'plan', describeBotPlan(dPlan, 'dolphin', state, qPlan.offer), mode === 'ai' && aiFailedThisTurn);
  }
  addLog(state, planEntry(state, 'dolphin', dPlan, qPlan.offer));
  progress();

  if (qPlan.offer) {
    settleOffer(state, 'qwen', qPlan.offer, dPlan.reply === 'accept', dPlan.reply);
    progress();
  }

  // 4. Qwen answers Dolphin's offer (or counteroffer)
  if (dPlan.offer) {
    thinking('qwen', 'Qwen is answering Dolphin…');
    const basePlan = { workers: qPlan.workers, build: qPlan.build, army: qPlan.army };
    let qReply;
    if (useAi) {
      const item = startModelEntry('qwen', 'reply', models.qwen);
      try {
        const result = await requestReply(state, dPlan.offer, dPlan.say, {
          model: models.qwen,
          onDelta: (delta) => appendDelta(item, delta),
          onRetry: () => {
            item.thinking = '';
            item.content = '';
            notify('delta', item);
          },
        });
        markModelDone(item, result);
        const cleaned = sanitizeReply(result.data);
        qReply = { reply: cleaned.reply, say: cleaned.say };
        logCleanup(state, 'Qwen', cleaned.issues);
      } catch (error) {
        handleAiFailure(state, 'qwen', error, opts);
        stopAiForTurn(error);
        qReply = createBotQwenReply(state, basePlan, dPlan.offer);
        markModelFailed(item, error, describeBotReply(qReply, dPlan.offer));
      }
    } else {
      qReply = createBotQwenReply(state, basePlan, dPlan.offer);
      addBotEntry('qwen', 'reply', describeBotReply(qReply, dPlan.offer), mode === 'ai' && aiFailedThisTurn);
    }
    addLog(state, { kind: 'ai', actor: 'qwen', text: qReply.say, reply: qReply.reply, replyTo: 'dolphin' });
    progress();
    settleOffer(state, 'dolphin', dPlan.offer, qReply.reply === 'accept', qReply.reply === 'accept' ? 'accept' : 'reject');
    progress();
  }

  // 5. Armies march on Twinrock and fight for the middle island
  thinking('resolve', 'Resolving the turn…');
  const battle = resolveBattle(state, qPlan, dPlan);
  if (battle.log) addLog(state, { kind: 'battle', tone: battle.tone, title: battle.title, text: battle.text });
  progress();

  // 6. Build, work, eat and grow on both islands
  const results = {};
  for (const id of ROLES) {
    results[id] = applyIslandTurn(state, id, id === 'qwen' ? qPlan : dPlan, {
      sent: battle.sent[id],
      losses: battle.losses[id],
      survivors: battle.survivors[id],
    });
  }
  for (const id of ROLES) {
    const island = state.islands[id];
    island.lastDelta = {};
    for (const r of RESOURCES) island.lastDelta[r] = island.resources[r] - turnStart[id][r];
  }
  for (const id of ROLES) addLog(state, ledgerEntry(state, id, results[id]));
  progress();

  state.turn = turn;
  refreshScores(state);

  const starved = ROLES.filter((id) => state.islands[id].pop <= 0);
  if (starved.length > 0) finishGame(state, starved);
  else progress();
  return state;
}
