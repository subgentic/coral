/* The one-agent Coral Live page (task #25884; the Operator-approved mock of task #25840; Security's conditions, board message #328108). One page from the agent's header or its Needs you row: what is
 * shared, who can watch, and the preview. Nothing is shared until the person reads the preview, ticks the box and presses Go live, here at this computer.
 * - The list of people lives on Coral Hub: it is read fresh when the page opens, and again before Go live and Confirm, and what the Hub answers is what is shown (condition 5).
 * - Emails are personal data: every one is set with textContent, on this page only; never in a title, an aria-label, the header or the Needs you row (condition 6).
 * - Stop has no confirm (condition 2). A Hub that is down or refuses never makes the page look live: the live state is drawn only from the server's own answer (condition 7).
 * - Names kept after a Stop are offered again in the same step as the preview and the box, each with its own Add; none is shared without that (condition 5). */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { browserLocal } from './safe_storage.js';

const { linkFor, stopLive } = await importOnce('./agent_live_entry.js');

/** "Ask me again after": 7 days is where it starts and the top; there is no "never" (condition 3). */
export const ASK_AGAIN_DAYS = [7, 3, 1];

/** The Hub's id of the page this agent is shared on. The server makes a new one and creates the link on the Hub when the page sends none (task #25891); a new one after each Stop, since a stopped
 *  link takes no names. When the Hub cannot create it (create_unavailable: an older Hub, or its opt-in off) the person pastes the id of a link made on the Hub instead: `pasted` is that text, and ''
 *  comes back for anything that is not one link id. */
export const newHubLink = pasted => {
    const v = String(pasted || '').trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? v : '';
};
/** The one refusal of a Coral-made link that means "make it on the Hub and paste it". A Hub that is down, busy or asking to wait is not one: those say so and nothing is made. */
const pasteInstead = e => e instanceof Refused && e.code === 'create_unavailable';

// One plain sentence per refusal; the server's own words are never shown, and every email refusal reads the same (condition 5 of #328108: "plain errors that look the same for every refusal").
const SAY = {
    hub_unavailable: 'Coral Hub did not answer. Nothing was shared, and this agent is not live. Try again.',
    bad_viewer: 'That email cannot be added.',
    viewers_off: '',
    try_again: 'Coral Hub asks to wait a few minutes before the next change.',
    try_later: 'Coral Hub could not make the change just now. Nothing was shared. Try again later.',
    link_stopped: 'This page was stopped on Coral Hub. Make a new link on the Hub to go live again.',
    operator_only: 'Go live works only at the computer this agent runs on.',
    sign_in_link: 'Go live works only at the computer this agent runs on.',
    not_read: 'Read the preview and tick the box first.',
    bad_hash: 'The agent changed since the preview. Read the new preview and tick the box again.',
    bad_hub_link: 'That is not a link id from Coral Hub, or it is already used here.',
    bad_via: 'This computer is not connected to that Coral Hub now.',
    bad_state: 'This changed in the meantime. The page now shows it as it is.',
};
const sayFor = (code, fallback = 'That did not work. Try again.') => (Object.hasOwn(SAY, code) && SAY[code]) || fallback;

class Refused extends Error { constructor(status, code, extra) { super(code || String(status)); this.status = status; this.code = code; this.extra = extra || {}; } }

async function call(path, method = 'GET', body) {
    const opts = { method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let r;
    try { r = await fetch(path, opts); } catch { throw new Refused(0, 'hub_unavailable'); }
    const data = await r.json().catch(() => null);
    if (!r.ok) throw new Refused(r.status, typeof data?.error === 'string' ? data.error : typeof data?.code === 'string' ? data.code : '', data);
    return data;
}
const linkPath = (id, tail = '') => `/api/live/links/${encodeURIComponent(id)}${tail}`;

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
const btn = (text, cls, on) => { const b = el('button', `btn ${cls || ''}`.trim(), text); b.type = 'button'; if (on) b.onclick = on; return b; };
const initial = e => (String(e || '?').trim()[0] || '?').toUpperCase();
const initials = role => String(role || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const agoS = s => (Number.isInteger(s) && s >= 0 && s <= 31 * 86400 ? (s < 60 ? 'less than a minute ago' : s < 120 ? '1 minute ago' : s < 7200 ? `${Math.floor(s / 60)} minutes ago` : `${Math.floor(s / 3600)} hours ago`) : '');
const when = iso => {
    const d = new Date(Date.parse(iso)); if (!Number.isFinite(d.getTime())) return '';
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `${hm} today` : `${d.toLocaleDateString()} ${hm}`;
};
const daysLeft = iso => { const ms = Date.parse(iso) - Date.now(); return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86400000)) : null; };
const people = n => (n === 1 ? '1 person' : `${n} people`);

