# Lanternfall — Game Design Document (v0.1, working title)

Two firefly colonies, **Dusk** (violet, moon) and **Dawn** (amber, sun), fight over a night garden in a single-screen arcade platformer. 2v2 to 5v5, humans and bots mixed. Matches run 3–6 minutes and can end **four different ways**, so every player always has something decisive to do.

Genre reference: asymmetric team arcade RTS-platformers with several win conditions. Everything here (theme, roles, names, art, the darkness and constellation mechanics) is original.

## 1. Pillars

1. **Four races at once.** Every second, at least two teams are close to *some* win. Players read the board and switch races.
2. **Small bodies, big moments.** The weakest unit can win the game by walking, carrying or standing still at the right time.
3. **Light is information.** Glowing things are visible; the dark hides you. Carrying a seed makes you a target.
4. **Readable at a glance** on a phone screen or a bar TV: silhouettes, two team colours, one neutral lime for seeds.

## 2. Teams & roles (per team: 1 Matriarch + up to 4 Glimmers)

| Role | Moves | Can | Dies to |
|---|---|---|---|
| **Matriarch** (moth queen) | Free flight (tap flap to climb, hold to keep flying), **dive strike** | Claim kilns by touch; kill anything with a dive; 3 **wicks** (lives) | Enemy Matriarch dive (wins the clash if higher; after a missed dive she is *open* for 0.6 s and any dive lands), Lance Ember thrust, Flare bolt |
| **Glimmer** (worker) | Run, jump | Carry 1 glowseed; deposit in hearth; enter a claimed kiln to transform; ride the Lamp Beetle; light moonstones | Any Ember, Matriarch dive |
| **Lance Ember** | Run, fly | Thrust (short melee). Two lances meeting head-on bounce both | Matriarch dive, Lance from behind/above, Flare bolt |
| **Flare Ember** | Run, fly | Fires one lantern bolt, 1.5 s recharge, fizzles after 360 px (under a fifth of the map), so it controls a lane instead of the whole screen | Same as Lance; bolt can be blocked by a Lance |
| **Gossamer Glimmer** | Fast run, glide | Same as Glimmer, 40% faster, glides while holding jump; keeps the upgrade until death | Same as Glimmer |

Embers revert to Glimmers on death. Glimmers respawn on their hearth ledge after 2.5 s. A Matriarch respawns after 3 s while she still has wicks.

## 3. Win conditions

| Win | Rule | Feels like |
|---|---|---|
| **Snuff** (military) | Put out all 3 of the enemy Matriarch's wicks | Hunting, dogfights |
| **Harvest** (economic) | Fill all 16 sockets of your hearth with glowseeds | Running relays under fire |
| **Procession** (objective) | Ride the Lamp Beetle along the floor into your gate | Tug-of-war, escorts |
| **Constellation** (control) — *new* | Light all 3 moonstones in your colour and hold them together for 10 s | King-of-the-hill, map splits |

**Moonset** (sudden death): after 5:00 every deposit counts double and the beetle walks 50% faster.

## 4. Systems

- **Kilns.** 5 per map (2 Lance, 2 Flare, 1 Gossamer). Neutral at start. A Matriarch touching one recolours it to her team. A Glimmer holding a seed enters a kiln of its own colour, spends 0.75 s inside, and leaves upgraded. Upgrades stack in either order: the Gossamer kiln adds **speed** (a walker becomes a Gossamer and still carries seeds); a Lance or Flare kiln adds a **weapon** and keeps any speed. Because armed fireflies cannot carry seeds, an Ember adds speed by holding Up at its team's Gossamer kiln without a seed. Being taken out resets a firefly to a plain Glimmer.
- **Seed pods** regrow a seed every 6 s, max 3 per pod.
- **Lamp Beetle.** A Glimmer mounts by touching it; it walks toward the rider's gate. An enemy Glimmer touching the beetle starts a **tug** (1.5 s, both frozen and vulnerable); the challenger wins unless interrupted. Embers and Matriarchs cannot ride.
- **Moonstones.** A Glimmer standing on one for 2 s lights it in its colour. An enemy needs 2 s to flip it. When all 3 match, a 5 s ring fills on the HUD.
- **Darkness.** The moon crosses the sky on a 90 s cycle. In the dark half, Glimmers without a seed are drawn only within 140 px of an enemy, a lantern post or any glowing object. Matriarchs, Embers, seeds and lit moonstones always glow. Darkness is visual only: the sim knows everything; bots obey the same visibility.
- **Screen wrap** left/right (not the floor track).

