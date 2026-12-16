import { browserLocal } from './safe_storage.js';
import { importOnce } from './import_once.js';
/* The review dialog's version changes view (task #23425, the Operator-approved mock of task #23417): under the header, a Version picker, File / Changes, the earlier version to compare with, and what changed in the
 * text or Markdown source of the file since it: old and new line numbers, + and − signs, counts computed from the diff (never the uploader's own words). Every file opens on File, a resubmission too; Changes, against the
 * version before it, only when the person picks it, and their last pick wins on every open (task #23889, the Operator). An older version says so, turns the review decisions off and offers Go to latest (vN), task #26267; the baseline never changes the version being reviewed. A file with no text, an equal text, a
 * missing earlier version and a text too long to compare each say so in words. All text is set with textContent. The list is the one GET /api/artifacts/{digest}/versions the version bar already read:
 * nothing is written here. Loaded lazily by the viewer. */
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';
import { serverUrl, artifactPath } from './server_base.js';
const { safeVersionRows, readTextBounded, COMPARE_MAX_BYTES } = await importOnce('./version_safety.js');
const { diffLines, whenOf } = await importOnce('./artifact_versions.js');
await loadStyles('artifact_version_changes.css');

const TEXTY = /^(text\/|application\/(json|xml|yaml|x-yaml|toml)|application\/.*\+(json|xml))/i;
const TEXT_NAME = /\.(md|markdown|mdown|txt|json|ya?ml|toml|csv|log|xml|html?|css|js|mjs|ts|py|go|sh|rs)$/i;
const MAX_BYTES = COMPARE_MAX_BYTES; // a longer text is explained and downloaded, never compared in the page
const CONTEXT = 3;

const isText = row => TEXTY.test(row.media_type || '') || (!row.media_type && TEXT_NAME.test(row.name || '')) || (!/^(image|video|audio)\//i.test(row.media_type || '') && TEXT_NAME.test(row.name || ''));
const isHtml = row => /^(text\/html|application\/xhtml)/i.test(row.media_type || '') || /\.html?$/i.test(row.name || ''); // a page is read rendered, never as a diff of its markup (#23863)
const diffable = row => !isHtml(row); // only a page is left out: an image or other no-text file keeps its explained Changes state (the approved mock of task #23417)
const btn = (cls, text) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; return b; };

/** The diff of `lines` ({ t, text }) as numbered rows in groups of changes with their unchanged context: { node, added, removed, changes }. Pure: no page state. */
export function buildDiff(lines) {
    const keep = new Array(lines.length).fill(false);
    lines.forEach((l, i) => { if (l.t !== 'same') for (let k = Math.max(0, i - CONTEXT); k <= Math.min(lines.length - 1, i + CONTEXT); k++) keep[k] = true; });
    for (let i = 0; i < lines.length;) { // a run of one or two unchanged lines costs as much as its note: shown
        if (keep[i]) { i++; continue; }
        let j = i; while (j < lines.length && !keep[j]) j++;
        if (j - i < 3 && i > 0 && j < lines.length) for (let k = i; k < j; k++) keep[k] = true;
        i = j;
    }
    const numbers = []; let o = 0, n = 0;
    for (const l of lines) { numbers.push([l.t === 'add' ? 0 : ++o, l.t === 'del' ? 0 : ++n]); }
    const box = el('div', 'vc-diff'); let added = 0, removed = 0, changes = 0, skipped = 0, group = false;
    const gap = k => el('div', 'vc-hunk', `${k} unchanged ${k === 1 ? 'line' : 'lines'}`);
    lines.forEach((l, i) => {
        if (l.t === 'add') added++; else if (l.t === 'del') removed++;
        if (!keep[i]) { skipped++; group = false; return; }
        if (skipped) { box.append(gap(skipped)); skipped = 0; }
        if (!group) {
            group = true; changes++;
            let end = i; while (end + 1 < lines.length && keep[end + 1]) end++;
            const news = numbers.slice(i, end + 1).map(x => x[1]).filter(Boolean), olds = numbers.slice(i, end + 1).map(x => x[0]).filter(Boolean);
            const span = news.length ? news : olds;
            if (i === 0 || box.childNodes.length === 0) box.append(el('div', 'vc-hunk', span.length > 1 ? `Lines ${span[0]}–${span[span.length - 1]}` : `Line ${span[0]}`));
        }
        const row = el('div', 'vc-line' + (l.t === 'add' ? ' vc-added' : l.t === 'del' ? ' vc-removed' : ''));
        const num = v => { const s = el('span', 'vc-num', v ? String(v) : ''); s.setAttribute('aria-hidden', 'true'); return s; };
        const sign = el('span', 'vc-sign', l.t === 'add' ? '+' : l.t === 'del' ? '−' : ''); sign.setAttribute('aria-hidden', 'true');
        if (l.t !== 'same') row.append(el('span', 'sr-only', l.t === 'add' ? 'Added: ' : 'Removed: '));
        row.append(num(numbers[i][0]), num(numbers[i][1]), sign, el('span', 'vc-code', l.text));
        box.append(row);
    });
    if (skipped) box.append(gap(skipped));
    // the number of groups of changes: a group is a run of changed lines with their context, apart from the next by an unchanged gap
    changes = 0; let inGroup = false;
    lines.forEach((l, i) => { if (l.t !== 'same' && !inGroup) { changes++; inGroup = true; } else if (l.t === 'same' && !keep[i]) inGroup = false; });
    return { node: box, added, removed, changes };
}