let open = null; // the page now on screen: one at a time

/** Open the page for agent t ({team, key, local}). `session` is the agent's row, for the header's repaint after a change. */
export async function openLivePage(t, session = null) {
    await loadStyles('agent_live_page.css');
    open?.close();
    const page = new LivePage(t, session);
    open = page;
    await page.start();
    return page;
}

class LivePage {
    constructor(t, session) {
        this.t = t; this.session = session;
        this.link = null; this.viewers = null; this.preview = null; this.read = false; this.busy = false; this.msg = ''; this.hubOk = true; this.hubLinks = [];
        this.period = ASK_AGAIN_DAYS[0]; this.shownEmails = '';
        const d = this.dlg = el('dialog', 'alp'); d.setAttribute('aria-labelledby', 'alp-title');
        d.addEventListener('close', () => { d.remove(); if (open === this) open = null; });
        d.addEventListener('cancel', () => {});
        // Under the app's top bar, as the mock draws it: the views stay in sight (the page is modal, so they wait until it closes).
        const bar = document.querySelector('.top-nav-tabs')?.parentElement; const bottom = bar ? Math.round(bar.getBoundingClientRect().bottom) : 0;
        if (bottom > 0 && bottom < innerHeight / 3) { d.style.top = `${bottom}px`; d.style.height = `calc(100% - ${bottom}px)`; }
        document.body.append(d);
        d.showModal();
    }
    close() { if (this.dlg.open) this.dlg.close(); else this.dlg.remove(); }
    changed(extra = {}) { document.dispatchEvent(new CustomEvent('coral:live-changed', { detail: extra })); importOnce('./live_needs.js').then(m => m.refreshLiveAttention()).catch(() => {}); }

    async start() {
        this.render();
        if (!this.t.local) { this.msg = SAY.operator_only; this.render(); return; }
        await this.reload();
    }

    /** Read the link list, the Hub links and the viewers fresh: on open, after each change. */
    async reload() {
        try {
            const data = await call('/api/live/links');
            this.link = linkFor(data.links, this.t);
        } catch (e) { this.link = null; this.msg = sayFor(e.code); }
        if (!this.link || this.link.state === 'draft') {
            // Which Hubs can take a live view (task #26618): an active link whose Hub said "live" in its tunnel's Welcome (live: true). none: no active Hub link; no_live: every one answered and none
            // has Live; unknown: one has no tunnel now (no live key) or the list could not be read. UI availability only: the routes and the Hub still check every call.
            let active = null;
            try { const d = await call('/api/cloud/links'); active = (Array.isArray(d.links) ? d.links : []).filter(l => l && l.state === 'active' && /^lnk-[0-9a-f]{8}$/.test(l.link_id)); } catch { active = null; }
            this.hubLinks = (active || []).filter(l => l.live === true);
            this.hub = active === null ? 'unknown' : !active.length ? 'none' : this.hubLinks.length ? 'live' : active.some(l => typeof l.live !== 'boolean') ? 'unknown' : 'no_live';
            this.hubOk = this.hub === 'live';
        }
        if (!this.link && this.hubOk && !this.pasteStep) await this.createLink('', this.hubLinks.length === 1 ? this.hubLinks[0].link_id : '');
        if (this.link?.draft?.period_days && ASK_AGAIN_DAYS.includes(this.link.draft.period_days)) this.period = this.link.draft.period_days;
        await this.readViewers();
        this.render();
    }

    /** The Hub's list now. A Hub that is down leaves the list unknown (null), never an old one. */
    async readViewers() {
        if (!this.link) { this.viewers = null; return null; }
        try { this.viewers = await call(linkPath(this.link.id, '/viewers')); this.viewerErr = ''; }
        catch (e) { this.viewers = null; this.viewerErr = e.code === 'link_stopped' ? SAY.link_stopped : sayFor(e.code, SAY.hub_unavailable); }
        return this.viewers;
    }
    emailsNow() { return (this.viewers?.viewers || []).map(v => v.email).sort().join('\n'); }

