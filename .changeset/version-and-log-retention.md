---
"lanternfall": patch
---

The menu, loading screen, phone controller and debug overlay (F1) show the game version and commit, and every match log header records them (`app`, `commit`), as does the relay's `/health`. The relay now keeps match logs, reports and uploads for 30 days within 1 GB (`LOG_KEEP_DAYS`, `LOG_MAX_MB`), deleting the oldest first, and `npm start` runs the bundled relay again.
