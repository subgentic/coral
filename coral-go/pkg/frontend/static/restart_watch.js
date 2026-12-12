/* How soon the page checks that a restarted agent is live again (task #26180): the replacement session is usually up by the time the restart answers, so the first check runs at once and the next ones are quick;
 * a slow start settles into a 2 s pace, and the checks end after RESTART_WATCH_MAX_MS in all. No DOM, no state: unit-tested on its own (tests/frontend/restart_watch.test.mjs). */

export const RESTART_WATCH_MAX_MS = 30000;
const RESTART_WATCH_DELAYS = [0, 250, 500, 1000];

export function restartWatchDelay(n) {
    return n < RESTART_WATCH_DELAYS.length ? RESTART_WATCH_DELAYS[n] : 2000;
}
