/** The replies to an open message, read inside it (mock v4: the sender's circle, name and time, then the words): built from the reply rows in the list, which the Table view does not draw. */
const pending = new WeakSet(), batches = new WeakMap();
function batchRows(box) {
    if (!box) return [];
    if (!batches.has(box)) { batches.set(box, box.querySelectorAll(':scope > .mb-message')); queueMicrotask(() => batches.delete(box)); }
    return batches.get(box);
}
function refreshSearch(box) {
    if (!box || pending.has(box)) return;
    pending.add(box);
    queueMicrotask(() => { pending.delete(box); box._mbHighlight?.(); });
}
export function fillReplies(row, replies, all = batchRows(row.parentElement), depth = 0) {
    const holder = row.querySelector(':scope > .mb-row-replies');
    if (!holder || depth >= 8) return;
    const kids = replies ?? (row.parentElement ? row.parentElement.querySelectorAll(`:scope > .mb-message[data-reply-to="${CSS.escape(row.dataset.messageId)}"]`) : []);
    holder.replaceChildren();
    holder.hidden = !kids.length;
    for (const kid of kids) {
        const item = document.createElement('div');
        item.className = 'mb-row-reply'; item.dataset.messageId = kid.dataset.messageId;
        const who = kid.querySelector('.mb-row-who')?.textContent?.trim() || 'sender';
        const header = document.createElement('div'); header.className = 'mb-row-reply-header';
        const author = document.createElement('b'); author.textContent = who;
        const time = document.createElement('span'); time.className = 'mb-row-reply-time';
        time.textContent = kid.querySelector('.mb-row-toggle time')?.textContent || '';
        const face = kid.querySelector('.mb-row-avatar')?.cloneNode(true); // the reply's sender as the row draws them: the circle, the name in bold, the time (mock v4); the reply is read here, not as a row of its own
        header.append(...(face ? [face] : []), author, time); item.append(header);
        const words = document.createElement('div'); words.className = 'mb-row-reply-words';
        const sourceBody = kid.querySelector('.mb-message-body');
        if (sourceBody) {
            words.append(...Array.from(sourceBody.childNodes, child => child.cloneNode(true)));
            // The body clone is displayed beside the actual reply; duplicate IDs would break its references.
            for (const el of words.querySelectorAll('[id]')) el.removeAttribute('id');
        }
        item.append(words);
        if (words.textContent.trim().length > 220) {
            words.classList.add('is-clamped');
            const more = document.createElement('button');
            more.type = 'button'; more.className = 'mb-row-reply-more'; more.textContent = 'Show more';
            more.setAttribute('aria-expanded', 'false');
            more.addEventListener('click', () => {
                const expanded = item.classList.toggle('is-expanded');
                words.classList.toggle('is-clamped', !expanded);
                more.textContent = expanded ? 'Show less' : 'Show more';
                more.setAttribute('aria-expanded', String(expanded));
            });
            item.append(more);
        }
        const descendants = [...(all || [])].filter(n => n.dataset.replyTo === kid.dataset.messageId);
        if (descendants.length) { const sub = document.createElement('div'); sub.className = 'mb-row-replies'; item.append(sub); fillReplies(item, descendants, all, depth + 1); }
        holder.append(item);
    }
    refreshSearch(row.closest('.mb-messages-scroll, .board-chat-messages'));
}
