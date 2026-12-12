// restart_watch.js: the schedule of the checks that wait for a restarted agent to be live.
import assert from 'node:assert/strict';
import { restartWatchDelay, RESTART_WATCH_MAX_MS } from '../../coral-go/pkg/frontend/static/restart_watch.js';

// Task #26180: the check that waits for a restarted agent to be live runs at once and then quickly, so the terminal is attached well inside a second when the session is up; a slow start settles into 2 s.
assert.equal(restartWatchDelay(0), 0, 'the first check is at once (a fixed 2 s interval held the terminal back 2 to 4 s)');
assert.ok([0, 1, 2, 3].reduce((t, n) => t + restartWatchDelay(n), 0) < 2000, 'the first four checks are all inside two seconds');
assert.deepEqual([4, 5, 40].map(restartWatchDelay), [2000, 2000, 2000], 'a slow start is checked every 2 s');
let schedule = 0, checks = 0;
while (schedule + restartWatchDelay(checks) <= RESTART_WATCH_MAX_MS) schedule += restartWatchDelay(checks++);
assert.ok(checks > 10 && checks < 30, `it gives up after about 30 s of checking (${checks} checks)`);
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../../coral-go/pkg/frontend/static/' + f, import.meta.url), 'utf8');
assert.ok(read('restart_poll.js').includes('restartWatchDelay('), 'the restart poll waits for the new session by that schedule');
assert.ok(/watchRestarted\(\.\.\.args\) \{\s*try \{[^}]*\} catch/.test(read('restart_flow.js')) && read('restart_flow.js').includes('args[0].setRestarting(false, args[2])'), 'a failed load of restart_poll.js ends the overlay and shows the timeout toast');
assert.ok(!/pollEvery\(async/.test(read('restart_flow.js')) && read('restart_flow.js').includes("importOnce('./restart_poll.js')"), 'restart_flow no longer polls at a fixed interval: it hands over to restart_poll.js');
console.log('restart_watch: ok');
