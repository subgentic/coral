/* Notes on the chat (task #25298): whether this agent has notes kept in this browser. The only part on the start path; chat_notes.js (lazy) draws, asks and sends them. */
import { browserLocal } from './safe_storage.js';
import { sessionKey } from './state.js';
export const NOTES_PREFIX = 'coral-chat-notes:';
export const notesKept = session => !!browserLocal.get(NOTES_PREFIX + sessionKey(session));
