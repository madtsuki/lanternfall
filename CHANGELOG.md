# lanternfall

## 0.11.2

### Patch Changes

- [#51](https://github.com/madtsuki/lanternfall/pull/51) [`b157c47`](https://github.com/madtsuki/lanternfall/commit/b157c47fbced7fee63d68e4d8a1a10db3405eab4) Thanks [@dillonstreator](https://github.com/dillonstreator)! - One machine can no longer take every room on a server: an address may have 8 rooms open at a time. For people who run a relay: set `MAX_ROOMS_PER_IP` to change that, and set `CHALLENGE_PROVIDER` (`turnstile`, `hcaptcha` or `recaptcha`) with `CHALLENGE_SITE_KEY` and `CHALLENGE_SECRET_KEY` to have that provider check that a person is hosting each room.

## 0.11.1

### Patch Changes

- [#49](https://github.com/madtsuki/lanternfall/pull/49) [`053cffd`](https://github.com/madtsuki/lanternfall/commit/053cffd2146b8c4b9244df051aa968e2c97cdac4) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A room screen now shows the pings of every player on it, phones included, even when they play for the other team. The ping thread from the Matriarch to the caller is now always a straight line across the map, never out through an edge, so it stays in view and she picks the way there.

## 0.11.0

### Minor Changes

- [#45](https://github.com/madtsuki/lanternfall/pull/45) [`bbea896`](https://github.com/madtsuki/lanternfall/commit/bbea896243a37c814fa716a384f604a64ffec72c) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Restarting the game server no longer cuts off the matches in play: it stops taking new rooms and new matches, tells you it is restarting, and gives matches in play up to four minutes to finish before it saves them and leaves.
  
  For people who run a relay: it now follows the madtsuki game server standard. Logs are JSON lines; `GET /healthz`, `/readyz`, `/version` and `/api/me` replace `GET /health`; `/debug/vars` and `/debug/profile` exist behind `ADMIN_TOKEN`; OpenTelemetry is there and off unless `OTEL_ENABLED` is set. Three settings change what an existing deploy does: `FRAME_ANCESTORS` now defaults to `'self'` (other sites can no longer embed the game unless you name them), `TRUST_PROXY` is on for `1` or `true` only (no longer `yes`), and `LOG_RETENTION_DAYS` is the name for how long logs are kept (`LOG_KEEP_DAYS` still works). An empty `PORT` now means 8787, not a random port. A stop waits up to `SHUTDOWN_GRACE_SECONDS` (240), so give the container 270 seconds to stop. Without Docker the bundle is now `build/relay.mjs`. See "Operating the relay" in the README.

### Patch Changes

- [#44](https://github.com/madtsuki/lanternfall/pull/44) [`1184362`](https://github.com/madtsuki/lanternfall/commit/1184362f769b6690df3b5364017ad6e429bdd2b7) Thanks [@dillonstreator](https://github.com/dillonstreator)! - When one screen in an online room loses its connection mid-match, the other screens no longer freeze for up to 20 seconds waiting for it. After 2 seconds its fireflies are played by bots, and the players get them back when their screen reconnects.

- [#48](https://github.com/madtsuki/lanternfall/pull/48) [`ed7c39a`](https://github.com/madtsuki/lanternfall/commit/ed7c39a1e5554ed91c05017a07968dca89b15c5f) Thanks [@dillonstreator](https://github.com/dillonstreator)! - For people who run a relay: `MAX_ROOMS` now defaults to 100, down from 2000. One relay steps every room in play on one core, and 2000 was far more than it can keep up with, so a busy server would have run every match late instead of telling new hosts it is full. `npx tsx tools/dev/room-cost.ts` measures what your machine holds; set `MAX_ROOMS` from it.

## 0.10.0

### Minor Changes

- [#41](https://github.com/madtsuki/lanternfall/pull/41) [`fac8d9c`](https://github.com/madtsuki/lanternfall/commit/fac8d9c71149330c4d599f73a8b038e1ef97e677) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Online play now tunes itself to your connection. Screens close to each other respond a frame
  sooner than before; screens far apart get a little more input delay so the action jumps less.

- [#42](https://github.com/madtsuki/lanternfall/pull/42) [`bccd15d`](https://github.com/madtsuki/lanternfall/commit/bccd15dd47f55c340343003d31dddce456660223) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A screen that loses the relay for a moment gets its seat and phones back instead of closing the room. Rootfall no longer has a shaft at the screen edge that walkers fall into and never leave. Embers deposit and re-forge only after hovering still, the spawn shield ends on picking up a seed, a seed dropped in its own hearth's mouth rolls off the hearth's ledge, a mushroom under the beetle no longer throws you, bot Embers stay on the beetle, and bot fireflies react when a race is about to end.

## 0.9.0

### Minor Changes

- [#39](https://github.com/madtsuki/lanternfall/pull/39) [`7c18cb2`](https://github.com/madtsuki/lanternfall/commit/7c18cb20354809bc1aca84452121bc5fd0357f63) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Harvest and Procession are real ways to win against people now: hearths are smaller (8 seeds plus 5 per Glimmer), pods start full and regrow every 20 s, the beetle walks faster, and Matriarchs have 6 wicks (8 at 5v5), so a match is no longer decided by Snuff before the other races get going. New **Options › Advanced**: change those rules yourself (wicks, respawn times, hearth size, seeds, beetle speed, moonstone times) for your next match or for your room, and turn on the debug overlay without a keyboard. It works with keyboard, mouse, touch and gamepad. The wardrobe now shows your own firefly, Glimmer or Matriarch, in the hat you pick, the arrow over your firefly no longer covers its hat, and the Options menu fits its panel in every language.

## 0.8.0

### Minor Changes

- [#37](https://github.com/madtsuki/lanternfall/pull/37) [`fe10c41`](https://github.com/madtsuki/lanternfall/commit/fe10c41b45840df23e42200730a79e961a63db7b) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Five more languages. Every word in the game and on the phone controller now comes from one strings file, so translations can be added without touching code; the game now comes in German, Spanish, Brazilian Portuguese, Russian and Simplified Chinese as well as English. It picks your device's language, and you can change it in Options. These first translations are machine-made and not yet checked by native speakers, so tell us where one reads wrong. Messages from the game server ("No room with that code", "That room is full") follow your language too. Counts read correctly ("1 seed to go", not "1 seeds").

## 0.7.4

### Patch Changes

- [#35](https://github.com/madtsuki/lanternfall/pull/35) [`bda996d`](https://github.com/madtsuki/lanternfall/commit/bda996ddae4d4b48e5a0bdd11823b692cde38f5c) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Bots now play smarter at higher difficulty. Matriarchs no longer hover back and forth beside the rival Matriarch while a Glimmer lights a moonstone under them: they judge how close the enemy is to scoring against the risk to their own wicks, and dive in when it's worth it. Gold Matriarchs dive back at a rival who dives at them, and come in from the side away from her. Bronze bots misjudge more often, so the gap between tiers is wider. Glimmers also step back onto their own moonstone when the enemy is flipping it.

- [#35](https://github.com/madtsuki/lanternfall/pull/35) [`0463ef6`](https://github.com/madtsuki/lanternfall/commit/0463ef60e4e35b1b4de6aa650b5f9e7b60fed2b6) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Branches are now thin slabs along the top of their tile, matching the art. Matriarchs and Embers can no longer fly up through a branch after sliding under it sideways, and a beetle rider under a low branch can now be hit by a level Flare bolt or a dive from beside or below (still covered from straight above).

- [#35](https://github.com/madtsuki/lanternfall/pull/35) [`723b169`](https://github.com/madtsuki/lanternfall/commit/723b169b8198d39410d4a4725c8f3ec3c58ccca1) Thanks [@dillonstreator](https://github.com/dillonstreator)! - The Team colours option now recolours the whole picture, not just glows, rings and name tags. Before, fireflies, Matriarchs, kilns, moonstones, hearths, gates, crests and bolts stayed violet and orange whatever palette you picked. Each palette has its own sprites now, and switching palettes mid-match swaps them straight away.

## 0.7.3

### Patch Changes

- [#33](https://github.com/madtsuki/lanternfall/pull/33) [`d200e9e`](https://github.com/madtsuki/lanternfall/commit/d200e9e9cd7e74d8a8f7b37fcdddfb276e3ced00) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Hardening pass: the server no longer goes down on a malformed or oversized message and limits how fast any one connection can use it, phones and screens recover from a dropped connection, shared match logs no longer contain player names, gamepads stay with their player when another one is unplugged, and reporting a problem works from a long press and on screens with no local player.

## 0.7.2

### Patch Changes

- [#31](https://github.com/madtsuki/lanternfall/pull/31) [`1918ac5`](https://github.com/madtsuki/lanternfall/commit/1918ac5680349e2d410b09b4b9d61830dafe5496) Thanks [@dillonstreator](https://github.com/dillonstreator)! - "About to win" alerts now appear as a line in the event feed, in the team's colour, instead of a banner across the screen; long alerts wrap instead of being cut off. The store listing gains a gameplay GIF, five screenshots and a gameplay video.

- [#30](https://github.com/madtsuki/lanternfall/pull/30) [`7b6a423`](https://github.com/madtsuki/lanternfall/commit/7b6a423054c26134c495736320a19d31737aa931) Thanks [@dillonstreator](https://github.com/dillonstreator)! - "About to win" warnings (hearth nearly full, beetle near the gate, last wick, all three moonstones held) now appear as a line in the event feed in that team's colour instead of a full-screen banner. The alert sound, music duck and phone buzz stay.

## 0.7.1

### Patch Changes

- [#24](https://github.com/madtsuki/lanternfall/pull/24) [`fa252db`](https://github.com/madtsuki/lanternfall/commit/fa252dbcbdda586cce71eed8675d2b1f65e870d9) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Phone controllers get the wardrobe: pick a hat under "Your hat" in the room view, and every screen in the room draws it (screens' own players' hats show on the other screens too). The end screen spells out the MVP's points (takedown +2, seed home +3, moonstone +4…). In a room the big screen no longer covers the corner with a QR code during play; the header shows the room code as a highlighted badge instead.

- [#23](https://github.com/madtsuki/lanternfall/pull/23) [`73311a6`](https://github.com/madtsuki/lanternfall/commit/73311a6884cd34cdd18d5a99ec72c3ab54c84983) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Menus keep their main button in view: Done, Got it, Send, Rematch and Start match stay pinned to the bottom of the screen while a tall menu scrolls, on the big screen and on the phone controller.

## 0.7.0

### Minor Changes

- [#21](https://github.com/osbytes/lanternfall/pull/21) [`a362fbc`](https://github.com/osbytes/lanternfall/commit/a362fbc8f34af61f6d32e632c3dd04b23f296746) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Jumps forgive human timing (coyote time, jump buffer, a little hang at the top of the arc); flyers brake into a float. Music that builds as a team nears a win, sounds for dives, misses, respawns and pings, screen shake, hit flashes, landing dust and dive trails. An Options menu: volume, music, shake, reduce motion, text size, shape cues and a slower game speed. Phones now get the tips and messages, the room is warned when a team is about to win, and the end screen hands out awards. Hearths, constellation hold time and wicks scale with team size so every way to win stays in play at 2v2 through 5v5; Toadstool Ring, Rootfall, Firefly Steps and Hollow Oak have layout fixes; and bot matches no longer favour Dusk.
  
  Hold Jump to jump higher, tap for a hop; jumps slide past ceiling corners. Colour-blind team palettes, moon and sun emblems on every firefly, key remapping and hold-or-toggle buttons. Bot tier per team and a co-op mode. First Night, a guided first match; instant replay and saved clips on the end screen; the TV shows its QR code for phones, which join in one tap. A wardrobe of small hats, holiday ones included, with a Seasonal choice that follows the calendar. Every map has its own walls and lanes, with every way to win between 18% and 32% on each map, and bot Matriarchs no longer flip kilns back and forth.
  
  A moonstone both teams stand on keeps its progress until the lighting team steps off, and seed pods show a ripening ring timed from their last pick, regrowing a little faster (and faster still at 5v5).

## 0.6.0

### Minor Changes

- [#20](https://github.com/osbytes/lanternfall/pull/20) [`a0275a8`](https://github.com/osbytes/lanternfall/commit/a0275a86e0ab30074f5335ea32f7ab9492c6d056) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Smarter, fairer bots, and the ping line wraps.
  - Bot Matriarchs misjudge dives like a player does, and pause after each one, so they miss more.
  - Bot Embers fight back while holding a moonstone, carrying a seed or heading for a kiln or the beetle.
  - Bot Glimmers stay on their moonstone unless a real threat arrives, and call for help sooner.
  - Bot Matriarchs:
    - play safer on their last wicks and press when ahead
    - go after whoever just took out a teammate
    - guard teammates who carry seeds, hold stones or sit in kilns
    - light a weapon kiln for a teammate bringing a seed
  - A ping's dashed line now crosses the left and right edges of the screen (and the top and bottom on maps that wrap vertically) instead of stopping there.

- [#18](https://github.com/osbytes/lanternfall/pull/18) [`cd7786e`](https://github.com/osbytes/lanternfall/commit/cd7786eb087d40dd5d928bacfe6270372cde31c8) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Playtest fixes. The beetle now takes holding down on it to ride (or to pull an enemy rider off), so nobody boards by walking past it, and after hopping off there is a short wait before boarding again; the big screen and phones say "hold down to ride" when you're at it. Lit moonstones glow brightly in their team's colour with the team's moon or sun crest above them. Bot Lances no longer land every thrust: they miss a dodging target like a person would, and the Lance reaches a little further, so thrusts are easier to land. On the phone, resting your thumb on the attack stick now attacks ahead (no need to let go first), and the Matriarch's controller drops the Flap button since she climbs with the stick. You can set your name on the main menu.

- [#18](https://github.com/osbytes/lanternfall/pull/18) [`cd7786e`](https://github.com/osbytes/lanternfall/commit/cd7786eb087d40dd5d928bacfe6270372cde31c8) Thanks [@dillonstreator](https://github.com/dillonstreator)! - More playtest fixes. Holding down on a mushroom keeps you on it, so a mushroom next to the beetle no longer throws you over it on the way to board (and the "hold down to ride" hint now shows a little before you reach the beetle). Kilns that only one exact jump could reach are easy to get to now: Rootfall's Lance kilns and Toadstool Ring's Flare kilns, plus Night Garden's high seed pod. Kilns show a sword (Lance, melee) and a bow (Flare, ranged). Pings stand out more: a brighter ring and sparks, and a stronger line from the Matriarch. The phone controller remembers the room code you typed: refreshing the page (or opening it without a code) fills it in again. Hosting a room again also gives the screen the same room code as last time, so phones can rejoin with the same link.

### Patch Changes

- [#18](https://github.com/osbytes/lanternfall/pull/18) [`cd7786e`](https://github.com/osbytes/lanternfall/commit/cd7786eb087d40dd5d928bacfe6270372cde31c8) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Phone controller works on iPhones: touches can no longer be taken over by Safari's scrolling, pinch or double-tap zoom, the layout scales to every screen size and also works in portrait. Phones can now pick the map, swap or shuffle teams and start the rematch between matches. A screen warns when its relay runs a different build (which kept matches from ending, so rematches never started).

## 0.5.0

### Minor Changes

- [#14](https://github.com/osbytes/lanternfall/pull/14) [`a9a31ca`](https://github.com/osbytes/lanternfall/commit/a9a31ca231b3e413af1bead988b49b552ecf9197) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Bots now use kilns: Glimmers arm up when their team has no Ember, seed runners grab the Gossamer kiln early, Embers can re-forge again, and Matriarch bots no longer freeze in a standoff at the edge of each other's dive reach. Retuned from 2,000+ bot matches so each win condition takes about a quarter of games: moonstones must be held 18 s (was 12), the hearth needs 28 seeds (was 32), the beetle walks a little slower, and at 5v5 each Matriarch has 6 wicks.

- [#14](https://github.com/osbytes/lanternfall/pull/14) [`aca4b62`](https://github.com/osbytes/lanternfall/commit/aca4b62d0170068e93e3514c20568ea1a938b800) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Matches now always end. At daybreak (8:00) the team furthest along its best race wins (ties go to the second-best race, and so on); if both teams are dead even, overtime starts and the first team to pull ahead wins, with a coin toss after one more minute. The menu, HUD and end screen explain it.

- [#16](https://github.com/osbytes/lanternfall/pull/16) [`b4297f2`](https://github.com/osbytes/lanternfall/commit/b4297f29ba35b94a0a9f3544b529c34e50f7ce43) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Phone-first controls: the right half of the phone is an attack stick: push it to attack that way at once, hold it to keep attacking (the big screen shows the arrow), and flyers climb on the stick and float when it's let go. Gamepads aim with the right stick.

- [#17](https://github.com/osbytes/lanternfall/pull/17) [`1c62940`](https://github.com/osbytes/lanternfall/commit/1c62940e183a25283fe94ab6b7eb08131e5d2eb0) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Phones now send their buttons straight to the screen they play on over WebRTC, so on the same Wi-Fi a press no longer makes a round trip to the hosted relay. The relay still sets up the link and carries the buttons whenever the link is down or quiet. Links heal on their own after Wi-Fi blips and locked screens, a phone whose relay connection drops gets its slot back for 20 s instead of handing it to a bot, and a screen lets go of a silent phone's buttons after 1.5 s. The controller shows "· direct" while the link is up. Relay hosts can set `ICE_SERVERS` (a JSON array of STUN/TURN servers).

### Patch Changes

- [#14](https://github.com/osbytes/lanternfall/pull/14) [`aca4b62`](https://github.com/osbytes/lanternfall/commit/aca4b62d0170068e93e3514c20568ea1a938b800) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Firefly Steps: the side moonstones moved down from the top steps to the step just outside each hearth, and two seed pods moved closer to the hearths (one in the hearth mouth, one on the hearth roof). Constellation no longer ends almost half of the matches there, and harvest wins happen again.

## 0.4.2

### Patch Changes

- [#12](https://github.com/osbytes/lanternfall/pull/12) [`48ee023`](https://github.com/osbytes/lanternfall/commit/48ee0230647e179577e21776f1f2f24a3ed3d69d) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Flare bolts no longer fly through branches: ledges stop them from every side, like stone, so they give cover from shots. Flare bots hold fire when a branch is in the way.

- [#12](https://github.com/osbytes/lanternfall/pull/12) [`48ee023`](https://github.com/osbytes/lanternfall/commit/48ee0230647e179577e21776f1f2f24a3ed3d69d) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Embers take twice as long to deposit a seed at the hearth (2 s instead of 1 s), so a fighting carrier stands exposed for longer. Glimmers and Gossamers are unchanged, and the deposit ring fills at each carrier's own pace.

- [#12](https://github.com/osbytes/lanternfall/pull/12) [`17c55d4`](https://github.com/osbytes/lanternfall/commit/17c55d44db80184a95a574dc5b56d7109f3d858c) Thanks [@dillonstreator](https://github.com/dillonstreator)! - The main menu is laid out better: on wide screens and landscape phones the win conditions sit on the left and the match setup and Play button on the right, so Play is on screen without scrolling. On portrait phones the setup and Play come first, with the win conditions below them.

## 0.4.1

### Patch Changes

- [#10](https://github.com/osbytes/lanternfall/pull/10) [`a2c3a60`](https://github.com/osbytes/lanternfall/commit/a2c3a60c7d89a757f7f36b9d5133b76581a5c457) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Phone controllers buzz on more moments (picking up a seed, claiming a kiln, coming back after a takedown, the win), and iPhones on iOS 18 and later now feel haptic taps too.

## 0.4.0

### Minor Changes

- [#8](https://github.com/osbytes/lanternfall/pull/8) [`1df5d41`](https://github.com/osbytes/lanternfall/commit/1df5d41e72dfc4480e0b292dfa2993ce5a80da28) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Every map has a new layout built from short ledges. Long branches are now many short ledges, three rows apart and staggered, so there is always another ledge in reach and more open lanes to fly through. Ledges hang off the screen edges on most maps, so wrapping around the edge is a real route. Each map keeps its own feature: the hollow trunk on **Hollow Oak**, the pit that drops you in from the sky on **Rootfall**, the mushroom bounces on **Toadstool Ring**. **Firefly Steps** now zig-zags up each half into a diamond around the central shelf. Matches on Night Garden and Firefly Steps are shorter, and harvest is faster on Rootfall.

### Patch Changes

- [#7](https://github.com/osbytes/lanternfall/pull/7) [`a2f0ff3`](https://github.com/osbytes/lanternfall/commit/a2f0ff3ed5dc2bdfc399b13b5712ae0ff8d3b5f4) Thanks [@dillonstreator](https://github.com/dillonstreator)! - How-to-play text, tips and the design page call Embers fighters, and the Snuff and Harvest wins are no longer labelled military and economic.

## 0.3.0

### Minor Changes

- [#5](https://github.com/osbytes/lanternfall/pull/5) [`b54f786`](https://github.com/osbytes/lanternfall/commit/b54f786f779d634def76aeba62f79e030c33d10a) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Lance and Flare Embers now attack in all eight directions, aimed like the Matriarch's dive: hold a direction (or a diagonal) as you press Action, or hold none to attack the way you face. A thrust tilts toward its aim and a bolt flies along it, so Embers can hit fireflies above and below them. Bots aim the same way. Golden replays re-recorded for sim 0.19.0.

- [#5](https://github.com/osbytes/lanternfall/pull/5) [`b54f786`](https://github.com/osbytes/lanternfall/commit/b54f786f779d634def76aeba62f79e030c33d10a) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Rooms: screens can now join a match that is already running. They replay it to catch up, then their players can take over a bot. At the end of a match, Rematch starts again at once with the same setup, and "Change map, size or positions" opens the room, which can now swap the teams or shuffle the players. Mid-match, the pause menu's "Room: change slot" lets any screen's players take over a bot or give their slot back.

### Patch Changes

- [#5](https://github.com/osbytes/lanternfall/pull/5) [`b54f786`](https://github.com/osbytes/lanternfall/commit/b54f786f779d634def76aeba62f79e030c33d10a) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Flapping sounds softer: each wingbeat is a gentle whoosh that changes a little every time, and holding jump to keep flying no longer repeats the same harsh noise.

## 0.2.0

### Minor Changes

- [#3](https://github.com/osbytes/lanternfall/pull/3) [`942c998`](https://github.com/osbytes/lanternfall/commit/942c9989dcf927e85db599287cc6cfc7e346dab0) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Rebalanced so all four ways to win come up. Harvest used to end about two thirds of games in roughly a minute. Hearths now hold 32 seeds, pods start with one seed and regrow every 30 s, the beetle walks slower, moonstones light faster (3.5 s) but must be held longer (12 s), and Matriarchs have 4 wicks. In 4v4 bot matches each win condition now ends 16–33% of games, and a typical match lasts about 3.5–4 minutes. Rules text and tips now quote numbers from the tuning file, and each socket on the hearth art counts for two seeds.

- [#3](https://github.com/osbytes/lanternfall/pull/3) [`942c998`](https://github.com/osbytes/lanternfall/commit/942c9989dcf927e85db599287cc6cfc7e346dab0) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Two new maps that wrap top to bottom: **Rootfall** and **Toadstool Ring**. Drop through a gap in the floor and you fall back in from the top of the sky. Both maps add mushroom caps that throw you high into the air. Flying bots no longer get stuck under ledges: on Hollow Oak, Matriarchs and Embers used to bounce forever between the trunk wall and the hollow beneath it.
  
  The HUD now sits in its own strip above the playfield instead of covering the top of the map.

## 0.1.1

### Patch Changes

- [`e5c2ab9`](https://github.com/osbytes/lanternfall/commit/e5c2ab9ef4037d47427ea09dce38abdf4432f0b9) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Jumping off the beetle works: you used to land straight back on it. You can board again once you have landed clear of it. While riding, a tip says Jump hops off.

- [`4f5d31e`](https://github.com/osbytes/lanternfall/commit/4f5d31e623788ead73a1e18940e56afe5734c293) Thanks [@dillonstreator](https://github.com/dillonstreator)! - The Docker image works with volumes that mount root-owned, as Railway's do. It takes ownership of `/data` at start, then runs the relay as the unprivileged `node` user. If logs still cannot be written, the relay warns and keeps serving the game instead of crashing.

- [`4f5d31e`](https://github.com/osbytes/lanternfall/commit/4f5d31e623788ead73a1e18940e56afe5734c293) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Embers light moonstones too, by hovering over them. Only the Matriarch cannot. Bot Embers now help with the constellation race.

- [`e5c2ab9`](https://github.com/osbytes/lanternfall/commit/e5c2ab9ef4037d47427ea09dce38abdf4432f0b9) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Stand still for a second at a kiln your team owns, with a seed, and the upgrade starts without pressing Up. Wait 1.5 s at a kiln your team does not own and your Matriarch is called over to claim it.

- [`431ecf0`](https://github.com/osbytes/lanternfall/commit/431ecf041812f5b327ae77f867ac3e2594187b3e) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Upgraded fireflies are easy to spot. Speed shows as cyan dragonfly wings and wind trails, including on swift Embers, which used to look the same as plain ones. A Lance carries a long white-tipped spear, and a Flare holds a burning fire-pot. Both Embers wear a plumed helmet and are drawn a little larger than Glimmers.

## 0.1.0

### Minor Changes

- [`b0e1ad6`](https://github.com/osbytes/lanternfall/commit/b0e1ad6c5addcd1becd952c5525fb980fffa4555) Thanks [@dillonstreator](https://github.com/dillonstreator)! - First public release. Two firefly colonies, Dusk and Dawn, fight over a night garden in a single-screen arcade platformer that can be won four different ways. Play 2v2 to 5v5 with any mix of humans and bots, online in rooms, on one TV with phones as controllers, or both. One Docker image (`ghcr.io/osbytes/lanternfall`) serves the game and its relay on one port.

### Patch Changes

- [`da29194`](https://github.com/osbytes/lanternfall/commit/da2919456eef8cde97f0667195287aa57fbacb3b) Thanks [@dillonstreator](https://github.com/dillonstreator)! - An Ember carrying a seed can still thrust or fire. Carrying only slows it down.

- [`7d6554e`](https://github.com/osbytes/lanternfall/commit/7d6554e9e2d9d56f2b69789ee7bedbe9b9475bb3) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A firefly upgrading in a kiln stays visible and can be taken out, and loses its seed if it is. Bots fly around ledges instead of getting stuck under them, keep their Matriarch out of reach of a rival ready to dive, take off from where they stand instead of walking back to a spot first, and Embers get off the beetle when they have somewhere better to be.

- [`7d6554e`](https://github.com/osbytes/lanternfall/commit/7d6554e9e2d9d56f2b69789ee7bedbe9b9475bb3) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Lanternfall has a logo: a garden lantern glowing Dusk violet and Dawn amber, with a glowseed falling from it. It shows on the menu, the loading screen and the phone controller, and as the browser tab icon, the home-screen icon and the link preview image.

- [`be327f5`](https://github.com/osbytes/lanternfall/commit/be327f5a3942dda7e1ae62e8f8d5ca9d66d8bbdb) Thanks [@dillonstreator](https://github.com/dillonstreator)! - Ping the Matriarch from beside a kiln your team does not own and a bot Matriarch now flips the kiln, instead of flying over to you and leaving. She still comes to fight off anyone threatening you.

- [`5b846a8`](https://github.com/osbytes/lanternfall/commit/5b846a860b7ad38781556c9aa177c782dda08a11) Thanks [@dillonstreator](https://github.com/dillonstreator)! - A ping fades away over its 7 seconds instead of staying at full strength until it ends.

- [`5b846a8`](https://github.com/osbytes/lanternfall/commit/5b846a860b7ad38781556c9aa177c782dda08a11) Thanks [@dillonstreator](https://github.com/dillonstreator)! - The menu, loading screen, phone controller and debug overlay (F1) show the game version and commit, and every match log header records them (`app`, `commit`), as does the relay's `/health`. The relay now keeps match logs, reports and uploads for 30 days within 1 GB (`LOG_KEEP_DAYS`, `LOG_MAX_MB`), deleting the oldest first, and `npm start` runs the bundled relay again.