    async act(fn) {
        if (this.busy) return;
        this.busy = true; this.msg = ''; this.render();
        try { await fn(); }
        catch (e) {
            if (e instanceof Refused && e.code === 'try_again' && Number.isInteger(e.extra.wait_min)) this.msg = `Coral Hub asks to wait ${e.extra.wait_min} minutes before the next change.`;
            else this.msg = sayFor(e?.code);
            if (e?.code === 'hub_unavailable' || e?.code === 'link_stopped' || e?.code === 'bad_state') { await this.reload().catch(() => {}); }
        } finally { this.busy = false; this.render(); }
    }

    // --- the actions -------------------------------------------------------------------------------------------------------------------------------------------------------------------------
    /** Make this agent's link (a draft: nothing is shared). A refusal that means the Hub cannot create it turns on the paste step. */
    async createLink(id, via) {
        try {
            // No id: the server makes one and creates the link on the Hub, sending it this team name (task #25891). A pasted id is a link the person made on the Hub.
            this.link = await call('/api/live/links', 'POST', { hub_link: id || undefined, team: this.t.team, agent_key: this.t.key, via: via || undefined });
            this.changed();
        } catch (e) {
            if (!id && pasteInstead(e)) this.pasteStep = true;
            else if (id) throw e;
            else this.msg = sayFor(e.code);
        }
    }
    useLink(pasted, via) {
        return this.act(async () => {
            const id = newHubLink(pasted);
            if (!id) throw new Refused(400, 'bad_hub_link');
            await this.createLink(id, via);
            if (!this.link) return;
            if (this.period !== 7) await this.setPeriod(this.period);
            await this.readViewers();
        });
    }
    async setPeriod(days) {
        this.period = days; this.read = false;
        if (!this.link) return;
        const d = this.link.draft || {};
        this.link = await call(linkPath(this.link.id, '/views'), 'PUT', { agent_key: this.t.key, chat_key: '', period_days: days, expires_in: d.expires_in || 'none', delay_s: d.delay_s || 30 });
    }
    addViewer(email) {
        return this.act(async () => {
            const before = new Set((this.viewers?.viewers || []).map(v => v.id));
            this.viewers = await call(linkPath(this.link.id, '/viewers'), 'POST', { email });
            const s = this.state();
            if (s === 'live' || s === 'paused') this.unconfirmed([...this.unconfirmed(), ...(this.viewers?.viewers || []).map(v => v.id).filter(id => !before.has(id))]);
            this.read = false; // a new name: the box says how many people, so it is ticked again
            this.addValue = '';
        });
    }
    removeViewer(v) {
        return this.act(async () => { this.viewers = await call(linkPath(this.link.id, `/viewers/${encodeURIComponent(v.id)}/remove`), 'POST', {}); this.read = false; });
    }
    loadPreview() {
        return this.act(async () => { this.preview = await call(linkPath(this.link.id, '/preview')); this.read = false; });
    }
    /** Read the Hub's list again first: when it changed since it was shown, show the new list and ask for the box again, so nobody the person did not see is shared with. */
    async freshOrStop() {
        const before = this.shownEmails;
        await this.readViewers();
        if (!this.viewers && !this.unsupported()) throw new Refused(502, 'hub_unavailable');
        if (this.emailsNow() !== before) { this.read = false; this.msg = 'The list of people changed on Coral Hub. Check who can watch and tick the box again.'; return false; }
        return true;
    }
    goLive() {
        return this.act(async () => {
            if (!this.preview || !this.read) throw new Refused(400, 'not_read');
            if (!await this.freshOrStop()) return;
            const next = await call(linkPath(this.link.id, '/go-live'), 'POST', { hash: this.preview.hash, read: true });
            this.link = next; this.read = false;
            await this.reload();
            this.changed();
        });
    }
    resume() {
        return this.act(async () => {
            if (!this.preview || !this.read) throw new Refused(400, 'not_read');
            if (!await this.freshOrStop()) return;
            this.link = await call(linkPath(this.link.id, '/resume'), 'POST', { hash: this.preview.hash });
            this.unconfirmed([]);
            this.read = false; this.preview = null;
            await this.reload();
            this.changed();
        });
    }
    confirmViewers() {
        return this.act(async () => {
            if (!await this.freshOrStop()) return;
            this.link = await call(linkPath(this.link.id, '/reconfirm'), 'POST', {});
            this.unconfirmed([]);
            await this.reload();
            this.changed();
        });
    }
    pause() { return this.act(async () => { this.link = await call(linkPath(this.link.id, '/pause'), 'POST', {}); await this.reload(); this.changed(); }); }
    stop() {
        return this.act(async () => {
            const count = this.viewers ? this.viewers.count : null;
            await stopLive(this.link);
            this.unconfirmed([]);
            this.close();
            this.changed({ stopped: count });
        });
    }

