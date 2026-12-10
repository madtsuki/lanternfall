---
'lanternfall': patch
---

For people who run a relay: `MAX_ROOMS` now defaults to 100, down from 2000. One relay steps every room in play on one core, and 2000 was far more than it can keep up with, so a busy server would have run every match late instead of telling new hosts it is full. `npx tsx tools/dev/room-cost.ts` measures what your machine holds; set `MAX_ROOMS` from it.
