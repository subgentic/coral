/* The one tiny element builder the dashboard's modules each wrote out again (#11760): `el(tag, cls, text)` makes an element, sets its class and its text (textContent, so markup is shown as text). */
export const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// A row folded to one compact line (task #28842): its details show once the Operator opens it with a Show details button in the meta line.
const opened = new Set(); // board/name/hash of the approvals the Operator opened: a redraw of the row (a poll) keeps each as it was left

/** A closed row is one compact line like every Inbox row (task #28842): the card and Approve and Deny show only once the row is opened, with the Show details button in its meta line. */
export function foldRow(row, msg, host, key) {
    if (row.querySelector('[data-automation-toggle]')) return; // the row library folds every question row; a card drawn later finds its toggle there
    const toggle = el('button', 'btn btn-quiet btn-small autoc-toggle'); toggle.type = 'button'; toggle.setAttribute('data-automation-toggle', '');
    if (!msg.id) msg.id = 'autoc-' + key.replace(/[^a-z0-9]+/gi, '-');
    toggle.setAttribute('aria-controls', msg.id);
    const sync = () => { const on = opened.has(key); row.classList.toggle('autoc-folded', !on); const bar = row.querySelector('.ir-choices > .ir-actions, .ir-side > .ir-actions'), side = row.querySelector('.ir-side'), choices = row.querySelector('.ir-choices'); if (bar && side && choices) (on ? choices : side).append(bar); /* the hover bar (More, Terminal) stays on the closed line, in the side column; opened, it sits with the choices again */ toggle.textContent = on ? 'Hide details' : 'Show details'; toggle.setAttribute('aria-expanded', String(on)); };
    toggle.addEventListener('click', e => { e.stopPropagation(); if (opened.has(key)) opened.delete(key); else opened.add(key); sync(); });
    sync(); host.append(document.createTextNode(' '), toggle);
}

