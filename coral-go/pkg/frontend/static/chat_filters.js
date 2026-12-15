import { serverFilter } from './inbox_servers.js';
/* The Inbox chat folders' search and Filters (#8603, UI/UX #8589 section 9): what they are, how they are kept in the browser per folder, and how they become the history route's parameters (GET
 * /api/sessions/history: source_types, agent_name, tag_ids, from, to, tz and q; the folder's own rule, Archived or Starred or a CLI, stays and wins). Pure (no DOM; it imports the model and the browser
 * store) so it is tested on its own; inbox_toolbar.js draws the controls on the shared list bar. Only fields the chats' data already carries: a history row has no team, and the route has no order of its own
 * (newest first), so there is no Team or Sort here. */
import { defineFilters } from './filter_model.js';
import { loadedModule } from './import_once.js';
import { browserLocal } from './safe_storage.js';

// "Show automated runs" (task #26579): the one setting, kept in this browser, that every chat list reads. Defined in the two lazy chat modules (here and mailbox_chats.js), not in a module of their own: one that no start module imports breaks the lazy-import rule, and one that does adds to the start path.
const SHOW_AUTOMATED_KEY = 'coral-inbox-chats-show-automated';
export const showAutomated = () => browserLocal.get(SHOW_AUTOMATED_KEY) === '1';
export const setShowAutomated = on => { if (on) browserLocal.set(SHOW_AUTOMATED_KEY, '1'); else browserLocal.remove(SHOW_AUTOMATED_KEY); };
/** A date filter as the Calendar's range, or null; the chip in the Calendar's words once cal_days.js is in (it loads with the lists' Calendar, not at start: task #25881). */
export const dateRange = f => f && (f.from || f.to) ? { from: f.from || '', to: f.to || '' } : null;
export const dateChip = (a, b) => loadedModule('./cal_days.js')?.dateChip(a, b) ?? `Date: ${[a, b].filter(Boolean).join(' to ')}`;
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } }; // cal_days.js's

export const CLIS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['hermes', 'Hermes']];
const CLI_LABEL = Object.fromEntries(CLIS);

/** The tags' names by id, for the tag chip's words (the page sets them from the counts it has read; an id it does not know reads as Tag). */
let tagNames = new Map();
export function setTagNames(map) { tagNames = map instanceof Map ? map : new Map(); }

const model = defineFilters({
    server: serverFilter,
    q: { type: 'text', max: 200 }, // no chip: the search box shows the words, and a chip of them was the same words twice (#10484)
    cli: { type: 'choice', values: CLIS.map(c => c[0]), chip: v => `CLI: ${CLI_LABEL[v]}` },
    agent: { type: 'text', max: 80, chip: v => `Agent: ${v}` },
    tagId: { type: 'custom', empty: '', clean: v => (/^[1-9]\d{0,11}$/.test(String(v)) ? String(v) : ''), filtered: v => !!v, chip: v => `Tag: ${tagNames.get(v) || 'Tag'}`, clear: f => ({ ...f, tagId: '' }) }, // the key is tagId: the icon scanner reads a quoted lower-case word that is an icon's name as an icon
    automated: { type: 'custom', empty: false, clean: v => v === true, filtered: () => false, chip: () => null, clear: f => f }, // the setting above, carried by the filters so the checkbox is drawn and read like the others; it is never a chip
    dates: { type: 'range', from: 'from', to: 'to', chip: dateChip }, // "Date: Tue 8 Dec", the Calendar's words (task #25813): the From and To fields and the calendar are one filter
});
export const { EMPTY, clean, isFiltered, isQuery, chips, without } = model;

/** The fields each folder's Filters panel has (keys of the list bar spec): the folder's own rule is not asked again (a CLI folder has no CLI field, a tag folder no tag field), and a board's history has no CLI, agent or tag. */
export function fieldsFor(key) {
    if (key === 'chats-group') return ['dates'];
    if (/^chats-cli-/.test(key)) return ['agent', 'tagId', 'dates', 'automated'];
    if (/^chats-tag-/.test(key)) return ['cli', 'agent', 'dates', 'automated'];
    return ['cli', 'agent', 'tagId', 'dates', 'automated'];
}

export const storageKey = key => `coral-inbox-chats-filters:${key}`;
const kept = model.persist(storageKey);
/** The filters kept in this browser for a folder (the search words are not kept), or the empty ones. */
export const loadFilters = key => ({ ...kept.load(key, browserLocal), q: '', automated: showAutomated() });
export const saveFilters = (key, f) => { setShowAutomated(f.automated === true); kept.save(key, { ...f, q: '', automated: false }, browserLocal); };

/** The extra parameters of a folder's history read, as an object: only the fields the folder has and the person set. The search is the caller's own (it has always been). */
export function toParams(key, f) {
    const c = clean(f), has = new Set(fieldsFor(key)), p = {};
    if (has.has('cli') && c.cli) p.source_types = c.cli;
    if (has.has('agent') && c.agent) p.agent_name = c.agent;
    if (has.has('tagId') && c.tagId) p.tag_ids = c.tagId;
    if (has.has('automated') && showAutomated()) p.show_automated = '1';
    // the days of this browser's time zone (task #25812's from/to/tz), the days the Calendar's dots count: date_from/date_to were days of UTC, so a day's list and its dot did not agree
    if (has.has('dates') && (c.from || c.to)) { if (c.from) p.from = c.from; if (c.to) p.to = c.to; p.tz = browserZone(); }
    return p;
}
