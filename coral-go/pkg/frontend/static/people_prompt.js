/* "What should this Coral call you?" (task #25340, the approved mock part 6): the first time a person opens this Coral through a self-hosted Hub, and on each connect after until a name is typed, a dialog
 * asks for the name the other people see. "Not now" leaves them "Operator · <Hub>" for this visit; the next visit asks again. A Coral Hub (managed) person is not asked: their account email is shown.
 * Agents never see the name. On the Hub's dashboard a computer is a server (/api/remote/{id}): the dialog is per computer, asked when a board of that computer first draws (people.js), and its
 * requests go to that computer through the Hub, which stamps who the person is. Loaded then, never at start. */
import { reasonOf } from './request_json.js';
import { browserSession } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud, serverFetch, normServer, serverRow } from './server_base.js';

const NOT_NOW = 'coral-people-not-now:'; // + the computer; this visit only: "asks again the next time you connect"
const asked = new Set(); // the computers looked at this page: one read each

/** GET /api/people/me on `server`: the stamped Hub person's own name there, or null (not through a Hub, or refused). */
export async function myPerson(server) {
    try {
        const r = await serverFetch(server, '/api/people/me', { cache: 'no-store', headers: { Accept: 'application/json' } });
        return r.ok ? await r.json() : null;
    } catch { return null; }
}

/** Whether PUT /api/people/me/name is available for the caller on `server`:
 *  in cloud mode, hide name saving for shared computers, non-owners, offline computers, unknown rows,
 *  and view-only callers (PUT requires interact/launch on an owned computer; coral-hub managed accounts
 *  are also filtered out via kind === 'coral-hub'). */
export function canSaveMyName(server) {
    if (!isCloud()) return true;
    const row = serverRow(server);
    if (!row || row.shared === true || row.owner !== true) return false;
    if (row.online === false || row.status === 'offline') return false;
    return row.effective_mode === 'interact' || row.effective_mode === 'launch';
}

/** Save the name of the person looking, on `server`; resolves { ok, name } or { ok: false, why }. */
export async function saveMyName(name, server) {
    if (!canSaveMyName(server)) return { ok: false, why: 'Saving a name is not available on this computer.' };
    try {
        const r = await serverFetch(server, '/api/people/me/name', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
        const d = await r.json().catch(() => ({}));
        return r.ok ? { ok: true, name: String(d.name || '') } : { ok: false, why: String(await reasonOf(d, 'Coral could not save that name.')) };
    } catch { return { ok: false, why: 'Coral could not be reached. Try again.' }; }
}

/** Ask on `server`, when it is due. Resolves whether the dialog was shown. `again` reads once more on a page that already asked (a test). */
export async function askName(server, { again = false } = {}) {
    server = normServer(server);
    if (!canSaveMyName(server)) return false;
    let skipped = false;
    try { skipped = browserSession.get(NOT_NOW + server) === '1'; } catch { /* storage blocked: asked */ }
    if (skipped || (asked.has(server) && !again) || document.getElementById('people-name-dialog')) return false;
    asked.add(server);
    const p = await myPerson(server);
    if (!p || p.kind !== 'self-hosted' || p.name) return false;
    await loadStyles('people.css');
    show(p, server);
    return true;
}

function show(p, server) {
    const from = String(p.from || 'your Hub'), computer = String(p.computer || 'this Coral');
    const dlg = document.createElement('dialog');
    dlg.id = 'people-name-dialog';
    dlg.className = 'modal-content dlg-form people-name-dialog';
    dlg.setAttribute('aria-labelledby', 'people-name-title');
    dlg.setAttribute('aria-describedby', 'people-name-about');
    const title = document.createElement('h2'); title.id = 'people-name-title'; title.textContent = 'What should this Coral call you?';
    const about = document.createElement('p'); about.id = 'people-name-about';
    const b = t => { const x = document.createElement('b'); x.textContent = t; return x; };
    about.append('You are connected to ', b(computer), ' through ', b(from), '. Other people use this Coral too. Your name is shown next to what you post, send and approve, to the other people. Agents do not see it.');
    const label = document.createElement('label'); label.className = 'people-name-field';
    const span = document.createElement('span'); span.textContent = 'Your name';
    const box = document.createElement('input'); box.type = 'text'; box.className = 'field'; box.maxLength = Number(p.max) || 40; box.autocomplete = 'name'; box.spellcheck = false;
    box.setAttribute('aria-describedby', 'people-name-help');
    const help = document.createElement('small'); help.id = 'people-name-help'; help.textContent = 'Up to 40 letters. You can change it later in Settings.';
    label.append(span, box, help);
    const fine = document.createElement('p'); fine.className = 'people-name-fine';
    fine.textContent = `Until you type one, you are shown as "Operator · ${from}". Coral asks again the next time you connect.`;
    const err = document.createElement('p'); err.className = 'people-name-error'; err.setAttribute('role', 'alert');
    const foot = document.createElement('div'); foot.className = 'people-name-buttons';
    const later = document.createElement('button'); later.type = 'button'; later.className = 'btn'; later.textContent = 'Not now';
    const save = document.createElement('button'); save.type = 'button'; save.className = 'btn btn-primary'; save.textContent = 'Save';
    foot.append(later, save);
    dlg.append(title, about, label, fine, err, foot);
    const close = () => { dlg.close(); dlg.remove(); };
    const notNow = () => { try { browserSession.set(NOT_NOW + server, '1'); } catch { /* asked again on the next page */ } close(); };
    later.addEventListener('click', notNow);
    dlg.addEventListener('cancel', e => { e.preventDefault(); notNow(); });
    const submit = async () => {
        const name = box.value.trim();
        if (!name) { err.textContent = 'Type a name, or choose Not now.'; box.focus(); return; }
        save.disabled = later.disabled = true;
        const r = await saveMyName(name, server);
        save.disabled = later.disabled = false;
        if (!r.ok) { err.textContent = r.why; box.focus(); return; }
        close();
        document.dispatchEvent(new CustomEvent('coral:people'));
    };
    save.addEventListener('click', () => void submit());
    box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submit(); } });
    document.body.append(dlg);
    dlg.showModal();
    box.focus();
}
