# Lanternfall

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

Any host that runs a container and passes WebSockets works (Fly.io, Railway, Render, a VPS). Set the service port to `8787` (or set `PORT`), attach a volume at `/data` if you want to keep logs, and put it behind HTTPS: the page then uses `wss://<your host>/ws` on its own. Rooms live in memory, so run one instance.

Without Docker: `npm ci && npm run build && npm run build:relay && npm start` serves the same thing from `dist/` and `build/relay.js` (`STATIC_DIR`, `PORT`, `LOG_DIR`, `LAN_HOST` work the same).
