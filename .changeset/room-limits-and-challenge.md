---
'lanternfall': patch
---

One machine can no longer take every room on a server: an address may have 8 rooms open at a time. For people who run a relay: set `MAX_ROOMS_PER_IP` to change that, and set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` to have Cloudflare Turnstile check that a person is hosting each room.
