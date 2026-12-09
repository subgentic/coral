// Decorations are browser DOM only; no attribution text enters the PTY stream.
import { importOnce } from './import_once.js';
import { escapeHtml } from './utils.js';
import { loadStyles } from './lazy_styles.js';
import { screenElement } from './xterm_internals.js';

export async function decorateInput(terminal, marker, input, server, session) {
    const [{ bylineHtml, personOf, loadPeople }, { hasMultipleWriters, loadWriters }] = await Promise.all([importOnce('./people.js'), importOnce('./agent_writers.js')]);
    await Promise.all([loadPeople(false, server), loadWriters(session, server, true), loadStyles('chat_people.css')]);
    if (!marker || marker.isDisposed) return;
    const decoration = terminal.registerDecoration({ marker, width: terminal.cols, layer: 'top' });
    if (!decoration) { marker.dispose(); return; }
    const at = new Date(input.at), time = Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    let element, frame;
    const scheduleLayout = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(layout);
    };
    const layout = () => {
        if (!element || element.hidden || marker.isDisposed) return;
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
        const free = Math.max(0, element.clientWidth - occupied * cellWidth - 4);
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
        const person = personOf(input.person, server);
        element.hidden = !hasMultipleWriters(session, server) || !person;
        if (element.hidden) return;
        element.classList.add('terminal-person-rule');
        const viewport = terminal.element.closest('#xterm-container') || terminal.element.parentElement;
        const inset = Math.max(0, terminal.element.getBoundingClientRect().left - viewport.getBoundingClientRect().left);
        element.style.maxWidth = `${Math.max(0, Math.min(terminal.element.clientWidth, viewport.clientWidth - inset))}px`;
        for (let n = 1; n <= 6; n++) element.classList.remove(`terminal-person-${n}`);
        const color = Number(person.color);
        if (Number.isInteger(color) && color >= 1 && color <= 6) element.classList.add(`terminal-person-${color}`);
        element.title = `${person.name || 'Operator'} · ${input.kind === 'pressed' ? 'pressed' : 'typed'} · ${time}`;
        element.setAttribute('aria-label', element.title);
        element.tabIndex = 0;
        element.innerHTML = `<span class="terminal-person-label">${bylineHtml(person, { withMark: true })}<span>${input.kind === 'pressed' ? 'pressed' : 'typed'}</span><time>${escapeHtml(time)}</time></span>`;
        element.firstElementChild.hidden = true;
        scheduleLayout();
    };
    const renderSubscription = terminal.onRender(scheduleLayout);
    const scrollSubscription = terminal.onScroll(scheduleLayout);
    const resizeSubscription = terminal.onResize(paint);
    decoration.onRender(el => { element = el; paint(); });
    document.addEventListener('coral:agent-writers', paint);
    document.addEventListener('coral:people', paint);
    marker.onDispose(() => {
        document.removeEventListener('coral:agent-writers', paint);
        document.removeEventListener('coral:people', paint);
        cancelAnimationFrame(frame);
        renderSubscription.dispose();
        resizeSubscription.dispose();
        scrollSubscription.dispose();
        decoration.dispose();
    });
}