    // --- drawing -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
    unsupported() { return !!this.viewers?.unsupported; }
    state() { return this.link?.state || 'none'; }
    count() { return this.viewers && !this.unsupported() ? this.viewers.count : 0; }
    /** The Hub's rows carry no add time (task #25891), so this computer keeps the ids (never the emails) of the people added on this page while live, until the next confirm. With a list,
     *  sets it; returns the ids still on the Hub's list. */
    unconfirmed(ids) {
        const key = `coral-live-unconfirmed:${this.link?.id || ''}`;
        try {
            if (ids) { if (ids.length) browserLocal.set(key, JSON.stringify([...new Set(ids)])); else browserLocal.remove(key); }
            const kept = JSON.parse(browserLocal.get(key) || '[]');
            const on = new Set((this.viewers?.viewers || []).map(v => v.id));
            return Array.isArray(kept) ? kept.filter(id => typeof id === 'string' && on.has(id)) : [];
        } catch { return []; }
    }
    addedSinceConfirm(v) { // a person added since the last confirm: they can watch at once (the Hub holds nobody back); the chip and notice ask the owner to confirm they checked
        const s = this.state();
        return (s === 'live' || s === 'paused') && this.unconfirmed().includes(v.id);
    }

    render() {
        const d = this.dlg; const role = this.t.key; const s = this.state();
        const live = s === 'live', paused = s === 'paused';
        d.replaceChildren();
        const back = btn(`‹ ${role}`, 'alp-back', () => this.close()); back.setAttribute('aria-label', `Back to ${role}`);
        const cols = el('div', 'alp-cols'); const main = el('div', 'alp-main');
        main.append(el('div', 'alp-eyebrow', `${role} · Coral Live`));
        const h = el('h2', 'alp-title', live || paused ? 'Live view of this agent' : 'Share a live view of this agent'); h.id = 'alp-title'; main.append(h);
        if (!live && !paused) main.append(el('p', 'alp-mute', 'A read-only page on Coral Hub for the people you name.'));
        if (this.msg) { const m = el('p', 'alp-error', this.msg); m.setAttribute('role', 'alert'); main.append(m); }

        if (!this.t.local) { main.append(this.sharedLists()); cols.append(main); d.append(back, cols); return; }
        if (live) main.append(this.liveCard());
        if (paused) main.append(this.pausedCard());
        // No Hub with Live (task #26618): one line says why, and nothing that leads nowhere (no paste box, no steps, no list or box) until a link is live or paused here.
        const noHub = !this.hubOk && !live && !paused;
        if (!live && !paused) {
            main.append(this.sharedLists());
            if (noHub) main.append(this.noLive());
            else if (!this.link && this.pasteStep) main.append(this.linkStep());
        }
        if (this.link && !noHub) main.append(this.whoCanWatch());
        const pending = (this.viewers?.viewers || []).filter(v => this.addedSinceConfirm(v));
        if (live && pending.length) {
            const n = el('div', 'notice notice-warn alp-notice');
            const first = pending[0].email.split('@')[0];
            // What is true (Security's MUST on task #25884): the Hub lets a person added while live watch at once; Confirm records that the owner checked the list.
            n.append(document.createTextNode(`${pending.length === 1 ? first.charAt(0).toUpperCase() + first.slice(1) : `${people(pending.length)} you added`} can watch now. Confirm to record that you checked. `));
            const c = btn(`Confirm ${people(this.count()).replace(' people', ' viewers').replace(' person', ' viewer')}`, 'btn-primary btn-small alp-confirm', () => this.confirmViewers());
            c.disabled = this.busy; n.append(c); main.append(n);
        }
        if (live || paused) main.append(this.sharedLists());
        if (!live && !paused && this.link && !noHub) main.append(this.choices(), this.box(), this.foot());
        if (paused && this.preview) main.append(this.box(), this.resumeFoot());
        cols.append(main, this.previewPanel());
        d.append(back, cols);
        this.shownEmails = this.emailsNow();
    }

