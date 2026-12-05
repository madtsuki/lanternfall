# AGENTS.md — Studio standard for every game we make

This file is the contract for humans and AI agents working on any of our games. Game-specific rules live in `docs/GDD.md`; this file says how *every* game is built. If a change would break a rule here, stop and raise it instead.

## 1. Non-negotiables

1. **Playable everywhere.** Web is the primary target. Desktop (Windows/macOS/Linux), mobile (iOS/Android) and Steam ship from the same build.
2. **Multiplayer by default.** Online (P2P or server-relayed), local couch, and mixed humans + bots in one match.
3. **Deterministic simulation.** Same build + same seed + same inputs ⇒ bit-identical state on every platform. Everything else in this file depends on this.
4. **Event-sourced.** A match *is* its input log. State, replays, spectating, bug repro and analytics are all derived from it.
5. **Agent-first.** An AI agent can start, play, pause, inspect, rewind, render and diff any match from the command line or MCP, with no human and no GPU.
6. **Bots are first-class players.** A roster of bot personalities plays, tests and tunes the game continuously.
7. **Every playtest is reproducible.** Any log from any user session can be replayed to the exact tick where something went wrong.

## 2. Engine & stack decision

### Default stack (use unless the GDD justifies otherwise)

| Layer | Choice | Why |
|---|---|---|
| Simulation core | **TypeScript**, pure functions, fixed-point integer math, no engine | Runs identically in browser, Node, Bun, workers and the server. Agents read and change it fastest. Headless by construction. |
| Rendering | **PixiJS v8** (WebGL/WebGPU) | Fast 2D everywhere incl. low-end phones. Renderer only *reads* sim state. |
| Netcode | **Rollback (GGPO-style)** with input delay 1–2 frames | Fast action games feel local at 100 ms+. Only inputs travel, so bandwidth is tiny and logs are free. |
| Transport | **Server relay over WebSocket** (default) + **WebRTC DataChannel P2P** (LAN / low latency option) | Relay works through every NAT and on every platform, timestamps and orders inputs, and stores the canonical log. P2P is a drop-in transport for the same protocol. |
| Server | Node/Bun relay + headless sim for checksum verification (Cloudflare Durable Objects or a Railway service) | Same sim code validates checksums, detects desyncs and cheats, writes logs. |
| Packaging | Web (static), **Tauri** (desktop + Steamworks), **Capacitor** (mobile) | One codebase, native wrappers. |
| Audio | Howler.js or WebAudio directly | |
| Input | Gamepad API first, keyboard, touch overlay | Every action is a bit in an input mask (§5). |

### Alternatives considered

| Option | Verdict |
|---|---|
| **Godot 4** | Great editor and 2D tooling, but: physics is not deterministic across platforms, C# cannot export to web, web exports are large and need cross-origin isolation for threads, and driving it headless from an agent is clumsier than calling a TS function. Acceptable for single-player or server-authoritative games where determinism is not required. If chosen, the sim must still be a separate deterministic GDScript/GDExtension module that never touches Godot physics. |
| **Bevy + GGRS + matchbox (Rust)** | Best runner-up. True ECS, deterministic, GGRS is mature rollback, matchbox gives WebRTC P2P, compiles to WASM. Costs: slower agent iteration (compile times), bigger WASM, less mature UI. Choose it for games with heavy simulation (thousands of entities). |
| Unity + Netcode/Photon Quantum | Quantum is excellent deterministic netcode, but licence cost, closed source and heavy web builds. |
| Phaser + Colyseus | Fine for server-authoritative casual games; Phaser's physics is not deterministic, so we would still write our own sim. |
| Defold | Small web builds, but small ecosystem and no built-in rollback. |

## 3. Architecture (layers may only depend downward)

```
tools/       CLI, MCP server, asset generators, tournament + tuning runners, stats (event averages per game)
ai/          bot brains: observe(state) -> inputMask. No privileged access unless flagged.
render/      reads State + interpolation alpha; never writes State
audio/       reacts to domain events
net/         transport-agnostic rollback session (relay | p2p | local | replay)
input/       devices -> InputMask per player per tick
sim/         PURE: step(state, inputs[], world) advances state in place and returns events[]; clone the state to keep a rollback point
data/        tuning.json, maps/, bots.json, palette.json (all versioned + hashed)
```

Rules for `sim/`:
- No `Math.random`, `Date`, `performance.now`, `setTimeout`, floats in game logic, `Map`/`Set` iteration over insertion-unstable keys, or I/O.
- Fixed tick (60 Hz). Positions/velocities are integers in 1/256 px. Trig via lookup tables.
- RNG is a seeded PCG32 stored **inside** state, so it rolls back with state.
- State is plain JSON-serialisable data (no classes, no closures). `hash(state)` = a 64-bit hash of the canonical serialisation (xxhash64 recommended; Lanternfall uses FNV-style `strHash`). Because `step` mutates, rollback and seek keep `structuredClone` snapshots.
- `step` returns domain events (`kill`, `deposit`, `win`…). Events are *derived*: never read them back into the sim.

## 4. Event sourcing & logs

**Source of truth = match header + input stream.** Everything else is derived and can be thrown away and rebuilt.