## 5. Map 1 — Night Garden

48 × 27 tiles (40 px), 1920 × 1080 logical, mirror-symmetric. Hearths top corners; 3 moonstones (top centre, mid-left, mid-right); Lance kilns high, Flare kilns low, Gossamer kiln centre; beetle track along the whole floor with gates at each edge. Data: `assets/maps/night_garden.json`.

## 6. Controls

Stick/arrows move, **A/Space** jump/flap, **B/Shift** action (dive, thrust, fire, dismount). Touch: left thumb pad, two right buttons. One input mask per player per tick: `L R U D JUMP ACT START REPORT`.

## 7. Tuning

All numbers live in `data/tuning.json` (per tick at 60 Hz, px). The tournament runner checks them against `data/balance-targets.json`:

- each win condition ends 15–35% of games across the bot roster;
- median match 3:30–4:30;
- the team behind on all four races at 2:00 still wins ≥ 20%;
- every role has measurable impact (removing it changes win rate by ≥ 10 points).

## 8. Bots

See `data/bots.json`. Personalities: Forager, Harrier, Usurper, Shepherd, Stargazer, Bulwark, Opportunist, Gambler, Novice, Chaos (fuzzer), Mirror (imitation learner, later). Each × skill tiers Bronze/Silver/Gold.

## 9. Audio & music

SFX in `assets/audio/sfx/` (procedurally generated placeholders, see `tools/gen-sfx.mjs`). Music brief: 96 BPM, kalimba + muted marimba + soft synth pad, stem-based so intensity rises with the closest win (each race at ≥ 75% adds a stem); Moonset swaps to a 128 BPM variant.

## 10. Milestones

1. Sim core + headless CLI + ASCII observe + 2 bots (Forager, Harrier). Golden replay in CI.
2. Pixi renderer with these assets, local 4-player couch, debug overlay.
3. Relay server + rollback online, log upload, report button. **Done** (see §11).
4. Full bot roster, nightly tournament, tuning sweeps.
5. Tauri + Capacitor builds, second map, final art pass.

## 11. Online play (milestone 3)

- **Rooms.** `npm run relay` starts the relay (port 8787: WebSocket `/ws`, `POST /logs`, `GET /health`). In the client, Mode → Online: host a 2v2–5v5 room or join with its 4-letter code or an invite link (`?room=CODE`). Each browser claims one slot; unclaimed slots are bots. The host starts; a finished match returns everyone to the room for a rematch.
- **Netcode.** `src/net/rollback.ts`: GGPO-style rollback, input delay 2 frames, up to 8 frames of prediction (a peer further ahead waits). Only human inputs travel. Bots run on every peer inside the session and are rewound with the state (`Bot.save()/load()`), so a room full of bots costs no bandwidth. Peers that run ahead give up a frame now and then; a peer that fell behind (hidden tab) runs an extra frame per display frame.
- **Canonical log.** The relay steps the same sim once every human input for a tick has arrived, writes `logs/matches/*.ndjson`, and compares every peer's hash line with its own. A mismatch writes a `desync` marker and tells the players. Clients write their log for confirmed ticks only, so their log equals the relay's.
- **Leaving.** A player who leaves keeps "sending" empty input from the relay, so nobody stalls; their firefly stands still.
- **Report button.** F8 or Pause → Report a problem: the REPORT bit goes into the input log, the note is a `marker`, and online the relay saves `logs/reports/<room>-t<tick>.ndjson` at once.
- **Log sharing.** Opt-in checkbox under Controls and rules. When on, finished logs (and logs at a report) are posted to the relay's `/logs` and stored in `logs/uploads/`. Logs carry no personal data: names stay in the lobby and never enter the log.
- **Relay URL.** Defaults to `ws(s)://<page host>:8787/ws`; set `VITE_RELAY_URL` at build time or edit it under Online → Relay server.
- **One-browser testing.** `npx tsx tools/dev/bot-peer.ts CODE [slot]` joins a room as a remote seat played by a random-input fuzzer at 60 Hz.
- **Tests.** `tests/net.test.ts` (two peers with 0–8 frames of jittered lag: identical logs that replay; 8-frame rollback under 4 ms) and `tests/relay.test.ts` (two clients over real WebSockets: client logs = relay log, reports and uploads saved, a leaver never stalls the match).
