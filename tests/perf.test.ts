// Perf budget (AGENTS.md §8): `step` < 0.5 ms across a full 5v5 match on a mid-range phone. Tests run on CI
// and dev machines, which are several times faster, so the measured time is scaled by PERF_DEVICE_FACTOR
// (default 10: a mid phone is taken to be 10x slower than the machine running the test) before it is held to
// the budget. That leaves a few times' headroom for a noisy CI runner, and still fails if step gets a few
// times slower. The match is recorded first and then replayed from its inputs, so only step() is on the
// clock (no bot thinking). The 8-frame rollback budget is in tests/net.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mean, quantile } from 'simple-statistics';
import { runHeadless } from '../src/net/match';
import { parseLog } from '../src/net/replay';
import { makeWorld } from '../src/sim/world';
import { createState, step } from '../src/sim/sim';

const BUDGET_MS = 0.5;
const DEVICE_FACTOR = Number(process.env.PERF_DEVICE_FACTOR ?? 10);
const ONE_MINUTE_TICKS = 60 * 60;
const MEASURED_PASSES = 3;

const scaled = `at ${DEVICE_FACTOR}x this machine's time`;
const title = `perf: step stays under ${BUDGET_MS} ms (${scaled}) over a 5v5 match`;
test(title, () => {
  const log = parseLog(runHeadless(11, 5).ndjson());
  const world = makeWorld(log.header.map);
  const lastTick = log.end?.tick ?? log.lastTick;
  assert.ok(lastTick > ONE_MINUTE_TICKS, `the match is only ${lastTick} ticks`);

  /** replay the match from its inputs; returns the milliseconds each step() took */
  const timeReplay = (): number[] => {
    const state = createState(world, log.header.slots, log.header.seed);
    const masks = log.header.slots.map(() => 0);
    const stepTimes: number[] = [];
    for (let tick = 1; tick <= lastTick; tick++) {
      for (const input of log.inputs.get(tick) ?? []) {
        masks[input.slot] = input.b;
      }
      const startedAt = performance.now();
      step(state, masks, world);
      stepTimes.push(performance.now() - startedAt);
    }
    assert.ok(state.winner >= 0, 'the replay did not reach the end of the match');
    return stepTimes;
  };

  // The first pass warms the JIT. Of the measured passes the quietest counts: the test files run side by side, so
  // on a CI runner another file's work lands in some pass's clock and its mean came within 1% of the budget
  // (0.0499 ms) on a run where the median was 0.0197 ms. A step that really is slower is slow in every pass.
  timeReplay();
  let stepTimes = timeReplay();
  for (let pass = 1; pass < MEASURED_PASSES; pass++) {
    const times = timeReplay();
    if (mean(times) < mean(stepTimes)) {
      stepTimes = times;
    }
  }
  const median = quantile(stepTimes, 0.5);
  const average = mean(stepTimes);
  const p99 = quantile(stepTimes, 0.99);
  console.log(
    `perf: step over ${lastTick} ticks (5v5): median ${median.toFixed(4)} ms, ` +
      `mean ${average.toFixed(4)} ms, p99 ${p99.toFixed(4)} ms, max ${Math.max(...stepTimes).toFixed(3)} ms`,
  );

  const overBudget = (name: string, ms: number) =>
    `${name} step ${ms.toFixed(4)} ms x ${DEVICE_FACTOR} is over the ${BUDGET_MS} ms budget`;
  assert.ok(median * DEVICE_FACTOR < BUDGET_MS, overBudget('median', median));
  assert.ok(average * DEVICE_FACTOR < BUDGET_MS, overBudget('mean', average));
  // the slow ticks (GC, a busy tick) must still fit the budget on this machine
  assert.ok(p99 < BUDGET_MS, `p99 step ${p99.toFixed(4)} ms is over ${BUDGET_MS} ms`);
});
