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
 }
];
const put = (el, name, words) => { const v = words.join(' '); if (v) { if (el.getAttribute(name) !== v) el.setAttribute(name, v); } else if (el.hasAttribute(name)) el.removeAttribute(name); };
export function flagElement(fam, el) {
    const kids = [], deep = [];
    for (const f of FAMILIES) {
        if (f !== fam && !el.matches(f.at)) continue; // an element in two families gets both families' names
        for (const [name, sel] of Object.entries(f.kids)) { try { if (el.querySelector(':scope > ' + sel)) kids.push(name); } catch { /* a selector this browser cannot read */ } }
        for (const [name, sel] of Object.entries(f.deep)) { try { if (el.querySelector(sel)) deep.push(name); } catch { /* as above */ } }
    }
    put(el, 'data-kids', kids); put(el, 'data-deep', deep);
}
const flagTree = (fam, n) => { if (n.nodeType !== 1) return; if (n.matches(fam.at)) flagElement(fam, n); for (const el of n.querySelectorAll(fam.at)) flagElement(fam, el); };
const watched = new Map();
function watchRoot(fam, root) {
    const w = watched.get(fam) || watched.set(fam, new WeakSet()).get(fam); if (w.has(root)) return; w.add(root);
    new MutationObserver(records => {
        const seen = new Set();
        for (const r of records) {
            const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
            for (let a = t && t.closest(fam.at); a && !seen.has(a); a = a.parentElement && a.parentElement.closest(fam.at)) { seen.add(a); flagElement(fam, a); }
            if (r.type === 'childList') for (const n of r.addedNodes) flagTree(fam, n);
        }
    }).observe(root, { childList: true, subtree: true, attributes: true });
}
/** Several families can match one element: each has its own names, and an element's two attributes are the union of what its families set. */
function attach(fam, el) {
    flagElement(fam, el);
    const root = fam.roots ? el.closest(fam.roots) || el.closest("main") || document.body : el; // a page outside the listed roots (Activity) is watched from its main
    if (root) watchRoot(fam, root);
}
const scan = n => { if (n.nodeType !== 1) return; for (const fam of FAMILIES) { if (n.matches(fam.at)) attach(fam, n); for (const el of n.querySelectorAll(fam.at)) attach(fam, el); } };
/** Flags nodes now, for a caller that draws rows and then focuses or measures them in the same task (the observers flag in a microtask). */
export const flagNow = n => { if (typeof MutationObserver !== "undefined") scan(n); };
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) scan(n); }).observe(document.documentElement, { childList: true, subtree: true });
    scan(document.documentElement);
}
