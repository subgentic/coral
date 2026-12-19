/* The Inbox's Collapse all / Expand all (task #24045, the Operator: "I need an expand all, collapse all icon in our pages in the inbox"): one icon button on the toolbar row of every Inbox view, just left of
 * Filters. When any fold in the view's list is open it folds them all (unfold_less, "Collapse all"); when all are shut it opens them all (unfold_more, "Expand all"). It is hidden when the list has no folds
 * (Group by goal off, Goals' Flat tasks, an ungrouped Activity or Files). Each fold goes through its own list's onToggle, so the folds are remembered as a click on a chevron remembers them. */
import { importOnce } from './import_once.js';
const { foldAllButton } = await importOnce('./fold_all_button.js');

const buttons = new Set();
const pane = () => document.getElementById('group-table-view'); // the Inbox's page: its bar and its list
const viewOf = b => b._bar.closest('#team-panel-needs') || pane(); // a team page's Needs you draws the same bar in its own panel: each button reads and moves within its own view, never the other's
const paneOf = b => b && b.isConnected ? viewOf(b) : null;
// A list's fold heads, read from the page: each head's own fold control (inbox_row.js) and whether it is open. Read from the DOM, not the row library's models: a view may load the library by another URL (its own copy).
const foldsOf = (list, shown) => [...list.querySelectorAll('.ir-row .ir-fold[aria-expanded]')].filter(f => !shown || !f.closest('.ir-row').parentElement?.closest('[hidden]'));
const lists = pane => pane ? [...pane.querySelectorAll('.ir-list')].filter(l => !l.closest('.inbox-folder-toolbar') && !l.closest('[hidden]')) : [];
/** Just left of Filters, wherever the view put it (Needs you moves it among its row's controls). Where the bar hides Filters (a phone's Files) it ends the row. A phone's Needs you has no Filters on its bar: its control row is its Group and Tasks chips (mock v3,
 * task #23162), and the button ends that row. */
function place(b) {
    if (!b._bar.isConnected) return; // a bar being drawn again: placed when it is back
    const filters = b._bar.querySelector('.list-bar-search-row .list-bar-toggle'), chips = filters && !filters.getClientRects().length ? viewOf(b)?.querySelector('.nl-phone-chips:not(.nl-filter-chips)') : null; // its own view's Group and Tasks chips: with two buttons on one row each appended itself after the other and the page never settled (team_needs_shared_rows at 390)
    if (chips && chips.getClientRects().length) { if (chips.lastElementChild !== b) chips.append(b); return; }
    if (!filters?.isConnected) return;
    if (!filters.getClientRects().length) { if (filters.parentElement.lastElementChild !== b) filters.parentElement.append(b); return; } // a phone's Files has no Filters on its bar (Sort and Group only): the row's end
    if (filters.previousElementSibling !== b) filters.before(b); // just left of Filters (the Operator's review of task #24045); on a phone Filters keeps the row's right edge (inbox_bar_same_slots)
}
// A list drawn again in two steps (Needs you's counts, then its rows) has no folds for a moment: a shown button waits 300 ms before it hides, so it does not blink off and on.
function syncOne(b) { place(b); clearTimeout(b._hide); if (!b.hidden && b._isOpen() === null) { b._hide = setTimeout(() => b.sync(), 300); return; } b.sync(); }
let queued = false, watched = null;
// Read once a frame, just before it is drawn (task #25542): place reads the layout, and a list drawn in steps (Needs you's first open: its rows, its bar, its counts) woke it on every step, each a whole layout of the half-built list.
const nextFrame = globalThis.requestAnimationFrame || (f => setTimeout(f, 16));
let lost = false;
const syncAll = () => {
    if (!lost) { lost = true; queueMicrotask(() => { lost = false; for (const b of buttons) if (b._bar.isConnected && !b.isConnected) syncOne(b); }); } // a button whose row went with a redraw (a phone's chips) is back at once, not a frame later: there is no frame without it
    if (queued) return; queued = true; nextFrame(() => { queued = false; watch(pane()); for (const b of buttons) { if (!b._bar.isConnected) continue; syncOne(b); } });
}; // a bar off the page (another view) keeps its button for when it is back; a button whose row went (Needs you's chips, a tab switch) is put back
document.addEventListener('ir-fold', syncAll);
document.addEventListener('click', e => { if (!e.target.closest?.('.ir-row, .nl-row')) syncAll(); }, true); // a click on a list row (its Answer, its title) moves no control of the bar: the layout read it caused came before the row's first frame (task #28135); a row's fold says so itself ('ir-fold') window.addEventListener('resize', syncAll); // a phone's Needs you opening its search and filters (a class, no new node; its tap stops the click, so caught on the way down and read once it has run) shows Filters: the button moves beside it, and back to the chips when they close
function watch(p) { // a list drawn or redrawn after its bar (a poll, Group by, a view switch): the button shows, hides and says what it will do
    if (!p || watched?.pane === p) return;
    watched?.mo.disconnect(); const mo = new MutationObserver(records => { if (records.some(r => r.target.closest && !r.target.closest('.inbox-fold-all'))) syncAll(); }); // the list's changes and the bar's (Needs you moves Filters), not the button's own (its icon's word would wake it again)
    mo.observe(p, { childList: true, subtree: true }); watched = { pane: p, mo };
}

// A bar is put on the page after its draw returns, at once or after its view's first read (Files): watch its pane, and draw the button, once it is there.
const attach = (b, tries = 0) => { watch(pane()); if (b.isConnected) syncAll(); else if (tries < 40) setTimeout(() => attach(b, tries + 1), tries ? 50 : 0); }; // one placing per frame, however many draws (each placing reads the layout: twice per draw was a slow Dismiss, task #24771)

/** Put the one button on an Inbox folder's bar (`node`, its .inbox-folder-toolbar); kept across draws. */
export function mountFoldAll(node) {
    let b = node._foldAll; // kept on its bar: on a phone's Needs you it sits in the chips row, outside the bar
    if (!b) {
        const isOpen = () => { const f = lists(paneOf(b)).flatMap(l => foldsOf(l, true)); return f.length ? f.some(x => x.getAttribute('aria-expanded') === 'true') : null; }; // any fold open: Collapse all
        b = foldAllButton('', {
            isOpen,
            setAll: open => { for (const l of lists(paneOf(b))) for (const f of foldsOf(l, false)) if ((f.getAttribute('aria-expanded') === 'true') !== open) f.click(); syncAll(); }, // each through its own control: the view remembers it as it remembers a click on the chevron
        });
        b._isOpen = isOpen; b._bar = node; node._foldAll = b; b.classList.add('inbox-fold-all'); buttons.add(b);
        (node.querySelector('.list-bar-search-row') || node).append(b);
    }
    attach(b);
    return b;
}
