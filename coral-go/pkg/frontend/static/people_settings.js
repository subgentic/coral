import { agoText } from './when_text.js';
/* Settings: "Your name on this Coral" and "People on this Coral" (task #25340, the approved mock part 6). On a shared Coral (someone has used it through a Hub) the first Settings pane starts with the name
 * of the person looking and, at this computer, everyone who has used this Coral: their mark and name, where they come from (set by Coral), who gave the name, when last active, and a Rename button. The
 * person at this computer can correct any name (an empty name goes back to "Operator"); a Coral Hub person's email is not typed here. Through a Hub the pane shows only the person's own name. A Coral
 * nobody shares is unchanged. On the Hub's dashboard the pane shows the person's own name on the computer whose team is open. Names are set as text, never as HTML. Loaded with the Settings dialog. */
import { reasonOf } from './request_json.js';
import { escapeHtml, escapeAttr } from './html_escape.js';
import { registerActions } from './actions.js';
import { importOnce } from './import_once.js';
const { loadPeople, people, markHtml, comesFrom } = await importOnce('./people.js'); // the one copy the board loads (a static import would be a second module, with its actions twice)
const { saveMyName, myPerson, canSaveMyName, nameServer } = await importOnce('./people_prompt.js');
import { isCloud } from './server_base.js';

const ROOT = 'settings-people';
const SET_WORDS = { here: 'set here', self: 'typed by them' };
const PENCIL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';

function ago(iso) {
    return agoText(Date.parse(iso || ''), { floor: 'now', fallback: '—', dateAfterDays: 1, date: t => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }) });
}

function nameWords(p) {
    if (p.kind === 'coral-hub' && p.set !== 'here') return p.anon ? 'email not received yet' : 'Coral Hub email'; // a name set here replaces the email (mock part 6)
    return p.anon ? 'not set' : SET_WORDS[p.set] || 'typed by them';
}

async function put(key, name) {
    if (isCloud()) return { ok:false, why:'Rename people on the computer itself.' };
    try {
        const r = await fetch(`/api/people/${encodeURIComponent(key)}/name`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); // this computer's dashboard names anyone here (the Hub's dashboard never: saveMyName)
        const d = await r.json().catch(() => ({}));
        return r.ok ? { ok: true } : { ok: false, why: String(await reasonOf(d, 'Coral could not save that name.')) };
    } catch { return { ok: false, why: 'Coral could not be reached. Try again.' }; }
}

function rootIn(pane) {
    let root = document.getElementById(ROOT);
    if (root) return root;
    root = document.createElement('div');
    root.id = ROOT; root.className = 'people-settings';
    const head = pane.querySelector(':scope > .agent-copy-hrow, :scope > .settings-pane-title');
    if (head) head.after(root); else pane.prepend(root);
    return root;
}

function nameField(value, key) {
    return `<label class="people-name-field people-own-name"><span>Your name on this Coral</span>`
        + `<input type="text" class="settings-input" id="people-own-name" maxlength="40" autocomplete="name" spellcheck="false" value="${escapeAttr(value)}" data-key="${escapeAttr(key)}" aria-describedby="people-own-help">`
        + `<small id="people-own-help">Shown next to what you post, send and approve. Other people see it. Agents do not: to them everyone is the Operator.</small></label>`
        + '<p class="people-status" role="status" aria-live="polite"></p>';
}

function listHtml(list) {
    list = [...list.filter(p => p.you), ...list.filter(p => !p.you)]; // the person looking first, then everyone in the order they first appeared (mock part 6)
    const rows = list.map(p => `<div class="people-row" role="row" data-person="${escapeAttr(p.key)}">`
        + `<span role="cell" class="people-who"><span class="by">${markHtml(p)}<b>${escapeHtml(p.name)}</b>${p.you ? '<i>(you)</i>' : ''}</span></span>`
        + `<span role="cell" class="people-from">${escapeHtml(comesFrom(p))}</span>`
        + `<span role="cell" class="people-set">${escapeHtml(nameWords(p))}</span>`
        + `<span role="cell" class="people-last">${escapeHtml(p.you ? 'now' : ago(p.last))}</span>`
        + `<span role="cell" class="people-acts"><button type="button" class="btn btn-quiet btn-icon people-rename" data-on-click="people-rename" aria-label="Rename ${escapeAttr(p.name)}" title="Rename">${PENCIL}</button></span></div>`).join('');
    return `<div class="people-head"><h5 class="sv-heading">People on this Coral</h5><span class="people-count">${list.length}</span></div>`
        + '<p class="people-sub">Everyone who has used this Coral, at the computer or through a Hub. The "Comes from" column is set by Coral. A name is what that person typed, or the email of their Coral Hub account; you can change it here if it is wrong or misleading.</p>'
        + '<div class="people-table" role="table" aria-label="People on this Coral"><div class="people-row people-th" role="row"><span role="columnheader">Name</span><span role="columnheader">Comes from</span><span role="columnheader">Name</span><span role="columnheader" class="people-last">Last active</span><span role="columnheader" aria-label="Rename"></span></div>'
        + rows + '</div>';
}

