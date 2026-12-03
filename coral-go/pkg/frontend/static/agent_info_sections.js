/* The Info dialog's Skills and Memory rows (#13209, goal #218): pure functions from the routes' answers (loaded-skills, memory, memory/{id}) to lines of text, so a skill's name or a file's text is only ever put in the page as text, and loadAgentSections, which reads the routes and fills two label/value pairs of elements. */
import { setHidden } from './dom_write.js';
import { importOnce } from './import_once.js';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One line per loaded skill: "name v2, loaded 3 times", plus ", removed" or ", newer version approved"; [] when the answer is not a list (the row stays hidden), one line saying none when nothing was loaded. */
export function skillLines(result) {
    if (!result || !Array.isArray(result.skills)) return [];
    if (!result.skills.length) return ['None yet'];
    return result.skills.map(s => `${String(s.name)} v${Number(s.version) || 0}, loaded ${plural(Number(s.loads) || 0, 'time')}${s.status === 'removed' ? ', removed' : s.newer_version ? ', newer version approved' : ''}`);
}

/** One item per memory or instruction file: {id, label: "CLAUDE.md: instructions, project", file: "CLAUDE.md", meta: "Instructions · project"}; a file with a problem has no id (it cannot be opened) and says it. [] when there is no list; one id-less item saying none when there are none. */
export function memoryItems(result) {
    if (!result || !Array.isArray(result.files)) return [];
    if (!result.files.length) return [{ id: '', label: 'None found' }];
    return result.files.map(f => {
        const label = `${String(f.file)}: ${String(f.kind)}, ${String(f.level)}`, meta = `${String(f.kind).replace(/^./, c => c.toUpperCase())} · ${f.level === 'parent' ? 'parent folder' : String(f.level)}`;
        return f.problem ? { id: '', label: `${label} (${String(f.problem)})`, file: String(f.file), meta: `${meta} (${String(f.problem)})` } : { id: String(f.id), label, file: String(f.file), meta };
    });
}

/** What the preview shows for one opened file: its text, with a line when it was cut, a line instead when it is binary or could not be read, a line when it is gone. */
export function memoryText(result) {
    if (!result) return 'This file could not be read.';
    if (result.problem) return `This file cannot be shown (${String(result.problem)}).`;
    if (result.binary) return 'This file is not text.';
    return `${String(result.text ?? '')}${result.truncated ? '\n\n[cut: the file is longer than is shown]' : ''}`;
}

function fillRow(row, nodes) {
    const [label, val] = row.map(id => document.getElementById(id));
    val.replaceChildren(...nodes);
    setHidden(label, false); setHidden(val, false);
}

/** (#13917: the Info tab uses these rows; a file opens in the preview pane, read-only, task #23911.) Reads what the agent loaded (loaded-skills) and its instruction and memory files (memory) and fills `rows` ({skills: [labelId, valueId], memory: [...]}); a row whose answer is missing stays as it is (hidden). `current()` says whether this look is still the newest: every await is followed by it, so an answer for an earlier look (another agent, another computer, a closed dialog) writes nothing. `server` and `sid` were captured by the caller before its first await. A click on a file marks it (aria-pressed) and opens it in the read-only preview (task #23911). */
export async function loadAgentSections({ name, sid, server, current, fetchJson, rows }) {
    const q = `session_id=${encodeURIComponent(sid)}`, base = `/api/sessions/live/${encodeURIComponent(name)}`;
    const [skills, memory] = await Promise.all([fetchJson(server, `${base}/loaded-skills?${q}`), fetchJson(server, `${base}/memory?${q}`)]);
    if (!current()) return;
    const lines = skillLines(skills);
    if (lines.length) fillRow(rows.skills, lines.map(l => Object.assign(document.createElement('div'), { textContent: l })));
    const items = memoryItems(memory);
    if (!items.length) return;
    const buttons = [];
    const nodes = items.map(it => {
        const li = document.createElement('li');
        if (!it.id) { li.textContent = it.file ? `${it.file} · ${it.meta}` : it.label; return li; }
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'info-link info-memory-open', textContent: it.file });
        b.setAttribute('aria-pressed', 'false');
        buttons.push(b);
        b.addEventListener('click', async () => { // listener-ok: a button this tab makes for one file, gone when the rows are filled again
            const load = async () => { const r = await fetchJson(server, `${base}/memory/${encodeURIComponent(it.id)}?${q}`); return { text: memoryText(r), ok: !!r && !r.problem && !r.binary }; };
            (await importOnce('./memory_tab.js')).openMemoryFile(it.label, load, buttons, b);
        });
        li.append(b, Object.assign(document.createElement('span'), { className: 'info-meta', textContent: it.meta }));
        return li;
    });
    document.getElementById('info-memory').replaceChildren(...nodes);
    setHidden(document.getElementById('info-memory-block'), false);
}
