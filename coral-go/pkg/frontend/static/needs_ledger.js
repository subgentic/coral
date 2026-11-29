/* #22094: the approved Needs you list. Existing owners supply every action;
 * this view only groups, lays out and selects the rows already read by Inbox. */
import { el } from './dom_el.js';
import { markHidden } from './visible_marks.js';
import { versionLineOf } from './utils.js';
import { importOnce } from './import_once.js';
const { moreMenu: sharedMenu } = await importOnce('./more_menu.js');
import { menuMove } from './menu_keys.js';
import { loadStyles } from './lazy_styles.js';
import { sideTeam as sharedSideTeam } from './team_label_link.js';
await loadStyles('needs_ledger.css');
await loadStyles('inbox_folders.css'); // the Inbox lists' shared team look (.inbox-side-team, task #22382), also where the ledger draws outside the Inbox
const folds = new Map();
let groupBodyId = 0;
const keepFold = (key, open) => { if (!folds.has(key) && folds.size >= 500) folds.delete(folds.keys().next().value); folds.set(key, open); };
const safe = s => markHidden(String(s || ''), { strict: true });
const button = (label, cls, run) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', e => { e.stopPropagation(); run(e); }); return b; };
const icon = (name, label) => { const i = el('span', 'material-icons nl-icon', name); if (label) { i.setAttribute('role', 'img'); i.setAttribute('aria-label', label); } else i.setAttribute('aria-hidden', 'true'); return i; };
const timeOf = r => Date.parse(r.waiting_since || r.operatorAsk?.at || r.review?.created_at || '') || 0;
const question = r => !!r.operatorAsk || r.waiting_kind === 'ask' || r.waiting_kind === 'question' || /^Wants to know:/i.test(r.waiting_summary || '');
const permission = r => r.waiting_kind === 'permission' && !question(r);
// Keep the gesture outside individual ledger nodes: a refresh can replace them between press and lift.
let goalPress = null, lastGoalTap = -Infinity, rejectedGoalTap = -Infinity;
const goalControl = node => node?.closest?.('.nl-group-toggle[data-ledger-group]');
document.addEventListener('pointerdown', e => {
    const b = goalControl(e.target);
    goalPress = b && e.button === 0 && e.isPrimary !== false ? { key: b.dataset.ledgerGroup, x: e.clientX, y: e.clientY } : null;
}, true);
document.addEventListener('pointercancel', () => { if (goalPress) rejectedGoalTap = performance.now(); goalPress = null; }, true);
document.addEventListener('pointerup', e => {
    const pressed = goalPress; goalPress = null;
    if (!pressed) return;
    const b = goalControl(document.elementFromPoint(e.clientX, e.clientY));
    if (e.button !== 0 || e.isPrimary === false || !b || b.dataset.ledgerGroup !== pressed.key || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 12) { rejectedGoalTap = e.timeStamp; return; }
    lastGoalTap = e.timeStamp;
    b.click();
}, true);
document.addEventListener('click', e => {
    if (goalControl(e.target) && e.detail > 0 && (e.timeStamp - lastGoalTap < 600 || e.timeStamp - rejectedGoalTap < 600)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
export function needsGroupButton(value, change) {
    const box = sharedMenu('needs-group-by', ['goal', 'none'].map(mode => ({ label: mode === 'goal' ? 'Goal' : 'None', pressed: value === mode, run: () => change(mode) })), { label: 'Group by', wrapClass: 'task-more nl-visible-group' });
    const b = box.querySelector('button'); b.replaceChildren(document.createTextNode('Group by: '), el('b', '', value === 'none' ? 'None' : 'Goal'), icon('expand_more')); b.setAttribute('aria-label', b.textContent.replace('expand_more', '').trim()); return box;
}
const OPEN = '.agent-name, .nl-file-open'; let held = null; // a ledger row's Open: its agent's name, or its file (#22291, QA2's SHOULD on task #22238: never the row's first button, which may be Select)
export function needsLedger(cfg) {
    const { rows, state, keyOf, about, unread, name, source, actions, open, agentLink, teamLink, goalLink, taskLink, bulkActions, eligible } = cfg;
    const root = el('section', 'needs-ledger'); root.setAttribute('aria-label', 'Needs you'); root.classList.toggle('nl-tools-open', !!state.toolsOpen);
    const summary = el('div', 'nl-summary'), lists = el('div', 'nl-lists'); root.append(summary, lists);
    new ResizeObserver(() => { for (const sep of root.querySelectorAll('.nl-sep')) { const next = sep.nextElementSibling; sep.classList.toggle('nl-sep-end', !!next && next.getBoundingClientRect().top >= sep.getBoundingClientRect().bottom - 1); } }).observe(root); // a part that drops to the next line (a 44 px task link at 390) leaves no dot at the end of the line above (task #22344, 'Pilot Lead ·'); hidden, not removed, so the line never reflows
    { const was = held; // the keyboard was on a row when the list is drawn again (an agent stopped waiting, a question changed): if the redraw left it on the page, it goes back to that control of the row, its Open, or the row that took its place (#10560, the table's rule, kept on the ledger: #22291)
        if (was) queueMicrotask(() => { const a = document.activeElement; if (!root.isConnected || was.el.isConnected || (a && a !== document.body && a.isConnected)) return; const rows = [...root.querySelectorAll('.nl-row')], same = rows.find(n => n.dataset.needsKey === was.key), r = same || rows[Math.min(was.at, rows.length - 1)]; ((same && [...same.querySelectorAll(`.${CSS.escape(was.el.classList[0] || 'x')}`)].find(n => JSON.stringify(n.dataset) === was.data)) || r?.querySelector(OPEN) || r)?.focus({ preventScroll: true }); }); }
    root.addEventListener('focusin', e => { const r = e.target.closest('.nl-row'); held = r && { el: e.target, key: r.dataset.needsKey, data: JSON.stringify(e.target.dataset), at: [...root.querySelectorAll('.nl-row')].indexOf(r) }; });
    root.addEventListener('focusout', e => { if (e.relatedTarget) { if (!root.contains(e.relatedTarget)) held = null; } else queueMicrotask(() => { if (e.target.isConnected && !e.target.disabled && held?.el === e.target) held = null; }); }); // moved away, or clicked away; a control taken out (its blur comes before it goes) or disabled by its own press keeps the record
    const phoneHeader = document.getElementById('top-phone-bar'), phoneSummary = phoneHeader?.querySelector('.nl-phone-summary') || el('span', 'nl-phone-summary'); if (phoneSummary.parentElement !== phoneHeader) phoneHeader?.append(phoneSummary);
    let selecting = state.select || state.selected.size > 0;
    const checks = [], groups = [], controllers = [];
    const here = new Set(rows.map(keyOf)); for (const key of state.rowCache?.keys() || []) if (!here.has(key) && !state.selected.has(key)) state.rowCache.delete(key);
    for (const row of rows) state.rowCache?.set(keyOf(row), row);
    const chosen = () => rows.filter(r => state.selected.has(keyOf(r)));
    const api = { el: root, state, foldState: () => controllers.length ? controllers.every(c => !c.body.hidden) : null, setAll: open => { for (const c of controllers) c.set(open); cfg.onFoldChange?.(); }, selection: () => new Set(state.selected), clear: () => { state.selected.clear(); selecting = false; sync(); } };
    function checkbox(items, label) {
        const hit = el('label', 'nl-check-hit'), input = el('input', 'check nl-check'); input.type = 'checkbox'; input.setAttribute('aria-label', label); hit.append(input);
        input.addEventListener('click', e => {
            if (items.length !== 1) return;
            const key = keyOf(items[0]), visible = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length).map(n => n.dataset.needsKey), from = visible.indexOf(state.anchor), to = visible.indexOf(key);
            if (e.shiftKey && from >= 0 && to >= 0) for (const k of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) { const row = state.rowCache?.get(k); if (row && eligible(row)) (input.checked ? state.selected.add(k) : state.selected.delete(k)); }
            state.anchor = key;
        });
        input.addEventListener('change', () => { for (const r of items.filter(eligible)) (input.checked ? state.selected.add(keyOf(r)) : state.selected.delete(keyOf(r))); sync(); });
        hit.addEventListener('click', e => e.stopPropagation()); checks.push({ input, items }); return hit;
    }
    async function keepPlace(run) { // a bar action takes its rows (and the bar) out: the keyboard goes to the row beside the last one it took, not to the page
        const keys = new Set(chosen().map(keyOf)), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), at = shown.map(n => keys.has(n.dataset.needsKey)), last = at.lastIndexOf(true);
        const near = last < 0 ? '' : (shown.slice(last + 1).find(n => !keys.has(n.dataset.needsKey)) || [...shown.slice(0, last)].reverse().find(n => !keys.has(n.dataset.needsKey)))?.dataset.needsKey || '';
        await run();
        for (let k = 0; near && k < 60; k++) { const a = document.activeElement; if (!a || a === document.body || !a.isConnected) document.querySelector(`.nl-row[data-needs-key="${CSS.escape(near)}"]`)?.focus({ preventScroll: true }); await new Promise(r => requestAnimationFrame(r)); }
    }
    function sync() {
        const selected = chosen(); root.classList.toggle('nl-has-selection', !!selected.length); root.classList.toggle('nl-selection-active', selecting || !!selected.length); state.select = selecting;
        for (const { input, items } of checks) { const available = items.filter(eligible), n = available.filter(r => state.selected.has(keyOf(r))).length; input.checked = n > 0 && n === available.length; input.indeterminate = n > 0 && n < available.length; input.disabled = !available.length; }
        root.querySelectorAll('[data-needs-key]').forEach(n => n.classList.toggle('nl-is-selected', state.selected.has(n.dataset.needsKey)));
        const phoneFocus = phoneSummary.contains(document.activeElement) ? (document.activeElement.classList.contains('nl-phone-count') ? '.nl-phone-count' : '.nl-phone-select') : '';
        phoneSummary._toggleTools = () => { state.toolsOpen = root.classList.toggle('nl-tools-open'); phoneSummary.querySelector('.nl-phone-count')?.setAttribute('aria-expanded', String(state.toolsOpen)); };
        phoneSummary._select = () => { if (selecting || state.selected.size) api.clear(); else { selecting = true; sync(); } };
        const phoneTitle = phoneSummary.querySelector('.nl-phone-title') || el('strong', 'nl-phone-title', 'Needs you');
        const phoneCount = phoneSummary.querySelector('.nl-phone-count') || button('', 'btn btn-quiet nl-phone-count', () => phoneSummary._toggleTools());
        const phoneSelect = phoneSummary.querySelector('.nl-phone-select') || button('', 'btn btn-quiet nl-phone-select', () => phoneSummary._select());
        phoneCount.textContent = `${rows.length}${cfg.more ? '+' : ''} · ${rows.filter(unread).length} new`; // '+' while files for review are still to read: a lower bound (#16619)
        phoneSelect.textContent = selecting || selected.length ? 'Cancel' : 'Select';
        if (!phoneTitle.isConnected || !phoneCount.isConnected || !phoneSelect.isConnected) phoneSummary.replaceChildren(phoneTitle, phoneCount, phoneSelect);
        phoneSummary.querySelector('.nl-phone-count')?.setAttribute('aria-label', 'Show Needs you search and filters');
        if (phoneFocus) phoneSummary.querySelector(phoneFocus)?.focus({ preventScroll: true });
        summary.replaceChildren(checkboxTop, el('strong', '', selected.length ? `${selected.length} selected` : `${rows.length}${cfg.more ? '+' : ''} items`));
        if (!selected.length) { summary.append(el('span', 'nl-summary-new', `· ${rows.filter(unread).length} new`)); const select = button(selecting ? 'Cancel' : 'Select', 'btn btn-small btn-quiet nl-selection-mode', () => { if (selecting) api.clear(); else { selecting = true; sync(); } }); summary.append(select); }
        else {
            for (const label of ['Dismiss', 'Mark read', ...(selected.every(s => s.review || s.goalDone) ? ['Mark unread'] : []), ...(selected.every(s => s.goalDone) ? ['Mark done', 'Not yet'] : [])]) { const action = bulkActions.find(a => a.label === label); if (!action) continue; const b = button(label === 'Mark read' ? 'Mark as read' : label, 'btn btn-small', () => keepPlace(() => action.run(chosen()))); b.disabled = !!action.disabled?.(selected) || !!action.hidden?.(selected); if (b.disabled) b.title = action.why?.(selected) || 'Not available for these items'; summary.append(b); }
            summary.append(button('Clear', 'btn btn-small btn-quiet', api.clear));
        }
    }
    const checkboxTop = checkbox(rows, 'Select all items');
    const sideTeam = (side, row, before) => { const link = row && teamLink(row); if (!link?.textContent.trim()) return; side.insertBefore(sharedSideTeam(link, 'nl-side-team'), before || null); }; // every row's team, and a goal's, in one spot at the right before the time (task #22382, the Operator: 'keep the location of the team common across different asks'; task #22352 for files)
    function meta(row, flat) {
        const a = about(row), box = el('div', 'nl-meta'), add = node => { if (!node?.textContent.trim()) return; if (box.childNodes.length) box.append(el('span', 'nl-sep', ' · ')); box.append(node); }; // only the parts present are joined: a welcome item or a run has no team (task #22344, 'Coral ·')
        add(agentLink(row));
        if (flat && a.goalId) add(goalLink(a));
        if (a.taskId && (flat || !permission(row))) add(taskLink(a));
        return box;
    }
    function more(side, entries, label) {
        if (!entries.length) return;
        const details = el('details', 'nl-more'), toggle = el('summary', 'nl-more-toggle'); toggle.setAttribute('aria-label', `More actions for ${safe(label)}`); toggle.append(icon('more_horiz')); details.append(toggle);
        const menu = el('div', 'menu nl-menu'); menu.setAttribute('popover', 'manual'); menu.setAttribute('role', 'menu'); for (const entry of entries) { const item = button(entry.label, 'menu-item', () => { details.open = false; entry.run(); }); item.setAttribute('role', 'menuitem'); menu.append(item); } details.append(menu); side.append(details);
        details.addEventListener('keydown', e => { const items = [...menu.querySelectorAll('button')], index = menuMove(e.key, items.length, items.indexOf(document.activeElement)); if (index >= 0) { e.preventDefault(); e.stopPropagation(); details.open = true; placeMenu(); items[index].focus(); } });
        details.addEventListener('focusout', e => { if (!details.contains(e.relatedTarget)) details.open = false; });
        function placeMenu() {
            if (!details.open) { menu.hidePopover(); return; }
            menu.showPopover();
            root.querySelectorAll('details[open]').forEach(other => { if (other !== details) other.open = false; });
            const edge = toggle.getBoundingClientRect();
            menu.style.position = 'fixed'; menu.style.top = '0px'; menu.style.right = 'auto';
            const width = menu.getBoundingClientRect().width, height = menu.getBoundingClientRect().height;
            menu.style.left = `${Math.max(8, Math.min(edge.right - width, innerWidth - width - 8))}px`;
            menu.style.top = `${Math.max(8, edge.bottom + height > innerHeight - 8 ? edge.top - height : edge.bottom)}px`;
            menu.style.maxHeight = `${innerHeight - 16}px`; menu.style.overflowY = 'auto';
        }
        details.addEventListener('toggle', placeMenu);
    root.addEventListener('keydown', e => { if (e.key === 'Escape' && details.open) { e.preventDefault(); e.stopPropagation(); details.open = false; toggle.focus(); } });
    }
    function rowNode(row, flat = false) {
        const a = about(row), isQuestion = question(row), isPermission = permission(row), r = el('article', `nl-row${isQuestion ? ' nl-question' : ''}${isPermission ? ' nl-permission' : ''}${row.review ? ' nl-file' : ''}`), body = el('div', 'nl-body'), side = el('div', 'nl-side');
        r.dataset.needsKey = keyOf(row); r.tabIndex = 0;
        r.append(checkbox([row], `Select ${safe(name(row))}`));
        const kindIcon = row.review ? (/image\//.test(row.review.media_type || '') ? 'image' : /html/.test(row.review.media_type || '') ? 'code' : 'description') : isPermission ? 'lock' : isQuestion ? 'waving_hand' : 'inbox';
        r.append(!row.review && !isPermission && !isQuestion ? cfg.kindIcon(row) : icon(kindIcon, row.review ? 'File for review' : isPermission ? 'Permission prompt' : 'Question'), body, side);
        const words = safe(cfg.words(row)).replace(/^\s*@Operator\s*:?\s*/i, ''), lines = words.split('\n').filter(Boolean);
        const title = row.review ? safe(/^plan-goal-\d+\.md$/i.test(row.review.name || '') ? a.goalTitle || 'Plan' : row.review.name) : isPermission ? `${safe(name(row))} ${/^Wants to edit a file outside/i.test(words) ? 'wants to edit a file outside its folder' : /^Wants to run:/i.test(words) ? 'wants to run a command' : 'needs permission'}` : isQuestion ? lines[0] || 'Question' : safe(name(row));
        // a goal's plan card says the goal, not its file name, or 'Plan' when it serves none (#19273, kept from the table, #22206)
        const heading = el('div', 'nl-title', title); r.setAttribute('aria-label', title);
        if (row.review) { const fileButton = button(title, 'nl-file-open', () => openRow(row)); heading.replaceChildren(fileButton); { const v = Number(row.review.version) || Number((/^version (\d+)/.exec(row.review.version_line || '') || [])[1]) || 0; const line = versionLineOf(row.review); if (line || v > 1) fileButton.append(el('span', 'nl-version', line || `version ${v}`)); /* the server's version line ("version N of <name>", id left to Details), #14145 */ } /* the number is the review's own or the first word of its version line (the line is what the server sends) */ }
        body.append(heading);
        if (row.review) { const note = cfg.fileQuestion(row), words = note && safe(cfg.quoteFileQuestion(row) ? `"${note}"` : note); if (words && cfg.linkQuestion && /coral:\/\/artifacts\/[0-9a-f]{64}/i.test(words)) { const line = el('div', 'nl-meta nl-file-question', words); body.append(line); cfg.linkQuestion(row, line); } /* a coral://artifacts reference is a link that opens that file (#15338): a link cannot sit in the file's button, so this question is its own line under it */ else if (words) heading.querySelector('.nl-file-open').append(el('span', 'nl-meta', words)); const draft = cfg.fileDraft?.(row); if (draft) body.append(el('div', 'nl-meta nl-draft', draft)); } // comments written and not sent stay on the row, as before (artifact_review_drafts)
        if (!row.review) body.append(meta(row, flat));
        else sideTeam(side, row); // a file's team sits at the row's right, before its agent (task #22352, the Operator: "The team should be to the right side"), not on a line of its own
        const contextNote = cfg.contextNote(row); if (contextNote) body.append(el('div', 'nl-meta', safe(contextNote)));
        if (row.review) { const said = cfg.fileCommented?.(row); if (said) { r.dataset.commented = ''; for (const n of said) { const line = el('div', 'nl-meta'); line.append(n); body.append(line); } } } // a file you commented on and its agent has not answered: your words and 'You commented ..., waiting for <agent>' (#20735 option A, kept on the ledger: #22262)
        if (!row.review && !isQuestion && !isPermission && words) body.append(el('div', 'nl-other-text', words));
        if (isQuestion && lines.length > 1) { const box = el('div', 'nl-question-box'), text = lines.slice(1).join('\n'); cfg.questionBox(box, row, text); body.append(box); }
        if (isQuestion) { const extra = cfg.questionExtra?.(row); if (extra) body.append(extra); }
        if (isPermission) body.append(el('code', 'nl-command', words.replace(/^Wants to (?:run|edit a file outside its folder):\s*/i, '')));
        let actionNode = actions(row), answerOnly = null;
        const extras = [{ label: row.review ? 'Open file' : isPermission ? 'Open terminal' : isQuestion ? 'Open question' : 'Open', run: () => isPermission ? cfg.openTerminal(row) : open(row) }];
        if (actionNode instanceof Node) {
            actionNode.classList.add('nl-actions');
            for (const b of actionNode.querySelectorAll('button')) {
                if (b.textContent.trim() === 'Dismiss') { extras.push({ label: 'Dismiss', run: () => b.click() }); b.hidden = true; }
                else if (b.getAttribute('role') === 'menuitem' && b.closest('.inbox-row-more')) extras.push({ label: b.textContent.trim(), run: () => b.click() }); // the row's own menu is hidden here (.nl-actions .inbox-row-more): its other items, an agent question's Answered in chat (#19355), go in the row's More
                if (isQuestion && ['Answer', 'Custom answer'].includes(b.textContent.trim())) b.textContent = 'Write an answer';
            }
            const shown = [...actionNode.querySelectorAll('button')].filter(b => !b.hidden && !b.closest('.inbox-row-more'));
            if (isQuestion && shown.length === 1 && shown[0].textContent.trim() === 'Write an answer') { answerOnly = shown[0]; actionNode.classList.add('nl-answer-only'); } // a question with no choices (task #22359): at a mouse its one button joins the hover controls, so the row keeps no empty line for it
            if (isQuestion) actionNode.addEventListener('click', e => { const b = e.target.closest('button'); if (b?.textContent.trim() === 'Write an answer') cfg.readQuestion(row); }, { capture: true });
            if (row.review) actionNode.hidden = true; // files open once; review decisions stay in the viewer
            body.append(actionNode);
        }
        if (row.review && cfg.decidedFile(row)) { const dismiss = bulkActions.find(a => a.label === 'Dismiss'); if (dismiss && !dismiss.hidden?.([row]) && !dismiss.disabled?.([row])) extras.push({ label: 'Dismiss', run: () => dismiss.run([row]) }); }
        extras.push(...(cfg.secondaryActions?.(row) || []).map(entry => ({ ...entry, run: e => entry.run(e?.currentTarget || r.querySelector('.nl-more-toggle')) })));
        const extraActions = [...new Map(extras.map(entry => [entry.label, entry])).values()];
        const inBody = new Set(actionNode instanceof Node ? [actionNode.querySelector('.inbox-remove-wait') && 'Remove from Needs you', actionNode.querySelector('.inbox-open-agent') && (isPermission ? 'Open terminal' : 'Open')].filter(Boolean) : []); // a still-waiting card says each step once (#22175): its body's Open agent and Remove, shown at rest, are not repeated at its top
        if (row.review) side.append(cfg.fileAgent(row));
        if (unread(row)) side.append(el('span', 'nl-new', 'New'));
        const when = el('time', 'nl-when', cfg.when(row)); when.dateTime = row.waiting_since || ''; side.append(when); if (!row.review) { const a = about(row); if (flat || !a.goalId || permission(row)) sideTeam(side, row, when); } // in a goal's group the goal's head names the team
        if (!row.review) { const hover = el('span', 'nl-hover-actions'); for (const entry of extraActions.filter(x => (!isQuestion || ['Dismiss', 'Answered in chat', 'Remove from Needs you'].includes(x.label)) && !inBody.has(x.label))) hover.append(button(entry.label, 'btn btn-small btn-quiet', entry.run)); if (answerOnly) { const b = button('Write an answer', 'btn btn-small btn-quiet nl-answer-hover', () => answerOnly.click()); b.setAttribute('aria-label', answerOnly.getAttribute('aria-label') || 'Write an answer'); hover.prepend(b); } side.prepend(hover); more(side, extraActions, title); }
        else {
            cfg.dragFile?.(r, row); // a file row dragged onto Saved is saved (#11641)
            const entries = cfg.decidedFile(row) ? extraActions.filter(x => x.label === 'Dismiss') : [], save = cfg.saveLater?.(row), hover = el('span', 'nl-hover-actions nl-save-hover');
            const read = bulkActions.find(a => a.label === 'Mark unread');
            if (read && !unread(row) && !read.hidden?.([row]) && !read.disabled?.([row])) entries.push({ label: 'Mark unread', run: () => read.run([row]) });
            if (save) {
                const run = () => saveFile(row, save), mark = button('', 'btn btn-small btn-quiet btn-icon nl-save-later', run);
                mark.append(icon('bookmark_border')); mark.title = 'Save for later'; mark.setAttribute('aria-label', `Save for later: ${title}`); hover.append(mark); entries.unshift({ label: 'Save for later', run });
            }
            for (const entry of entries.filter(x => x.label === 'Dismiss')) hover.append(button(entry.label, 'btn btn-small btn-quiet', entry.run));
            if (hover.childNodes.length) side.insertBefore(hover, side.querySelector('.nl-when'));
            more(side, entries, title);
        }
        const phoneSelecting = () => matchMedia('(max-width:767px)').matches && (selecting || state.selected.size > 0);
        const toggleSelected = () => { if (!eligible(row)) return; const key = keyOf(row); state.selected.has(key) ? state.selected.delete(key) : state.selected.add(key); state.anchor = key; sync(); };
        // A phone's Select mode makes the whole row the checkbox target. Capture
        // before file links, answer buttons or menu controls can invoke an owner.
        r.addEventListener('click', e => {
            if (!phoneSelecting() || e.target.closest('input,label')) return;
            e.preventDefault(); e.stopImmediatePropagation(); toggleSelected();
        }, { capture: true });
        r.addEventListener('click', e => { if (!e.target.closest('button,a,input,label,details')) openRow(row); });
        r.addEventListener('keydown', e => { if (e.target === r && e.key === 'Enter') { e.preventDefault(); if (phoneSelecting()) toggleSelected(); else openRow(row); } });
        return r;
    }
    const openRow = row => { if (row.review) keepPlaceAfterViewer(row); open(row); };
    /** A file decided in the viewer leaves the list: when the viewer closes on a list without it, the list is where it was and the keyboard is on its neighbour (the next row, or the one before
     *  at the end), not on the page (#11558, the table's keepPlace, kept on the ledger: #22206). A file closed undecided keeps its row, and the viewer gives the keyboard back to it as before. */
    function keepPlaceAfterViewer(row) {
        const key = keyOf(row), at = k => document.querySelector(`.nl-row[data-needs-key="${CSS.escape(k)}"]`), node = at(key), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), i = shown.indexOf(node), near = i < 0 ? '' : (shown[i + 1] || shown[i - 1])?.dataset.needsKey || '';
        if (!node || !near) return;
        const spots = [document.scrollingElement]; for (let e = node.parentElement; e; e = e.parentElement) if (e.scrollTop > 0) spots.push(e);
        const tops = spots.map(e => e.scrollTop);
        let buildTimeout;
        let viewer = document.getElementById('artifact-viewer'); // built on the first file opened: until then, watched for on the page
        const watch = new MutationObserver(async () => {
            if (!viewer) { viewer = document.getElementById('artifact-viewer'); if (viewer) { clearTimeout(buildTimeout); watch.disconnect(); watch.observe(viewer, { attributes: true, attributeFilter: ['hidden'] }); } return; }
            if (!viewer.hidden) return; watch.disconnect();
            let placed = false;
            for (let k = 0; k < 90 && viewer.hidden; k++) { // the row goes when its decision lands, and the list may draw more than once as the reviews settle; a file opened again ends it
                if (!at(key)) {
                    const a = document.activeElement, n = at(near), first = !placed; // the first time: the keyboard is put on the neighbour even if the closing viewer gave it to another row of the list (a list drawn again since)
                    if (first) { placed = true; spots.forEach((e, j) => { e.scrollTop = tops[j]; }); }
                    if (n && (!a || a === document.body || !a.isConnected || first && a !== n && a.closest('.nl-row'))) { n.focus({ preventScroll: true }); const b = n.getBoundingClientRect(); if (b.bottom < 0 || b.top > innerHeight) n.scrollIntoView({ block: 'nearest' }); }
                }
                await new Promise(r => requestAnimationFrame(r));
            }
        });
        if (viewer) watch.observe(viewer, { attributes: true, attributeFilter: ['hidden'] }); else { watch.observe(document.body, { childList: true }); buildTimeout = setTimeout(() => watch.disconnect(), 10000); }
    }
    function saveFile(row, save) { // the row leaves for Saved: the filled bookmark until it goes, then the keyboard on its neighbour (the button it was on is gone)
        const key = keyOf(row), node = root.querySelector(`.nl-row[data-needs-key="${CSS.escape(key)}"]`), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), i = shown.indexOf(node), near = i < 0 ? '' : (shown[i + 1] || shown[i - 1])?.dataset.needsKey || '';
        const mark = node?.querySelector('.nl-save-later'), had = node?.contains(document.activeElement); if (node?.classList.contains('nl-saving')) return Promise.resolve();
        node?.classList.add('nl-saving'); if (mark) { mark.setAttribute('aria-disabled', 'true'); mark.querySelector('.nl-icon').textContent = 'bookmark'; } // aria-disabled, not disabled: the keyboard stays on it, so the row keeps showing the filled bookmark until it goes
        return Promise.resolve().then(save).then(async () => {
            for (let k = 0; k < 90 && node?.isConnected; k++) await new Promise(r => requestAnimationFrame(r));
            for (let k = 0; near && had && k < 60; k++) { // the list may redraw more than once as the reviews settle: put the keyboard back each time it is left on nothing
                const a = document.activeElement; if (!a || a === document.body || !a.isConnected) document.querySelector(`.nl-row[data-needs-key="${CSS.escape(near)}"]`)?.focus({ preventScroll: true });
                await new Promise(r => requestAnimationFrame(r)); }
        }, () => { node?.classList.remove('nl-saving'); if (mark?.isConnected) { mark.removeAttribute('aria-disabled'); mark.querySelector('.nl-icon').textContent = 'bookmark_border'; } });
    }
    const newest = list => Math.max(0, ...list.map(timeOf)), ordered = list => [...list].sort((a, b) => timeOf(b) - timeOf(a) || (a.welcome && b.welcome ? rows.indexOf(a) - rows.indexOf(b) : timeOf(a) ? keyOf(a).localeCompare(keyOf(b)) : 0)); // keep integ's stable untimed order and explicit welcome ordering
    const prompts = ordered(rows.filter(permission)), rest = rows.filter(r => !permission(r));
    const section = (label, count) => { const h = el('h3', 'nl-section', label); h.append(el('span', 'nl-count', String(count))); lists.append(h); const box = el('div', 'nl-list'); lists.append(box); return box; };
    if (!cfg.grouped) { const box = el('div', 'nl-list'); lists.append(box); for (const row of ordered(rows)) box.append(rowNode(row, true)); }
    else {
        if (prompts.length) { const box = section('Permission prompts', prompts.length); for (const row of prompts) box.append(rowNode(row)); }
        const byGoal = new Map(); for (const row of rest) { const a = about(row), key = a.goalId ? JSON.stringify([a.team, a.goalId]) : 'direct'; if (!byGoal.has(key)) byGoal.set(key, { key, a, rows: [] }); byGoal.get(key).rows.push(row); }
        groups.push(...[...byGoal.values()].sort((a, b) => newest(b.rows) - newest(a.rows) || a.key.localeCompare(b.key)));
        if (groups.length) {
            const box = section('By goal', groups.length);
            for (const g of groups) {
                const questions = ordered(g.rows.filter(question)), files = ordered(g.rows.filter(r => r.review)), other = ordered(g.rows.filter(r => !question(r) && !r.review));
                const openNow = cfg.searching || (folds.has(g.key) ? folds.get(g.key) : questions.length > 0 || groups.length === 1), head = el('div', 'nl-group-head'), groupBody = el('div', 'nl-group-body');
                head.classList.toggle('nl-goal', !!g.a.goalId); if (g.a.goalId) head.append(checkbox(g.rows, `Select ${safe(g.a.goalTitle || 'Goal')}`)); else { const select = checkbox(g.rows, 'Select items not tied to a goal'); select.classList.add('nl-direct-check'); head.append(select); } head.append(icon(g.a.goalId ? 'flag' : 'radio_button_unchecked', g.a.goalId ? 'Goal' : 'Not tied to a goal')); if (!g.a.goalId) { head.lastChild.classList.add('nl-direct-icon'); head.lastChild.replaceChildren(); }
                const main = el('div', 'nl-body'), toggle = button('', 'nl-group-toggle', () => { keepFold(g.key, groupBody.hidden); groupBody.hidden = !groupBody.hidden; toggle.setAttribute('aria-expanded', String(!groupBody.hidden)); head.classList.toggle('nl-open', !groupBody.hidden); });
                toggle.dataset.ledgerGroup = g.key;
                toggle.setAttribute('aria-expanded', String(openNow)); const title = el('span', 'nl-title'); if (g.a.goalId) title.append(el('span', 'nl-goal-id', `#${g.a.goalId}`), document.createTextNode(' '+safe(g.a.goalTitle || 'Goal'))); else title.textContent = 'Not tied to a goal'; toggle.append(title); main.append(toggle);
                const counts = [questions.length ? `${questions.length} ${questions.length === 1 ? 'question' : 'questions'}` : '', files.length ? `${files.length} to review` : '', other.length ? `${other.length} other items` : ''].filter(Boolean).join(' · '), detail = el('div', 'nl-meta'); detail.append(el('strong', '', counts));
                const progress = cfg.goalProgress?.(g.a); if (progress) detail.append(document.createTextNode(' · '+progress)); main.append(detail); head.append(main);
                const side = el('div', 'nl-side'); side.append(el('time', 'nl-when', cfg.when(ordered(g.rows)[0]))); if (g.a.goalId) sideTeam(side, g.rows[0], side.lastChild);
                if (g.a.goalId) { const openGoal = () => cfg.openGoal(g.a); const hover = button('Open goal', 'btn btn-small btn-quiet nl-hover-actions', openGoal); side.prepend(hover); more(side, [{ label: 'Open goal', run: openGoal }], g.a.goalTitle); }
                const chev = button('', 'btn btn-quiet btn-icon nl-group-chevron', () => toggle.click()), mark = icon('expand_more'); chev.append(mark);
                groupBody.id = `needs-goal-body-${++groupBodyId}`; for (const b of [toggle, chev]) b.setAttribute('aria-controls', groupBody.id);
                const syncChevron = () => { const expanded = !groupBody.hidden; chev.setAttribute('aria-expanded', String(expanded)); chev.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${g.a.goalId ? `Goal #${g.a.goalId} ${safe(g.a.goalTitle || 'Goal')}` : 'items not tied to a goal'}`); mark.textContent = expanded ? 'expand_less' : 'expand_more'; };
                side.append(chev); toggle.addEventListener('click', syncChevron); head.append(side); head.classList.toggle('nl-open', openNow); groupBody.hidden = !openNow; syncChevron();
                const set = open => { keepFold(g.key, open); groupBody.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); head.classList.toggle('nl-open', open); syncChevron(); };
                controllers.push({ body: groupBody, set }); toggle.addEventListener('click', () => cfg.onFoldChange?.());
                const add = (label, items) => { if (!items.length) return; const h = el('h4', 'nl-subhead', label); h.append(el('span', 'nl-count', String(items.length))); groupBody.append(h); for (const row of items) groupBody.append(rowNode(row)); };
                add('Questions', questions); add('To review', files); add('Other items', other); box.append(head, groupBody);
            }
        }
    }
    root.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input,textarea,select,details')) return;
        const keys = ['ArrowDown','ArrowUp','Home','End']; if (!keys.includes(e.key)) return;
        const nodes = [...root.querySelectorAll('.nl-row,.nl-group-toggle')].filter(n => n.getClientRects().length), current = e.target.closest('.nl-row,.nl-group-toggle'), i = nodes.indexOf(current); if (i < 0) return;
        e.preventDefault(); const next = e.key === 'Home' ? 0 : e.key === 'End' ? nodes.length-1 : Math.max(0,Math.min(nodes.length-1,i+(e.key === 'ArrowDown' ? 1 : -1))); nodes[next]?.focus();
    });
    root.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented && state.selected.size && !e.target.closest('input:not(.check),textarea,details[open]')) { e.preventDefault(); api.clear(); } });
    api.sync = sync; sync(); return api;
}
