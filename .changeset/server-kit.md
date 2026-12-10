---
'lanternfall': minor
---

Restarting the game server no longer cuts off the matches in play: it stops taking new rooms and new matches, tells you it is restarting, and gives matches in play up to four minutes to finish before it saves them and leaves.

For people who run a relay: it now follows the madtsuki game server standard. Logs are JSON lines; `GET /healthz`, `/readyz`, `/version` and `/api/me` replace `GET /health`; `/debug/vars` and `/debug/profile` exist behind `ADMIN_TOKEN`; OpenTelemetry is there and off unless `OTEL_ENABLED` is set. Three settings change what an existing deploy does: `FRAME_ANCESTORS` now defaults to `'self'` (other sites can no longer embed the game unless you name them), `TRUST_PROXY` is on for `1` or `true` only (no longer `yes`), and `LOG_RETENTION_DAYS` is the name for how long logs are kept (`LOG_KEEP_DAYS` still works). An empty `PORT` now means 8787, not a random port. A stop waits up to `SHUTDOWN_GRACE_SECONDS` (240), so give the container 270 seconds to stop. Without Docker the bundle is now `build/relay.mjs`. See "Operating the relay" in the README.
