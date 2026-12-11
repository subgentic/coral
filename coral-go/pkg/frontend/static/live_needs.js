// Persistent local Needs-you cards (#21030). Refresh uses the list route, which
// applies the backend's clock. No timer and no dismiss/reconfirm from a feed.
import { importOnce } from './import_once.js';
const { answeredLocally } = await importOnce('./owner_refusal.js');
import { loadStyles } from './lazy_styles.js';
const { attentionLinks, localLiveLinks, onLiveLinks, liveRenewalCopy } = await importOnce('./live_links.js');
let host = null, team = ''; 
export const liveAttentionCount = () => attentionLinks().length;
export function watchLiveAttention(fn) { return onLiveLinks(() => { paint(); fn(); }); }
// Needs you redraws on every live update, several in a second: from there one list read serves 15 s, as the asks' own read does (task #24605: 11 reads a minute
// on a busy Coral). refreshLiveAttention itself always reads (the first mount, a link this page changed); a hidden tab's next redraw reads again on its return.
let lastRead = 0;
const FRESH_MS = 15000;
document.addEventListener('visibilitychange', () => { if (!document.hidden) lastRead = 0; });
export function refreshLiveAttentionOnRedraw() { if (Date.now() - lastRead < FRESH_MS) return; refreshLiveAttention(); }
export async function refreshLiveAttention() {
    if (!answeredLocally('')) return;
    lastRead = Date.now();
    const links = await localLiveLinks('');
    if (links !== null) { await loadStyles('live_controls.css'); paint(); }
}
export function mountLiveAttention(target, teamName = '') {
    if (!answeredLocally('')) return;
    host = target; team = teamName;
    paint();
}
function paint() {
    if (!host?.isConnected) return;
    host.querySelector(':scope > .coral-live')?.remove();
    const links = attentionLinks().filter(l => !team || l.team === team);
    const empty = host.querySelector('.empty-state');
    if (empty) empty.hidden = links.length > 0;
    if (!links.length) return;
    const root = document.createElement('section'); root.className = 'coral-live'; root.setAttribute('aria-label', 'Live links');
    for (const link of links) {
        if (link.draft?.agent_key) { root.append(oneAgentRow(link)); continue; }
        const card = document.createElement('section'); card.className = 'coral-live-card coral-live-needs';
        const title = document.createElement('h2');
        const due = link.state === 'paused' || link.notice_at && Date.now() >= Date.parse(link.notice_at);
        title.textContent = due ? 'Re-confirm your live link' : 'Coral Live is on';
        const copy = document.createElement('p');
        copy.textContent = link.state === 'paused' ? 'Re-confirm missed. The whole link is paused. Review and confirm at this computer to resume.' : `${link.team} · Created by ${link.created_by || 'you'}${link.live_since ? ' · Live since ' + new Date(Date.parse(link.live_since)).toLocaleString() : ''}`;
        const chat = document.createElement('p');
        chat.textContent = due && link.state === 'live' ? liveRenewalCopy(link) : 'Chat: ' + (link.agents?.find(a => a.chat && a.in_view !== false)?.role || 'off') + '.';
        const viewed = document.createElement('small');
        if (Number.isInteger(link.last_viewed_age_s) && link.last_viewed_age_s >= 0 && link.last_viewed_age_s <= 31 * 86400) viewed.textContent = `Last viewed ${Math.floor(link.last_viewed_age_s / 60)} minutes ago (as the Hub reports)`;
        const note = document.createElement('p'); note.className = 'coral-live-muted'; note.textContent = 'Stopping ends new sharing. What a viewer already copied cannot be recalled.';
        const actions = document.createElement('div'); actions.className = 'coral-live-actions';
        const open = document.createElement('button'); open.type = 'button'; open.textContent = due ? 'Review and re-confirm' : 'Review live link';
        open.onclick = () => importOnce('./team_settings_modal.js').then(m => m.openTeamSettings(link.team, { section: 'live' }));
        const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'coral-live-danger'; stop.textContent = 'Stop sharing now';
        const feedback = document.createElement('p'); feedback.setAttribute('role', 'status');
        stop.onclick = async () => {
            if (!answeredLocally('')) return;
            stop.disabled = true;
            try {
                const r = await fetch(`/api/live/links/${encodeURIComponent(link.id)}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                if (!r.ok) throw new Error();
                await refreshLiveAttention();
            } catch { feedback.textContent = 'Sharing could not be stopped. Try again.'; stop.disabled = false; }
        };
        actions.append(open, stop); card.append(title, copy, chat, viewed, note, actions, feedback); root.append(card);
    }
    host.prepend(root);
}

// One agent's link (task #25884, the approved mock): one row that stays while live and cannot be dismissed. It names the agent and how many people can watch, as the Hub last said; never an email.
const when = iso => { const d = new Date(Date.parse(iso)); if (!Number.isFinite(d.getTime())) return ''; const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? `${hm} today` : `${d.toLocaleDateString()} ${hm}`; };
const agoS = s => (Number.isInteger(s) && s >= 0 && s <= 31 * 86400 ? (s < 60 ? 'less than a minute ago' : s < 120 ? '1 minute ago' : s < 7200 ? `${Math.floor(s / 60)} minutes ago` : `${Math.floor(s / 3600)} hours ago`) : '');
function oneAgentRow(link) {
    const key = link.draft.agent_key;
    const role = link.agents?.find(a => a.key === key)?.role || key;
    const paused = link.state === 'paused';
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const row = el('div', 'coral-live-nrow');
    const chip = el('span', paused ? 'chip coral-live-chip coral-live-chip-paused' : 'chip coral-live-chip');
    if (!paused) chip.append(el('i', 'coral-live-dot'));
    chip.append(document.createTextNode(paused ? 'Live paused' : 'Live'));
    const n = link.viewers?.read ? link.viewers.count : null;
    const main = el('div', 'coral-live-nmain');
    main.append(el('b', '', paused ? `${role}: Live is paused, confirm to go on` : n === null ? `${role} is live` : `${role} is live for ${n === 1 ? '1 person' : `${n} people`}`));
    const facts = [link.live_since ? `Since ${when(link.live_since)}` : '', `started by ${!link.created_by || link.created_by === 'Operator' ? 'you' : link.created_by}`, agoS(link.last_viewed_age_s) ? `last watched ${agoS(link.last_viewed_age_s)}` : ''].filter(Boolean);
    if (n !== null && !paused) facts.push(`${n === 1 ? '1 person' : `${n} people`} can watch`);
    main.append(el('div', 'coral-live-muted', facts.join(' · ')));
    const badge = el('span', 'coral-live-badge', 'Stays here while live');
    const review = el('button', 'coral-live-review', 'Review'); review.type = 'button';
    review.onclick = () => importOnce('./agent_live_page.js').then(m => m.openLivePage({ team: link.team, key, local: true }));
    const stop = el('button', 'coral-live-danger', 'Stop sharing now'); stop.type = 'button';
    const feedback = el('p'); feedback.setAttribute('role', 'status');
    stop.onclick = async () => { // no "are you sure": stopping must be fast (condition 2)
        if (!answeredLocally('')) return;
        stop.disabled = true;
        try {
            await importOnce('./agent_live_entry.js').then(m => m.stopLive(link)); // the one Stop call of a one-agent link
            await refreshLiveAttention();
            document.dispatchEvent(new CustomEvent('coral:live-changed', { detail: { stopped: n } }));
        } catch { feedback.textContent = 'Sharing could not be stopped. Try again.'; stop.disabled = false; }
    };
    row.append(chip, main, badge, review, stop, feedback);
    return row;
}
