/* A skill waiting for the Operator's approval is an item of the Inbox's Needs you (#12139, goal #191): one row for each, from the Skills Store's own list (this computer only: the Hub has no such route). A row says
 * which skill and who published it (the agent and team from the session) and opens the Skills tab at that skill. */
// Only a module with no imports of its own (importOnce; the read is needs_skills_load.js): inbox_tab.js sums the count at load, and a module this one imported could be loading it (a circle left the count uninitialised).
const LOCAL_SERVER = 'local';
import { importOnce } from './import_once.js';

let pending = [], hubCount = null;

/** Read the skills that wait: needs_skills_load.js, loaded with the Inbox's read, off the start path (the rows and the count stay here: inbox_tab.js reads the count at load). */
export const loadPendingSkills = opts => importOnce('./needs_skills_load.js').then(m => m.loadPendingSkills(opts));
/** What a read found: the rows (none: the ones there stay) and, through a Hub, the count of every skill waiting at its computers (null: the count is the rows). */
export function setPending(rows, count = null) { if (rows) pending = rows; hubCount = count; return pending; }

/** Words an agent chose, as one line the Operator can trust (#12260): every control, zero-width and reordering character is written out as <U+202E>, never passed to the page (a name with a right-to-left override could read as another word, and
 *  this row is where the Operator decides). Written here, not imported: this module has no imports (see the top). */
const marked = t => String(t == null ? '' : t).replace(/[\p{Cc}\p{Cf}]/gu, c => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`).replace(/\s+/g, ' ').trim();
const who = r => `${marked(r.publisher_agent) || 'An agent'}${r.publisher_team ? ' · ' + marked(r.publisher_team) : ''}`;

/** The rows Needs you draws, in the shape of the other items. */
export const skillRows = () => pending.map(r => ({
    skillReview: r, session_id: `skill_review:${r.server && r.server !== LOCAL_SERVER ? r.server + ':' : ''}${String(r.id).replace(/^skill:/, '')}`, display_name: marked(r.hub ? r.line : r.name), board_project: marked(r.publisher_team), server: r.server || LOCAL_SERVER, waiting_kind: 'skill_review',
    waiting_summary: r.hub ? `Published by ${who(r)} · approve at the computer` : `Published by ${who(r)}${r.has_scripts || r.not_reviewable ? ' · has files to review' : ''}`, waiting_since: r.created_at,
}));

/** The skill's name as a line the Operator can trust (hidden characters written out). */
export const skillName = r => marked(r.hub ? r.line : r.name);
export const skillLine = r => r.hub ? marked(r.line) : `Skill to approve: ${marked(r.name)} version ${r.version}`;
export const skillCount = () => (hubCount === null ? pending.length : hubCount);

/** Open the skill's approval view in the Skills tab. */
export const openSkill = r => { if (r.hub) return; window.switchNavTab?.('skills', { skillId: r.id }); };
