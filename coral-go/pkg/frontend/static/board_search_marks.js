/** Search text marking is loaded on first use; the startup bar keeps only its state. */
function mark(text) {
    const n = document.createElement('mark'); n.className = 'mb-hit'; n.textContent = text; return n;
}
export function markBoardHits(container, _filters, _list, _index, filtered) {
    const escapeRegex = s => s.replace(/[.*+?^${}()[\]\\|]/g, '\\$&');
    for (const m of container.querySelectorAll('mark.mb-hit')) m.replaceWith(document.createTextNode(m.textContent));
    for (const row of container.querySelectorAll('.mb-message-match, .mb-message-current')) row.classList.remove('mb-message-match', 'mb-message-current');
    const active = filtered && _list.ids.length;
    if (!active) return;
    const ids = new Set(_list.ids.map(String));
    const current = _index >= 0 ? String(_list.ids[_index]) : null;
    const re = _filters.q ? new RegExp(escapeRegex(_filters.q), 'gi') : null;

    for (const row of container.querySelectorAll(':scope > .mb-message[data-message-id], .mb-table .mb-row-reply[data-message-id]')) {
        if (row.matches('.mb-table > .mb-thread-reply')) continue;
        const id = row.dataset.messageId;
        if (!ids.has(id)) continue;
        row.classList.add(id === current ? 'mb-message-current' : 'mb-message-match');
        if (!re) continue;
        const body = row.querySelector('.mb-message-body, .mb-row-reply-words');
        if (!body) continue;
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        const nodes = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
        for (const node of nodes) {
            re.lastIndex = 0;
            if (!re.test(node.nodeValue)) continue;
            const frag = document.createDocumentFragment();
            let last = 0;
            node.nodeValue.replace(re, (hit, at) => { frag.append(node.nodeValue.slice(last, at)); frag.append(mark(hit)); last = at + hit.length; return hit; });
            frag.append(node.nodeValue.slice(last));
            node.replaceWith(frag);
        }
    }
}
