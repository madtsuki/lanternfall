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

One image holds the built web app and the relay. The relay serves the pages, `/ws` (rooms), `GET /health` and `POST /logs` on one port, and the page connects back to its own origin, so there is nothing to configure.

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
- **Health**: `curl localhost:8787/health` → `{"ok":true,...}`; the image has a `HEALTHCHECK` on it.

## Deploy

Any host that runs a container and passes WebSockets works (Fly.io, Railway, Render, a VPS). Set the service port to `8787` (or set `PORT`), attach a volume at `/data` if you want to keep logs (the relay keeps them for `LOG_KEEP_DAYS`, default 30, within `LOG_MAX_MB`, default 1024, deleting the oldest first; the container takes ownership of a root-owned volume at start, then runs as the unprivileged `node` user), and put it behind HTTPS: the page then uses `wss://<your host>/ws` on its own. Rooms live in memory, so run one instance.

Without Docker: `npm ci && npm run build && npm run build:relay && npm start` serves the same thing from `dist/` and `build/relay.js` (`STATIC_DIR`, `PORT`, `LOG_DIR`, `LAN_HOST` work the same).

Limits (all optional): `MAX_CONNS` (4000), `MAX_CONNS_PER_IP` (256), `MAX_ROOMS` (2000), `MSG_RATE` (messages a second per connection, 2000), `LOGS_PER_IP` (log uploads per 10 minutes, 60). Behind a reverse proxy (Railway, Fly, nginx) every player arrives from the proxy's address, so set `TRUST_PROXY=1` to count by the rightmost `X-Forwarded-For` entry instead; addresses are held in memory only and never logged. `FRAME_ANCESTORS` (for example `'self' https://example.com`) limits which sites may embed the game; unset, any site may. Logs are written gzipped (`*.ndjson.gz`).

Phones open a direct WebRTC link to their screen and use the relay only to set it up. `ICE_SERVERS` (a JSON array of RTCIceServer) sets the STUN/TURN servers it uses. The default is one public STUN server; `[]` limits links to the same network.

## Releasing

Releases use [changesets](https://github.com/changesets/changesets), as in the other osbytes repos ([.changeset/README.md](.changeset/README.md)):

1. Every PR that changes the game adds a changeset: `npm run changeset` (CI checks for one).
2. On main, the `version` workflow keeps a **Release** PR open that bumps `package.json` and writes `CHANGELOG.md`.
3. Merging the Release PR tags `vX.Y.Z`; the `release` workflow builds the image, pushes `ghcr.io/madtsuki/lanternfall:X.Y.Z`, `:X.Y`, `:latest` and `:sha-<commit>` (amd64 + arm64), and creates the GitHub release. Pushes to main without a release publish nothing.
