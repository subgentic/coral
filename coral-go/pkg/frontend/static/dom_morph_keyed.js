// The keyed insert of dom_morph.js (task #26982), loaded with a board: kept off the start path. It registers with dom_morph.js, which hands back its own state and helpers.
import { keyedMorph } from './dom_morph.js';
/* Nodes inserted while some old ones changed too (task #26982: a post arrives while a row is open, and the open row's markup grew its
 * Reply and Copy link and its class mb-open): every old part is found again, in order, by its id (data-message-id, data-key, data-id or
 * id) or else its whole opening tag, so the old nodes stay; the inserted parts are parsed and the changed ones updated in place, their
 * attributes set to the new markup's. False (nothing touched) when an old part is gone or a change cannot be made in place. */
const ID_ATTR = /\s(?:data-message-id|data-key|data-id|id)="[^"]*"/;
/** The node's attributes follow its markup from the old opening tag to the new one. What the page set at run time is kept (task #27039: the
 * glossary's classes glossary-item and glossary-opened and its data-glossary-selection, which says its mouseup listener is on): only an
 * attribute or class the old markup had and the new one has not is removed. */
function syncAttrs(nd, oldTag, newTag, tag) {
    const [was, now] = parseNodes(`${oldTag}</${tag}>${newTag}</${tag}>`);
    if (was?.nodeType !== 1 || now?.nodeType !== 1) return;
    for (const a of was.attributes) if (a.name !== 'class' && !now.hasAttribute(a.name)) nd.removeAttribute(a.name);
    for (const a of now.attributes) if (a.name !== 'class' && nd.getAttribute(a.name) !== a.value) nd.setAttribute(a.name, a.value);
    for (const c of was.classList) if (!now.classList.contains(c)) nd.classList.remove(c);
    for (const c of now.classList) nd.classList.add(c);
}
const [_state, morphStats, ATOMIC, splitTopLevel, parseNodes, mark, morphInto] = keyedMorph(insertKeyed);
function insertKeyed(parent, parts, prev, depth, added) {
    const P = prev.parts, n = P.length, open = p => p.src.slice(0, p.openEnd);
    const key = p => { if (!p.tag) return null; const m = ID_ATTR.exec(open(p)); return m ? `${p.tag} ${m[0]}` : open(p); };
    let k = 0; while (k < n && parts[k].src === P[k].src) k++;
    let j = 0; while (j < n - k && parts[parts.length - 1 - j].src === P[n - 1 - j].src) j++;
    const want = parts.slice(k, parts.length - j), old = P.slice(k, n - j), oldNodes = prev.nodes.slice(k, n - j);
    const at = []; let o = 0;
    for (let i = 0; i < want.length && o < old.length; i++) if (key(want[i]) !== null && key(want[i]) === key(old[o])) at[i] = o++;
    if (o !== old.length) return false;
    for (let i = 0; i < want.length; i++) {
        const w = at[i] === undefined ? null : old[at[i]], nd = w && oldNodes[at[i]];
        if (w && w.src !== want[i].src && !(depth > 0 && nd.nodeType === 1 && !ATOMIC.has(w.tag))) return false;
    }
    const fresh = want.filter((_, i) => at[i] === undefined), parsed = parseNodes(fresh.map(p => p.src).join(''));
    if (parsed.length !== fresh.length) return false;
    const mid = []; let f = 0, placed = 0;
    for (let i = 0; i < want.length; i++) {
        if (at[i] === undefined) {
            const nd = parsed[f++];
            parent.insertBefore(nd, oldNodes[placed] || prev.nodes[n - j] || null);
            mark([nd], added); morphStats.appended++; mid.push(nd); continue;
        }
        const was = old[at[i]], now = want[i], nd = oldNodes[at[i]]; placed++;
        if (was.src === now.src) morphStats.kept++;
        else {
            if (!_state.has(nd)) {
                const oldParts = splitTopLevel(was.src.slice(was.openEnd, was.src.lastIndexOf('</')));
                if (nd.childNodes.length === oldParts.length) _state.set(nd, { parts: oldParts, nodes: [...nd.childNodes] });
            }
            if (open(was) !== open(now)) syncAttrs(nd, open(was), open(now), now.tag);
            morphInto(nd, now.src.slice(now.openEnd, now.src.lastIndexOf('</')), depth - 1, added);
        }
        mid.push(nd);
    }
    morphStats.kept += k + j;
    _state.set(parent, { parts, nodes: [...prev.nodes.slice(0, k), ...mid, ...prev.nodes.slice(n - j)] });
    return true;
}
