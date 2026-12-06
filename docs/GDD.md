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
| **Matriarch** (moth queen) | Free flight (hold Up or flap to climb, let go to float down slowly, Down to drop), **dive strike** | Claim kilns by touch; kill anything with a dive; 4 **wicks** (lives), 6 when her team has 5 fireflies | Enemy Matriarch dive (lands from any angle; only diving straight back at her blocks it: head-on dives bounce apart unless one is clearly above; if only one of two dives is aimed at the other, that one wins. Two Matriarchs never kill each other at once), Lance Ember thrust, Flare bolt |
| **Glimmer** (worker) | Run, jump | Carry 1 glowseed; deposit in hearth; enter a claimed kiln to transform; ride the Lamp Beetle; light moonstones | Any Ember, Matriarch dive |
| **Lance Ember** | Run, fly | Thrust (short melee), aimed in 8 directions like a dive: the aim (attack stick or right stick, §6) or else the held directions aim it, none held thrusts the way it faces. Against a diving Matriarch only the first 3 frames of a thrust count, and her dive reaches 12 px further, so beating her takes a well-timed thrust; a tie goes to her. Two lances thrusting at each other (opposed aims) bounce both | Matriarch dive, Lance from behind/above, Flare bolt |
| **Flare Ember** | Run, fly | Fires one lantern bolt in any of 8 directions (aimed like a dive; diagonal bolts fly at the same speed), 1.5 s recharge, fizzles after 360 px (under a fifth of the map), so it controls a lane instead of the whole screen. Stone and branches stop bolts, so ledges are cover from shots too. A diving Matriarch bats away bolts that meet her dive head-on | Same as Lance; bolt can be blocked by a Lance |
| **Gossamer Glimmer** | Fast run, glide | Same as Glimmer, 40% faster, glides while holding jump; keeps the upgrade until death | Same as Glimmer |

Embers revert to Glimmers on death. Glimmers respawn on their hearth ledge after 2.5 s. A Matriarch respawns after 3 s while she still has wicks.

## 3. Win conditions

| Win | Rule | Feels like |
|---|---|---|
| **Snuff** | Put out all of the enemy Matriarch's wicks (4; 6 at 5v5) | Hunting, dogfights |
| **Harvest** | Fill all 28 sockets of your hearth with glowseeds (the hearth art shows 16; each stands for 1.75 seeds and shows half-lit when part full) | Running relays under fire |
| **Procession** (objective) | Ride the Lamp Beetle along the floor into your gate | Tug-of-war, escorts |
| **Constellation** (control) — *new* | Light all 3 moonstones in your colour and hold them together for 18 s | King-of-the-hill, map splits |

**Moonset** (sudden death): after 5:00 every deposit counts double and the beetle walks 50% faster.

**Daybreak** (time limit): the night ends at 8:00. If nobody has won, the team further along its races wins: compare each team's best race, then its second best, and so on, in whole race points (1/1000 of a race; the same measures as the HUD bars, `raceScores` in the sim). Dead even means **overtime**: the first team to pull ahead on that comparison wins. Still dead even after 1:00 of overtime, a seeded coin decides (deterministic, part of the replay). Win event `by: "daybreak"` with `overtime` / `coin` flags; an `overtime` event marks the start. Why: Snuff is the only race a lone Matriarch can push, so a 2v2 with an idle teammate on each side could run forever while the Matriarchs avoided each other (10 of 60 chaos 2v2 bot matches hit a 10:00 cap). Normal bot matches end long before 8:00, so daybreak rarely decides a match; it is a backstop, not a fifth race.

## 4. Systems

