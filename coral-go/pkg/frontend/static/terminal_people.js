// Decorations are browser DOM only; no attribution text enters the PTY stream.
import { isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { screenElement } from './xterm_internals.js';

// A terminal owns one scheduler regardless of its retained marker count.
const terminals = new WeakMap();
function layoutsFor(terminal) {
    if (terminals.has(terminal)) return terminals.get(terminal);
    const entries = new Set();
    let frame = null;
    const schedule = () => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            for (const entry of entries) entry.layout();
        });
    };
    const repaint = () => { for (const entry of entries) entry.paint(); };
    const subscriptions = [terminal.onRender(schedule), terminal.onScroll(schedule), terminal.onResize(repaint)];
    document.addEventListener('coral:agent-writers', repaint);
    document.addEventListener('coral:people', repaint);
    const owner = { entries, schedule, remove(entry) {
        entries.delete(entry);
        if (entries.size) return;
        cancelAnimationFrame(frame);
        for (const subscription of subscriptions) subscription.dispose();
        document.removeEventListener('coral:agent-writers', repaint);
        document.removeEventListener('coral:people', repaint);
        terminals.delete(terminal);
    } };
    terminals.set(terminal, owner);
    return owner;
}

export async function decorateInput(terminal, marker, input, server, session) {
    const [{ inlinePerson, bylineNode, personOf, loadPeople }, { hasMultipleWriters, loadWriters, noteWriter, writersNeeded }] = await Promise.all([importOnce('./people.js'), importOnce('./agent_writers.js')]);
    const inline = inlinePerson(input, server);
    const cloud = isCloud();
    if (cloud) {
        await Promise.all([loadStyles('people.css'), loadStyles('chat_people.css')]);
    } else {
        noteWriter(session, server, input.person);
        // Read only once someone other than this computer's own person typed here (task #25446); the marks drawn before then paint when the writers arrive (coral:agent-writers).
        if (inline || writersNeeded(session, server)) await Promise.all([loadPeople(false, server), loadWriters(session, server, true), loadStyles('chat_people.css')]);
    }
    if (!marker || marker.isDisposed) return;
    const decoration = terminal.registerDecoration({ marker, width: terminal.cols, layer: 'top' });
    if (!decoration) { marker.dispose(); return; }
    const at = new Date(input.at), time = Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    let element;
    const owner = layoutsFor(terminal);
    const layout = () => {
        if (!element?.isConnected || element.hidden || marker.isDisposed) return;
        const label = element.firstElementChild;
        const screen = screenElement(terminal);
        if (!label || !screen) return;
        if (!screen.clientWidth || !screen.clientHeight) { label.hidden = true; return; }
        const cellWidth = screen.clientWidth / terminal.cols;
        const rowHeight = screen.clientHeight / terminal.rows;
        label.style.height = `${rowHeight}px`;
        label.style.fontSize = `${Math.min(12, rowHeight - 1)}px`;
        label.style.lineHeight = `${rowHeight}px`;
        label.hidden = false;
        const bounds = label.getBoundingClientRect(), grid = screen.getBoundingClientRect();
        const cellHeight = screen.clientHeight / terminal.rows;
        const first = Math.max(0, Math.floor((bounds.top - grid.top) / cellHeight));
        const last = Math.min(terminal.rows - 1, Math.ceil((bounds.bottom - grid.top) / cellHeight) - 1);
        let occupied = 0;
        for (let y = first; y <= last; y++) {
            const row = terminal.buffer.active.getLine(terminal.buffer.active.viewportY + y);
            for (let col = 0; row && col < terminal.cols; col++) {
                const cell = row.getCell(col);
                if (cell?.getChars().trim()) occupied = Math.max(occupied, col + Math.max(1, cell.getWidth()));
            }
        }
        // A full-width phone terminal can reach the viewport edge. Keep the
        // attribution clear of that clipping edge without moving it over cells.
        const edgeInset = Math.max(0, element.getBoundingClientRect().right - (innerWidth - 2));
        label.style.right = `${edgeInset}px`;
        const free = Math.max(0, element.clientWidth - edgeInset - occupied * cellWidth - 4);
        label.hidden = false;
        label.style.width = 'max-content';
        label.style.maxWidth = 'none';
        label.classList.remove('terminal-person-initials');
        if (label.getBoundingClientRect().width > free) label.classList.add('terminal-person-initials');
        // A full row has no safe label space. Keep the colored rule and its
        // accessible person tooltip rather than painting over terminal cells.
        label.hidden = label.getBoundingClientRect().width > free || free < 16;
    };
    const paint = () => {
        if (!element || marker.isDisposed) return;
        const person = cloud ? inline : personOf(input.person, server) || inline;
        element.hidden = (!cloud && !inline && !hasMultipleWriters(session, server)) || !person;
        if (element.hidden) return;
        element.classList.add('terminal-person-rule');
        const viewport = terminal.element.closest('#xterm-container') || terminal.element.parentElement;
        const inset = Math.max(0, terminal.element.getBoundingClientRect().left - viewport.getBoundingClientRect().left);
        element.style.maxWidth = `${Math.max(0, Math.min(terminal.element.clientWidth, viewport.clientWidth - inset))}px`;
        for (let n = 1; n <= 6; n++) element.classList.remove(`terminal-person-${n}`);
        const color = Number(person.color);
        if (Number.isInteger(color) && color >= 1 && color <= 6) element.classList.add(`terminal-person-${color}`);
        element.title = `${person.name || 'Operator'}${person.unverified ? ' · Unverified name' : ''}${person.account ? ' · Account: ' + person.account : ''} · ${person.via} · ${input.kind === 'pressed' ? 'pressed' : 'typed'} · ${time}`;
        element.setAttribute('aria-label', element.title);
        element.tabIndex = 0;
        const label = document.createElement('span');
        label.className = 'terminal-person-label';
        const action = document.createElement('span'), stamp = document.createElement('time');
        action.textContent = input.kind === 'pressed' ? 'pressed' : 'typed';
        stamp.textContent = time;
        label.append(bylineNode(person, { here: false }), action, stamp);
        label.hidden = true;
        element.replaceChildren(label);
        owner.schedule();
    };
    const entry = { layout, paint };
    owner.entries.add(entry);
    decoration.onRender(el => { element = el; paint(); });
    marker.onDispose(() => {
        owner.remove(entry);
        decoration.dispose();
    });
}