A match log is NDJSON (gzip on disk), one record per line:

| `t` | Meaning |
|---|---|
| `header` | game, sim version + git hash, tuning hash, map id, seed, player slots (team, role, human/bot + bot id, pseudonymous player id), platform, transport |
| `input` | `{tick, slot, b}` input mask, written only when it changes (delta-encoded) |
| `ev` | derived domain events, for humans and analytics (`kill`, `deposit`, `mount`, `win`…) |
| `hash` | state hash every 60 ticks (desync detection, replay verification) |
| `snap` | full state every 600 ticks (fast seek); may live in a side file |
| `net` | rollback depth, RTT, dropped frames (diagnostics only) |
| `marker` | player "report a problem" button, crash, desync, or agent bookmark, with free-text note |
| `end` | winner, win condition, final tick, final hash |

Guarantees:
- `replay(header, inputs)` reproduces every `hash` line. CI fails if it does not.
- Seeking to tick N = load nearest `snap` ≤ N, step forward.
- A log is portable: an agent with the repo at the header's git hash can rebuild the exact match.
- Logs from older sim versions replay by checking out that version (`tools/replay --at-version`).

## 5. Agent interface (required for every game)

Every game ships a CLI and an MCP server exposing the same verbs:

| Verb | Does |
|---|---|
| `match new --map --seed --slots "dusk:bot/forager,dawn:human,…"` | start a headless match |
| `match step --ticks N [--inputs file]` | advance; returns events |
| `match observe --as slot\|god --format json\|ascii\|png` | state as JSON, a compact ASCII grid for LLMs, or a rendered frame |
| `match act --slot --mask` | set an input mask for the next ticks |
| `replay load <log>` / `replay seek <tick>` / `replay render --from --to --out mp4\|png` | inspect any recorded match |
| `replay diff <logA> <logB>` | first tick where states diverge, with a field-level diff |
| `bots tournament --roster --games N` | run bot vs bot at max speed, emit stats |
| `tune sweep --param --range --target` | parameter sweeps against balance targets (§7) |

Headless rendering uses the real renderer in a headless browser (Playwright) so screenshots match what players see. ASCII observation must fit in ~3 KB.

In-game debug overlay (toggle `F1`): tick, state hash, rollback depth, hitboxes, AI intent per bot, input masks.

## 6. Playtest capture

- Every client keeps the full input log in memory and uploads it at match end (opt-in, pseudonymous ids only, no PII).
- **Report button** (`F8` / pause menu / long-press on touch) writes a `marker` with the player's note and uploads immediately.
- Crashes and desyncs auto-write a `marker` with stack trace or both peers' hashes.
- An agent picking up a bug: `replay load` → `replay seek <marker.tick - 300>` → observe/render → fix → add the log to `tests/golden/` as a regression.

## 7. Bots, playtesting and tuning

- Bots use exactly the same `InputMask` as humans and, by default, the same visibility (fog, darkness). `cheat_vision: true` must be explicit and is never used in balance stats.
- Each bot = **personality** (trait vector + objective weights, in `data/bots.json`) × **skill** (reaction ms, aim noise, actions/min). Personalities say *what* a bot wants; skill says *how well* it executes.
- Required roster for every game: an economy player, a hunter, a leader-killer, an objective runner, a defender, an opportunist, a gambler, a novice, a random-input fuzzer, and (later) an imitation bot trained on human logs.
- Optional high-level **LLM agent player**: reads the ASCII observation a few times a second and sets goals for a scripted bot body.
- Nightly: tournament across the roster × maps × skill tiers; report win-condition share, match length, comeback rate, first-blood→win correlation, per-role impact.
- Balance targets live in `data/balance-targets.json`. `tune sweep` proposes tuning changes; a human approves before they ship.

## 8. Testing

- **Golden replays**: every `tests/golden/*.ndjson` must reproduce its hashes. Run on every PR, on Node *and* in a browser.
- **Rollback stress**: two sims, random 0–8 frame rollbacks and packet loss; hashes must match a clean run.
- **Fuzz**: random-input bots for 10k matches; no exceptions, no NaNs, no stuck states.
- **Perf budgets**: `step` < 0.5 ms for a full match on a mid phone; rollback of 8 frames < 4 ms.

## 9. Assets

- Assets are generated from source where possible (`tools/gen-assets.mjs`), referenced by id via `assets/manifest.json`, never by path in sim code.
- Team colours come from `data/palette.json` and must be distinguishable for common colour-blindness types; teams also differ by silhouette or emblem, never colour alone.
- Every sprite has a stated pivot and world scale in the manifest.

## 10. Repo layout

```
AGENTS.md  docs/GDD.md  data/  assets/  src/{sim,net,input,render,audio,ai}/  tools/  tests/{golden,unit}/  apps/{web,desktop,mobile,server}/
```

## 11. Definition of done for any gameplay change

- [ ] Sim change is deterministic (no banned APIs; golden replays pass or are re-baselined with a reason).
- [ ] New events emitted for anything a player would notice.
- [ ] Bots can use the feature; tournament run shows no balance target broken.
- [ ] Observable via `match observe` (JSON + ASCII).
- [ ] GDD and tuning updated.
