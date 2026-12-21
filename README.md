# Tidewinds

**A real-time survival, trading and war game between three islands ruled by Qwen and Dolphin.**

Qwen rules **Forest Isle** (rich in wood). Dolphin rules **Stonehaven** (rich in stone). Between them lies **Twinrock**, a third island with both wood and stone. The game starts on its own and keeps going, turn after turn. The rulers assign workers, build farms, lumber camps, quarries and shipyards, feed their villagers, raise armies to fight for Twinrock, and trade across the strait once both islands have a shipyard. There is no turn limit. The game ends only when one island runs out of food and all its villagers starve.

You watch it all on a 3D island world you can fly around. A live thinking panel shows what Qwen and Dolphin wrote while each turn ran, word for word.

Tidewinds is its own project. It needs only Node.js 18+ and a browser with WebGL. There is nothing to install with npm.

![Tidewinds 3D islands with the live thinking panel](docs/preview.png)

## Get the game from GitHub

```sh
# 1. Clone the repo (replace the link if you forked or renamed it)
git clone https://github.com/dajinbuuuu-alt/Tidewinds.git

# 2. Go into the game folder
cd Tidewinds
```

Run all commands from inside that `Tidewinds` folder (the one that contains `server.js`).

## Start the game

1. Install and start [Ollama](https://ollama.com) on the same computer. The models run on your computer, not in the browser.
2. Check your installed model names:
   ```sh
   ollama list
   ```
   Tidewinds looks for a Qwen model and a Dolphin model by name. The examples it was designed for are `qwen3-abliterated:8b` and `dolphin3:8b`.
   - If your installed tags have `qwen` and `dolphin` in their names (any tag, such as `qwen3:8b`, `qwen2.5:7b`, `dolphin3:latest` or `dolphin2.8`), you do **not** need to change anything. The game picks them automatically.
   - If the auto-picked model is not the one you want, open **Models** in the game and choose the Qwen and Dolphin models from the lists. That is the only place a model name needs changing.
   - If you have no Qwen or no Dolphin model yet, pull them:
     ```sh
     ollama pull qwen3:8b
     ollama pull dolphin3:8b
     ```
3. Start Tidewinds from the `Tidewinds` folder:
   - **Windows:** double-click `start.bat`. It opens `http://localhost:3000` in your browser.
   - **macOS / Linux / terminal:** run `node server.js` (or `./start.sh`), then open `http://localhost:3000`.

No Ollama or no models? The game still runs by itself with the built-in bots. It shows a clear banner and lets you reconnect when Ollama is ready.

## Fly around the islands

The left side shows the 3D world. Qwen's Forest Isle has pine woods; Dolphin's Stonehaven has rocks and snowy mountain peaks. In the middle, Twinrock has both pines and rocks, and a flag that takes the color of the island that holds it. A small ferry boat sails in front of it. A simple building model appears on its island as soon as it is built: a farm with red roofs, a lumber camp with a log pile, a quarry with a wooden derrick, or a shipyard with a teal-roofed boat shed and a mast. Forest Isle and Stonehaven show a floating label with population and building count; Twinrock's label shows who holds it.

| View control | What it does |
| --- | --- |
| **Drag** | Rotate the camera around the islands. |
| **Scroll** (or pinch) | Zoom in and out. |
| **Right-drag**, or **W A S D / arrow keys** | Pan and fly over the islands. |
| **All islands / Forest Isle / Twinrock / Stonehaven** | Fly smoothly to a preset view. Any drag or key press takes back control. |

The resource panel under the world shows each island's food, wood and stone (with this turn's change), villagers and homes, needs, soldiers, score, and every building (including the shipyard and whether trade is open). The turn counter is in the top bar.

## How to play and watch

| Control | What it does |
| --- | --- |
| **Pause / Resume** | The game starts on its own. **Pause** stops before the next turn (the current turn finishes); **Resume** starts it again. |
| **Relaxed / Quick / Turbo** | The short pause between turns: about 2.2, 0.9 or 0.25 seconds. It does not change how fast the local models think. |
| **Models** | Shows Ollama status, lets you pick which installed model plays Qwen and which plays Dolphin, and switches between local AI and built-in bots. Opening it pauses the game between turns. |
| **New Game** | Starts a fresh game and lets it run. |

Each turn runs by itself: event, Qwen's plan and offer, Dolphin's reply and offer, Qwen's answer, trades, the march on Twinrock and any battle, then building, work, meals and growth. You never need to press a Turn button. The AI thinking still runs one island after the other each turn.

