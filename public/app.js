// Tidewinds browser UI: renders the 3D world, live thinking panels, trade strip, HUD and Chronicle,
// and runs the turn buttons.

import {
  createGame, playTurn, addSystemEntry, ISLANDS, BUILDINGS, BUILDING_KEYS, RESOURCES, ROLES,
  jobCaps, popCap, needsFor, other, scoreOf, scoreParts, tradeOpen,
} from './game.js';
import { fetchInstalledModels, chooseModels } from './ai.js';
import { initWorld } from './world.js';

const $ = (id) => document.getElementById(id);

const app = {
  game: createGame(),
  mode: 'bot',
  models: { qwen: null, dolphin: null },
  ollama: { checked: false, running: false, installed: [], error: '' },
  ready: false,
  running: false,
  auto: false,
  speed: 2200,
  thinking: null,
  modePinned: false,
  lastAiError: null,
  forceLogScroll: true,
  forceThinkScroll: true,
  thinkTab: 'qwen',
  world: null,
};
let autoRunId = 0;
const els = {};

const EVENT_ICON = { calm: 'wave', storm: 'storm', drought: 'drought', blight: 'blight', rockslide: 'rockslide', boom: 'boom', shipwreck: 'ship' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function cap(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- Cached elements ----------

function cacheEls() {
  const ids = [
    'alertBar', 'turnBlock', 'turnNow', 'turnStatus', 'runBtn', 'runLabel', 'runIcon',
    'speedSelect', 'modelsBtn', 'modelDot', 'newBtn', 'tideReport', 'tideTurn', 'tideIcon', 'tideText', 'tradeState', 'tradeKicker', 'tradeText',
    'log', 'logCount', 'modelsDialog', 'modelsForm', 'modelsCloseBtn', 'modelsCancelBtn', 'modelsSaveBtn', 'modelsReconnectBtn', 'ollamaStatus',
    'modeAI', 'modeBot', 'qwenModelSelect', 'dolphinModelSelect', 'modelsError', 'modelHint', 'resultDialog', 'resultContent',
    'layout', 'worldViewport', 'worldCanvas', 'worldLoading', 'worldFallback',
    'thinkFeed', 'thinkFoot', 'thinkTabQwen', 'thinkTabDolphin', 'thinkTitle',
  ];
  for (const id of ids) els[id] = $(id);
  els.thinkTabs = document.querySelector('.think-tabs');
  els.islands = {};
  for (const id of ROLES) {
    const Title = cap(id);
    const card = $(`hud${Title}`);
    const refs = {
      card,
      pop: $(`${id}Pop`), popCap: $(`${id}PopCap`), needs: $(`${id}Needs`), army: $(`${id}Army`), foot: $(`${id}Foot`), score: $(`${id}Score`),
      chips: {},
      shipyard: null,
    };
    for (const r of RESOURCES) {
      refs[r] = $(`${id}${cap(r)}`);
      refs[`${r}Delta`] = $(`${id}${cap(r)}Delta`);
    }
    for (const key of BUILDING_KEYS) {
      const chip = card.querySelector(`.bld-chip[data-b="${key}"]`);
      refs.chips[key] = {
        chip,
        count: chip.querySelector('[data-b-count]'),
        workers: chip.querySelector('[data-b-workers]'),
        slots: chip.querySelector('[data-b-slots]'),
      };
    }
    const shipyardChip = card.querySelector('.bld-chip[data-b="shipyard"]');
    refs.shipyard = {
      chip: shipyardChip,
      count: shipyardChip.querySelector('[data-b-count]'),
      note: shipyardChip.querySelector('[data-b-note]'),
    };
    els.islands[id] = refs;
  }
}

function alertButton(action, label, variant = 'ghost') {
  return `<button type="button" class="btn btn-${variant} btn-small" data-action="${action}">${esc(label)}</button>`;
}

function alertHtml(iconName, title, bodyHtml, actionsHtml) {
  return `<div class="alert-inner"><span class="alert-icon" aria-hidden="true">${icon(iconName)}</span><div class="alert-text"><strong class="alert-title">${esc(title)}</strong><p>${bodyHtml}</p></div><div class="alert-actions">${actionsHtml}</div></div>`;
}

// ---------- Layout ----------

function fitLayout() {
  if (!els.layout) return;
  if (window.innerWidth <= 1120) {
    els.layout.style.height = '';
    return;
  }
  const top = els.layout.getBoundingClientRect().top;
  const h = Math.max(620, Math.floor(window.innerHeight - top - 12));
  els.layout.style.height = `${h}px`;
}

// ---------- Controls, alerts, tide report ----------

function renderControls() {
  const game = app.game;
  const playing = game.status === 'playing';
  els.runBtn.disabled = !app.ready || !playing;
  els.runBtn.classList.toggle('is-active', app.auto);
  els.runBtn.setAttribute('aria-pressed', String(app.auto));
  els.runLabel.textContent = !playing ? 'Game Over' : app.auto ? 'Pause' : 'Resume';
  els.runIcon.setAttribute('href', app.auto ? '#i-pause' : '#i-play');
  els.speedSelect.disabled = !app.ready || !playing;
  els.modelsBtn.disabled = app.running || !app.ready;
  els.newBtn.disabled = app.running;

  els.turnNow.textContent = String(playing ? game.turn + 1 : game.turn);

  let status;
  if (!app.ready) status = 'Checking local models…';
  else if (!playing) status = 'Game over';
  else if (app.thinking) {
    if (app.thinking.actor === 'qwen') status = 'Qwen is thinking…';
    else if (app.thinking.actor === 'dolphin') status = 'Dolphin is thinking…';
    else status = 'Resolving the turn…';
  } else if (app.running) status = 'Resolving the turn…';
  else if (!app.auto) status = 'Paused';
  else if (game.turn === 0) status = 'Starting the first turn…';
  else status = 'Next turn coming up…';
  els.turnStatus.textContent = status;
  els.turnBlock.classList.toggle('is-busy', playing && (app.running || app.auto));

  const dot = els.modelDot;
  dot.className = 'model-dot';
  let title = 'Checking Ollama…';
  if (app.ollama.checked) {
    if (!app.ollama.running) {
      dot.classList.add('is-offline');
      title = 'Ollama is not running';
    } else if (!app.models.qwen || !app.models.dolphin) {
      dot.classList.add('is-partial');
      title = 'Ollama is running, but a Qwen or Dolphin model is missing';
    } else {
      dot.classList.add('is-online');
      title = `Ollama online · Qwen: ${app.models.qwen} · Dolphin: ${app.models.dolphin}`;
    }
  }
  els.modelsBtn.title = `${title} — open model settings`;

  if (app.world) app.world.setActivity(app.thinking?.actor || null, app.thinking?.text || '');
}

function renderAlert() {
  let html = '';
  let kind = 'warn';
  const { checked, running, installed, error } = app.ollama;
  const missing = [];
  if (checked && running) {
    if (!app.models.qwen) missing.push('a Qwen model');
    if (!app.models.dolphin) missing.push('a Dolphin model');
  }

  if (checked && !running) {
    kind = 'warn';
    const why = esc(error || 'Ollama is not running at localhost:11434.');
    html = alertHtml(
      'alert',
      'Ollama is not running',
      `${why} Start Ollama on this computer, then click Reconnect. You can play now with the simple built-in bots.`,
      `${alertButton('reconnect', 'Reconnect', 'primary')}${alertButton('models', 'Models & mode')}`,
    );
  } else if (checked && missing.length) {
    kind = 'warn';
    const installedText = installed.length
      ? `Installed: ${installed.slice(0, 8).map(esc).join(', ')}${installed.length > 8 ? ', …' : ''}.`
      : 'No models are installed yet.';
    const pulls = [];
    if (!app.models.qwen) pulls.push('<code>ollama pull qwen3:8b</code>');
    if (!app.models.dolphin) pulls.push('<code>ollama pull dolphin3:8b</code>');
    html = alertHtml(
      'alert',
      'A local model is missing',
      `Ollama is running, but I could not find ${missing.join(' or ')} among the installed models. ${installedText} Pick models yourself, or pull one with ${pulls.join(' and ')}. The built-in bots can play right now.`,
      `${alertButton('models', 'Choose models', 'primary')}${alertButton('use-bots', 'Use bots')}${alertButton('reconnect', 'Reconnect')}`,
    );
  } else if (checked && app.mode === 'bot') {
    kind = 'info';
    html = alertHtml(
      'bot',
      'Bot mode is on',
      'Both islands are controlled by the simple built-in bots. Qwen and Dolphin are connected and ready whenever you want them.',
      `${alertButton('use-ai', 'Play with local AI', 'primary')}${alertButton('models', 'Models')}`,
    );
  } else if (checked && app.mode === 'ai' && app.lastAiError) {
    kind = 'warn';
    const why = esc(app.lastAiError.message || 'The local model did not answer.');
    html = alertHtml(
      'alert',
      'A local-model call failed',
      `${why} The built-in bot covered that move. The game will try the models again next turn.`,
      `${alertButton('dismiss-ai-error', 'Dismiss')}${alertButton('models', 'Models')}`,
    );
  }

  els.alertBar.className = `alert${html ? ` is-${kind}` : ''}`;
  els.alertBar.innerHTML = html;
  els.alertBar.hidden = !html;
}

function renderTideReport() {
  const { game } = app;
  const event = game.event;
  if (!event) {
    els.tideReport.dataset.tone = 'calm';
    els.tideTurn.textContent = 'Before turn 1';
    els.tideIcon.innerHTML = icon('wave');
    els.tideText.textContent = 'The islands are quiet. The first turn starts on its own.';
    return;
  }
  els.tideReport.dataset.tone = event.tone || 'calm';
  els.tideTurn.textContent = `Turn ${game.eventTurn || game.turn}`;
  els.tideIcon.innerHTML = icon(EVENT_ICON[event.type] || 'wave');
  els.tideText.innerHTML = `<strong>${esc(event.title)}.</strong> ${esc(event.text)}`;
}

// ---------- HUD ----------

function initialWorkers(island) {
  const caps = jobCaps(island);
  let left = island.pop;
  const workers = {};
  for (const key of BUILDING_KEYS) {
    workers[key] = Math.min(caps[key], left);
    left -= workers[key];
  }
  return workers;
}

function footNote(report) {
  if (!report) return { html: 'Waiting for the first turn.', tone: '' };
  const builtName = report.built ? BUILDINGS[report.built].name.toLowerCase() : null;
  const failedName = report.buildFailed ? BUILDINGS[report.buildFailed].name.toLowerCase() : null;
  if (report.starving || report.popAfter === 0) {
    return { html: `${icon('alert')} Famine · all ${plural(report.popBefore, 'villager')} starved.`, tone: 'bad' };
  }
  if (report.deaths.total > 0) {
    const cause = report.deficits.food > 0 && report.deficits.wood > 0 ? 'hunger and cold' : report.deficits.food > 0 ? 'hunger' : 'cold';
    return { html: `${icon('alert')} Lost ${plural(report.deaths.total, 'villager')} to ${cause}.`, tone: 'bad' };
  }
  if (report.battleLoss > 0) {
    return { html: `${icon('army')} Lost ${plural(report.battleLoss, 'soldier')} at Twinrock.`, tone: 'bad' };
  }
  if (report.grew && builtName) return { html: `${icon('build')} Built a ${builtName} · a villager arrived.`, tone: 'good' };
  if (report.grew) return { html: `${icon('people')} A new villager arrived.`, tone: 'good' };
  if (builtName) return { html: `${icon('build')} Built a ${builtName}.`, tone: 'good' };
  if (failedName && report.buildFailReason === 'full') return { html: `${icon('alert')} No room for a new ${failedName}.`, tone: 'bad' };
  if (failedName) return { html: `${icon('alert')} Could not afford a ${failedName}.`, tone: 'bad' };
  return { html: 'No new building this turn.', tone: '' };
}

function renderHud() {
  const { game } = app;
  for (const id of ROLES) {
    const island = game.islands[id];
    const refs = els.islands[id];
    const report = island.lastReport;

    for (const r of RESOURCES) {
      refs[r].textContent = String(island.resources[r]);
      const deltaEl = refs[`${r}Delta`];
      const d = island.lastDelta?.[r] ?? 0;
      deltaEl.className = 'res-delta';
      deltaEl.textContent = '';
      if (game.turn > 0 && d !== 0) {
        deltaEl.textContent = d > 0 ? `+${d}` : `−${Math.abs(d)}`;
        deltaEl.classList.add(d > 0 ? 'is-up' : 'is-down');
      }
    }

    refs.pop.textContent = String(island.pop);
    refs.popCap.textContent = String(popCap(island));
    const needs = needsFor(island.pop);
    refs.needs.textContent = `${needs.food} food · ${needs.wood} wood`;

    const caps = report ? report.caps : jobCaps(island);
    const workers = report ? report.workers : initialWorkers(island);
    for (const key of BUILDING_KEYS) {
      const chip = refs.chips[key];
      const count = island.buildings[key];
      chip.chip.dataset.empty = count === 0 ? 'true' : 'false';
      chip.count.textContent = String(count);
      chip.workers.textContent = String(workers[key] || 0);
      chip.slots.textContent = String(caps[key] || 0);
      chip.chip.title = `${plural(count, BUILDINGS[key].name.toLowerCase())} · ${workers[key] || 0} of ${caps[key] || 0} workers this turn`;
    }
    const yards = island.buildings.shipyard || 0;
    refs.shipyard.chip.dataset.empty = yards === 0 ? 'true' : 'false';
    refs.shipyard.count.textContent = String(yards);
    refs.shipyard.note.textContent = yards === 0 ? 'Unlocks trade' : tradeOpen(game) ? 'Trade open' : 'Waiting for other';
    refs.shipyard.chip.title = `Shipyard ×${yards} · costs 5 wood + 3 stone · both islands need one to trade`;
    refs.army.textContent = String(island.army || 0);

    const foot = footNote(report);
    refs.foot.innerHTML = foot.html;
    refs.foot.className = `hud-foot${foot.tone ? ` is-${foot.tone}` : ''}`;
    refs.score.textContent = String(scoreOf(island));

    refs.card.classList.toggle('is-thinking', app.thinking?.actor === id);
    refs.card.classList.toggle('is-winner', game.status === 'ended' && game.winner === id);
  }
}

function renderStrait() {
  if (!tradeOpen(app.game)) {
    els.tradeState.dataset.state = 'idle';
    els.tradeKicker.textContent = 'Across the strait';
    els.tradeText.textContent = 'Both islands need a shipyard before they can trade.';
    return;
  }
  const trade = app.game.lastTrade;
  if (!trade) {
    els.tradeState.dataset.state = 'idle';
    els.tradeKicker.textContent = 'Across the strait';
    els.tradeText.textContent = 'No offers yet';
    return;
  }
  els.tradeState.dataset.state = trade.accepted ? 'deal' : 'decline';
  els.tradeKicker.textContent = trade.accepted ? 'Deal struck' : 'Last offer';
  els.tradeText.textContent = trade.accepted ? trade.text : `${trade.text}.`;
}

// ---------- Thinking panel ----------

function thinkPhaseLabel(entry) {
  if (entry.phase === 'reply') return 'Answers Dolphin';
  return entry.actor === 'dolphin' ? 'Plans & replies' : 'Plan';
}

function thinkKindLabel(entry) {
  if (entry.kind === 'bot') return entry.fallback ? 'Bot fallback' : 'Built-in bot';
  return entry.kind === 'native' ? 'Native reasoning stream' : 'Raw model stream';
}

function thinkEmptyHtml(actor) {
  const ruler = ISLANDS[actor].ruler;
  const otherRole = other(actor);
  const otherCount = app.game.thinking?.[otherRole]?.length || 0;
  if (app.mode === 'bot') {
    return `<div class="think-empty">
      <span class="think-empty-icon" aria-hidden="true">${icon('bot')}</span>
      <strong>No model words in bot mode</strong>
      <p>Built-in bots rule both islands right now. Switch to local AI in <b>Models</b> to watch ${esc(ruler)} think word for word.</p>
      ${otherCount ? `<p class="think-empty-hint">The other tab has bot notes from earlier turns.</p>` : ''}
    </div>`;
  }
  return `<div class="think-empty">
    <span class="think-empty-icon" aria-hidden="true">${icon('think')}</span>
    <strong>No words from ${esc(ruler)} yet</strong>
    <p>The game starts on its own. ${esc(ruler)}'s thinking will appear here word for word while the turn runs.</p>
    ${otherCount ? `<p class="think-empty-hint">There are words from ${esc(ISLANDS[otherRole].ruler)} in the other tab.</p>` : ''}
  </div>`;
}

function thinkBodyHtml(entry) {
  const e = entry;
  if (e.kind === 'bot') {
    return `<div class="think-bot${e.fallback ? ' is-fallback' : ''}"><span class="think-bot-badge">${icon('bot')} ${e.fallback ? 'Bot fallback' : 'Built-in bot'}</span><p>${esc(e.botSummary || 'The built-in bot took this move.')}</p></div>`;
  }
  const streaming = e.status === 'streaming';
  const waiting = streaming && !e.thinking && !e.content;
  let html = '';
  if (waiting) {
    html += `<div class="think-waiting"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Waiting for ${esc(ISLANDS[e.actor].ruler)}'s first words…</span></div>`;
  }
  if (e.kind === 'native') {
    if (e.thinking || (streaming && !e.content)) {
      html += `<div class="think-section-label">${streaming && !e.content ? 'Reasoning · live' : 'Reasoning'}</div>`;
      html += `<div class="think-text think-reason${streaming && !e.content ? ' is-live' : ''}" data-think-thinking>${esc(e.thinking)}${streaming && e.thinking && !e.content ? '<span class="think-caret" aria-hidden="true"></span>' : ''}</div>`;
    }
    if (e.content) {
      html += `<div class="think-section-label">${streaming ? 'Final answer · writing' : 'Final answer'}</div>`;
      html += `<div class="think-text think-answer" data-think-content>${esc(e.content)}${streaming ? '<span class="think-caret" aria-hidden="true"></span>' : ''}</div>`;
    }
  } else {
    if (e.thinking) {
      html += `<div class="think-section-label">Reasoning</div><div class="think-text think-reason" data-think-thinking>${esc(e.thinking)}</div>`;
    }
    if (e.content) {
      html += `<div class="think-text think-raw" data-think-content>${esc(e.content)}${streaming ? '<span class="think-caret" aria-hidden="true"></span>' : ''}</div>`;
    }
  }
  if (e.error) html += `<div class="think-error">${icon('alert')}<span>${esc(e.error)}</span></div>`;
  if (e.botSummary) html += `<div class="think-bot is-fallback"><span class="think-bot-badge">${icon('bot')} Bot took over</span><p>${esc(e.botSummary)}</p></div>`;
  return html;
}

function thinkEntryHtml(e) {
  const streaming = e.status === 'streaming';
  let state;
  if (streaming) state = `<span class="think-state is-writing"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>writing…</span>`;
  else if (e.status === 'error') state = `<span class="think-state is-error">${icon('alert')}model call failed</span>`;
  else if (e.kind === 'bot') state = `<span class="think-state">${e.fallback ? 'bot fallback' : 'bot move'}</span>`;
  else state = `<span class="think-state is-done">${icon('check')}finished</span>`;
  const model = e.model ? `<span class="think-model" title="${esc(e.model)}">${esc(e.model)}</span>` : '';
  return `<article class="think-entry actor-${e.actor}${streaming ? ' is-streaming' : ''}" data-think-id="${e.id}" data-status="${esc(e.status)}" data-kind="${esc(e.kind)}">
    <header class="think-entry-head">
      <span class="think-phase">${esc(thinkPhaseLabel(e))}</span>
      ${state}
    </header>
    <div class="think-body">${thinkBodyHtml(e)}</div>
    <footer class="think-entry-foot"><span>${esc(thinkKindLabel(e))}</span>${model}</footer>
  </article>`;
}

function updateThinkFoot(actor, entries) {
  const live = [...entries].reverse().find((e) => e.status === 'streaming');
  let text;
  if (live) text = `Watching ${ISLANDS[actor].ruler} write live. Words appear as the model sends them.`;
  else if (app.mode === 'bot') text = 'Built-in bots do not write a model thinking log. Switch to local AI to watch the models.';
  else if (entries.length) {
    const hasNative = entries.some((e) => e.kind === 'native');
    text = hasNative
      ? 'Word for word from the model. Qwen3 streams its reasoning; other models write their plan out loud.'
      : 'Word for word from the model. This model writes its plan out loud, then the JSON answer.';
  } else {
    text = 'Words appear live from the model while a turn runs.';
  }
  els.thinkFoot.textContent = text;
}

function renderThinkingTabs() {
  for (const role of ROLES) {
    const btn = role === 'qwen' ? els.thinkTabQwen : els.thinkTabDolphin;
    const active = app.thinkTab === role;
    const list = app.game.thinking?.[role] || [];
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    btn.classList.toggle('is-live', list.some((e) => e.status === 'streaming'));
    btn.classList.toggle('has-words', list.length > 0);
  }
}

function renderThinking({ forceScroll = false } = {}) {
  const actor = app.thinkTab;
  const entries = app.game.thinking?.[actor] || [];
  const feed = els.thinkFeed;
  renderThinkingTabs();

  if (!entries.length) {
    feed.innerHTML = thinkEmptyHtml(actor);
    feed.dataset.ready = '1';
    updateThinkFoot(actor, entries);
    els.thinkFeed.setAttribute('aria-labelledby', actor === 'qwen' ? 'thinkTabQwen' : 'thinkTabDolphin');
    return;
  }

  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80 || feed.dataset.ready !== '1';
  const keepTop = feed.scrollTop;
  let html = '';
  let lastTurn = 0;
  for (const e of entries) {
    if (e.turn !== lastTurn) {
      html += `<div class="think-turn"><span>Turn ${e.turn}</span></div>`;
      lastTurn = e.turn;
    }
    html += thinkEntryHtml(e);
  }
  feed.innerHTML = html;
  feed.dataset.ready = '1';
  if (nearBottom || forceScroll || app.forceThinkScroll) {
    feed.scrollTop = feed.scrollHeight;
    app.forceThinkScroll = false;
  } else {
    feed.scrollTop = keepTop;
  }
  updateThinkFoot(actor, entries);
  els.thinkFeed.setAttribute('aria-labelledby', actor === 'qwen' ? 'thinkTabQwen' : 'thinkTabDolphin');
}

// Called for each new streamed chunk. Only the active tab's live entry is touched, so the rest of
// the page does not re-render for every token.
function updateThinkingLive(entry) {
  if (entry.actor !== app.thinkTab) {
    renderThinkingTabs();
    return;
  }
  const feed = els.thinkFeed;
  const node = feed.querySelector(`[data-think-id="${entry.id}"]`);
  if (!node) {
    renderThinking();
    return;
  }
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
  const body = node.querySelector('.think-body');
  if (body) body.innerHTML = thinkBodyHtml(entry);
  if (nearBottom) feed.scrollTop = feed.scrollHeight;
}

function setThinkTab(role) {
  if (!ROLES.includes(role) || app.thinkTab === role) return;
  app.thinkTab = role;
  app.forceThinkScroll = true;
  renderThinking({ forceScroll: true });
}

// ---------- Chronicle rendering ----------

function emptyLogHtml() {
  return `<div class="empty-log">
    <svg class="empty-compass" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="52" fill="#f8f1e3" stroke="#d8c9ae" stroke-width="1.5"/>
      <circle cx="60" cy="60" r="42" fill="none" stroke="#cdbb9e" stroke-width="1" stroke-dasharray="2 5"/>
      <path d="M60 22 68 52 98 60 68 68 60 98 52 68 22 60 52 52Z" fill="#eadcc2" stroke="#bfa987" stroke-width="1.2"/>
      <path d="M60 22 68 52 60 60Z" fill="#d7603e"/>
      <path d="M60 98 52 68 60 60Z" fill="#167d84"/>
      <circle cx="60" cy="60" r="4.5" fill="#fff9ef" stroke="#182b3a" stroke-width="2"/>
    </svg>
    <h3>No words yet</h3>
    <p>The game starts on its own. The Chronicle will fill with events, plans, trade talk and results.</p>
  </div>`;
}

function thinkingEntryHtml() {
  const t = app.thinking;
  return `<div class="entry entry-thinking" data-actor="${esc(t.actor)}"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(t.text)}</span></div>`;
}

function replyPill(reply, toRole) {
  const who = ISLANDS[toRole]?.ruler || 'the other ruler';
  if (reply === 'accept') return `<span class="reply-pill accept">${icon('check')} Accepts ${esc(who)}'s offer</span>`;
  if (reply === 'reject') return `<span class="reply-pill reject">${icon('x')} Rejects ${esc(who)}'s offer</span>`;
  return `<span class="reply-pill none">${icon('x')} No answer to ${esc(who)}'s offer</span>`;
}

function offerCard(entry) {
  const offer = entry.offer;
  const title = entry.offerIsCounter ? `${ISLANDS[entry.actor].ruler}'s counteroffer` : 'Trade offer';
  const message = offer.message ? `<p class="offer-msg">“${esc(offer.message)}”</p>` : '';
  return `<div class="offer-card">
    <div class="offer-head">${icon('trade')}<span>${esc(title)}</span></div>
    <div class="offer-swap">
      <div class="offer-side give"><small>GIVES</small><strong>${offer.giveAmount} ${esc(offer.give)}</strong></div>
      <span class="offer-arrow" aria-hidden="true">⇄</span>
      <div class="offer-side want"><small>WANTS</small><strong>${offer.wantAmount} ${esc(offer.want)}</strong></div>
    </div>${message}
  </div>`;
}

function entryHtml(entry) {
  const e = entry;

  if (e.kind === 'event') {
    return `<div class="entry entry-event" data-tone="${esc(e.tone || 'calm')}">
      <span class="entry-icon" aria-hidden="true">${icon(EVENT_ICON[e.eventType] || 'scroll')}</span>
      <div class="entry-body"><div class="entry-meta"><span>Tide report</span><strong>${esc(e.title)}</strong></div><p>${esc(e.text)}</p></div>
    </div>`;
  }

  if (e.kind === 'ai') {
    const actor = e.actor;
    const name = ISLANDS[actor].ruler;
    let meta = 'speaks';
    if (e.actions) meta = e.actions.reply ? 'replies and plans' : 'plans';
    else if (e.replyTo) meta = `answers ${ISLANDS[e.replyTo].ruler}`;

    let extra = '';
    if (e.actions) {
      const w = e.actions.workers;
      const build = e.actions.build && e.actions.build !== 'none' ? `Plans: ${BUILDINGS[e.actions.build].name}` : 'No build planned';
      const army = e.actions.army || 0;
      extra += `<div class="action-line">
        <span class="act-chip">${icon('people')}<span><b>${w.farm}</b> farm · <b>${w.lumber}</b> lumber · <b>${w.quarry}</b> quarry</span></span>
        ${army > 0 ? `<span class="act-chip act-army">${icon('army')}<span><b>${army}</b> to Twinrock</span></span>` : ''}
        <span class="act-chip">${icon('build')}<span>${esc(build)}</span></span>
      </div>`;
      if (e.actions.reply) extra += replyPill(e.actions.reply, other(actor));
    }
    if (e.reply) extra += replyPill(e.reply, e.replyTo || other(actor));
    if (e.offer) extra += offerCard(e);

    return `<div class="entry entry-ai actor-${actor}">
      <span class="avatar avatar-sm avatar-${actor}" aria-hidden="true">${esc(name.charAt(0))}</span>
      <div class="entry-body"><div class="entry-meta"><strong>${esc(name)}</strong><span>${esc(meta)}</span></div><blockquote>“${esc(e.text)}”</blockquote>${extra}</div>
    </div>`;
  }

  if (e.kind === 'battle') {
    return `<div class="entry entry-battle" data-tone="${esc(e.tone || 'bad')}"><span class="entry-icon" aria-hidden="true">${icon('army')}</span><div class="entry-body"><strong class="entry-title">${esc(e.title)}</strong><p>${esc(e.text)}</p></div></div>`;
  }

  if (e.kind === 'deal') {
    return `<div class="entry entry-deal"><span class="entry-icon" aria-hidden="true">${icon('trade')}</span><div class="entry-body"><strong class="entry-title">${esc(e.title)}</strong><p>${esc(e.text)}</p></div></div>`;
  }

  if (e.kind === 'decline') {
    return `<div class="entry entry-decline"><span class="entry-icon" aria-hidden="true">${icon('x')}</span><div class="entry-body"><strong class="entry-title">${esc(e.title)}</strong><p>${esc(e.text)}</p></div></div>`;
  }

  if (e.kind === 'ledger') {
    const last = e.lines.length - 1;
    const lines = e.lines.map((line, i) => `<li${i === last ? ' class="ledger-final"' : ''}>${esc(line)}</li>`).join('');
    const alerts = e.alerts?.length ? `<div class="ledger-alert">${e.alerts.map((a) => `<span>${esc(a)}</span>`).join('')}</div>` : '';
    return `<div class="entry entry-ledger" data-actor="${esc(e.actor)}"><span class="ledger-bar" aria-hidden="true"></span><div class="entry-body"><p class="ledger-title">${esc(e.title)}</p><ul class="ledger-lines">${lines}</ul>${alerts}</div></div>`;
  }

  if (e.kind === 'system') {
    const tone = e.tone || 'note';
    const name = tone === 'final' ? 'crown' : tone === 'warn' ? 'bot' : 'scroll';
    return `<div class="entry entry-system" data-tone="${esc(tone)}"><span class="entry-icon" aria-hidden="true">${icon(name)}</span><div class="entry-body"><strong class="entry-title">${esc(e.title)}</strong><p>${esc(e.text)}</p></div></div>`;
  }

  return '';
}

function renderLog() {
  const feed = els.log;
  const entries = app.game.log;
  els.logCount.textContent = plural(entries.length, 'entry', 'entries');

  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90 || feed.dataset.ready !== '1';
  const keepTop = feed.scrollTop;

  if (!entries.length && !app.thinking) {
    feed.innerHTML = emptyLogHtml();
    feed.dataset.ready = '1';
    return;
  }

  let html = '';
  let lastTurn = 0;
  for (const e of entries) {
    if (e.turn !== lastTurn) {
      html += `<div class="turn-divider"><span>Turn ${e.turn}</span></div>`;
      lastTurn = e.turn;
    }
    html += entryHtml(e);
  }
  if (app.thinking) html += thinkingEntryHtml();

  feed.innerHTML = html;
  feed.dataset.ready = '1';
  if (nearBottom || app.forceLogScroll) {
    feed.scrollTop = feed.scrollHeight;
    app.forceLogScroll = false;
  } else {
    feed.scrollTop = keepTop;
  }
}

function renderAll({ instantWorld = false } = {}) {
  renderControls();
  renderAlert();
  fitLayout();
  renderTideReport();
  renderHud();
  renderStrait();
  renderThinking();
  renderLog();
  if (app.world) app.world.sync(app.game, { instant: instantWorld });
}

// ---------- Ollama detection and model dialog ----------

function modeLabel() {
  return app.mode === 'ai' ? `Local AI models now rule the islands: ${app.models.qwen} as Qwen and ${app.models.dolphin} as Dolphin.` : 'Built-in bots control both islands.';
}

function noteModeChange(previousMode) {
  if (previousMode === app.mode) return;
  if (app.game.turn === 0 && app.game.log.length === 0) return;
  addSystemEntry(app.game, { title: 'Control changed', text: modeLabel(), tone: 'note' });
}

async function detectOllama({ autoSwitch = true } = {}) {
  const result = await fetchInstalledModels();
  if (result.ok) {
    const installed = [...new Set(result.models)].sort((a, b) => a.localeCompare(b));
    app.ollama = { checked: true, running: true, installed, error: '' };
    const picks = chooseModels(installed);
    if (!app.models.qwen || !installed.includes(app.models.qwen)) app.models.qwen = picks.qwen;
    if (!app.models.dolphin || !installed.includes(app.models.dolphin)) app.models.dolphin = picks.dolphin;
    if (autoSwitch && !app.modePinned) app.mode = app.models.qwen && app.models.dolphin ? 'ai' : 'bot';
    if (app.mode === 'ai' && (!app.models.qwen || !app.models.dolphin)) app.mode = 'bot';
    if (app.models.qwen && app.models.dolphin) app.lastAiError = null;
  } else {
    app.ollama = { checked: true, running: false, installed: [], error: result.error || 'Ollama is not running at localhost:11434.' };
    if (app.mode === 'ai') {
      app.mode = 'bot';
      app.modePinned = false;
    }
  }
  app.ready = true;
  renderAll();
  return result;
}

function handleAiError(error, role) {
  // Empty or unusable answers are retried, then covered by the default move and a Chronicle note.
  // They are not a dead end, so no warning banner is needed.
  if (error?.code === 'empty' || error?.code === 'parse') return;
  app.lastAiError = { message: error?.message || 'Unknown model error.', code: error?.code || 'error' };
  if (error?.code === 'offline') {
    app.ollama = { checked: true, running: false, installed: [], error: error.message };
    app.mode = 'bot';
    app.modePinned = false;
    app.lastAiError = null;
  } else if (error?.code === 'model_missing' && role) {
    const bad = app.models[role];
    app.ollama.installed = app.ollama.installed.filter((name) => name !== bad);
    app.models[role] = null;
    app.mode = 'bot';
    app.modePinned = false;
    app.lastAiError = null;
  }
}

function fillModelSelect(select, current) {
  const names = app.ollama.installed;
  if (!names.length) {
    select.innerHTML = '<option value="">No models installed</option>';
    select.disabled = true;
    return;
  }
  select.disabled = false;
  select.innerHTML = '<option value="">Choose a model…</option>' + names.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
  select.value = current && names.includes(current) ? current : '';
}

function populateModelsForm() {
  const { running, installed, error } = app.ollama;
  let stateClass = '';
  let dotClass = '';
  let title = 'Checking Ollama…';
  let text = 'Looking for local models on this computer.';

  if (app.ollama.checked && !running) {
    stateClass = 'is-offline';
    dotClass = 'is-offline';
    title = 'Ollama is not running';
    text = `${error || 'Ollama is not running at localhost:11434.'} Start Ollama, then click Reconnect Ollama. The built-in bots work without it.`;
  } else if (app.ollama.checked && !installed.length) {
    stateClass = 'is-partial';
    dotClass = 'is-partial';
    title = 'Ollama is running, with no models';
    text = 'No models are installed yet. Pull a Qwen model and a Dolphin model, then reconnect.';
  } else if (app.ollama.checked) {
    const ready = Boolean(app.models.qwen && app.models.dolphin);
    stateClass = ready ? 'is-online' : 'is-partial';
    dotClass = ready ? 'is-online' : 'is-partial';
    title = ready ? 'Ollama is running' : 'Ollama is running, but a model is missing';
    text = `Installed: ${installed.map(esc).join(', ')}`;
  }

  els.ollamaStatus.className = `ollama-status${stateClass ? ` ${stateClass}` : ''}`;
  els.ollamaStatus.innerHTML = `<span class="model-dot ${dotClass}" aria-hidden="true"></span><div><strong>${esc(title)}</strong><p>${esc(text)}</p></div>`;

  els.modeAI.checked = app.mode === 'ai';
  els.modeBot.checked = app.mode !== 'ai';
  fillModelSelect(els.qwenModelSelect, app.models.qwen);
  fillModelSelect(els.dolphinModelSelect, app.models.dolphin);

  const hasQwen = installed.some((name) => /qwen/i.test(name));
  const hasDolphin = installed.some((name) => /dolphin/i.test(name));
  if (hasQwen && hasDolphin) {
    els.modelHint.innerHTML = 'The game auto-picks models with <code>qwen</code> and <code>dolphin</code> in their names. Qwen3 models stream their native reasoning; other models write their plan out loud before the JSON. Pick two different models for local AI mode.';
  } else {
    els.modelHint.innerHTML = 'The game looks for installed models with <code>qwen</code> or <code>dolphin</code> in their names, for example <code>qwen3-abliterated:8b</code> and <code>dolphin3:8b</code>. If one is missing, run <code>ollama pull qwen3:8b</code> and <code>ollama pull dolphin3:8b</code> in a terminal, then reconnect.';
  }
}

function openModelsDialog() {
  if (app.running) return;
  // Pause between turns so the game does not start a new turn behind the dialog.
  if (app.auto) {
    app.auto = false;
    autoRunId += 1;
    renderControls();
  }
  els.modelsError.hidden = true;
  els.modelsError.textContent = '';
  populateModelsForm();
  if (!els.modelsDialog.open) els.modelsDialog.showModal();
}

async function reconnectFromDialog() {
  els.modelsReconnectBtn.disabled = true;
  const label = els.modelsReconnectBtn.querySelector('span');
  const old = label.textContent;
  label.textContent = 'Checking…';
  await detectOllama({ autoSwitch: false });
  label.textContent = old;
  els.modelsReconnectBtn.disabled = false;
  els.modelsError.hidden = true;
  populateModelsForm();
}

function saveModelsForm(event) {
  event.preventDefault();
  const chosenMode = els.modeAI.checked ? 'ai' : 'bot';
  const qwen = els.qwenModelSelect.value || null;
  const dolphin = els.dolphinModelSelect.value || null;
  const fail = (message) => {
    els.modelsError.textContent = message;
    els.modelsError.hidden = false;
  };

  if (chosenMode === 'ai') {
    if (!app.ollama.running) return fail('Ollama is not running. Start it and click Reconnect Ollama, or choose Built-in bots.');
    if (!app.ollama.installed.length) return fail('No models are installed. Pull models with Ollama first, or choose Built-in bots.');
    if (!qwen || !dolphin) return fail('Pick a model for both Qwen and Dolphin, or choose Built-in bots.');
    if (qwen === dolphin) return fail('Pick two different models so Qwen and Dolphin can be told apart.');
  }

  const previous = app.mode;
  app.models = { qwen: qwen || app.models.qwen, dolphin: dolphin || app.models.dolphin };
  app.mode = chosenMode;
  app.modePinned = true;
  app.lastAiError = null;
  noteModeChange(previous);
  els.modelsDialog.close();
  renderAll();
}

// ---------- Result dialog ----------

function resultIslandHtml(id, result) {
  const island = app.game.islands[id];
  const parts = scoreParts(island);
  const info = ISLANDS[id];
  const won = result.winner === id;
  return `<div class="result-island${won ? ' is-winner' : ''}">
    <div class="result-island-head">
      <span class="avatar avatar-sm avatar-${id}" aria-hidden="true">${esc(info.ruler.charAt(0))}</span>
      <span class="result-island-name"><strong>${esc(info.ruler)}</strong><small>${esc(info.island)}</small></span>
      ${won ? '<span class="winner-tag">Winner</span>' : ''}
    </div>
    <div class="result-total"><strong>${parts.total}</strong><span>points</span></div>
    <ul class="result-breakdown">
      <li><span>Villagers <em>${island.pop} × 10</em></span><b>${parts.villagers}</b></li>
      <li><span>Supplies <em>F ${island.resources.food} · W ${island.resources.wood} · S ${island.resources.stone}</em></span><b>${parts.supplies}</b></li>
      <li><span>Buildings <em>${parts.buildingCount} × 6</em></span><b>${parts.buildings}</b></li>
    </ul>
  </div>`;
}

function showResult() {
  const result = app.game.result;
  if (!result) return;
  const tie = result.winner === 'tie';
  const footnote = result.reason === 'starvation'
    ? 'The game ends only when an island loses all its villagers to starvation. Score = 10 per villager + all supplies + 6 per building.'
    : 'Score = 10 per villager + all supplies + 6 per building.';
  els.resultContent.innerHTML = `
    <div class="result-crest" aria-hidden="true">${icon(tie ? 'wave' : 'crown')}</div>
    <p class="eyebrow">Game over</p>
    <h2 id="resultTitle">${esc(result.title)}</h2>
    <p class="result-lead">${esc(result.subtitle)}</p>
    <div class="result-scores">${resultIslandHtml('qwen', result)}${resultIslandHtml('dolphin', result)}</div>
    <div class="result-actions">
      <button type="button" class="btn btn-primary" data-result-action="again">${icon('refresh')}<span>Play again</span></button>
      <button type="button" class="btn btn-ghost" data-result-action="close">View the islands</button>
    </div>
    <p class="result-footnote">${esc(footnote)}</p>`;
  if (!els.resultDialog.open) els.resultDialog.showModal();
}

// ---------- Turn buttons ----------

function newGame() {
  if (app.running) return;
  autoRunId += 1;
  app.auto = false;
  app.thinking = null;
  app.lastAiError = null;
  app.forceLogScroll = true;
  app.forceThinkScroll = true;
  if (els.resultDialog.open) els.resultDialog.close();
  app.game = createGame();
  if (app.mode === 'ai' && (!app.ollama.running || !app.models.qwen || !app.models.dolphin)) app.mode = 'bot';
  renderAll({ instantWorld: true });
  startAuto();
}

async function runTurnOnce() {
  if (app.running || app.game.status !== 'playing') return;
  app.running = true;
  app.thinking = null;
  renderAll();
  try {
    await playTurn(app.game, {
      mode: app.mode,
      models: { ...app.models },
      onThinking: (actor, text) => {
        app.thinking = actor ? { actor, text } : null;
        renderAll();
      },
      onThinkingUpdate: (role, entry, event) => {
        if (event === 'delta') {
          updateThinkingLive(entry);
          return;
        }
        if (event === 'start') app.forceThinkScroll = true;
        renderThinking({ forceScroll: event === 'start' });
      },
      onProgress: () => renderAll(),
      onAiError: (error, role) => handleAiError(error, role),
    });
  } catch (error) {
    console.error('Turn failed:', error);
    addSystemEntry(app.game, { title: 'The turn hit a snag', text: 'Something interrupted the turn. The next turn will try again.', tone: 'warn' });
  }
  app.running = false;
  app.thinking = null;
  renderAll();
  if (app.game.status === 'ended') {
    app.auto = false;
    renderControls();
    showResult();
  }
}

// The game runs by itself: one turn starts after another, with a short pause between turns.
function startAuto() {
  if (!app.ready || app.game.status !== 'playing') return;
  app.auto = true;
  const token = ++autoRunId;
  renderControls();
  (async () => {
    while (token === autoRunId && app.auto && app.game.status === 'playing') {
      if (app.running) {
        await sleep(100);
        continue;
      }
      await runTurnOnce();
      if (token !== autoRunId || !app.auto || app.game.status !== 'playing') break;
      renderControls();
      const until = Date.now() + app.speed;
      while (token === autoRunId && app.auto && app.game.status === 'playing' && Date.now() < until) {
        await sleep(Math.min(80, Math.max(10, until - Date.now())));
      }
    }
    if (token === autoRunId) {
      app.auto = false;
      renderControls();
    }
  })();
}

function togglePlay() {
  if (!app.ready || app.game.status !== 'playing') return;
  if (app.auto) {
    app.auto = false;
    autoRunId += 1;
    renderControls();
  } else {
    startAuto();
  }
}

async function handleAlertClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const previous = app.mode;
  if (action === 'reconnect') {
    button.disabled = true;
    button.textContent = 'Checking…';
    await detectOllama({ autoSwitch: true });
    noteModeChange(previous);
    renderAll();
  } else if (action === 'models') {
    openModelsDialog();
  } else if (action === 'use-bots') {
    app.mode = 'bot';
    app.modePinned = true;
    app.lastAiError = null;
    noteModeChange(previous);
    renderAll();
  } else if (action === 'use-ai') {
    if (app.ollama.running && app.models.qwen && app.models.dolphin) {
      app.mode = 'ai';
      app.modePinned = true;
      app.lastAiError = null;
      noteModeChange(previous);
      renderAll();
    } else {
      openModelsDialog();
    }
  } else if (action === 'dismiss-ai-error') {
    app.lastAiError = null;
    renderAll();
  }
}

function handleResultClick(event) {
  const action = event.target.closest('[data-result-action]')?.dataset.resultAction;
  if (action === 'again') {
    els.resultDialog.close();
    newGame();
  } else if (action === 'close' || event.target === els.resultDialog) {
    if (els.resultDialog.open) els.resultDialog.close();
  }
}

function handleTabKeydown(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const next = app.thinkTab === 'qwen' ? 'dolphin' : 'qwen';
  setThinkTab(next);
  (next === 'qwen' ? els.thinkTabQwen : els.thinkTabDolphin).focus();
}

function bindEvents() {
  els.runBtn.addEventListener('click', togglePlay);
  els.speedSelect.addEventListener('change', () => {
    app.speed = Number(els.speedSelect.value) || 2200;
  });
  els.modelsBtn.addEventListener('click', openModelsDialog);
  els.newBtn.addEventListener('click', newGame);
  els.alertBar.addEventListener('click', handleAlertClick);
  els.modelsForm.addEventListener('submit', saveModelsForm);
  els.modelsCloseBtn.addEventListener('click', () => els.modelsDialog.close());
  els.modelsCancelBtn.addEventListener('click', () => els.modelsDialog.close());
  els.modelsReconnectBtn.addEventListener('click', reconnectFromDialog);
  els.modelsDialog.addEventListener('click', (event) => {
    if (event.target === els.modelsDialog) els.modelsDialog.close();
  });
  els.resultDialog.addEventListener('click', handleResultClick);

  els.thinkTabs.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-think-tab]');
    if (btn) setThinkTab(btn.dataset.thinkTab);
  });
  els.thinkTabs.addEventListener('keydown', handleTabKeydown);

  window.addEventListener('resize', () => {
    fitLayout();
    if (app.world) app.world.resize();
  });
}

function setupWorld() {
  try {
    app.world = initWorld({ viewport: els.worldViewport, host: els.worldCanvas });
    els.worldLoading.hidden = true;
    els.worldViewport.classList.add('is-ready');
  } catch (error) {
    console.error('3D world failed:', error);
    app.world = null;
    els.worldLoading.hidden = true;
    els.worldFallback.hidden = false;
    els.worldFallback.innerHTML = '<strong>The 3D view could not start in this browser.</strong><p>Turn on hardware acceleration or use a newer Chrome, Edge or Firefox. The rest of the game still works below.</p>';
  }
}

async function init() {
  cacheEls();
  app.speed = Number(els.speedSelect.value) || 2200;
  setupWorld();
  bindEvents();
  renderAll();
  await detectOllama({ autoSwitch: true });
  startAuto();
}

init();