/** attachVersionChanges(dialog, hooks): hooks.rows() the versions oldest first (null for one), hooks.hex() the shown version's digest, hooks.server(), hooks.show(row) opens a version, hooks.body() the document's element,
 *  hooks.reload(keep) draws the shown version's file again. Returns { sync, close }. */
export function attachVersionChanges(dialog, hooks) {
    const mark = (n, on) => { if (dialog.layoutMark) dialog.layoutMark(n, on); else if (n.startsWith('data-')) { if (on) dialog.setAttribute(n, n === 'data-review-pending' ? '1' : ''); else dialog.removeAttribute(n); } else dialog.classList.toggle(n, !!on); }; // a shape mark: the viewer holds it while the window opens (task #26939)
    const toolbar = el('section', 'vc-toolbar'); toolbar.hidden = true; toolbar.setAttribute('aria-label', 'Version and changes');
    const versionSelect = el('select', 'vc-version'); versionSelect.setAttribute('aria-label', 'Version to view');
    const versionLabel = el('label', 'vc-field'); const chipFace = el('span', 'vc-chipface'); chipFace.setAttribute('aria-hidden', 'true'); // a phone draws the picker as a small 'v3' chip with the select laid over it (task #26218)
    versionLabel.append(el('span', 'vc-label', 'Version'), versionSelect, chipFace);
    const fileBtn = btn('vc-file', 'File'), changesBtn = btn('vc-changes', 'Changes');
    const seg = el('div', 'vc-switch'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'File view'); seg.append(fileBtn, changesBtn);
    const older = el('div', 'vc-older'); older.hidden = true; older.setAttribute('role', 'status');
    const olderText = el('span', 'vc-older-text'), latestBtn = btn('vc-latest', ''); older.append(olderText, latestBtn);
    const baseline = el('div', 'vc-baseline'); baseline.hidden = true;
    const compareSelect = el('select', 'vc-compare'); compareSelect.setAttribute('aria-label', 'Earlier version to compare');
    const compareLabel = el('label', 'vc-field'); compareLabel.append(el('span', 'vc-label', 'Compare with'), compareSelect);
    const stats = el('div', 'vc-stats'), plus = el('span', 'vc-plus'), minus = el('span', 'vc-minus'), count = el('span', 'vc-count');
    stats.append(plus, minus, count); baseline.append(compareLabel, stats);
    const live = el('div', 'sr-only vc-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    const status = el('span', 'vc-status'); // a phone: the review's status is on this row, before the version chip (task #26218)
    const main = el('div', 'vc-main'); main.append(status, versionLabel, seg);
    toolbar.append(main, older, baseline);
    dialog.append(live); // at the dialog's end, as the version bar's own: the comments' live region stays the first one in the dialog
    (dialog.querySelector('.artifact-review') || dialog.querySelector('.artifact-viewer-header')).after(toolbar);
    const VIEW_KEY = 'coral.review.view'; // the person's last choice, File or Changes, wins on every open; a person who never chose sees File (task #23889; the memory is #23845's)
    const chosen = () => { const v = browserLocal.get(VIEW_KEY); return v === 'file' || v === 'changes' ? v : ''; };
    const choose = mode => { browserLocal.set(VIEW_KEY, mode); /* a blocked store keeps the choice for this open only */ };
    let flip = false;
    const say = msg => { flip = !flip; live.textContent = msg + (flip ? '' : ' '); };

    const st = { series: '', reviewSeries: '', mode: 'file', baseline: 0, baselineFor: '', gen: 0, abort: null, refocus: '', drawn: '', pendingDraw: false };
    const list = () => { const rows = safeVersionRows(hooks.rows()); return rows.length ? rows : null; }; // a row with an odd digest is skipped, never built into a path
    const shownRow = rows => rows.find(r => r.digest === hooks.hex()) || null;
    const optionsKey = rows => JSON.stringify(rows.map(r => [r.digest, r.version, r.is_latest, r.at]));

    function fill(select, rows, label) {
        const key = optionsKey(rows) + String(label);
        if (select.dataset.key === key) return;
        select.dataset.key = key; select.replaceChildren(...rows.map(label));
    }
    const word = (r, latest) => [`v${r.version}`, latest ? 'Latest' : '', whenOf(r.at).label].filter(Boolean).join(' · ');

    function paintStatic(rows, shown, latest) {
        const isOlder = shown !== latest;
        fill(versionSelect, rows.slice().reverse(), r => { const o = el('option', '', word(r, r === latest)); o.value = String(r.version); return o; });
        versionSelect.value = String(shown.version); chipFace.textContent = `v${shown.version}`;
        fileBtn.setAttribute('aria-pressed', String(st.mode === 'file')); changesBtn.setAttribute('aria-pressed', String(st.mode === 'changes'));
        older.hidden = !isOlder;
        if (isOlder) { olderText.textContent = `Viewing v${shown.version}. Review decisions apply to the latest version.`; latestBtn.textContent = `Go to latest (v${latest.version})`; }
        const earlier = rows.filter(r => r.version < shown.version);
        baseline.hidden = st.mode !== 'changes' || !earlier.length;
        if (earlier.length) {
            if (st.baselineFor !== shown.digest || !earlier.some(r => r.version === st.baseline)) { st.baselineFor = shown.digest; st.baseline = earlier[earlier.length - 1].version; }
            fill(compareSelect, earlier.slice().reverse(), r => { const o = el('option', '', `v${r.version} · ${whenOf(r.at).label}`); o.value = String(r.version); return o; });
            compareSelect.value = String(st.baseline);
        }
        const was = dialog.dataset.vcOlder; dialog.dataset.vcOlder = isOlder ? '1' : ''; if (!isOlder) delete dialog.dataset.vcOlder;
        if (!!was !== isOlder) dialog.dispatchEvent(new CustomEvent('av-hold')); // the review's decisions follow: off on an older version
    }

    /** The toolbar follows the open file: shown for a review that waits on the person, with the version list the bar read (one version when the file is in no series). */
    function sync(settled = false) {
        const hex = hooks.hex();
        const review = dialog.hasAttribute('data-review-pending');
        if (!hex || dialog.hidden) { off(); return; }
        const read = list();
        const rows = read || [{ digest: hex, version: Number(dialog.dataset.shownVersion) || 1, is_latest: true, at: '', name: hooks.name?.() || '', media_type: hooks.mediaType?.() || '' }];
        const shown = shownRow(rows), latest = rows[rows.length - 1];
        const key = rows[0].digest;
        if (review) st.reviewSeries = key; // an older version of a file whose newest waits on the person has no review of its own (it was settled when the next came): the picker stays for the whole series
        if (!shown || (!review && (st.reviewSeries !== key || shown === latest))) { if (settled || toolbar.hidden || !shown) off(); return; } // only a review that has answered, not the quiet clear before it, takes the picker away; the newest version with no review waiting is a settled one (approved), not an older version
        const can = diffable(shown); // an HTML page (or any file the text diff cannot show) opens rendered and offers no Changes or Compare: a remembered Changes does not apply to it (#23863)
        if (st.series !== key) { st.series = key; const pick = chosen(); st.mode = pick === 'changes' && rows.length > 1 ? 'changes' : 'file'; st.drawn = ''; }
        if (!can && st.mode !== 'file') { st.mode = 'file'; st.drawn = ''; } seg.hidden = !can;
        toolbar.hidden = false; mark('vc-on', true); mark('av-keep-wide', true); // the dialog keeps the review shell's width (the phone's full screen) from one version to the next
        if (!review) { // an older version has no review of its own: its shell is still the review's, with the decisions in place and off
            mark('data-review-pending', true);
            if (!dialog.hasAttribute('data-document-review')) { mark('data-document-review', true); dialog.dispatchEvent(new Event('av-review-layout')); } // the comments column and the header's decisions are the review's, as on the latest version
            for (const b of dialog.querySelectorAll('.artifact-review-approve, .artifact-review-changes')) b.hidden = false;
            const chip = dialog.querySelector('.artifact-review-state'); if (chip) { chip.textContent = 'Older version'; chip.hidden = false; }
        }
        paintStatic(rows, shown, latest);
        toolbar.classList.toggle('vc-single', !read); // one version: a phone draws no version chip and no File | Changes
        { const chip = dialog.querySelector('.artifact-review-state'), said = chip && !chip.hidden ? chip.textContent.trim() : ''; status.textContent = said === 'Waiting for your review' ? 'For review' : said; status.hidden = !said; }
        if (st.refocus) { toolbar.querySelector('.' + st.refocus)?.focus(); st.refocus = ''; }
        draw(rows, shown);
    }
    function off() {
        if (toolbar.hidden && !dialog.classList.contains('vc-on')) return;
        st.gen++; st.abort?.abort(); toolbar.hidden = true; mark('vc-on', false); mark('av-keep-wide', false); st.drawn = ''; // the series and its mode are kept: the review reopens (and clears) on each version switch
        const was = dialog.dataset.vcOlder; delete dialog.dataset.vcOlder; if (was) dialog.dispatchEvent(new CustomEvent('av-hold'));
    }

    // ── what the body shows
    const host = () => { let h = hooks.body().querySelector('.vc-host'); if (!h) { h = el('div', 'vc-host'); hooks.body().replaceChildren(h); } return h; };
    const state = (title, text, ...actions) => { const box = el('div', 'vc-state'); const h = el('h2', '', title); h.tabIndex = -1; box.append(h, el('p', '', text)); if (actions.length) { const a = el('div', 'vc-actions'); a.append(...actions); box.append(a); } return box; };
    const goFile = () => { st.mode = 'file'; choose('file'); st.refocus = 'vc-file'; sync(); };
    function draw(rows, shown) {
        const bodyEl = hooks.body();
        if (st.mode === 'file') { // the viewer's own rendering of the file: back from a diff it is drawn again
            if (bodyEl.querySelector('.vc-host')) { st.drawn = ''; st.abort?.abort(); hooks.reload(); }
            return;
        }
        if (dialog.dataset.contentPending) return; // the file is still drawing: the changes follow it
        const base = rows.find(r => r.version === st.baseline && r.version < shown.version); // the first version has none before it: the baseline kept from another version is not its own
        const key = [shown.digest, base?.digest || '', st.mode].join('|');
        if (st.drawn === key && bodyEl.querySelector('.vc-host')) return;
        st.drawn = key;
        st.abort?.abort(); st.abort = new AbortController();
        const gen = ++st.gen, signal = st.abort.signal;
        const h = host(); h.replaceChildren(el('p', 'vc-loading', 'Loading the changes…'));
        if (!base) { h.replaceChildren(state('This is the first version', 'There is no earlier version to compare.', Object.assign(btn('vc-view-file', 'View file'), {}))); h.querySelector('.vc-view-file').addEventListener('click', goFile); plus.textContent = minus.textContent = count.textContent = ''; return; }
        if (!isText(shown) || !isText(base)) {
            plus.textContent = minus.textContent = count.textContent = '';
            const view = btn('vc-view-selected', 'View selected version'); view.addEventListener('click', goFile);
            h.replaceChildren(state('No text comparison for this file', `${shown.name || 'This file'} · v${base.version} → v${shown.version}. No added or removed lines are available.`, view)); return;
        }
        if ((shown.size || 0) > MAX_BYTES || (base.size || 0) > MAX_BYTES) { tooLong(h, shown, base); return; }
        const fetchText = async r => { const res = await fetch(serverUrl(artifactPath(r.digest), hooks.server()), { signal }); if (!res.ok) throw new Error(`HTTP ${res.status}`); const t = await readTextBounded(res, MAX_BYTES); if (t === null) throw Object.assign(new Error('too long'), { tooLong: true }); return t; }; // a row with no size is read only up to the limit
        Promise.all([fetchText(base), fetchText(shown)]).then(([a, b]) => {
            if (gen !== st.gen || st.mode !== 'changes') return;
            const lines = diffLines(a, b);
            if (!lines) { tooLong(h, shown, base); return; }
            const out = buildDiff(lines);
            plus.textContent = `+${out.added} added`; minus.textContent = `−${out.removed} removed`; count.textContent = `${out.changes} ${out.changes === 1 ? 'change' : 'changes'}`;
            const note = el('p', 'vc-note', 'Old line numbers are on the left; new line numbers are on the right. + added · − removed.');
            if (!out.added && !out.removed) { plus.textContent = minus.textContent = count.textContent = ''; h.replaceChildren(state('No text changes', `v${shown.version} has the same text as v${base.version}.`)); say(`No text changes since v${base.version}`); return; }
            const head = el('p', 'vc-changehead', `${shown.name || 'File'} · v${base.version} → v${shown.version} · ${/\.(md|markdown|mdown)$/i.test(shown.name || '') ? 'Markdown source' : 'Text'}`); head.tabIndex = -1;
            h.replaceChildren(head, out.node, note);
            say(`Changes since v${base.version}: ${out.added} added, ${out.removed} removed`);
        }).catch(e => {
            if (gen !== st.gen || e?.name === 'AbortError') return;
            if (e?.tooLong) { tooLong(h, shown, base); return; }
            plus.textContent = minus.textContent = count.textContent = '';
            const retry = btn('vc-retry', 'Retry'), keep = btn('vc-keep-file', 'View file');
            retry.addEventListener('click', () => { st.drawn = ''; st.refocus = ''; draw(rows, shown); });
            keep.addEventListener('click', goFile);
            h.replaceChildren(state('Earlier version could not be loaded', 'Your current file and review are still available.', retry, keep));
            say('The earlier version could not be loaded.');
        });
    }
    function tooLong(h, shown, base) {
        plus.textContent = minus.textContent = count.textContent = '';
        const links = el('p', 'vc-actions');
        for (const r of [base, shown]) { const a = el('a', 'btn vc-download', `Download v${r.version}`); a.href = serverUrl(artifactPath(r.digest), hooks.server()); a.setAttribute('download', ''); links.append(a); }
        const box = state('These versions are too long to compare here', 'Download each version to compare them in an editor.'); box.append(links);
        h.replaceChildren(box); say('Too long to compare here.');
    }

    // ── controls
    versionSelect.addEventListener('change', () => { const r = (list() || []).find(x => String(x.version) === versionSelect.value); if (r && r.digest !== hooks.hex()) { st.refocus = 'vc-version'; hooks.show(r); } });
    compareSelect.addEventListener('change', () => { st.baseline = Number(compareSelect.value); st.baselineFor = hooks.hex(); st.drawn = ''; draw(list() || [], shownRow(list() || []) || {}); });
    changesBtn.addEventListener('click', () => { st.mode = 'changes'; choose('changes'); st.drawn = ''; paintAfterMode(changesBtn); });
    fileBtn.addEventListener('click', () => { st.mode = 'file'; choose('file'); paintAfterMode(fileBtn); });
    latestBtn.addEventListener('click', () => { const rows = hooks.rows(); if (rows) { st.refocus = 'vc-version'; hooks.show(rows[rows.length - 1]); } });
    function paintAfterMode(btnEl) { st.refocus = ''; sync(); btnEl.focus(); }
    // a version drawn, the review's state known, the file's content on screen: the toolbar follows each (the content event covers a draw that waited for it)
    for (const type of ['av-version', 'av-review', 'av-content']) dialog.addEventListener(type, () => { if (type === 'av-content' && dialog.dataset.contentPending) return; sync(type === 'av-review'); });
    dialog.addEventListener('av-content', () => { if (st.mode === 'file' && st.refocus) { toolbar.querySelector('.' + st.refocus)?.focus(); st.refocus = ''; } });
    return { sync, close: () => { off(); st.series = ''; st.reviewSeries = ''; st.mode = 'file'; } };
}
