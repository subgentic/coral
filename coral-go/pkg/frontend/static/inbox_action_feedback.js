// Loaded with Inbox rows, never with startup. Keep a pending action through a
// background redraw without touching its authoritative data or permissions.
const pending = new Map();
const keyOf = node => node?.dataset.needsKey || node?.dataset.key;
function paint(node, entry) {
    if (entry.native || !node || node.querySelector(':scope > .inbox-action-status:not(.inbox-action-error)')) return;
    node.style.setProperty('--inbox-action-height', `${node.getBoundingClientRect().height}px`); // the row keeps its height: the words float over it (task #27812)
    node.querySelectorAll(':scope > .inbox-action-error').forEach(n => n.remove());
    node.classList.add('inbox-action-pending');
    node.setAttribute('aria-busy', 'true');
    const status = document.createElement('span'); status.className = 'inbox-action-status';
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    status.textContent = entry.words;
    const controls = [...node.querySelectorAll('button,input')].map(b => [b, b.disabled]);
    controls.forEach(([b]) => { b.disabled = true; });
    node.append(status);
    entry.nodes.push({ node, status, controls });
    if (entry.leaving) node.classList.add('inbox-action-leaving');
}
export function restoreInboxAction(node) { const entry = pending.get(keyOf(node)); if (entry) paint(node, entry); }
export function beginInboxAction(node, words, { leave = true, minDuration = 0, native = false } = {}) {
    const key = keyOf(node);
    if (!node || !key) return { done() {}, fail() {} };
    const active = pending.get(key); if (active) return active.handle;
    const entry = { native, words, nodes: [], leaving: false, began: performance.now() };
    const reset = () => {
        if (pending.get(key) !== entry) return;
        clearTimeout(entry.timer); clearTimeout(entry.finishTimer); pending.delete(key);
        for (const { node, status, controls } of entry.nodes) {
            node.classList.remove('inbox-action-pending', 'inbox-action-leaving'); node.removeAttribute('aria-busy'); node.style.removeProperty('--inbox-action-height'); status.remove();
            controls.forEach(([b, disabled]) => { b.disabled = disabled; });
        }
    };
    entry.handle = {
        done() { const left = minDuration - (performance.now() - entry.began); if (left > 0) { clearTimeout(entry.finishTimer); entry.finishTimer = setTimeout(reset, left); } else reset(); },
        fail(error) { reset(); const live = document.querySelector(`[data-needs-key="${CSS.escape(key)}"],[data-key="${CSS.escape(key)}"]`) || node;
            const status = document.createElement('span'); status.className = 'inbox-action-status inbox-action-error'; status.setAttribute('role', 'alert'); status.textContent = error?.message || 'Not saved. Try again.'; live.append(status);
        },
    };
    pending.set(key, entry); paint(node, entry);
    if (leave) entry.timer = setTimeout(() => { entry.leaving = true; for (const { node } of entry.nodes) node.classList.add('inbox-action-leaving'); }, 180);
    return entry.handle;
}
export function reviewInboxAction(row, words) {
    const node = [...document.querySelectorAll('[data-inbox-review]')].find(n => n.dataset.inboxReview === (row.reviewKey || `${row.team}:${row.id}`));
    return beginInboxAction(node, words);
}

export const askFeedbackKey = a => JSON.stringify([a.server || 'local', a.board || '', a.kind || '', String(a.id)]);
export function askInboxAction(a, words) {
    const node = [...document.querySelectorAll('[data-inbox-ask]')].find(n => n.dataset.inboxAsk === askFeedbackKey(a));
    return beginInboxAction(node, words);
}

// Let the immediate status paint before a warm dialog builds its DOM in this task.
export function paintInboxAction() {
    return new Promise(resolve => {
        let finished = false;
        const done = () => { if (!finished) { finished = true; clearTimeout(timer); resolve(); } };
        const timer = setTimeout(done, 100); // hidden windows may not receive a frame
        requestAnimationFrame(() => setTimeout(done, 0));
    });
}
