# Lanternfall

![A purple Matriarch dives through the Night Garden while orange Embers fight back](docs/media/gameplay.gif)

A deterministic TypeScript arcade game. How every game here is built: [AGENTS.md](AGENTS.md). This game's design: [docs/GDD.md](docs/GDD.md).

## Develop

```sh
npm ci
npm run dev        # vite on :5173 (add --host, or use npm run dev:lan, for other devices)
npm run relay      # rooms relay on :8787; the dev page finds it at ws://<host>:8787/ws
npm test && npm run typecheck
```

## Run with Docker (game + relay, one port)

One image holds the built web app and the relay. The relay serves the pages, `/ws` (rooms), `POST /logs` and the operator routes below on one port, and the page connects back to its own origin, so there is nothing to configure.

```sh
docker compose up --build                  # http://localhost:8787
```

or without compose:

```sh
docker build -t lanternfall .
docker run -d --name lanternfall -p 8787:8787 -v lanternfall-data:/data lanternfall
```

- **Port**: map any host port to `8787` (`-p 80:8787`, or `HOST_PORT=80 docker compose up`).
- **Logs**: matches, reports and uploads go to `/data/{matches,reports,uploads}`; keep `/data` on a volume.
- **Phones on your LAN (TV + phones)**: a container cannot see your machine's LAN address, so pass it: `-e LAN_HOST=192.168.1.20` (or `LAN_HOST=192.168.1.20 docker compose up`). Then the QR code a screen opened at `localhost` shows points phones at `http://192.168.1.20:<port>/pad.html`. A screen opened at the LAN address or a public hostname needs nothing.
- **Health**: `curl localhost:8787/healthz` → `{"ok":true,...}`; the image has a `HEALTHCHECK` on it.
- **Stopping**: `docker stop` lets matches in play run on for `SHUTDOWN_GRACE_SECONDS` (240) before it saves them and leaves, so give it longer than that plus 5 seconds: `docker stop -t 270` (compose: `stop_grace_period`, already set).

## Deploy

Any host that runs a container and passes WebSockets works (Fly.io, Railway, Render, a VPS). Set the service port to `8787` (or set `PORT`), attach a volume at `/data` if you want to keep logs (the relay keeps them for `LOG_RETENTION_DAYS`, default 30, within `LOG_MAX_MB`, default 1024, deleting the oldest first; the container takes ownership of a root-owned volume at start, then runs as the unprivileged `node` user), and put it behind HTTPS: the page then uses `wss://<your host>/ws` on its own. Rooms live in memory, so run one instance.

Without Docker: `npm ci && npm run build && npm run build:relay && npm start` serves the same thing from `dist/` and `build/relay.mjs` (`STATIC_DIR`, `PORT`, `LOG_DIR`, `LAN_HOST` work the same).

Limits (all optional): `MAX_CONNS` (4000), `MAX_CONNS_PER_IP` (256), `MAX_ROOMS` (100: what one core steps with room to spare; measure yours with `npx tsx tools/dev/room-cost.ts` and raise it on a faster one), `MAX_ROOMS_PER_IP` (8: the most rooms one address has open, so one machine cannot take them all), `MSG_RATE` (messages a second per connection, 2000), `LOGS_PER_IP` (log uploads per 10 minutes, 60). Behind a reverse proxy (Railway, Fly, nginx) every player arrives from the proxy's address, so set `TRUST_PROXY=1` (or `true`; nothing else switches it on) to count by the rightmost `X-Forwarded-For` entry instead; addresses are held in memory only and never logged. A number that is not above zero (empty, a typo) is the default, never "no limit". Match logs are written gzipped (`*.ndjson.gz`).

Phones open a direct WebRTC link to their screen and use the relay only to set it up. `ICE_SERVERS` (a JSON array of RTCIceServer) sets the STUN/TURN servers it uses. The default is one public STUN server; `[]` limits links to the same network.

## Operating the relay

The relay follows the madtsuki game server standard (`apps/server/kit/`, shared with the other games), so the settings, routes and stop behaviour below are the same in every madtsuki game.