let drawId = 0;
let watching = false;
document.addEventListener('coral:name-access', () => {
    if (watching) void drawPeopleSettings();
});

/** Draw (or redraw) the people part of the first Settings pane. */
export async function drawPeopleSettings() {
    const pane = document.getElementById('settings-pane-general');
    if (!pane) return;
    if (!isCloud()) {
        const st = await loadPeople(true);
        if (!st.shared) { document.getElementById(ROOT)?.remove(); return; } // nobody shares this Coral: Settings as it was
        const mine = st.byKey.get('local');
        rootIn(pane).innerHTML = nameField(mine && !mine.anon ? mine.name : '', 'local') + listHtml(st.list);
        return;
    }
    watching = true;
    const server = nameServer();
    const draw = ++drawId;
    document.getElementById(ROOT)?.remove();
    if (!canSaveMyName(server)) return;
    const me = await myPerson(server);
    if (!me || draw !== drawId || !canSaveMyName(server)) return;
    const root = rootIn(pane);
    root.innerHTML = nameField(me.name || '', 'me');
    document.getElementById('people-own-name').dataset.server = server;
}

const say = (text) => { const s = document.querySelector(`#${ROOT} .people-status`); if (s) s.textContent = text; };

async function saveOwn(input) {
    const key = input.dataset.key, name = input.value.trim();
    if (key === 'me' && (!input.isConnected || !canSaveMyName(input.dataset.server))) return;
    if (key === 'me' && !name) { say('Type a name. Until you do, you are shown as Operator.'); return; }
    const r = key === 'me' ? await saveMyName(name, input.dataset.server) : await put(key, name);
    if (key === 'me' && (!input.isConnected || !canSaveMyName(input.dataset.server))) return;
    if (!r.ok) { say(r.why); return; }
    if (key === 'me') input.value = r.name;
    await loadPeople(true, input.dataset.server);
    if (key === 'me' && !input.isConnected) return;
    if (key !== 'me') await drawPeopleSettings();
    document.getElementById('people-own-name')?.focus();
    say('Saved.');
}

function rename(btn) {
    const row = btn.closest('.people-row'), key = row?.dataset.person, p = people().byKey.get(key);
    if (!row || !p) return;
    const cell = row.querySelector('.people-who');
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'settings-input people-rename-input'; input.maxLength = 40; input.spellcheck = false;
    input.value = p.anon ? '' : p.name; input.setAttribute('aria-label', `New name for ${p.name}, ${comesFrom(p)}. Empty goes back to Operator.`);
    const before = cell.innerHTML;
    cell.replaceChildren(input); input.focus(); input.select();
    let done = false;
    const finish = async (keep) => {
        if (done) return; done = true;
        if (!keep) { cell.innerHTML = before; btn.focus(); return; }
        const r = await put(key, input.value.trim());
        if (!r.ok) { cell.innerHTML = before; btn.focus(); say(r.why); return; }
        await loadPeople(true); await drawPeopleSettings();
        document.querySelector(`#${ROOT} .people-row[data-person="${CSS.escape(key)}"] .people-rename`)?.focus();
        say('Saved.');
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void finish(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(false); } });
    input.addEventListener('blur', () => void finish(true));
}

registerActions({ 'people-rename': el => rename(el) });
document.addEventListener('change', e => { if (e.target instanceof HTMLInputElement && e.target.id === 'people-own-name') void saveOwn(e.target); });
document.addEventListener('coral:people', () => { const root = document.getElementById(ROOT); if (!isCloud() && root && !root.contains(document.activeElement)) void drawPeopleSettings(); }); // a new person or name, unless the person is typing here