- **Kilns.** 5 per map (2 Lance, 2 Flare, 1 Gossamer). Neutral at start. A Matriarch touching one recolours it to her team. Any firefly holding a seed (Glimmer, Gossamer or Ember) holds Up at a kiln of its own colour (or just stands still beside it for 1 s), spends 0.75 s inside (still visible, flickering, and it can be hit: taken out mid-upgrade, the seed is lost), and leaves upgraded; the seed is used up. Upgrades stack in either order: the Gossamer kiln adds **speed** (a walker becomes a Gossamer and still carries seeds); a Lance or Flare kiln sets the **weapon** and keeps any speed, so an Ember can re-forge into the other weapon. A kiln that would change nothing (speed when already swift, the weapon it already has) does not take the seed. Being taken out resets a firefly to a plain Glimmer. Every upgrade changes the silhouette, readable at game size: speed adds cyan dragonfly wings and wind trails (Gossamer and swift Embers; a swift firefly's halo is cyan too), a Lance carries a long white-tipped spear, a Flare holds a burning fire-pot, and both Embers wear a plumed helmet and are drawn a little larger than Glimmers. A firefly standing still for 1.5 s beside a kiln its team doesn't own pings its Matriarch automatically (once per stay, shown as "called to claim this kiln"), since only she can flip it.
- **Seed pods** start with 1 seed and regrow one every 30 s, max 2 per pod.
- **Seeds and Embers.** Embers pick up seeds and deposit them like Glimmers. A carrying Ember flies slower (2.6, or 3.4 when swift, against 3.4 / 4.4) but can still thrust or fire. Depositing takes a walker 1 s but an Ember 2 s (`tuning.hearth.emberDepositTicks`): Embers fly straight in over the ledges and can fight on the way, so they pay for it standing exposed in the hearth mouth.
- **Lamp Beetle.** A Glimmer or Gossamer mounts by touching it, seed in hand or not; an Ember mounts by holding Down on it (so flying past doesn't board). Jump or Action gets off; it walks toward the rider's gate. An enemy touching the beetle (an Ember holding Down) starts a **tug** (1.5 s, both frozen and vulnerable); the challenger wins unless interrupted. Matriarchs cannot ride. A seed carried onto the beetle stays in hand and drops if the rider dies.
- **Moonstones.** Any firefly but a Matriarch (Glimmer, Gossamer or Ember, an Ember by hovering over it) that stays on one for 3.5 s lights it in its colour; an enemy needs the same 3.5 s to flip it, and fireflies of both teams on it stall it. When all 3 match, an 18 s ring fills on the HUD.
- **Darkness.** The moon crosses the sky on a 90 s cycle. In the dark half, Glimmers without a seed are drawn only within 140 px of an enemy, a lantern post or any glowing object. Matriarchs, Embers, seeds and lit moonstones always glow. Darkness is visual only: the sim knows everything; bots obey the same visibility.
- **Screen wrap** left/right (not the floor track). On maps marked `wrapY`, gaps in the floor wrap top/bottom too: fall in and you drop back in from the top of the sky; fly up out of the top over a gap and you come up out of the pit. Over solid floor the top edge is a ceiling.

## 5. Maps

Stone (`#`) is solid from every side. Branches (`=`) carry anyone standing on them; Glimmers and Gossamers jump up through them, but flyers (Matriarchs and Embers) bump into their undersides and have to go around, so branches give cover from below. Branches and stone also stop Flare bolts from every side. Holding Down drops anyone through a branch, and a downward dive still punches through. Mushroom caps (`^`) are solid, and anything landing on one is thrown back up about 340 px (`tuning.mushroom.bounceVel`), over twice a jump; running across one in the floor launches you. Bots plan with them, since their walking routes come from the real physics.

All maps are 48 × 27 tiles (40 px), 1920 × 1080 logical, wrap left to right, and are mirror-symmetric (only the left half is authored, in `tools/gen-maps.mjs`, which writes `assets/maps/*.json`). Each has 3 moonstones, 5 kilns (2 Lance, 2 Flare, 1 Gossamer in the centre), 7 seed pods and a beetle track along the whole floor with gates at each edge.

**Sheltered hearths.** Every hearth sits in an alcove: a stone wall on its outer (map-edge) side and a stone roof above, open toward the centre. A Matriarch can't wrap around the screen edge or drop in from above to catch carriers mid-deposit; she has to come in through the front, where defenders can see her.

| Map | Shape |
|---|---|
| **Night Garden** | An airy lattice of short ledges three rows apart, staggered so there is always a next hop; ledges hang off both screen edges, so the wrap is a real lane. Hearths in the top corners, Lance kilns high, Flare kilns low, side moonstones mid-field, a seed pod on a high perch, Gossamer kiln on the central stone shelf. |
| **Hollow Oak** | Hearths low in the sides; a hollow stone trunk in the middle that the beetle walks through, Gossamer kiln on its crown, a moonstone high above. Short ledges climb around the trunk to the crown and to side moonstones high in the corners; ledges off the screen edges make the wrap a lane. Short seed trips, so harvest is fast. |
| **Firefly Steps** | A zig-zag staircase of short 3-4 tile steps climbing both halves into a diamond around the central stone shelf (Gossamer kiln); every step has another above it to either side. Hearths in mid-height alcoves, Flare kilns on the outer steps, Lance kilns inside. The centre moonstone crowns the top step; each side moonstone sits on the step just outside its hearth, and seed trips are short (a pod in each hearth mouth and one on each hearth roof). With all three moonstones on the top steps, a team that won one fight held them unchallenged far above both respawns: constellation ended 43% of bot matches and harvest 4–9%, median 147 s. Now (384 matches, 2v2–5v5): snuff 27%, harvest 23%, procession 28%, constellation 22%, median 175 s. |
| **Rootfall** (wraps top/bottom) | Inside a tree. The middle of the floor is open: drop in and you land on the high branch carrying the centre moonstone, the fastest way up, and a Matriarch can fall on someone from above or rise out of the pit behind them. The beetle walks over the pit, so a fall near it can board it. Mushrooms in the floor throw walkers onto the middle branches. Short ledges scattered at every height give many small hops instead of a few long beams; the stone shelf under the Gossamer kiln is narrower. Long, varied matches with plenty of harvest. |
| **Toadstool Ring** (wraps top/bottom) | Hearths high in the sides. Pits by each gate drop into the top corners, onto the branches holding the side moonstones. A pair of mushrooms in the middle of the floor reaches the centre moonstone; one at the inner end of each mid branch throws you up to the Lance kilns. Branches are short, with extra small ledges near the middle and off the screen edges. |

The HUD has its own strip above the playfield, so the whole map is visible. On a wrapping map every column needs something to land on, or a fall would never end (`tools/gen-maps.mjs` refuses such a map).

`npm test` checks every map is mirror-symmetric and that a Glimmer (and a seed carrier) can reach every object and get back. `npx tsx tools/probe-map.ts <map>` shows how much bots use each pod, kiln and moonstone; `npx tsx tools/bot-eval.ts --maps <map> --spots` shows where bots get stuck. The menu offers each map or Random; in a room anyone in the lobby picks the map. The match behind the menus plays the chosen map, so switching shows it.


## 6. Controls

Stick/arrows move, **A/Space** jump/flap, **B/Shift** action (dive, thrust, fire, dismount). Touch: left thumb pad, two right buttons and Ping. One input mask per player per tick: `L R U D JUMP ACT START REPORT PING AL AR AU AD`.

**Phones are the main controller**, so nothing needs the right thumb in two places at once:
- **Flying is on the stick.** Matriarchs and Embers climb while holding Up (or Jump, which still climbs faster when tapped), float down slowly (`floatFall`, 1 px/tick) with the stick neutral, and drop at full speed holding Down. So a flyer can hold its height with no button held.
- **Aim is separate from moving.** The aim bits `AL AR AU AD` give an 8-way attack direction; when any is held, the dive, thrust and shot go that way, else the held move directions, else the way the firefly faces (`aimOf`). On a phone the right half is an **attack stick**, the twin of the move stick: touch anywhere there and it appears under the thumb; push it and the firefly attacks that way at once, swing it to another direction and it attacks that way straight away, keep it pushed and it attacks again whenever ready; a tap attacks the way you face (`src/pad/aim-drag.ts`). Jump and Ping sit at the right edge. While aiming, everyone sees an arrow on that firefly on the big screen, so an aimed shot is telegraphed. Gamepads aim with the right stick: pushing it attacks that way, and holding it attacks again whenever ready. The in-browser touch overlay's Act button works as a small attack stick too. Bots still aim with the move directions.

**Ping** (Q for P1 or solo, ' for P2, gamepad Y or LB, the Ping button on touch and phones): any firefly but the Matriarch calls her over, to protect a carrier or a moonstone holder or to flip a kiln. Any number of fireflies can ping at once, whether or not she is free; if she is taken out, diving or dueling the rival Matriarch (within 220 px) the caller is told she is busy. A ping shows on the firefly itself (three gold sparks circling it and a soft ripple) with a faint dashed gold thread from the Matriarch to it, to its own team only, and lasts 7 s. It ends when she gets within 100 px (*answered*), the caller is taken out, it runs out, or the caller pings again to cancel. Pings are inputs, so they are in every log and replay. Bot Matriarchs pick the nearest and neediest caller (a carrier, rider or moonstone holder) and go for enemies near them. A caller waiting beside a kiln their team doesn't own most likely wants it lit, so she flies to the kiln itself and flips it, and still does for 6 s after the ping is answered; bot Glimmers and Embers ping when an armed enemy closes in while they carry a seed or hold a moonstone, or when they bring a seed to a kiln their team doesn't own.

## 7. Tuning

All numbers live in `data/tuning.json` (per tick at 60 Hz, px). The tournament runner checks them against `data/balance-targets.json`:

- each win condition ends 15–35% of games across the bot roster;
- median match 3:30–4:30;
- the team behind on all four races at 2:00 still wins ≥ 20%;
- every role has measurable impact (removing it changes win rate by ≥ 10 points).

`npx tsx tools/tune-sweep.ts --set "pod.regrowTicks=1800,hearth.sockets=32" --set "..."` plays bot matches on every map under each set of overrides and lists the targets each one misses. It does not edit `data/tuning.json`: a person picks the config.

Tuning 0.9.0 (from sweeps of 40–80 matches per config): the old economy (16 sockets, pods starting full and regrowing every 10 s) let harvest end 68% of 4v4 games in about a minute. Now: 32 sockets, pods start with 1 seed and regrow every 30 s, beetle 0.25 px/tick, moonstones 3.5 s to light and 12 s to hold, 4 wicks. At 4v4, on 160 matches across three seed sets, each win condition took 16–33%, median match length was 206–234 s and comeback rate at 120 s was 34–42%. Still off target: 3v3 and 5v5 lean toward snuff (73% and 53%), 2v2 toward harvest (49%). Matriarch duels decide more when there are fewer or more fireflies, so the fix is likely wicks by team size.

Tuning 0.10.0 (sim 0.20.0; over 2,000 bot matches across 2v2–5v5 and all five maps with `tools/dev/sim-batch.ts`, summarised by `tools/dev/sim-report.ts`): bots had almost never used kilns (about 1 upgrade a match, Gossamer never), so Matriarchs farmed Glimmers (~50 takedowns a match) and Embers, the counter to her, hardly existed. Bot Glimmers now arm up when their team has no Ember (less so a team's only Glimmer, who would otherwise spend every seed on kilns and stall the match for 10 minutes), seed runners take the Gossamer kiln early, and Embers press Up anywhere inside a kiln's zone (they used to hover just above the window and never get in). With Embers around (5–9 upgrades a match), constellation closed games at about 2:00 and harvest starved, so: moonstones hold 18 s (was 12), 28 sockets (was 32), beetle 0.2 px/tick (was 0.25), and a 5-firefly team's Matriarch has 6 wicks (Embers hunt her far more at 5v5). On 480 matches (2v2–4v4, 24 per map and size) plus 240 at 5v5: snuff 27% / harvest 26% / procession 24% / constellation 23% overall, each condition between 14% and 43% at every size; median 198 s (2v2–4v4) and 219 s (5v5); comeback at 2:00 27–32%; first blood → win 50%. Still off: median a little under 210 s (constellation wins land around 2:00 at every size); 4v4 and 5v5 lean harvest (40%, 38%), 3v3 leans procession (38%).

Tuning 0.11.0 (sim 0.22.0): flyers float (`ember.floatFall`, `matriarch.floatFall`: 1 px/tick unless Down is held) and climb on Up, and attacks take the new aim bits. On 80 bot matches (2v2–5v5, every map) against the same seeds before the change: Flare K/D 1.05 → 0.99, Lance 1.66 → 1.85, Matriarch about 10 either way; snuff 34% / harvest 24% / procession 26% / constellation 15%, median 184 s (was 197). Slowing Flares (run ×0.875) or their bolts (8 → 6) moved nothing in bot play, since bots dodge bolt lines and bot Flares kite at 220–260 px; Flares felt strong because humans could not aim while moving, which the aim bits fix.

Tuning 0.11.0 (sim 0.21.0): adds `daybreak.startTicks` 28800 (8:00) and `daybreak.overtimeTicks` 3600 (see §3). Chaos 2v2 (each team's Glimmer plays random inputs), 12 matches per map: 0 timeouts (was 10 of 60); daybreak decided 17 of 60. Normal 2v2 and chaos 3v3/4v4 never reached 8:00.

## 8. Bots

See `data/bots.json`. Personalities: Forager, Harrier, Usurper, Shepherd, Stargazer, Bulwark, Opportunist, Gambler, Novice, Chaos (fuzzer), Mirror (imitation learner, later). Each × skill tiers Bronze/Silver/Gold.

## 9. Audio & music

SFX in `assets/audio/sfx/` (procedurally generated placeholders, see `tools/gen-sfx.mjs`). Music brief: 96 BPM, kalimba + muted marimba + soft synth pad, stem-based so intensity rises with the closest win (each race at ≥ 75% adds a stem); Moonset swaps to a 128 BPM variant.

## 10. Milestones

1. Sim core + headless CLI + ASCII observe + 2 bots (Forager, Harrier). Golden replay in CI.
2. Pixi renderer with these assets, local 4-player couch, debug overlay.
3. Relay server + rollback online, log upload, report button. **Done** (see §11).
   - Rooms: any mix of screens, keyboard players and phones. **Done** (see §12).
4. Full bot roster, nightly tournament, tuning sweeps.
5. Tauri + Capacitor builds, final art pass. (More maps: done, see §5.)

## 11. Online play (milestone 3)

- **Relay.** `npm run relay` starts the relay (port 8787: WebSocket `/ws`, `POST /logs`, `GET /health`). Rooms (§12) live on it.
- **Netcode.** `src/net/rollback.ts`: GGPO-style rollback, input delay 2 frames, up to 8 frames of prediction (a peer further ahead waits). Only human inputs travel. Bots run on every peer inside the session and are rewound with the state (`Bot.save()/load()`), so a room full of bots costs no bandwidth. Peers that run ahead give up a frame now and then; a peer that fell behind (hidden tab) runs an extra frame per display frame. Every screen also sends its frontier (`clk`) every 15 frames, which paces the relay when no human is playing.
- **Canonical log.** The relay steps the same sim once every human input for a tick has arrived, writes `logs/matches/*.ndjson`, and compares every peer's hash line with its own. A mismatch writes a `desync` marker and tells the players. Clients write their log for confirmed ticks only, so their log equals the relay's.
- **Handovers.** A slot changes hands mid-match (a phone takes over a bot, a player leaves and the bot comes back) at a tick the relay picks: `max(relay clock, newest input) + 45`, so no screen has simulated it yet; a screen that has rolls back to it. Every peer and the relay apply it at that tick. A bot that comes back is rebuilt from the seed and the handover tick, so every peer builds the same one. A `marker` with kind `takeover` or `release` records each handover (`src/net/handover.ts`).
- **Report button.** F8 or Pause → Report a problem: the REPORT bit goes into the input log, the note is a `marker`, and online the relay saves `logs/reports/<room>-t<tick>.ndjson` at once.
- **Log sharing.** Opt-in checkbox under Controls and rules. When on, finished logs (and logs at a report) are posted to the relay's `/logs` and stored in `logs/uploads/`. Logs carry no personal data: names stay in the lobby and never enter the log.
- **Relay URL.** Defaults to `ws(s)://<page host>:8787/ws`; set `VITE_RELAY_URL` at build time or edit it under Room → Relay server.
- **One-browser testing.** `npx tsx tools/dev/bot-peer.ts CODE [slot]` joins a room as a second screen whose player is a random-input fuzzer; `npx tsx tools/dev/pad-peer.ts CODE [slot] [url]` joins as a scripted phone.
- **Tests.** `tests/net.test.ts` (two peers with 0–8 frames of jittered lag: identical logs that replay; 8-frame rollback under 4 ms) and `tests/relay.test.ts` (over real WebSockets: two screens; a screen that leaves mid-match; a TV, a laptop player and phones with mid-match takeovers and releases; closing the last screen. Every screen's log equals the relay's and replays).

## 12. Rooms: screens, players and phones

One mode, **Room**, covers online play, TV + phones, and any mix. Each device in a room answers two questions: does it show the match, and who plays on it.

- **Screens.** A screen shows the match and is a rollback peer (§11). It holds zero or more players: by default the person at it (keyboard or gamepad); **+ Add a player** seats another one on the same screen (WASD + gamepad 1, arrows + gamepad 2, then a gamepad each); **No players here (TV)** gives every slot back, so the screen only shows the match. Several screens in one room play each other online, each with its own players.
- **Phones.** A phone is a controller attached to one screen. It scans that screen's QR code (`pad.html?room=CODE&d=<screen>`), enters a name and taps a slot. It sends its held buttons on every change; the relay forwards them to its screen, which feeds them into the match as one of its local players (taps between ticks are ORed in, so none is lost). The screen sends back what the phone's firefly is doing, and buzzes it on takedowns, deposits, upgrades, kiln claims, seed pickups, respawns, mounting and the win (longer for the winners). A phone that names no screen attaches to the host.
- **Slots.** Empty slots are bots. A screen taps a free slot to seat its player, or taps its own slot to give it back; a phone holds one slot at a time. Anyone, a phone included, can start the match and, between matches, change the map and team size, **Swap teams** (everyone keeps their role on the other team) or **Shuffle players** into random slots.
- **Joining and leaving.** Phones and screens can join, take over a bot and leave at any time; each change is a handover (§11). A screen that joins mid-match gets the header, every handover and every human input so far from the relay and replays the match from tick 1 ("Catching up…", no sounds or toasts), so its log is the whole match; it opens on the room view, where its players tap a bot to take it over (or Back to match to watch). Mid-match, any screen reaches the room from the pause menu (**Room: change slot**); map, size and positions are locked until the match ends. A screen that leaves hands its players' slots to bots and its phones to the host screen; when the last screen leaves the room closes.
- **Desktop or phone.** `src/client/device.ts` tells them apart (mobile user agent, iPadOS, or a touch-only screen). On a phone, joining a room opens the controller unless "Use this phone as its own screen" is ticked. A computer that opens `pad.html` is pointed back to the game (`?anyway` overrides, for testing).
- **Labels.** Every screen draws each player's name over their firefly, in their team colour, above the darkness.
- **Controller.** Landscape: a floating thumbstick on the left (8 directions, like a d-pad; the base follows a thumb that drags past it; flyers climb by pushing it up), the attack stick on the right with Jump and Ping at the edge (§6), labelled for the current form (Flap/Dive for a Matriarch, Fly/Strike for a Lance Ember...). Portrait shows "turn your phone sideways". The top bar shows team, form, status and the screen it plays on. Android goes fullscreen, locks to landscape and vibrates; iPhones can't lock orientation, and get haptic ticks instead of vibration (Safari 18+, through a hidden switch control; `src/pad/haptics.ts`).
- **Direct link.** Once attached, a phone opens a WebRTC DataChannel to its screen (`src/net/p2p.ts`); the relay only carries the offer, answer and ICE candidates, and only between a phone and the screen it is attached to. Over the link go the phone's buttons (unordered, no retransmits) and the screen's feedback (reliable). On the same Wi-Fi a press reaches the screen in a few ms instead of a round trip to a hosted relay. ICE servers come from the relay (`ICE_SERVERS`, a JSON array of RTCIceServer; default one public STUN server; `[]` keeps to same-network links). Screens still talk to each other through the relay, which owns the canonical log. The controller's top bar says "· direct" while the link is up.
- **Staying connected.** Every path can drop for a moment (Wi-Fi blips, a locked screen, a network switch), so:
  - *Two paths, newest wins.* Every button message is numbered; the screen keeps only the newest per phone, so a copy that arrives late on the other path never undoes a newer press.
  - *Heartbeat.* The phone resends what it holds every 100 ms over the link (so a lost packet heals and its Wi-Fi never dozes) and every 500 ms through the relay when the link can't carry it; the screen sends a heartbeat every 250 ms. A link that has carried nothing for 1 s is not trusted: messages go through the relay too until it speaks again. A send that would queue behind more than 4 KB also goes through the relay.
  - *Rebuild, don't wait.* `disconnected` often heals by itself, so a link gets 3 s before it is torn down; `failed` tears it down at once, and so does a link that hasn't opened in 10 s. The phone then offers a new link (1 s, 2 s, 4 s… up to 30 s apart; at once when the phone comes back from a locked screen or a network change). The link carries no state, so a new one costs a handshake and is simpler than an ICE restart. Each link has a generation number, so late signaling for an old link is ignored.
  - *No stuck buttons.* A screen lets go of the buttons of a phone it hasn't heard from in 1.5 s.
  - *Relay resume.* A phone joins with a random key. If its relay connection drops without a goodbye, the relay keeps its slot for 20 s (`PHONE_GRACE_MS`); the phone reconnects with the same key and gets the same slot and id back, with no handover, while its direct link (which needs the relay only to open) keeps carrying the buttons. The top bar says "· reconnecting…" meanwhile. Leaving on purpose releases the slot at once.
- **Network.** Phones must reach the page and the relay. When the screen is opened at `localhost`, the relay reports this machine's LAN address and the QR code uses it. Serve the page on the network with `npm run dev:lan` (or any static host) and run `npm run relay`. A custom relay URL is passed to phones in the link.
- **End.** Screens show the result; phones go back to the slot picker. **Rematch** starts again at once with the same map and positions (once the relay has closed the match); **Change map, size or positions** opens the room instead.
- **Later.** A screen that drops resuming like a phone does (today it leaves and its players' slots go to bots); catching up from a state snapshot instead of replaying every tick (a long match takes several seconds to replay); a Chromecast receiver app.