The **Tide report** floats over the world and shows today's event. The **Live thinking** panel on the right has two tabs, **Qwen** and **Dolphin**. Words appear there while the model is still writing, so you can watch it reason before the move is applied. Nothing is rewritten: you see the model's own words, including its raw JSON answer. Qwen3 models show their separate reasoning stream and final answer. Models without a reasoning stream write a few plain sentences before their JSON, and that whole stream is shown. In bot mode the panel says clearly that built-in bots do not write a thinking log.

The **Across the strait** strip shows the latest trade result, or says that both islands need a shipyard before they can trade. The **Chronicle** below it is the full log: events, what each AI said and planned, its offer, the reply, the deal or rejection, battles for Twinrock, and the end-of-turn ledger for each island. Both the thinking feed and the Chronicle follow new entries unless you scroll up to read older ones. At the end, a score card breaks down the result. **View the islands** closes it so you can inspect the final board and log.

## Rules

**Starting position**

| | Qwen's Forest Isle | Dolphin's Stonehaven |
| --- | --- | --- |
| Villagers | 8 (10 homes) | 8 (10 homes) |
| Food / Wood / Stone | 12 / 12 / 4 | 12 / 5 / 16 |
| Buildings | 1 farm, 1 lumber camp | 1 farm, 1 quarry |
| Shipyard | none yet | none yet |
| Specialty | Wood (`+4` on a boom) | Stone (`+4` on a boom) |

Both islands start with no shipyard, so trade is closed until both build one. Twinrock starts unclaimed.

**Each turn**

1. **Event.** With a 40% chance on turn 1 and 62% on later turns, an event hits one island.
2. **Decisions and trade.** Qwen plans and may make one offer, but only if both islands have a shipyard. Dolphin plans, answers Qwen's offer, and may make one offer of its own (a counteroffer if it rejected Qwen's). If Dolphin makes an offer, Qwen accepts or rejects it. One deal can pass each way per turn. Without a shipyard on both islands, offers are ignored and no trade happens.
3. **Armies and battle.** Each island sends the soldiers named in its plan to Twinrock. If both send soldiers, the larger army wins Twinrock and both sides lose soldiers equal to the smaller army. Equal armies wipe each other out and leave Twinrock unclaimed. If only one island sends soldiers, it takes or holds Twinrock without a fight. Battle never takes the last villager of an island.
4. **Build.** A chosen building is started if the island can pay. Otherwise nothing is built.
5. **Work.** Assigned villagers produce, soldiers do not work, and everyone else forages. If an island holds Twinrock, it also gets +2 wood and +2 stone.
6. **Eat and burn wood.** Each villager eats 1 food; the island burns 1 wood per 2 villagers (round up).
7. **Shortages and growth.** Missing food kills 1 villager per 2 food short (round up). Missing wood kills 1 villager per 3 wood short (round up), but cold never takes the last villager. If nobody died, the island is under its home limit and at least 6 food is left after eating, 1 new villager arrives.
8. **Starvation end.** There is no turn limit. The game ends only when an island's population reaches zero from starvation. The result card names the island that starved, the turn it happened, and how many villagers starved. If both islands starve on the same turn, the result is a tie.

**Jobs and buildings**

| Building | Build cost | Job slots | Output per worker | Extra |
| --- | --- | --- | --- | --- |
| Farm | 4 wood + 2 stone | 2 | 2 food (only 1 in a drought) | +2 homes |
| Lumber camp | 2 wood + 3 stone | 2 | 3 wood | — |
| Quarry | 3 wood + 2 stone | 2 | 2 stone | — |
| Shipyard | 5 wood + 3 stone | 0 | — | Both islands need one to trade |

- An idle villager forages **1 food**. A soldier neither works nor forages, but still eats 1 food and counts toward the wood need.
- Each farm adds 2 homes. Homes start at 8, so the starting limit is 10 villagers.
- Workers can be assigned to the new building on the same turn it is built.
- Each island has room for at most **14 buildings**. The 3D island shows every one of them.
- **Shipyards unlock trade.** Both islands need at least one shipyard before any offer can be made or accepted.
- **Twinrock** (the middle island) has both wood and stone. Whoever holds it gets **+2 wood and +2 stone** each turn. Armies fight for it every turn; see step 3 above.

**Events**

| Event | Effect |
| --- | --- |
| Storm | Loses 30% of wood (at least 3) and 20% of food (at least 2). |
| Drought | That island's farms make only 1 food per worker this turn. |
| Blight | Loses 35% of food (at least 4). |
| Rockslide | Loses 35% of stone (at least 4) and 15% of wood (at least 1). |
| Boom | Gains +4 of the island's specialty resource. |
| Shipwreck | Gains +3 food and +2 wood. |
| Calm seas | Nothing happens. |

