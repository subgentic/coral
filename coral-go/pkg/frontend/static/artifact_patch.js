/* A .diff or .patch artifact in the diff viewer (#26349): each file of the patch in the read-only unified merge view the Files panel and the preview pane's Diff use, with their colours.
 * Loaded only for such a file. Agents upload plain 'diff --git' patches, 'git format-patch' mail (its headers and message are shown above the files) and combined diffs of a merge
 * ('diff --cc', '@@@' hunks, a prefix column per parent): the merge view compares two texts, so a combined file is shown as its text. View text returns to the whole file as text. */
import { loadStyles } from './lazy_styles.js';
import { loadCodeMirror } from './vendor_loader.js';
import { getCm, getLangExtension, getLangFromPath, diffMergeView, plainWholeLineMarks, cmHost, cmTheme } from './cm_util.js';

await loadStyles('artifact_patch.css');

const FILE_START = /^diff --(?:git|cc|combined) /;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const COMBINED_HUNK = /^(@{3,}) /;

function pathOf(line, side) { // '--- a/x' -> 'x'; '/dev/null' stays
    let p = line.slice(4).replace(/\t.*$/, '').trim();
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
    return p === '/dev/null' ? p : p.replace(side === 'old' ? /^a\// : /^b\//, '');
}

/** Split a patch into segments: { kind: 'text', lines } (mail headers, a commit message, a signature) and { kind: 'file', header, oldPath, newPath, hunks, combined }.
 *  A hunk is { head, lines }. Returns null when the text holds no file diff at all. */
export function parsePatch(text) {
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const segs = [];
    let file = null, note = null;
    const say = line => { if (!note) { note = { kind: 'text', lines: [] }; segs.push(note); } note.lines.push(line); };
    const open = header => { note = null; file = { kind: 'file', header: header ? [header] : [], oldPath: '', newPath: '', hunks: [], combined: !!header && !header.startsWith('diff --git ') }; segs.push(file); };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (FILE_START.test(line)) {
            open(line);
            const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line) || /^diff --(?:cc|combined) (.+)$/.exec(line);
            if (m) { file.oldPath = m[1]; file.newPath = m[2] || m[1]; }
            continue;
        }
        const plainStart = line.startsWith('--- ') && (lines[i + 1] || '').startsWith('+++ ') && (lines[i + 2] || '').startsWith('@@');
        if (plainStart && (!file || file.hunks.length)) open(null); // a diff with no 'diff --git' line: '---', '+++', then a hunk
        if (file && line.startsWith('@@')) {
            const combined = COMBINED_HUNK.exec(line);
            const m = combined ? null : HUNK.exec(line);
            if (combined || m) {
                const hunk = { head: line, lines: [] };
                file.hunks.push(hunk);
                if (combined) { // a column per parent: consume the lines that carry that many prefix characters
                    file.combined = true;
                    const width = combined[1].length - 1, body = new RegExp(`^[ +-]{${width}}`);
                    // a blank line is a context line whose prefix spaces were stripped (an editor or a mail trimmed them): it stays in the hunk when the hunk goes on after it
                    const goesOn = k => { while (k < lines.length && lines[k] === '') k++; return k < lines.length && body.test(lines[k]) && !FILE_START.test(lines[k]); };
                    while (i + 1 < lines.length) {
                        const next = lines[i + 1];
                        if (next === '' ? goesOn(i + 2) : ((body.test(next) || next.startsWith('\\')) && !FILE_START.test(next))) hunk.lines.push(next === '' ? ' '.repeat(width) : next), i++;
                        else break;
                    }
                } else { // the header's counts say where the hunk ends; a format-patch signature ('-- ') after it is not part of it
                    let old = m[2] === undefined ? 1 : +m[2], neu = m[4] === undefined ? 1 : +m[4];
                    while (i + 1 < lines.length && (old > 0 || neu > 0 || lines[i + 1].startsWith('\\'))) {
                        const next = lines[i + 1], c = next[0];
                        if (c === '\\') { hunk.lines.push(next); i++; continue; }
                        if (c === ' ' || next === '') { old--; neu--; } else if (c === '-') old--; else if (c === '+') neu--; else break;
                        hunk.lines.push(next === '' ? ' ' : next); i++;
                    }
                }
                continue;
            }
        }
        if (file && !file.hunks.length) { // the file's header: index, modes, renames, ---/+++, Binary files … differ
            file.header.push(line);
            if (line.startsWith('--- ')) file.oldPath = pathOf(line, 'old');
            else if (line.startsWith('+++ ')) file.newPath = pathOf(line, 'new');
            continue;
        }
        file = null; say(line);
    }
    return segs.some(s => s.kind === 'file') ? segs : null;
}

/** The two texts the merge view compares, from a two-sided file's hunks; each hunk's '@@' line is on both sides, so it reads as unchanged and marks where the hunk starts. */
export function sidesOf(file) {
    const old = [], neu = [];
    let added = 0, removed = 0;
    for (const h of file.hunks) {
        old.push(h.head); neu.push(h.head);
        for (const l of h.lines) {
            const c = l[0], t = l.slice(1);
            if (c === '\\') continue;
            if (c === '-') { old.push(t); removed++; } else if (c === '+') { neu.push(t); added++; } else { old.push(t); neu.push(t); }
        }
    }
    return { original: old.join('\n') + '\n', content: neu.join('\n') + '\n', added, removed }; // a line end on both: a new file's lines read as added after its '@@' line, not as that line changed
}

