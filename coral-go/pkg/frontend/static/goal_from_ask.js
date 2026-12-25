/* The goal page's "From the ask" line (task #24794, the approved mock's option A): a goal an ask started says which ask, the playbook that took it and its rule counts, with a way to the ask's page.
 * Read from GET /api/intakes?board=<team>&goal=<n>; every word came from the ask and is drawn as text. */
import { go } from './nav.js';
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';
import { apiRead, LOCAL_SERVER } from './server_base.js';
await loadStyles('goal_from_ask.css');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Fill box (hidden until there is an ask) for the team's goal. */
const reads = new Map(); // the goal page is drawn again for each change (a tab, the tasks arriving): one read per goal per 30 s, not one per draw
const readAsk = (board, goalId) => {
    const key = `${board}|${goalId}`, had = reads.get(key);
    if (had && Date.now() - had.at < 30000) return had.p;
    const p = apiRead(`/api/intakes?board=${encodeURIComponent(board)}&goal=${encodeURIComponent(goalId)}`, { server: LOCAL_SERVER });
    reads.set(key, { at: Date.now(), p });
    return p;
};
export async function paintFromAsk(board, goalId, box) {
    const d = await readAsk(board, goalId);
    const a = d && Array.isArray(d.asks) ? d.asks[0] : null;
    if (!a || !box.isConnected) return;
    const icon = el('span', 'material-icons goal-ask-icon', 'download'); icon.setAttribute('aria-hidden', 'true');
    const words = el('p', 'goal-ask-words');
    const src = [a.source, a.ext_id].filter(Boolean).join(' ');
    words.append('From the ask ');
    if (/^https?:\/\//i.test(a.link || '')) { const l = el('a', 'goal-ask-src', src); l.href = a.link; l.target = '_blank'; l.rel = 'noopener noreferrer'; words.append(l); } else words.append(el('span', 'goal-ask-src', src));
    if (a.playbook) words.append(', playbook ', el('b', null, a.playbook));
    const rules = [a.warnings ? plural(a.warnings, 'warning', 'warnings') : '', a.refused ? `${a.refused} refused` : '', a.overrides ? plural(a.overrides, 'override', 'overrides') : ''].filter(Boolean);
    words.append(rules.length ? `. Rules: ${rules.join(', ')}.` : '.');
    const open = el('button', 'btn btn-small goal-ask-open', 'Open the ask'); open.type = 'button';
    open.addEventListener('click', () => go({ view: 'automations', folder: 'asks', id: a.id }));
    box.replaceChildren(icon, words, open);
    box.hidden = false;
}