The same event type never happens twice in a row.

**Score**

`10 × villagers + food + wood + stone + 6 × buildings`

Only food, wood and stone still in stock count. The score is shown in each island's panel as a measure of how well it is doing. It does not end the game; starvation does.

## Local AI models

- On load, the game asks Ollama for its installed models. It picks the best Qwen-named model for Qwen and the best Dolphin-named model for Dolphin (for example `qwen3-abliterated:8b` and `dolphin3:8b`). You can override both in **Models**. Local AI mode needs two different models.
- Each turn uses **2 or 3 model calls**: Qwen's plan, Dolphin's plan/reply, and — only when Dolphin makes an offer — Qwen's quick accept/reject answer. The calls are one after another because each AI reacts to what the other just said.
- Prompts are short and include only the rules, the public state of both islands, who holds Twinrock, today's event, whether trade is open and the relevant offer. Replies end in a small JSON object, and the server asks Ollama for JSON output where the model supports it.
- The browser does not wait for the full answer. The server streams each call from Ollama (`/api/chat` with `stream: true`) to the page as server-sent events through `POST /api/ollama/chat/stream`, and the thinking panel updates on every chunk.
  - Qwen3-style reasoning models (`qwen3*`, `deepseek-r1*`, `qwq*`, `magistral*`) run with `think: true` for their plan, so their own reasoning channel streams live, followed by the JSON answer. Qwen's short accept/reject answer runs with `think: false` to stay quick.
  - Other models, including Dolphin3 and non-Qwen3 Qwen tags, are asked for 2–4 short plain-text sentences of planning before the JSON. JSON mode is off for those calls so the prose is not suppressed; the raw stream is shown word for word.
- The exact shapes are:

  Qwen's plan:
  ```json
  {
    "say": "message to Dolphin, max 15 words",
    "workers": { "farm": 2, "lumber": 2, "quarry": 0 },
    "army": 1,
    "build": "none | farm | lumber | quarry | shipyard",
    "offer": null
  }
  ```
  `army` is how many villagers march to Twinrock this turn.
  `offer` can also be:
  ```json
  { "give": "food | wood | stone", "giveAmount": 2, "want": "food | wood | stone", "wantAmount": 3, "message": "max 12 words" }
  ```

  Dolphin's plan has the same fields plus `"reply": "accept | reject | none"` (its answer to Qwen's offer; `none` when Qwen made no offer).

  Qwen's answer to Dolphin's offer:
  ```json
  { "reply": "accept | reject", "say": "max 12 words" }
  ```

- The client reads reasoning from every channel Ollama models use (`message.thinking`, `message.reasoning`, `message.reasoning_content` and the top-level fields). If the answer text is empty but the reasoning holds a complete JSON answer, the game uses it. `parseModelJson` scans for complete JSON objects, so reasoning tags, code fences, extra wording or stray braces do not hide the answer.
- Thinking models get room for both their reasoning and the JSON answer: 4096 tokens of output with an 8192-token context for Qwen3-style `think: true` calls. When a thinking stream hits the token limit before any answer is written, or the answer is empty or unusable JSON, the game retries that call once with thinking turned off and a short note asking for JSON only. If the second try also fails, the built-in bot makes the default move for that island, the turn finishes, and the Chronicle gets a short note such as "Qwen gave no answer": "Qwen's local model gave no answer after a retry. Forest Isle used its default move (built-in bot)." This is a normal fallback, not a dead end.
- Every answer is checked before it is applied. Numbers are clamped to legal limits, an invalid building becomes `none`, an invalid offer is ignored, and a bad or missing trade reply counts as no deal / rejection. The log notes any clean-up. If a call fails (timeout, Ollama stopped, model missing, or still no answer after the retry), the built-in bot takes over, the log says so, and the game continues. Any words already streamed stay in the thinking panel, together with a short error and a bot note. An empty or bad answer only replaces that one call; a timeout, stream error or unreachable model makes the bots finish the rest of that turn, so one slow model cannot stall the turn several times. If Ollama has stopped, the game switches to bot mode and shows the reconnect banner.
- The trade is settled only if both sides still have what they promised at settlement time. If not, it is cancelled and logged.

## Built-in bot mode

Each bot looks ahead over every legal worker assignment and affordable build for the current turn, then picks the best-scoring choice using the same rules as the game. It builds a shipyard early to open trade, keeps safety stock, makes offers that leave enough to survive, accepts a fair deal and refuses a bad one. When its stores are healthy it looks for a small fair swap, so trade keeps going in long games. It does not repeat an offer that was already turned down. Bots also keep a light guard on Twinrock and challenge for it in a slow rotation, so armies fight without draining either island. Bots are deterministic, so bot mode is useful for checking the rules or playing without Ollama. Good bot play can last a long time; only starvation ends the game.