/** At most this many files of a patch are drawn as diffs: each is an editor. The files after them are shown as their text, under a note (#26366). */
export const MAX_DIFF_FILES = 200;
const views = []; // the editors on screen: one viewer, so one patch at a time
/** Let go of the drawn patch's editors (a redraw, View text, another file). */
export function dropPatch() { for (const v of views.splice(0)) { try { v.destroy(); } catch { /* already gone */ } } }

const nameOf = f => f.newPath && f.newPath !== '/dev/null' ? f.newPath : (f.oldPath || 'file');
const HEADER_NOTE = /^(?:new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|Binary files)/;

/** Draw `text` into `el` as a patch; false (and nothing drawn) when it holds no file diff. opts: { path, showText() }. */
export async function renderPatch(el, text, { path, showText, isStale = () => false } = {}) {
    const segs = parsePatch(text);
    if (!segs) return false;
    if (!window.CoralCM) await loadCodeMirror();
    if (isStale()) return true;
    const cm = getCm();
    if (!cm) return false;
    const files = segs.filter(s => s.kind === 'file');
    const wrap = document.createElement('div');
    wrap.className = 'artifact-patch';
    const bar = document.createElement('div');
    bar.className = 'artifact-patch-bar';
    bar.innerHTML = `<span class="artifact-patch-count">${files.length} ${files.length === 1 ? 'file' : 'files'}</span><button type="button" class="btn btn-small artifact-patch-text-btn">View text</button>`;
    bar.querySelector('button').addEventListener('click', () => showText?.());
    wrap.append(bar);
    const mounts = [];
    let fileNo = 0;
    for (const seg of segs) {
        if (seg.kind === 'text') {
            if (!seg.lines.some(l => l.trim())) continue;
            const pre = document.createElement('pre');
            pre.className = 'artifact-patch-note';
            pre.textContent = seg.lines.join('\n');
            wrap.append(pre);
            continue;
        }
        if (++fileNo === MAX_DIFF_FILES + 1) {
            const cap = document.createElement('p');
            cap.className = 'artifact-patch-cap';
            cap.textContent = `The first ${MAX_DIFF_FILES} files are shown as diffs. The other ${files.length - MAX_DIFF_FILES} are shown as text.`;
            wrap.append(cap);
        }
        const asText = seg.combined || fileNo > MAX_DIFF_FILES;
        const section = document.createElement('section');
        section.className = 'artifact-patch-file';
        const sides = seg.combined ? null : sidesOf(seg);
        const name = nameOf(seg), renamed = seg.oldPath && seg.newPath && seg.oldPath !== seg.newPath && seg.oldPath !== '/dev/null' && seg.newPath !== '/dev/null';
        const head = document.createElement('div'), label = document.createElement('span'), stat = document.createElement('span');
        head.className = 'artifact-patch-head'; label.className = 'artifact-patch-name'; stat.className = 'artifact-patch-stat';
        label.textContent = renamed ? `${seg.oldPath} \u2192 ${name}` : name;
        if (sides) {
            const add = document.createElement('span'), del = document.createElement('span');
            add.className = 'artifact-patch-add'; add.textContent = `+${sides.added}`;
            del.className = 'artifact-patch-del'; del.textContent = `\u2212${sides.removed}`;
            stat.append(add, ' ', del);
        } else stat.textContent = 'Merge';
        head.append(label, stat); section.append(head);
        const notes = seg.header.filter(l => HEADER_NOTE.test(l));
        if (seg.combined) notes.push('A combined diff of a merge: one column per parent, shown as text.');
        if (notes.length) { const p = document.createElement('p'); p.className = 'artifact-patch-meta'; p.textContent = notes.join(' · '); section.append(p); }
        const body = document.createElement('div');
        body.className = 'artifact-patch-body';
        section.append(body);
        if (asText && seg.hunks.length) {
            const pre = document.createElement('pre');
            pre.className = 'preview-pane-code artifact-patch-raw';
            pre.textContent = seg.hunks.map(h => [h.head, ...h.lines].join('\n')).join('\n');
            body.append(pre);
        } else if (seg.hunks.length) mounts.push({ body, sides, name });
        wrap.append(section);
    }
    dropPatch();
    el.replaceChildren(wrap);
    for (const { body, sides, name } of mounts) {
        const host = cmHost(body);
        const extensions = [
            cm.basicSetup, ...cmTheme(cm),
            cm.EditorView.editable.of(false), cm.EditorState.readOnly.of(true),
            // the editor takes the height of its hunks (the viewer scrolls, not a box in it); a long line scrolls inside the file, not the page; the numbers would count the rebuilt text, not the file's lines, so the '@@' line says where each hunk is
            cm.EditorView.theme({ '.cm-scroller': { overflowX: 'auto', overflowY: 'visible' }, '.cm-gutters': { display: 'none' } }),
            diffMergeView(cm, sides.original, sides.content),
        ];
        const lang = getLangExtension(cm, getLangFromPath(name));
        if (lang) extensions.push(lang);
        const view = new cm.EditorView({ state: cm.EditorState.create({ doc: sides.content, extensions }), parent: host });
        plainWholeLineMarks(view);
        views.push(view);
    }
    return true;
}
