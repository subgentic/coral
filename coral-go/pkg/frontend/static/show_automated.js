/* "Show automated runs" (task #26579): the one setting, kept in this browser, that every chat list reads. History leaves out the chats of scheduled jobs, API runs and workflow steps until it is on. */
import { browserLocal } from './safe_storage.js';

const KEY = 'coral-inbox-chats-show-automated';
export const showAutomated = () => browserLocal.get(KEY) === '1';
export const setShowAutomated = on => { if (on) browserLocal.set(KEY, '1'); else browserLocal.remove(KEY); };
