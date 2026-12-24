/* Which of its parts an element has, as attributes (task #25461). The css once said `.gt-toolbar:has(> .needs-more) > .x`: a :has() on a bar or a row makes Chrome re-check it whenever anything
 * under it changes, and with a few hundred of them every draw of a list recalculated the whole page's styles (Needs you: 1.3 s of style time at 1x, 6 s at 4x). Now a rule reads
 * `[data-kids~="name"]` (the element has a direct child that matches the selector listed under that name) or `[data-deep~="name"]` (a descendant matches), and this keeps the two attributes
 * right: set when an element is added, set again when anything under its list's root is added, removed, or has an attribute changed. The names and selectors are the css's :has() arguments;
 * tests/frontend/has_flags_pin.test.mjs checks that every name a rule reads is listed here and every name listed is read. A :has() that depends on hover, focus, a checked box or a sibling stays a :has(). */
export const FAMILIES = [
 {
  "name": "F1",
  "at": ".list-bar-search-row, .list-bar-bar, .inbox-folder-toolbar",
  "roots": null,
  "kids": {
   "k-dt-select-toggle": ".dt-select-toggle",
   "k-team-toolbar-selecting": ".team-toolbar-selecting",
   "k-artifact-table-controls": ".artifact-table-controls",
   "k-goals-new": ".goals-new",
   "k-al-important": ".al-important",
   "k-inbox-needs-tabs": ".inbox-needs-tabs",
   "k-needs-tools": ".needs-tools",
   "k-needs-more": ".needs-more",
   "k-inbox-folder-head": ".inbox-folder-head",
   "k-agent-copy": ".agent-copy",
   "k-tb-low": ".tb-low",
   "k-phone-searched": ".phone-searched",
   "k-tl-new": ".tl-new",
   "k-tl-find": ".tl-find",
   "k-filter-menu": ".filter-menu"
  },
  "deep": {
   "d-team-tb-pills-multi": ".team-tb-pills-multi",
   "d-dt-bar-step": ".dt-bar-step",
   "d-artifact-table-controls": ".artifact-table-controls",
   "d-id-inbox-saved": "[id^=\"inbox-saved\"]",
   "d-inbox-needs-team": "#inbox-needs-team",
   "d-team-toolbar-selecting": ".team-toolbar-selecting",
   "d-needs-more": ".needs-more",
   "d-inbox-needs-tabs": ".inbox-needs-tabs",
   "d-team-tb-pills": ".team-tb-pills",
   "d-team-tb-pills-many": ".team-tb-pills-many"
  }
 },
 {
  "name": "F2",
  "at": "tr, .inbox-answers, .inbox-answers-with-more, .inbox-review-item, .inbox-v4-row, .inbox-review-actions, .inbox-review-name, .dt-row, .dt-mail-line, .dt-mail-cell, .dt-title-cell, .dt-box, .inbox-actions-hover, .nl-question, .nl-permission, .nl-body-extra",
  "roots": "#group-table-view, .team-needs-list, .team-panel, #inbox-view",
  "kids": {
   "k-dt-title-snippet": ".dt-title-snippet",
   "k-dt-mail-team": ".dt-mail-team",
   "k-dt-mail-live": ".dt-mail-live",
   "k-dt-star-on": ".dt-star-on",
   "k-inbox-answers": ".inbox-answers",
   "k-dt-mail-extra": ".dt-mail-extra",
   "k-inbox-pills": ".inbox-pills",
   "k-inbox-review-tags-inbox-review-version": ".inbox-review-tags .inbox-review-version",
   "k-dt-mail-open-data-goal-id": ".dt-mail-open[data-goal-id]",
   "k-dt-team-line": ".dt-team-line",
   "k-inbox-sent-back": ".inbox-sent-back",
   "k-inbox-review-item-data-wait-state-asleep": "* .inbox-review-item[data-wait-state=\"asleep\"]",
   "k-inbox-review-item-data-wait-state-archived": "* .inbox-review-item[data-wait-state=\"archived\"]",
   "k-inbox-review-tags-inbox-review-version-not-hidden": ".inbox-review-tags .inbox-review-version:not([hidden])",
   "k-inbox-bookmark": ".inbox-bookmark",
   "k-inbox-meta": ".inbox-meta",
   "k-not-hidden": ":not([hidden])",
   "k-inbox-welcome-name": ".inbox-welcome-name",
   "k-inbox-ask-name": ".inbox-ask-name",
   "k-inbox-review-wait": ".inbox-review-wait"
  },
  "deep": {
   "d-dt-subtitle": ".dt-subtitle",
   "d-button-dt-quiet": "button.dt-quiet",
   "d-btn": ".btn",
   "d-aria-expanded-true": "[aria-expanded=\"true\"]",
   "d-inbox-review-item": ".inbox-review-item",
   "d-inbox-review-item-inbox-review-from": ".inbox-review-item > .inbox-review-from",
   "d-inbox-review-item-inbox-agent-first": ".inbox-review-item.inbox-agent-first",
   "d-inbox-kind-icon-is-data-kind-review-data-kind-ask": ".inbox-kind-icon:is([data-kind=review], [data-kind=ask])",
   "d-inbox-row-more-toggle-aria-expanded-true": ".inbox-row-more-toggle[aria-expanded=\"true\"]",
   "d-inbox-answer": ".inbox-answer",
   "d-inbox-agent-first": ".inbox-agent-first",
   "d-dt-mail-kind": ".dt-mail-kind",
   "d-inbox-remove-wait-help": ".inbox-remove-wait-help",
   "d-inbox-only-reject": ".inbox-only-reject",
   "d-inbox-computer-chip": ".inbox-computer-chip",
   "d-inbox-review-star": ".inbox-review-star",
   "d-td-data-key-tasks-ask-progress": "td[data-key=\"tasks\"] .ask-progress",
   "d-inbox-unread": ".inbox-unread",
   "d-inbox-bookmark": ".inbox-bookmark",
   "d-inbox-sent-back": ".inbox-sent-back",
   "d-inbox-goaldone-actions": ".inbox-goaldone-actions",
   "d-inbox-v4-footer": ".inbox-v4-footer",
   "d-inbox-cmd-block": ".inbox-cmd-block",
   "d-inbox-message": ".inbox-message",
   "d-inbox-custom-answer": ".inbox-custom-answer",
   "d-inbox-review-earlier": ".inbox-review-earlier",
   "d-inbox-pinned-filename": ".inbox-pinned-filename",
   "d-ir-body": ".ir-body",
   "d-ir-body-own": ".ir-body-own",
   "d-nl-answer-only": ".nl-answer-only",
   "d-inbox-row-command": ".inbox-row-command",
   "d-inbox-ask-name": ".inbox-ask-name",
   "d-inbox-ask-subject-links": ".inbox-ask-subject-links",
   "d-inbox-answers": ".inbox-answers",
   "d-inbox-wait-line-inbox-wait-asleep": ".inbox-wait-line.inbox-wait-asleep",
   "d-inbox-wait-line-inbox-wait-archived": ".inbox-wait-line.inbox-wait-archived",
   "d-data-wait-kind": "[data-wait-kind]"
  }
 },
 {
  "name": "F3",
  "at": ".ir-row, .ir-trow, .ir-mode-head, .ir-list, .ir-choices, .session-name-row, .session-group-item, .artifact-goal-head, .needs-tools, .board-card-collapsed",
  "roots": "#group-table-view, .team-needs-list, .team-panel, #inbox-view, #agent-list, .sidebar",
  "kids": {
   "k-list-row-current": ".list-row-current",
   "k-status-queued": ".status-queued",
   "k-ir-side-ir-actions-btn-not-ir-more": ".ir-side > .ir-actions > .btn:not(.ir-more)",
   "k-ir-sel-empty": ".ir-sel:empty",
   "k-ir-side-ir-fold-aria-expanded-true": ".ir-side > .ir-fold[aria-expanded=true]",
   "k-ir-main-nth-child-3": ".ir-main > :nth-child(3)",
   "k-ir-kind-material-icons": ".ir-kind > .material-icons",
   "k-btn-data-mode-wake": ".btn[data-mode=\"wake\"]",
   "k-btn-data-mode-restart": ".btn[data-mode=\"restart\"]"
  },
  "deep": {
   "d-terminal-gone-chip-aria-label-ended": ".terminal-gone-chip[aria-label^=\"Ended\"]",
   "d-ir-row-data-col-status-not-empty": ".ir-row [data-col=status]:not(:empty)",
   "d-ir-fold-not-empty": ".ir-fold:not(:empty)",
   "d-ir-more": ".ir-more",
   "d-ia-normal-line": ".ia-normal-line",
   "d-ir-time-not-empty": ".ir-time:not(:empty)",
   "d-ir-actions": ".ir-actions",
   "d-data-col-sel": "[data-col=sel]",
   "d-ir-actions-not-hidden": ".ir-actions > :not([hidden])",
   "d-ir-choices-btn-not-hidden": ".ir-choices .btn:not([hidden])",
   "d-ir-fold": ".ir-fold",
   "d-input": "input",
   "d-textarea": "textarea",
   "d-select": "select",
   "d-nl-answer-only": ".nl-answer-only",
   "d-": "*",
   "d-session-held-chip": ".session-held-chip",
   "d-session-model": ".session-model"
  }
 },
 {
  "name": "F4",
  "at": "body",
  "roots": null,
  "attrs": [
   "class",
   "id",
   "hidden",
   "style",
   "open",
   "data-phone-item",
   "data-group",
   "data-search",
   "data-blocks-launch"
  ],
  "kids": {
   "k-alerts-offer": ".alerts-offer-banner",
   "k-usage-offer": ".usage-offer-banner"
  },
  "deep": {
   "d-model-menu": ".model-chip-menu:not([hidden])",
   "d-viewer-or-dialog": "#artifact-viewer:not([hidden]), dialog[open]",
   "d-modal-open": ".modal[style*=\"flex\"], dialog[open]",
   "d-password-modal": "#set-password-modal",
   "d-editions-modal": "#editions-modal:not([style*=\"display: none\"])",
   "d-tmux-blocks": "#launch-modal[style*=\"flex\"] :is(#launch-tmux-slot, #team-tmux-slot)[data-blocks-launch]",
   "d-live-session": "#live-session-view:not([style*=\"display:none\"]):not([style*=\"display: none\"])",
   "d-inbox-item": "#inbox-view[data-phone-item]",
   "d-empty-launch": "#mobile-agent-list .empty-launch",
   "d-queue-folder": "#group-table-view[data-group=\"automations:queue\"]",
   "d-nav-off": "#scheduler-view[data-phone-item]:not([style*=\"display: none\"]), #workflows-view[data-phone-item]:not([style*=\"display: none\"]), #docs-view[data-phone-item]:not([style*=\"display: none\"]), #cost-dashboard-view[data-phone-item]:not([style*=\"display: none\"]), #servers-view[data-phone-item]:not([style*=\"display: none\"])",
   "d-fab-off": "#scheduler-view[data-phone-item]:not([style*=\"display: none\"]), #workflows-view[data-phone-item]:not([style*=\"display: none\"])",
   "d-any-item": ":is(#inbox-view, #scheduler-view, #workflows-view, #docs-view, #cost-dashboard-view, #servers-view)[data-phone-item]:not([style*=\"display: none\"])",
   "d-needs-ledger": ".needs-ledger",
   "d-ledger-tools": ".needs-ledger.nl-tools-open",
   "d-preview-full": ".preview-pane.preview-phone-full",
   "d-tl-find": "#group-table-view .tl-find",
   "d-tl-search": ".tl-phone-head[data-search]"
  }
 },
 {
  "name": "F5",
  "at": ".main-content",
  "roots": null,
  "attrs": [
   "class",
   "hidden"
  ],
  "kids": {},
  "deep": {
   "d-main-strip": ":scope > .leftover-tmux-banner:not([hidden]), :scope > .update-strip:not([hidden])"
  }
 },
 {
  "name": "F7",
  "at": "#group-table-view",
  "roots": null,
  "attrs": [
   "class"
  ],
  "kids": {
   "k-gt-empty": ".empty-state"
  },
  "deep": {
   "d-gt-ledger": ".needs-ledger",
   "d-gt-ledger-rest": ".needs-ledger:not(.nl-tools-open)"
  }
 },
  {
   "name": "F8",
   "at": ".local-auth-banner",
   "roots": null,
   "attrs": [
    "hidden",
    "data-auth-state"
   ],
   "kids": {},
   "deep": {
    "d-auth-nopw": "[data-auth-state=\"nopw\"]:not([hidden])"
   }
  },
  {
   "name": "F9",
   "at": ".sidebar-search",
   "roots": null,
   "attrs": [
    "hidden"
   ],
   "kids": {},
   "deep": {
    "d-search-clear": ".sidebar-search-clear:not([hidden])"
   }
  },
  {
   "name": "F10",
   "at": ".terminal-header",
   "roots": null,
   "attrs": [
    "hidden"
   ],
   "kids": {},
   "deep": {
    "d-phone-details-hidden": "#agent-phone-details[hidden]"
   }
  },
  {
   "name": "F11",
   "at": ".live-pills-stack",
   "roots": null,
   "attrs": [
    "hidden"
   ],
   "kids": {
    "k-unreachable": ".server-unreachable-banner:not([hidden])"
   },
   "deep": {}
  },
  {
   "name": "F12",
   "at": ".command-editor",
   "roots": null,
   "attrs": [
    "class"
   ],
   "kids": {
    "k-attach-btn": ".attach-image-btn"
   },
   "deep": {}
  },
  {
   "name": "F13",
   "at": ".chat-bubble.assistant",
   "roots": "#live-history-messages, #history-messages, .chat-messages",
   "attrs": [
    "class"
   ],
   "kids": {
    "k-msg-time": ".message-time"
   },
   "deep": {}
  }
];
const put = (el, name, words) => { const v = words.join(' '); if (v) { if (el.getAttribute(name) !== v) el.setAttribute(name, v); } else if (el.hasAttribute(name)) el.removeAttribute(name); };
// An editor that owns its DOM (the Markdown viewer's live editing on ProseMirror, any contenteditable) must not get attributes written into it: it sees them as a change, puts its DOM back, and this
// observer wrote them again, without end (v2.1.38, task #25593). Nothing it holds is a list row or a bar.
const FOREIGN = '.amd-pm, [contenteditable]';
const foreign = el => !!el.closest(FOREIGN);
const OWN = new Set(['data-kids', 'data-deep']); // what this module writes: never a reason to flag again
export function flagElement(fam, el) { if (!foreign(el)) flagNames(fam, el); }
// Whether a `:scope > a > b` name can turn for a change at these targets: the chain reads the elements n levels down along a path whose elements match its compounds, so a change turns it only
// on such a path and above its end (at its end too for :empty and position rules, which read the target's own children). A chain with a descendant or sibling step, or a :has, is not narrowed.
const chains = new Map();
const chainOf = sel => {
    let c = chains.get(sel); if (c !== undefined) return c;
    const parts = []; let d = 0, cur = '';
    for (const ch of sel.trim()) { if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--; if (!d && ch === '>') { parts.push(cur.trim()); cur = ''; } else { if (!d && (ch === '~' || ch === '+')) { chains.set(sel, null); return null; } cur += ch; } }
    parts.push(cur.trim());
    c = parts.some(p => !p || /\s/.test(p.replace(/\([^)]*\)|\[[^\]]*\]/g, ''))) ? null : parts; chains.set(sel, c); return c;
};
const nearEnough = (sel, el, targets) => {
    const chain = chainOf(sel);
    if (!targets || !chain || testOf(sel).always) return true; // a :has or a sibling rule reads past its chain
    const pos = testOf(sel).pos;
    return targets.some(t => {
        const path = []; for (let n = t; n && n !== el; n = n.parentElement) path.unshift(n);
        if (!path.length) return t === el; // the element itself: its children came or went
        if (path[0].parentElement !== el || path.length > (pos ? chain.length : chain.length - 1)) return false;
        try { return path.every((n, i) => n.matches(i === chain.length - 1 ? without(chain[i]) : chain[i])); } catch { return true; }
    });
};
// affected(sel), when given, says which selectors a change can have turned; every other name keeps what the element has now (task #27652: a goal row's error line removed
// under .ir-list ran all of F3's 20 descendant searches over the 312-row list, 10 ms at CPU x4, twice on each Goals read)
// change, with affected: the added and removed elements and their targets. A list of 312 goals is searched only where the change can turn a name (task #27988: a refresh that rewrote
// one goal's row ran F3's searches over the whole list, about 4 ms each at CPU x4, every Goals read): a `:scope > a > b` name only for a change no deeper than its chain, and a
// descendant name that cannot hang on position or siblings only in the added nodes when it was off (an addition elsewhere cannot make a match) and not at all when it was on and
// nothing removed was of it (an addition cannot end a match).
function flagNames(fam, el, affected, change) {
    const kids = [], deep = [];
    const had = affected && new Set([...(el.getAttribute('data-kids') || '').split(' '), ...(el.getAttribute('data-deep') || '').split(' ')]);
    for (const f of FAMILIES) {
        if (f !== fam && !el.matches(f.at)) continue; // an element in two families gets both families' names
        for (const [name, sel] of Object.entries(f.kids)) { if (affected && (!affected(sel) || !nearEnough(sel, el, change?.targets))) { if (had.has(name)) kids.push(name); continue; } try { if (el.querySelector(':scope > ' + sel)) kids.push(name); } catch { /* a selector this browser cannot read */ } }
        for (const [name, sel] of Object.entries(f.deep)) {
            if (affected && !affected(sel)) { if (had.has(name)) deep.push(name); continue; }
            const plain = change && !testOf(sel).pos && !testOf(sel).always;
            try {
                if (plain && !had.has(name)) { if (change.added.some(n => n.isConnected && el.contains(n) && (n.matches(sel) || n.querySelector(sel)))) deep.push(name); }
                else if (plain && !change.removed.some(n => testOf(sel).keys.some(k => hits(n, k)))) deep.push(name);
                else if (el.querySelector(sel)) deep.push(name);
            } catch { /* as above */ }
        }
    }
    put(el, 'data-kids', kids); put(el, 'data-deep', deep);
}
// The last compound of each selector, or null when a name can change with no element of it added or removed (:empty, sibling and position rules).
const POSITIONAL = /:empty|:nth|:first|:last|:only|:has|[~+]/;
const lastCompounds = s => { const o = []; let d = 0, cur = ''; for (const c of s + ',') { if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--; if (!d && c === ',') { o.push(cur.trim()); cur = ''; } else if (!d && (c === ' ' || c === '>')) cur = ''; else cur += c; } return o.filter(Boolean); };
const keysOf = fam => { const all = [...Object.values(fam.kids), ...Object.values(fam.deep)]; if (all.some(s => POSITIONAL.test(s))) return null; return all.flatMap(lastCompounds); };
// What can turn one selector's answer under an element when nodes are added or removed at a target: an added or removed node that is or holds its last compound; for :empty and
// position rules also the target itself or a child of it that is that compound without them (a :has or a sibling rule: always).
const without = k => k.replace(/:not\(:empty\)|:empty|:(?:nth-child|nth-of-type|nth-last-child|nth-last-of-type)\([^)]*\)|:(?:first|last|only)-(?:child|of-type)/g, '') || '*';
const tests = new Map();
const testOf = sel => {
    let x = tests.get(sel); if (x) return x;
    const keys = lastCompounds(sel), pos = POSITIONAL.test(sel), always = /:has|[~+]/.test(sel), bases = pos ? keys.map(without) : [];
    x = { keys, pos, always, bases }; tests.set(sel, x); return x;
};
const hits = (n, k) => { try { return n.matches(k) || !!n.querySelector(k); } catch { return true; } };
/** affected(sel) for the changes under one element: the added and removed nodes, and the targets they were added to or removed from. */
function affectedBy(nodes, targets) {
    const memo = new Map();
    return sel => {
        if (memo.has(sel)) return memo.get(sel);
        const { keys, pos, always, bases } = testOf(sel);
        let yes = always || nodes.some(n => keys.some(k => hits(n, k)));
        if (!yes && pos) yes = targets.some(t => bases.some(b => { try { return t.matches(b) || [...t.children].some(c => c.matches(b)); } catch { return true; } }));
        memo.set(sel, yes); return yes;
    };
}
// Selector dependencies are static; share their parsed form across row roots.
const dependencies = new Map(FAMILIES.map(fam => {
    const selectors = [fam.at, ...Object.values(fam.kids), ...Object.values(fam.deep)].join(' ');
    // Escaped or class-attribute selectors keep the conservative full check.
    const classNames = /\\|\[class\b|[^\x00-\x7f]/i.test(selectors) ? null : [...new Set([...selectors.matchAll(/\.([\w-]+)/g)].map(m => m[1]))];
    return [fam, { keys: keysOf(fam), classNames }];
}));
const watched = new Map();
function watchRoot(fam, root) {
    const w = watched.get(fam) || watched.set(fam, new WeakSet()).get(fam); if (w.has(root)) return; w.add(root);
    const { keys, classNames } = dependencies.get(fam);
    new MutationObserver(records => {
        const changes = new Map(); // each element to flag: null (any name can have turned: an attribute) or the added/removed nodes and their targets
        for (const r of records) {
            if (r.type === 'attributes' && OWN.has(r.attributeName)) continue;
            if (r.type === 'attributes' && r.oldValue === r.target.getAttribute(r.attributeName)) continue; // repeated dataset/hidden setters do not change a selector's answer
            if (r.type === 'attributes' && r.attributeName === 'class' && classNames) {
                const before = new Set((r.oldValue || '').split(/\s+/)), after = r.target.classList;
                if (!classNames.some(name => before.has(name) !== after.contains(name))) continue;
            }
            if (keys && r.type === 'childList' && ![...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 && keys.some(k => n.matches(k) || n.querySelector(k)))) continue; // older chat turns cannot change body's names: skip them (task #25535)
            const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
            if (t && foreign(t)) continue;
            const nodes = r.type === 'childList' ? [...r.addedNodes, ...r.removedNodes].filter(n => n.nodeType === 1) : null; // text nodes count only for their parent's :empty (the target)
            for (let a = t && t.closest(fam.at); a; a = a.parentElement && a.parentElement.closest(fam.at)) {
                if (!changes.has(a)) changes.set(a, { nodes: [], added: [], removed: [], targets: [] });
                const c = changes.get(a); if (!c) continue;
                if (!nodes) { changes.set(a, null); continue; }
                c.nodes.push(...nodes); if (t) c.targets.push(t);
                for (const n of r.addedNodes) if (n.nodeType === 1) c.added.push(n);
                for (const n of r.removedNodes) if (n.nodeType === 1) c.removed.push(n);
            }
            // an added node is flagged by the page's own observer below (scan: every family, the whole added tree), not here a second time (task #27105: a Needs you redraw of 230 rows flagged each row twice)
        }
        for (const [a, c] of changes) if (!foreign(a)) flagNames(fam, a, c && affectedBy(c.nodes, c.targets), c);
    }).observe(root, fam.attrs ? { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: fam.attrs } : { childList: true, subtree: true, attributes: true, attributeOldValue: true }); // a page-level family (body) hears only the attributes its selectors read (task #25535)
}
/** Several families can match one element: each has its own names, and an element's two attributes are the union of what its families set (flagNames). Each family watches the element from its root. */
function attach(fam, el) { // scan has flagged it
    if (foreign(el)) return;
    const root = fam.roots ? el.closest(fam.roots) || el.closest("main") || document.body : el; // a page outside the listed roots (Activity) is watched from its main
    if (root) watchRoot(fam, root);
}
// One added tree (task #27105: a Needs you redraw adds about 270 rows at once): each element is flagged once, with every family it is in, and the walks up the page (is it in an editor, which root
// watches it) are made once for the tree when nothing inside it is an editor or a root, as is the case for a list's rows.
const scan = n => {
    if (n.nodeType !== 1 || foreign(n)) return;
    const done = new Set(), plain = !n.querySelector(FOREIGN);
    for (const fam of FAMILIES) {
        const els = [...(n.matches(fam.at) ? [n] : []), ...n.querySelectorAll(fam.at)];
        if (!els.length) continue;
        const shared = fam.roots && !n.querySelector(fam.roots + ', main') ? n.closest(fam.roots) || n.closest('main') || document.body : null;
        if (shared) watchRoot(fam, shared);
        for (const el of els) {
            if (!plain && foreign(el)) continue;
            if (!done.has(el)) { done.add(el); flagNames(fam, el); }
            if (!shared) attach(fam, el);
        }
    }
};
/** Flags nodes now, for a caller that draws rows and then focuses or measures them in the same task (the observers flag in a microtask). */
export const flagNow = n => { if (typeof MutationObserver !== "undefined") scan(n); };
/** Re-flags the elements above n now, for a caller that changes n and then focuses something those names show (the observers flag in a microtask). */
export const flagUp = n => { for (const f of FAMILIES) for (let a = n.closest(f.at); a; a = a.parentElement && a.parentElement.closest(f.at)) flagElement(f, a); };
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) scan(n); }).observe(document.documentElement, { childList: true, subtree: true });
    scan(document.documentElement);
}
