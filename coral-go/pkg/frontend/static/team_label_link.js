/* The "team · computer" label on an Inbox card or row (#21538): the team's name is a link to that team's page on its computer (the computer-aware route, so it works through a Hub too);
 * the computer stays words after it. A plain click goes through the router (app_routes.js, a[data-route]); a link in a row is its own click target, so the row does not open. */
import { build, keyRoute } from './routes.js';
import { keyLabel } from './server_base.js';
import { teamLabel } from './server_status.js';

/** key: the team's identity key (server + board). full: the words the row shows ("team · computer"; default: the label the page uses); name: the team's own words at the start of full (default: its label).
 * When full does not start with name (a hidden name was masked) the whole label is the link. cls: the class of the span that holds it. */
export function teamLabelLink(key, { full = '', name = '', cls = 'team-label' } = {}) {
    full = full || teamLabel(key); name = name || keyLabel(key);
    const head = full.startsWith(name) ? name : full, wrap = document.createElement('span'), a = document.createElement('a');
    a.className = 'team-label-link'; a.href = build(keyRoute('team', key, 'messages')); a.setAttribute('data-route', ''); a.textContent = head; a.setAttribute('aria-label', `Open ${head} team page`);
    wrap.className = cls; wrap.append(a);
    if (full.length > head.length) wrap.append(document.createTextNode(full.slice(head.length))); // " · computer"
    return wrap;
}

/** The team of an Inbox row at its right, before the time: one spot and one look in every Inbox list (task #22382, the Operator: "keep these consistent across different views"). node: the team's link (teamLabelLink) or its words.
 * The look is .inbox-side-team (inbox_folders.css, loaded with the Inbox); each list places it in its own right column. */
export function sideTeam(node, cls = '') {
    const wrap = document.createElement('span'); wrap.className = `inbox-side-team${cls ? ` ${cls}` : ''}`;
    wrap.append(typeof node === 'string' ? document.createTextNode(node) : node); wrap.title = wrap.textContent; // a long name ends in an ellipsis: its whole name is the tip
    return wrap;
}