| Setting                                                     | Default                                 | Meaning                                                                                                                                                 |
| ----------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                      | 8787                                    | The one port: the game, the socket and the routes below                                                                                                 |
| `LOG_LEVEL`                                                 | `info`                                  | `trace` to `fatal`, or `silent`                                                                                                                         |
| `LOG_FORMAT`                                                | `json`                                  | One JSON object per line on stdout; `pretty` for a person at a terminal (from source only)                                                              |
| `TRUST_PROXY`                                               | off                                     | `1` or `true`: take the client address from the proxy's `X-Forwarded-For`                                                                               |
| `SHUTDOWN_GRACE_SECONDS`                                    | 240                                     | How long a stop waits for matches in play                                                                                                               |
| `FRAME_ANCESTORS`                                           | `'self'`                                | Who may show the game in a frame (CSP `frame-ancestors`). To let a portal embed it, name its origin: `'self' https://portal.example`                    |
| `ADMIN_TOKEN`                                               | none                                    | Bearer token for the debug routes; unset, they do not exist                                                                                             |
| `CHALLENGE_PROVIDER`                                        | none                                    | `turnstile`, `hcaptcha` or `recaptcha` (v2 invisible). With both keys, hosting a room needs a passed check that a person is asking (joining never does) |
| `CHALLENGE_SITE_KEY`, `CHALLENGE_SECRET_KEY`                | none                                    | That provider's public and secret keys. All three set, or the check is off                                                                              |
| `CHALLENGE_VERIFY_URL`, `CHALLENGE_SCRIPT_URL`              | the provider's                          | Another address for the verify call or the widget script: a regional one, or a service of your own that speaks the same call                            |
| `OTEL_ENABLED`                                              | off                                     | `1` or `true`: send traces, metrics and logs over OTLP/HTTP                                                                                             |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | `http://localhost:4318`, none           | Where telemetry goes (the standard OpenTelemetry names)                                                                                                 |
| `OTEL_TRACES_SAMPLE_RATE`                                   | 1                                       | Fraction of traces kept                                                                                                                                 |
| `LOG_DIR`, `LOG_RETENTION_DAYS`, `LOG_MAX_MB`               | `logs` (`/data` in the image), 30, 1024 | Where match logs are kept, for how long, and how much. `LOG_KEEP_DAYS`, the old name of `LOG_RETENTION_DAYS`, is still read when the new one is not set |

| Route                           | Answers                                                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                  | 200 while the process can answer: restart it when this fails                                                                     |
| `GET /readyz`                   | 200, or 503 `{"ok":false,"reason":"draining"}` while it is stopping: stop sending new players, do not restart it                 |
| `GET /version`                  | Service, version, commit                                                                                                         |
| `GET /api/me`                   | The signed-in account, or `{"kind":"guest"}` (everyone is a guest today)                                                         |
| `GET /api/challenge`            | Whether hosting needs that check, and its public key                                                                             |
| `GET /debug/vars`               | Event-loop delay, memory, rooms, connections and matches in play. Needs `Authorization: Bearer $ADMIN_TOKEN`                     |
| `GET /debug/profile?seconds=10` | A `.cpuprofile` of the live relay for Chrome DevTools or speedscope (60 s at most, one at a time). Same token                    |
| `POST /logs`                    | A match log a player chose to share (4 MB at most, rate-limited per address)                                                     |
| everything else                 | The built game. Files under `/assets/` are cached for good; the pages and the rest are checked with the relay each time (`ETag`) |

`GET /health` is gone. With the built game served, that path now answers the page with 200 like any unknown path, so a monitor that only looks at the status keeps passing; point it at `/healthz`, and read the version from `/version` and the room count from `/debug/vars`.

**Logs** are JSON lines: a constant phrase (`listening`, `match started`, `match finished`, `match log saved`, `draining`…) and an object of enumerated values. No line carries an address, a name, a room code or anything a player typed. **Metrics** (with telemetry on): `lanternfall.rooms`, `lanternfall.connections`, `lanternfall.matches.started` and `.finished`, `lanternfall.match.duration` (by map, team size and how the match ended), `lanternfall.refusals` (by error code), and the Node figures `nodejs.eventloop.delay.p50/.p99/.max`, `nodejs.eventloop.utilization`, `process.memory.usage`, `v8js.memory.heap.used`. Look at the loop's p99 delay first: when the loop is late, every room is late.

**Stopping** (SIGTERM or Ctrl-C): `/readyz` turns 503 and the relay opens no new room and starts no new match (players are told it is restarting and to try again). Matches in play carry on for up to `SHUTDOWN_GRACE_SECONDS`; the relay leaves as soon as none is left. After the grace, matches still running are saved as `*-shutdown.ndjson.gz` and every connection is closed. A match runs 2–6 minutes, so the default is 4 minutes, not the shared standard's 20 seconds: most matches a stop finds get to finish, and the longest are cut and saved. Give the platform's own stop timeout 5 seconds more than the grace; where the platform caps that timeout lower, set the grace under the cap.

## Releasing

Releases use [changesets](https://github.com/changesets/changesets), as in the other osbytes repos ([.changeset/README.md](.changeset/README.md)):

1. Every PR that changes the game adds a changeset: `npm run changeset` (CI checks for one).
2. On main, the `version` workflow keeps a **Release** PR open that bumps `package.json` and writes `CHANGELOG.md`.
3. Merging the Release PR tags `vX.Y.Z`; the `release` workflow builds the image, pushes `ghcr.io/madtsuki/lanternfall:X.Y.Z`, `:X.Y`, `:latest` and `:sha-<commit>` (amd64 + arm64), and creates the GitHub release. Pushes to main without a release publish nothing.
