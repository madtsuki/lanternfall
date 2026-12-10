---
'lanternfall': patch
---

One machine can no longer take every room on a server: an address may have 8 rooms open at a time. For people who run a relay: set `MAX_ROOMS_PER_IP` to change that, and set `CHALLENGE_PROVIDER` (`turnstile`, `hcaptcha` or `recaptcha`) with `CHALLENGE_SITE_KEY` and `CHALLENGE_SECRET_KEY` to have that provider check that a person is hosting each room.
