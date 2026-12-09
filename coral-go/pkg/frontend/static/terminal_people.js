// Decorations are browser DOM only; no attribution text enters the PTY stream.
import { importOnce } from './import_once.js';
import { escapeHtml } from './utils.js';
import { loadStyles } from './lazy_styles.js';

export async function decorateInput(terminal, marker, input, server, session) {
    const [{ bylineHtml, personOf, loadPeople }, { hasMultipleWriters, loadWriters }] = await Promise.all([importOnce('./people.js'), importOnce('./agent_writers.js')]);
    await Promise.all([loadPeople(false, server), loadWriters(session, server, true), loadStyles('chat_people.css')]);
    if (!marker || marker.isDisposed) return;
    const decoration = terminal.registerDecoration({ marker, width: terminal.cols, layer: 'top' });
    if (!decoration) { marker.dispose(); return; }
    const at = new Date(input.at), time = Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    let element;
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
        element.innerHTML = `<span class="terminal-person-label">${bylineHtml(person, { withMark: true })}<span>${input.kind === 'pressed' ? 'pressed' : 'typed'}</span><time>${escapeHtml(time)}</time></span>`;
    };
    decoration.onRender(el => { element = el; paint(); });
    document.addEventListener('coral:agent-writers', paint);
    document.addEventListener('coral:people', paint);
    marker.onDispose(() => {
        document.removeEventListener('coral:agent-writers', paint);
        document.removeEventListener('coral:people', paint);
        decoration.dispose();
    });
}
