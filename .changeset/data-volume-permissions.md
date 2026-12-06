---
"lanternfall": patch
---

The Docker image works with volumes that mount root-owned, as Railway's do. It takes ownership of `/data` at start, then runs the relay as the unprivileged `node` user. If logs still cannot be written, the relay warns and keeps serving the game instead of crashing.
