/* The ONE rule for whether a Needs you row is unread (#22675): the row's New tag, the list's "N new", the Inbox tab's badge and the sidebar's Needs you count all ask isNeedsUnread, so they
 * cannot disagree ("1" on the badge over "0 new"). Read: a question the person opened (#22094), a request waiting on an agent, a file read with nothing new on it (#11983), a goal item opened with no new
 * reply (#12026, #12073). Everything else that is listed is unread. Lazy: the badge loads it at startup (inbox_tab.js). */
import { isGoalDoneRead } from './goal_done.js';
import { splitKey, identityKey } from './server_base.js';
import { importOnce } from './import_once.js';
const { questionWasRead } = await importOnce('./needs_question_read.js');
/** A file's attention, from server facts (#13916): sent back is the agent's turn; read counts again with a new version or new comments. inbox_review_state.js re-exports these. */
export const waitingOnAgent = row => !!row?.tags?.includes('changes requested');
export const hasNewVersion = row => Number.isSafeInteger(row?.version) && Number.isSafeInteger(row?.opened_version) && row.opened_version > 0 && row.version > row.opened_version;
export const needsReviewAttention = row => (row?.new_comments > 0) || (!waitingOnAgent(row) && (!row?.tags?.includes('read') || hasNewVersion(row)));

const goalTeam = g => { const k = splitKey(g.board_id); return k.name ? identityKey(k.server, k.name) : ''; };
export const isNeedsUnread = s => !questionWasRead(s) && !s.waitItem && !(s.review && !needsReviewAttention(s.review)) && !(s.goalDone && isGoalDoneRead(goalTeam(s.goalDone), s.goalDone) && !(s.goalDone.new_comments > 0));
/** How many of these rows are unread: what the badge adds up, source by source. */
export const countUnread = rows => rows.filter(isNeedsUnread).length;
