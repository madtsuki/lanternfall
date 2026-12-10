// A CPU profile of the running server, taken on request: where the time goes under real load,
// without a restart or a special build. Open the result in Chrome DevTools (Performance, Load
// profile) or speedscope.
import { Session } from 'node:inspector/promises';

export const MAX_PROFILE_SECONDS = 60;

let profiling = false;

/** Sample the process for `seconds` and return a `.cpuprofile` document. One at a time. */
export async function cpuProfile(seconds: number): Promise<string | null> {
  if (profiling) {
    return null;
  }
  profiling = true;
  const session = new Session();
  try {
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.start');
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    const { profile } = await session.post('Profiler.stop');
    return JSON.stringify(profile);
  } finally {
    session.disconnect();
    profiling = false;
  }
}
