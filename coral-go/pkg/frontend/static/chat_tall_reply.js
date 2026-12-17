import { state } from './state.js';
import { noteUnseenChat, syncJumpToLatest } from './chat_jump_latest.js';
/* A new reply taller than the pane stops at its first line (task #27265): the chat that follows the bottom jumped up to 3000 px in one frame to the end of it. The reader
 * scrolls down to read on, and the jump control shows. A shorter reply is followed as before; one that grows past the pane while it is written (a late picture, a long
 * answer drawn in pieces) stops the same way, for the first seconds after it arrived. A reply already on screen when the chat was opened is the reader's, not new. */
const NEW_REPLY_MS = 10000;
const replyRows = c => c.querySelectorAll(':scope > .chat-bubble.assistant:not(.commentary)');
export function markRepliesRead(c) { for (const r of replyRows(c)) r._tallDone = true; }
/** Where a chat that follows the latest goes: the end, or the start of a new reply too tall for the pane. */
export function pinChat(c) {
    const rows = replyRows(c), r = rows[rows.length - 1];
    if (r && !r._tallDone) {
        r._tallAt ??= performance.now();
        if (performance.now() - r._tallAt > NEW_REPLY_MS) r._tallDone = true;
        else if (r.offsetHeight > c.clientHeight) {
            r._tallDone = true; state.autoScroll = false;
            c.scrollTop += r.getBoundingClientRect().top - c.getBoundingClientRect().top;
            noteUnseenChat([{ type: 'assistant' }]); // the end of the reply is unread: the button shows, with its dot
            syncJumpToLatest();
            return;
        }
    }
    c.scrollTop = c.scrollHeight;
}
