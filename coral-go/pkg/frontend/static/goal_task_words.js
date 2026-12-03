// A goal or task named in a row or a table cell is only its number, "#345" / "task #22493"; the whole name is the link's accessible name (task #22609) and, with no preview card, its hover text. A task link whose team
// is given shows the chat's preview card instead of that tooltip (task #23893). One place for the row library's context renderer and every cell.
import { importOnce } from './import_once.js';
export const numbered = (a, kind, id, title, team) => {
    const t = (kind === 'goal' ? '#' : 'task #') + id, full = title ? `${t} ${title}` : t;
    a.classList.add('ir-numbered'); a.textContent = t; a.setAttribute('aria-label', full);
    if (kind === 'task' && team) { Object.assign(a.dataset, { refPreview: '', kind, id: String(id), team: String(team), server: 'local' }); a.removeAttribute('title'); importOnce('./chat_ref_preview.js').catch(() => {}); } // a team key names its computer itself
    else a.title = full;
    return a;
};
