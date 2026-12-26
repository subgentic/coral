/* The agent header's lazy entries, synced on every selection from header_context.js (one import there, so the start path does not grow): Reminders (#agent-reminders-open) and one-agent Coral Live
 * (task #25884). Each is its own module and fails alone. */
import { importOnce } from './import_once.js';
let liveKey = null, liveReadAt = 0;
export function sync(s) {
    importOnce('./agent_reminders_entry.js').then(m => m.syncRemindersEntry(s)).catch(() => {});
    // Feed updates repeat the header context: poll Live at most once a minute while unchanged (#29546).
    // A different agent refreshes immediately; explicit Live actions bypass this gate via coral:live-changed.
    const key = JSON.stringify([s?.session_id, s?.name, s?.server, s?.board_project, s?.board_subscriber_id, s?.agent_type, s?.type]);
    const now = Date.now();
    if (key === liveKey && now - liveReadAt < 60000) return;
    liveKey = key; liveReadAt = now;
    importOnce('./agent_live_entry.js').then(m => m.syncLiveEntry(s)).catch(() => {});
}
