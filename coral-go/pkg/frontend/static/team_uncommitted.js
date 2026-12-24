/* The team page's line about work an agent left uncommitted (#17203): "Files changed in <folder>, not committed: N changed, M new" with Review changes (the list) and Commit (one local commit, never pushed). Lazy, loaded by the team page. */
import { reasonOf } from './request_json.js';
import { teamFetch, boardFetch, splitKey, isCloud, boardLabel, hasBoardLabel, onBoardLabelsChanged } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_uncommitted.css'); // the line's layout: not at start

const $ = (id) => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

onBoardLabelsChanged(() => { for (const w of document.querySelectorAll('.team-uncommitted-words')) w._say?.(); });

const countWords = (r) => [r.changed ? `${r.changed} changed` : '', r.new ? `${r.new} new` : ''].filter(Boolean).join(', ');

async function readRepos(team) {
    const r = await teamFetch(team, (n) => `/api/teams/detail/${encodeURIComponent(n)}/uncommitted`, { cache: 'no-store' });
    return r.ok ? ((await r.json()) || {}).repos || [] : [];
}

/** Reads the team's folders and draws one line per folder with work not committed; none draws nothing. Into the team page's slot, or into the box given (the goal page, #17284). */
export async function refreshUncommitted(team, into) {
    if (isCloud()) return; // the read and Commit run git on the computer: neither is in the Hub's tunnel (#19630)
    const box = into || $('team-page-uncommitted'); if (!box) return;
    const mine = (box._uncSeq = (box._uncSeq || 0) + 1);
    box.dataset.uncommittedHost = '1';
    let repos = [];
    try { repos = await readRepos(team); } catch { /* offline: the line stays as it was */ return; }
    if (mine !== box._uncSeq) return;
    box.replaceChildren(...repos.map((repo) => drawRepo(team, repo)));
    box.hidden = !repos.length;
}

async function goalTitle(team) {
    try {
        const r = await boardFetch(team, '/goals?state=active&limit=1');
        const d = r.ok ? await r.json() : null;
        const g = (Array.isArray(d) ? d : (d && d.goals) || [])[0];
        return g && g.title ? String(g.title) : '';
    } catch { return ''; }
}

function drawRepo(team, repo) {
    const row = mk('div', 'team-uncommitted-row');
    const folderName = repo.folder.split(/[\\/]/).filter(Boolean).pop() || repo.folder;
    const line = mk('div', 'team-uncommitted-line');
    const description = mk('div', 'team-uncommitted-description');
    const words = mk('span', 'team-uncommitted-words');
    words._say = () => { words.textContent = `Files changed in ${hasBoardLabel(team) ? boardLabel(team) : folderName}, not committed: ${countWords(repo)}${repo.truncated ? ' or more' : ''}`; }; words._say(); // the team's label may arrive after the folders do (a slow machine): the words say it then, never the folder's name for good
    words.title = repo.folder;
    const review = mk('button', 'btn team-uncommitted-review', 'Review changes'); review.type = 'button'; review.setAttribute('aria-expanded', 'false');
    const commit = mk('button', 'btn btn-primary team-uncommitted-commit', 'Commit'); commit.type = 'button';
    description.append(words, mk('span', 'team-uncommitted-folder', repo.folder));
    line.append(description, review, commit);
    const list = mk('ul', 'team-uncommitted-files'); list.hidden = true;
    for (const f of repo.files) list.append(mk('li', 'team-uncommitted-file', `${f.status === 'new' ? 'new' : 'changed'}  ${f.path}`));
    const form = mk('div', 'team-uncommitted-form'); form.hidden = true;
    row.append(line, list, form);
    review.addEventListener('click', () => { list.hidden = !list.hidden; review.setAttribute('aria-expanded', String(!list.hidden)); });
    commit.addEventListener('click', async () => {
        if (!form.hidden) { form.hidden = true; return; }
        form.hidden = false;
        buildForm(team, repo, form, commit, await goalTitle(team));
    });
    return row;
}

function buildForm(team, repo, form, commitBtn, title) {
    form.replaceChildren();
    const label = mk('label', 'team-uncommitted-label', 'Commit message');
    const msg = mk('textarea', 'team-uncommitted-message'); msg.rows = 2; msg.value = title || `Work from ${splitKey(team).name}`;
    label.append(msg);
    form.append(label);
    let tick = null;
    if (repo.secret_like && repo.secret_like.length) {
        const w = mk('label', 'team-uncommitted-secret');
        tick = mk('input'); tick.type = 'checkbox';
        w.append(tick, ` These files look like secrets and are left out: ${repo.secret_like.join(', ')}. Include them`);
        form.append(w);
    }
    form.append(mk('p', 'team-uncommitted-note', repo.signing ? 'Unsigned local commit (your git settings ask for signing; Coral does not sign); git hooks are not run. Nothing is pushed.' : 'Unsigned local commit; git hooks are not run. Nothing is pushed.'));
    const out = mk('pre', 'team-uncommitted-output'); out.hidden = true;
    const err = mk('p', 'team-uncommitted-error'); err.hidden = true; err.setAttribute('role', 'alert');
    const go = mk('button', 'btn btn-primary team-uncommitted-go', 'Commit'); go.type = 'button';
    const cancel = mk('button', 'btn team-uncommitted-cancel', 'Cancel'); cancel.type = 'button';
    const acts = mk('div', 'team-uncommitted-acts'); acts.append(go, cancel);
    form.append(err, out, acts);
    cancel.addEventListener('click', () => { form.hidden = true; commitBtn.focus(); });
    go.addEventListener('click', async () => {
        const message = msg.value.trim();
        if (!message) { msg.focus(); return; }
        go.disabled = true; err.hidden = true; out.hidden = true;
        try {
            const r = await teamFetch(team, (n) => `/api/teams/detail/${encodeURIComponent(n)}/commit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: repo.folder, message, include_secret_like: !!(tick && tick.checked) }) });
            const d = await r.json().catch(() => ({}));
            if (r.ok) { form.hidden = true; refreshUncommitted(team, form.closest('[data-uncommitted-host]')); return; }
            err.textContent = await reasonOf(d, 'The commit did not happen.'); err.hidden = false;
            if (d.output) { out.textContent = d.output; out.hidden = false; }
        } catch { err.textContent = 'The commit did not happen: Coral could not be reached.'; err.hidden = false; }
        go.disabled = false;
    });
}

const notes = new Map(), asked = new Map(); // team -> words, team -> when last asked
/** The words for a goal that looks done in Needs you: "3 files in shop not committed", from the last read of the team's folder ('' until read, or when nothing is left). */
export const noteFor = (team) => notes.get(team) || '';
/** Reads the team's folder (at most every 30 s) and calls changed() when the words differ (#17284). */
export async function loadNote(team, changed) {
    if (isCloud()) return;
    const now = Date.now();
    if (now - (asked.get(team) || 0) < 30000) return;
    asked.set(team, now);
    try {
        const repos = await readRepos(team);
        let words = '';
        if (repos.length) {
            const r = repos[0], n = r.changed + r.new, folder = r.folder.split(/[\\/]/).filter(Boolean).pop() || r.folder;
            words = `${n}${r.truncated ? '+' : ''} file${n === 1 ? '' : 's'} in ${folder} not committed${repos.length > 1 ? ' (and more folders)' : ''}`;
        }
        if (words !== (notes.get(team) || '')) { notes.set(team, words); changed(); }
    } catch { /* no note */ }
}