    sharedLists() {
        const two = el('div', 'alp-two');
        const yes = el('div'); yes.append(el('h5', '', 'Shared')); const ul = el('ul', 'alp-yes');
        for (const t of ["The agent's role name", 'Its status (working, idle, waiting, asleep)', 'The title of its current task']) ul.append(el('li', '', t));
        yes.append(ul);
        const no = el('div'); no.append(el('h5', '', 'Never shared by this button')); const ul2 = el('ul', 'alp-no');
        for (const t of ['Chat and what you type', 'The terminal', 'Board posts, files, costs']) ul2.append(el('li', '', t));
        no.append(ul2); two.append(yes, no);
        return two;
    }

    /** Why there is nothing to set up here (task #26618): no Hub linked (with the way to link one), a Hub with no Live yet, or a Hub this computer cannot reach now. One line each. */
    noLive() {
        const f = el('div', 'alp-fld alp-nolive'); f.setAttribute('role', 'status'); f.dataset.hub = this.hub || 'unknown';
        if (this.hub === 'none') {
            const why = el('p', 'alp-why', 'Link a Coral Hub to share a live view. ');
            why.append(btn('Link a Coral Hub', 'alp-lnk', () => importOnce('./settings_modal.js').then(m => m.openSettings?.('hub')).catch(() => {}))); f.append(why);
        } else if (this.hub === 'no_live') f.append(el('p', 'alp-why', "Coral Live isn't available on your Coral Hub yet."));
        else f.append(el('p', 'alp-why', "Coral Hub isn't connected right now, so a live view can't be set up. Try again in a moment."));
        return f;
    }

    /** No link yet: the Hub makes it. The person makes it there and pastes its id (coral-hub, #329134). */
    linkStep() {
        const f = el('div', 'alp-fld alp-linkstep');
        const lab = el('label', '', 'Link from Coral Hub'); lab.htmlFor = 'alp-hub-link'; f.append(lab);
        const row = el('div', 'alp-addrow');
        const inp = el('input', 'alp-inp'); inp.id = 'alp-hub-link'; inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.placeholder = 'Paste the link id'; inp.value = this.linkValue || '';
        inp.oninput = () => { this.linkValue = inp.value; use.disabled = this.busy || !newHubLink(inp.value); };
        let via = this.via || this.hubLinks[0]?.link_id || '';
        const use = btn('Use this link', '', () => this.useLink(inp.value, via)); use.disabled = this.busy || !newHubLink(inp.value);
        row.append(inp, use); f.append(row);
        f.append(el('small', '', 'This Coral Hub cannot make the link from here. On Coral Hub, open Live, turn on "the computer may manage viewers", make the link, then paste its id here. Nothing is shared yet.'));
        if (this.hubLinks.length > 1) {
            const l2 = el('label', 'alp-fld'); l2.append(el('span', '', 'Share through'));
            const sel = el('select', 'alp-inp'); for (const h of this.hubLinks) sel.append(new Option(h.label || h.hub_origin || h.link_id, h.link_id));
            sel.value = via; sel.onchange = () => { this.via = via = sel.value; }; l2.append(sel); f.append(l2);
        }
        return f;
    }

