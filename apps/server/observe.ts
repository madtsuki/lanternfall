// How the relay is watched: its logger, its telemetry and its own instruments, made once when the relay starts
// and imported wherever they are needed (playbook server.md). Everything here goes through the server kit.
//
// Rules for what is recorded:
//  - a log line is a constant phrase and an object of ids and enumerated values: no address, no player or
//    screen name, nothing a player typed, and no room code (a saved file's name may carry the code; a line may
//    not)
//  - a metric attribute is one of a small fixed set (map, team size, how a match ended, an error code), never
//    a room code or an id: every distinct value is a new time series
import type { WinBy } from '../../src/sim/sim';
import { config } from './config';
import { createLogger, meter, startTelemetry } from './kit/index';

// telemetry first: an instrument made before the SDK is registered records nothing
export const telemetry = await startTelemetry(config.kit);

/** the root logger: handed to the kit's HTTP app, which takes its own child */
export const rootLog = await createLogger(config.kit);
/** the logger of rooms, matches and connections */
export const log = rootLog.child({ module: 'rooms' });

/** why a match is over without a winner: its last screen left, every screen disagreed with the relay and the
 *  room started again, or the relay stopped */
export type CutShort = 'abandoned' | 'desync' | 'shutdown';
/** how a match ended, as metrics and log lines say it: the way it was won, or why it was cut short */
export type EndReason = Exclude<WinBy, ''> | CutShort;

/** what a match's metrics and span are split by */
export interface MatchFacts {
  [attribute: string]: string | number;
  map: string;
  /** fireflies a team: 2 to 5 */
  size: number;
}

export const matchesStarted = meter().createCounter('lanternfall.matches.started', { unit: '{match}' });
export const matchesFinished = meter().createCounter('lanternfall.matches.finished', { unit: '{match}' });
export const matchSeconds = meter().createHistogram('lanternfall.match.duration', { unit: 's' });
/** every `err` the relay sends, by its code */
export const refusals = meter().createCounter('lanternfall.refusals', { unit: '{refusal}' });
export const roomGauge = meter().createObservableGauge('lanternfall.rooms', { unit: '{room}' });
export const connectionGauge = meter().createObservableGauge('lanternfall.connections', {
  unit: '{connection}',
});
