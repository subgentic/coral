/* The agent header's lazy entries, synced on every selection from header_context.js (one import there, so the start path does not grow): Reminders (#agent-reminders-open) and one-agent Coral Live
 * (task #25884). Each is its own module and fails alone. */
import { importOnce } from './import_once.js';
export function sync(s) {
    importOnce('./agent_reminders_entry.js').then(m => m.syncRemindersEntry(s)).catch(() => {});
    importOnce('./agent_live_entry.js').then(m => m.syncLiveEntry(s)).catch(() => {});
}