    whoCanWatch() {
        const f = el('div', 'alp-fld alp-who'); f.append(el('span', 'alp-fld-label', 'Who can watch'));
        const list = el('div', 'alp-vlist');
        if (this.viewerErr) { list.append(el('p', 'alp-error', this.viewerErr)); f.append(list); return f; }
        if (!this.viewers) { list.append(el('p', 'alp-mute', 'Reading the list from Coral Hub...')); f.append(list); return f; }
        if (this.unsupported()) { list.append(el('p', 'alp-mute', this.viewers.message || '')); f.append(list); return f; }
        for (const v of this.viewers.viewers || []) {
            const row = el('div', this.addedSinceConfirm(v) ? 'alp-vrow alp-vrow-new' : 'alp-vrow');
            row.append(el('span', 'alp-av', initial(v.email)), el('span', 'alp-em', v.email));
            if (this.addedSinceConfirm(v)) row.append(el('span', 'chip alp-chip-amb', 'added since last confirm'));
            const x = btn('✕', 'alp-x', () => this.removeViewer(v)); x.setAttribute('aria-label', 'Remove this person'); x.disabled = this.busy;
            row.append(x); list.append(row);
        }
        // Names kept after a Stop: offered here, in the same step as the preview and the box, and shared with only when the person adds each one.
        for (const e of this.viewers.kept || []) {
            const row = el('div', 'alp-vrow alp-vrow-kept');
            row.append(el('span', 'alp-av', initial(e)), el('span', 'alp-em', e), el('span', 'alp-mute alp-watched', 'named last time'));
            const add = btn('Add', 'btn-small alp-kept-add', () => this.addViewer(e)); add.setAttribute('aria-label', 'Add this person again'); add.disabled = this.busy || this.count() >= (this.viewers.max || 25);
            row.append(add); list.append(row);
        }
        const row = el('div', 'alp-addrow');
        const inp = el('input', 'alp-inp'); inp.type = 'email'; inp.autocomplete = 'off'; inp.placeholder = 'name@company.com'; inp.maxLength = 254; inp.setAttribute('aria-label', 'Email of a person who can watch'); inp.value = this.addValue || '';
        const add = btn('Add', 'alp-add', () => { const v = inp.value.trim(); if (v) this.addViewer(v); });
        inp.oninput = () => { this.addValue = inp.value; };
        inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add.click(); } };
        add.disabled = inp.disabled = this.busy || this.count() >= (this.viewers.max || 25);
        row.append(inp, add); list.append(row); f.append(list);
        f.append(el('small', '', 'Each person signs in to Coral Hub with this email. Nobody else can open the page, with or without the link.'));
        if ((this.viewers.kept || []).length) f.append(el('small', 'alp-kept-where', `People named last time are kept ${String(this.viewers.kept_where || 'on this computer').replace(/^On /, 'on ').replace(/\.$/, '')}. Nobody is shared with again until you add them.`));
        return f;
    }

    choices() {
        const two = el('div', 'alp-two');
        const a = el('label', 'alp-fld'); a.append(el('span', 'alp-fld-label', 'Share through'));
        const via = this.link?.via; const name = via?.name || via?.id || 'Coral Hub';
        const s1 = el('select', 'alp-inp'); s1.append(new Option(name, via?.id || '')); s1.disabled = true; a.append(s1);
        const b = el('label', 'alp-fld'); b.append(el('span', 'alp-fld-label', 'Ask me again after'));
        const s2 = el('select', 'alp-inp alp-period');
        for (const d of ASK_AGAIN_DAYS) s2.append(new Option(d === 1 ? '1 day' : `${d} days`, String(d)));
        s2.value = String(this.period); s2.disabled = this.busy;
        s2.onchange = () => this.act(() => this.setPeriod(Number(s2.value)));
        b.append(s2); two.append(a, b);
        return two;
    }

    box() {
        const lab = el('label', 'alp-chk');
        const c = el('input'); c.type = 'checkbox'; c.className = 'alp-read'; c.checked = this.read; c.disabled = this.busy || !this.preview || !this.viewers;
        c.onchange = () => { this.read = c.checked; this.render(); };
        const n = this.count();
        const words = this.state() === 'paused' ? `I read the preview. Go on sharing it with the ${people(n)} named above for ${this.period === 1 ? '1 more day' : `${this.period} more days`}.` : this.unsupported() ? 'I read the preview. Share it on Coral Hub.' : `I read the preview. Share it with the ${people(n)} named above.`;
        lab.append(c, el('span', '', words));
        return lab;
    }

    foot() {
        const f = el('div', 'alp-foot');
        const go = btn('Go live', 'btn-primary alp-go', () => this.goLive()); go.disabled = this.busy || !this.preview || !this.read || !this.viewers;
        const cancel = btn('Cancel', 'alp-cancel', () => this.close());
        f.append(go, cancel, el('span', 'alp-sp'), el('span', 'alp-fine', 'You can stop at any time. What a viewer already saw cannot be taken back.'));
        return f;
    }
    resumeFoot() {
        const f = el('div', 'alp-foot');
        const go = btn('Confirm and go on', 'btn-primary alp-resume', () => this.resume()); go.disabled = this.busy || !this.read || !this.viewers;
        f.append(go, btn('Cancel', 'alp-cancel', () => { this.preview = null; this.read = false; this.render(); }));
        return f;
    }

    liveCard() {
        const l = this.link; const c = el('div', 'alp-card');
        const top = el('div', 'alp-crow'); const b = el('b'); b.append(el('i', 'alp-dot'), document.createTextNode(` Live since ${when(l.live_since)}`));
        top.append(b, el('span', 'alp-mute', `Started by ${!l.created_by || l.created_by === 'Operator' ? 'you' : l.created_by} at this computer`)); c.append(top);
        const left = daysLeft(l.reconfirm_due); const watched = agoS(l.last_viewed_age_s);
        const via = l.via?.name || 'Coral Hub';
        c.append(el('p', 'alp-mute', [`Through ${via}.`, left === null ? '' : left === 0 ? 'Coral asks you again today.' : `Coral asks you again in ${left === 1 ? '1 day' : `${left} days`}.`, watched ? `Last watched ${watched}, as the Hub reports.` : ''].filter(Boolean).join(' ')));
        const acts = el('div', 'alp-acts');
        const stop = btn('Stop sharing now', 'btn-danger alp-stop', () => this.stop()); stop.disabled = this.busy;
        const pause = btn('Pause', 'alp-pause', () => this.pause()); pause.disabled = this.busy;
        acts.append(stop, pause); c.append(acts);
        c.append(el('p', 'alp-fine', 'Stop ends the page at once, from this computer. Pause hides it; going on again needs your confirm here.'));
        return c;
    }
    pausedCard() {
        const l = this.link; const c = el('div', 'alp-card alp-card-warn');
        const top = el('div', 'alp-crow');
        const why = l.paused_reason === 'not_reconfirmed' ? 'Live is paused: it is time to confirm again' : l.paused_reason === 'restart' ? 'Live is paused: the agent restarted' : l.paused_reason === 'hub' ? 'Live is paused by Coral Hub' : 'Live is paused';
        top.append(el('b', '', why), el('span', 'chip alp-pausechip', 'Paused')); c.append(top);
        c.append(el('p', '', `Your viewers see "Paused by the owner". Read the preview and confirm to go on for ${this.period === 1 ? '1 more day' : `${this.period} more days`}.`));
        const acts = el('div', 'alp-acts');
        const go = btn('Read the preview and confirm', 'btn-primary alp-read-confirm', () => this.loadPreview()); go.disabled = this.busy || !!this.preview;
        const stop = btn('Stop sharing', 'btn-danger alp-stop', () => this.stop()); stop.disabled = this.busy;
        acts.append(go, stop); c.append(acts);
        return c;
    }

    previewPanel() {
        const pv = el('section', 'alp-pv'); pv.setAttribute('aria-label', 'Preview');
        pv.append(el('div', 'alp-eyebrow', 'Preview'), el('h4', '', 'Exactly what your viewers see'));
        const s = this.state();
        const agent = this.preview?.frame?.agents?.[0] || ((s === 'live' || s === 'paused') ? this.liveAgent() : null);
        if (!agent) {
            const e = el('div', 'alp-pub alp-pub-blank');
            const load = btn('Load preview', 'alp-load', () => this.loadPreview()); load.disabled = this.busy || !this.link;
            e.append(load, el('p', 'alp-mute', this.link || !this.t.local ? 'Load and read the preview before you go live.' : 'The preview loads once the link on Coral Hub is made.'));
            pv.append(e); return pv;
        }
        const pub = el('div', 'alp-pub');
        const h = el('div', 'alp-pubh'); h.append(el('b', '', this.link?.team || this.t.team), el('span', 'alp-pub-mute', 'Live · read only')); // the team name the Hub was sent, as viewers see it
        const row = el('div', 'alp-pubrow'); const who = el('div'); who.append(el('b', '', agent.role), el('div', 'alp-pub-mute', ({ working: 'Working', idle: 'Idle', waiting: 'Waiting', asleep: 'Asleep' })[agent.status] || agent.status || ''));
        row.append(el('span', 'alp-av alp-pub-av', initials(agent.role)), who);
        pub.append(h, row);
        if (agent.task) { const t = el('div', 'alp-pubtask'); t.append(el('small', '', 'Current task'), document.createTextNode(agent.task)); pub.append(t); }
        pub.append(el('div', 'alp-pub-mute alp-pubf', 'Nothing else is on this page.'));
        pv.append(pub);
        return pv;
    }
    /** While live, the panel shows the approved agent as the server lists it (role, status, and no task text it does not have): the frame itself is loaded on "Read the preview". */
    liveAgent() { const a = (this.link?.agents || []).find(x => x.key === this.t.key && x.in_view !== false); return a ? { role: a.role, status: a.status, task: '' } : null; }
}

