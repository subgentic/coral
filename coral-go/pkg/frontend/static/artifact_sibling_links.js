/* Relative Markdown references open only a uniquely named artifact of this team. */
import { serverFetch } from './server_base.js';
export async function linkSiblings(root, { server, board, filename, open }) {
    const refs = [...root.querySelectorAll('a[data-file-ref-raw]')];
    const plain = a => { const path = a.getAttribute('data-file-ref-raw'), span = document.createElement('span'); span.className = 'blocked-link'; span.title = `Link not opened: ${path}`; span.textContent = a.textContent === path ? path : `${a.textContent} (${path})`; a.replaceWith(span); };
    if (!refs.length) return;
    if (!board) { refs.forEach(plain); return; }
    let rows = [], cursor = '';
    try {
        for (let page = 0; page < 4; page++) {
            const q = new URLSearchParams({ team: board, limit: '200', ...(cursor ? { cursor } : {}) });
            const r = await serverFetch(server, `/api/team-artifacts?${q}`); if (!r.ok) throw new Error('Files unavailable');
            const data = await r.json(); rows.push(...(data.artifacts || [])); cursor = data.next_cursor || ''; if (!cursor) break;
        }
    } catch { refs.forEach(plain); return; }
    if (!root.isConnected) return;
    if (cursor) { refs.forEach(plain); return; } // An incomplete list cannot establish a unique name.
    for (const a of refs) {
        const raw = a.getAttribute('data-file-ref-raw');
        if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(raw) || raw.includes('..') || /[?#]/.test(raw)) { plain(a); continue; }
        const prefix = String(filename || '').replace(/[^/]*$/, ''), name = prefix + raw.replace(/^\.\//, '');
        const matches = rows.filter(r => (r.name || r.filename) === name);
        const ids = new Set(matches.map(r => r.file_id || r.series_id || r.id));
        if (!matches.length || ids.size !== 1) { plain(a); continue; }
        const row = matches.sort((a,b) => (b.version || 0) - (a.version || 0))[0], hex = row.hex || String(row.uri || '').split('/').at(-1) || row.id;
        if (!/^[0-9a-f]{64}$/.test(hex)) { plain(a); continue; }
        a.removeAttribute('data-file-ref-raw'); a.href = `coral://artifacts/${hex}`;
        a.addEventListener('click', e => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); e.stopPropagation(); open(hex, row.name || row.filename); });
    }
}