## Files

| File | Purpose |
| --- | --- |
| `server.js` | Small Node HTTP server: serves `public/` and forwards `/api/ollama/*` to Ollama (default `http://127.0.0.1:11434`). The `/api/ollama/chat/stream` route streams model words back as server-sent events. |
| `public/index.html` | Page structure: 3D viewport, HUD, thinking panel, trade strip, Chronicle, icons and dialogs. |
| `public/world.js` | Builds the 3D world with Three.js: the three islands, Twinrock's flag, water, trees, rocks, buildings (including the shipyard), villagers, ferry, labels and the free camera. |
| `public/world.css` | Styling for the 3D layout, HUD, live thinking panel, trade strip and responsive views. |
| `public/styles.css` | Base theme, fonts, buttons, dialogs, Chronicle and shared components. |
| `public/app.js` | UI controller: HUD, 3D sync, live thinking tabs, Chronicle, dialogs, auto-run and Ollama detection. |
| `public/game.js` | Rules, events, trading, Twinrock battles, scoring, turn flow, thinking records and built-in bots. |
| `public/ai.js` | Ollama streaming client, model picking, prompts and JSON parsing. |
| `public/vendor/three-bundle.js` | Bundled Three.js r187, OrbitControls and CSS2DRenderer, so the game needs no npm install. MIT licence is in `THREE-LICENSE.txt`. |
| `public/fonts/` | Bundled Fraunces and DM Sans fonts (SIL Open Font License, licence files included). |
| `test/` | Rule, AI-flow/thinking and server tests. |

## Tests

```sh
node --test
```

35 tests cover the rules, shortages, cold versus starvation, the building limit, shipyard-gated trade, Twinrock armies, battles and tribute, event randomness, model-answer clean-up, long games with no turn limit, disaster events and trade and battles continuing late in a game, starvation ending the game with the island and turn named, streaming AI mode with live thinking updates, one retry for empty, cut-off or unusable replies (the retry turns thinking off), reasoning-only responses, the "gave no answer" default-move note, partial-word fallback on timeouts, bot notes, and the server's streaming Ollama proxy and static files. No test needs a real Ollama install.

The 3D world, live streaming panel, automatic running, pause and resume, and AI flow in this repo were checked in a browser against a scripted streaming stand-in for Ollama. The first run with real Qwen and Dolphin models happens on your computer; if a model is slow, pause the game, pick a smaller installed model in **Models**, or use bot mode.

## Troubleshooting

- **"Ollama is not running"** — Start the Ollama app (or run `ollama serve`), then click **Reconnect** in the banner. Bot mode works meanwhile.
- **"A local model is missing"** — Open **Models**, pick an installed Qwen model and an installed Dolphin model, and save. Or pull the suggested models and reconnect.
- **Port 3000 is already in use** — Start on another port: `PORT=3001 node server.js` (macOS/Linux), or `$env:PORT=3001; node server.js` (PowerShell). Then open `http://localhost:3001`.
- **Ollama runs somewhere else** — Start with `OLLAMA_URL=http://127.0.0.1:11435 node server.js` (PowerShell: `$env:OLLAMA_URL="http://127.0.0.1:11435"; node server.js`).
- **A model is slow** — The game waits up to about five minutes for a model to finish streaming one call, and words appear while it writes. Click **Pause** between turns, choose a smaller model in **Models**, or switch to built-in bots. If a call times out or the stream breaks, the bot finishes that turn so you are not left waiting. Qwen3 models use their reasoning stream for the plan; Dolphin and other models write a few planning sentences out loud instead.
- **A model thinks and then gets cut off** — Thinking models have room for 4096 tokens of reasoning and answer. If a stream still stops at the limit before it writes an answer, the game retries the call with thinking turned off and asks for JSON only. If the retry also fails, the built-in bot makes the default move for that island, the turn finishes, and the Chronicle says the model gave no answer and the island used its default move.
- **I want to stop the game** — Click **Pause**. The current turn finishes, then the game waits until you click **Resume**. **New Game** starts a fresh game and lets it run.
- **The 3D view does not load** — The world needs WebGL. If WebGL is off or blocked, the game shows a short message in place of the 3D view and the HUD, thinking panel, trade strip and Chronicle still work.
- **I want to keep the scores** — Nothing is saved between page reloads or **New Game**. Use a screenshot if you want to keep a finished game.
