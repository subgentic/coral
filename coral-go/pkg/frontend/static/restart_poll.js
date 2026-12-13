import { showToast } from './utils.js';
import { serverFetch, currentServer } from './server_base.js';
import { isPaused } from './overload.js';
import { importOnce } from './import_once.js';

// Checks until the replacement session is live, then ends its restart (the overlay goes if that agent is on screen) and runs onLive; ~30 s at most. The first check is at once and the next ones quick (task #26180: a fixed
// 2 s interval held the terminal back 2 to 4 s after every restart, however soon the session was up).
export async function watchRestarted(xtermMod, name, sessionId, agentType, onLive) {
    const { restartWatchDelay, RESTART_WATCH_MAX_MS } = await importOnce('./restart_watch.js'); // lazy too: a failed load can be retried (import_hygiene)
    let waited = 0, n = 0;
    const check = async () => {
        if (!isPaused('')) { // an overloaded computer is left alone, as the interval it replaces did
            try {
                // The detail route needs the exact target, agent_type with session_id; without it the
                // answer is 400 and the terminal never reattached after a restart (#3469).
                const liveResp = await serverFetch(currentServer(), `/api/sessions/live/${encodeURIComponent(name)}?session_id=${encodeURIComponent(sessionId)}&agent_type=${encodeURIComponent(agentType || '')}`);
                if (liveResp.ok) {
                    xtermMod.setRestarting(false, sessionId);
                    onLive();
                    return;
                }
            } catch (_) { /* ignore fetch errors during poll */ }
        }
        const next = restartWatchDelay(n++);
        if (waited + next > RESTART_WATCH_MAX_MS) {
            // Timeout after ~30s: the overlay goes and the Operator is told
            xtermMod.setRestarting(false, sessionId);
            showToast("Restart timed out — session may not have started", true);
            return;
        }
        waited += next;
        setTimeout(check, next); // sleep-ok: a poll for a restart the user just asked for
    };
    setTimeout(check, restartWatchDelay(n++));
}

