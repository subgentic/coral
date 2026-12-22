/* Subscription quota card (task #28570, goal #479, the approved mock of task #28563).
 *
 * Two placements share one read: a compact card at the bottom of the Inbox's sidebar and an expanded card at the top of the Usage page. Only providers signed in with a subscription are
 * listed (the server decides: GET /api/quota); none listed or a refusal (403, 404) hides the card without a word; through a Hub each online computer of the owner is asked and its providers are labelled with it. The module and quota.css load only when a placement mounts
 * (importOnce / loadStyles), so the start path carries nothing for it. One read serves every mounted card; it repeats every 5 minutes while a card is on screen and the tab is visible,
 * and the Refresh button (POST /api/quota/refresh, a re-read of every provider) is the only other ask: never a redraw's. */
import { serverFetch, LOCAL_SERVER, isCloud, personalInboxSources } from './server_base.js';
import { serverLabel } from './server_status.js';
import { loadStyles } from './lazy_styles.js';

await loadStyles('quota.css');

const NAMES = { claude: 'Claude', agy: 'Antigravity', codex: 'Codex' };
const LIMITS = { '5h': '5-hour limit', weekly: 'Weekly' };
const POLL_MS = 300000;
const hosts = new Map(); // host element -> { full }
let data = null, failed = false, busy = false, timer = null, reading = null, note = '';

export const provName = p => NAMES[p] || String(p || '');
/** The percentage drawn for a window: a whole number 0 to 100, or null when no reading stands (a reset time already passed). */
export function usedPercent(w) {
    const f = w && w.used_fraction;
    return typeof f === 'number' && Number.isFinite(f) ? Math.max(0, Math.min(100, Math.round(f * 100))) : null;
}
export const levelOf = pct => (pct >= 95 ? 'red' : pct >= 80 ? 'amber' : '');
/** "just now", "2m ago", "3h ago", "2d ago" from an RFC3339 time; '' when it is not one. */
export function freshness(iso, now = Date.now()) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
}
/** "Resets at 6:40 PM" today, "Resets Fri 4:00 PM" within the week, "Resets Dec 22, 3:38 PM" later; '' with no time. */
export function resetWords(iso, now = new Date()) {
    const d = new Date(iso);
    if (!iso || !Number.isFinite(d.getTime())) return '';
    const hm = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return `Resets at ${hm}`;
    if (d - now < 6 * 86400000 && d > now) return `Resets ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hm}`;
    return `Resets ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${hm}`;
}

function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
}

function limitRow(w, label, who = '') {
    const pct = usedPercent(w), lvl = pct == null ? '' : levelOf(pct), name = label || LIMITS[w.window] || String(w.window || ''), aria = who ? `${who} ${name}` : name;
    const row = el('div', 'quota-lim'), head = el('div', 'quota-lh'), right = el('span', 'quota-r');
    head.append(el('span', 'quota-n', name));
    const reset = resetWords(w.resets_at);
    if (reset) right.append(document.createTextNode(reset));
    if (pct != null) right.append(el('b', lvl, `${pct}% used`));
    else right.append(el('b', 'quota-unknown', 'Waiting for a new reading'));
    head.append(right);
    row.append(head);
    if (pct != null) {
        const track = el('div', 'quota-track'), fill = el('div', `quota-fill ${lvl}`.trim());
        track.setAttribute('role', 'progressbar'); track.setAttribute('aria-label', aria);
        track.setAttribute('aria-valuenow', String(pct)); track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100');
        track.setAttribute('aria-valuetext', `${pct}% used${reset ? `, ${reset.toLowerCase()}` : ''}`);
        fill.style.width = `${pct}%`;
        track.append(fill); row.append(track);
    }
    return row;
}
const order = w => (w.window === '5h' ? 0 : w.window === 'weekly' ? 1 : 2);
const sorted = ws => [...ws].sort((a, b) => order(a) - order(b));

function providerBlock(p, full) {
    const box = el('div', 'quota-prov'), head = el('div', 'quota-ph');
    const name = provName(p.provider);
    head.append(el('b', '', name));
    const where = [p.computer, p.team].filter(x => typeof x === 'string' && x).join(' · '); // untrusted text: textContent only
    if (where) head.append(el('span', 'quota-where', where));
    const age = freshness(p.as_of), src = [p.source, p.stale ? (age ? `last read ${age}` : 'out of date') : age].filter(Boolean).join(' · ');
    if (src) head.append(el('small', p.stale ? 'quota-stale' : '', src));
    box.append(head);
    const ws = Array.isArray(p.windows) ? p.windows : [], plain = ws.filter(w => !w.group), grouped = ws.filter(w => w.group);
    if (full || plain.length) for (const w of sorted(plain)) box.append(limitRow(w, '', name));
    if (full) {
        const names = [...new Set(grouped.map(w => w.group))];
        for (const g of names) {
            const grp = el('div', 'quota-grp'); grp.append(el('div', 'quota-gn', g));
            for (const w of sorted(grouped.filter(x => x.group === g))) grp.append(limitRow(w, '', `${name} ${g}`));
            box.append(grp);
        }
    } else if (!plain.length) for (const w of sorted(grouped)) box.append(limitRow(w, `${w.group} · ${LIMITS[w.window] || w.window}`, name));
    if (full) {
        const b = el('button', 'btn quota-refresh', 'Refresh'); b.type = 'button'; b.setAttribute('aria-label', `Refresh ${name} quota`); b.dataset.quotaRefresh = '1'; if (busy) b.textContent = 'Refreshing…';
        box.append(b);
    }
    return box;
}

function paint() {
    for (const [host, { full }] of hosts) {
        if (!host.isConnected) { hosts.delete(host); continue; }
        const ps = data && Array.isArray(data.providers) ? data.providers.filter(p => p && Array.isArray(p.windows) && p.windows.length) : [];
        host.hidden = !ps.length;
        if (!ps.length) { host.replaceChildren(); continue; }
        const sec = el('section', `quota ${full ? 'quota-full' : 'quota-compact'}`);
        const id = `quota-title-${full ? 'full' : 'compact'}`;
        sec.setAttribute('aria-labelledby', id);
        const head = el('div', 'quota-qh'), title = el(full ? 'h2' : 'span', 'quota-t', full ? 'Plan limits' : 'Quota');
        title.id = id; head.append(title);
        if (!full) {
            const b = el('button', 'btn btn-quiet quota-refresh', busy ? 'Refreshing…' : 'Refresh'); b.type = 'button'; b.setAttribute('aria-label', 'Refresh quota'); b.dataset.quotaRefresh = '1';
            if (busy) b.setAttribute('aria-disabled', 'true');
            head.append(b);
        }
        sec.append(head);
        if (full) sec.append(el('p', 'quota-note', 'Subscription providers only. API-key providers are in Cost below.'));
        const list = el('div', full ? 'quota-grid' : 'quota-list');
        for (const p of ps) list.append(providerBlock(p, full));
        sec.append(list);
        if (failed) { const e = el('div', 'quota-err'); e.append(el('span', '', 'Could not refresh quota.')); sec.append(e); }
        const live = el('p', 'sr-only', note); live.setAttribute('role', 'status'); sec.append(live);
        if (busy) for (const b of sec.querySelectorAll('button')) b.setAttribute('aria-disabled', 'true'); // still focusable: a pressed button keeps the keyboard's place
        const had = host.contains(document.activeElement) ? [...host.querySelectorAll('[data-quota-refresh]')].indexOf(document.activeElement) : -1;
        host.replaceChildren(sec);
        if (had >= 0) sec.querySelectorAll('[data-quota-refresh]')[had]?.focus({ preventScroll: true }); // the redraw replaced the button that was pressed: the new one takes the focus
    }
}

/** The computers asked: this one; through a Hub, each online computer of the owner (a computer that refuses or is down adds nothing). */
const sources = () => (isCloud() ? personalInboxSources().filter(c => c.owner === true && c.status === 'online') : [{ id: LOCAL_SERVER }]);
async function readOne(server, path, init) {
    const r = await serverFetch(server, path, init).catch(() => null);
    if (!r || !r.ok) return r ? { refused: true } : { down: true };
    const j = await r.json().catch(() => null);
    return j && j.v === 1 && Array.isArray(j.providers) ? j : { refused: true };
}
/** One answer from every computer: their providers together, each labelled with its computer when more than one answers. null with no computer to ask. */
async function read(path, init) {
    const cs = sources();
    if (!cs.length) return null;
    const got = await Promise.all(cs.map(async c => [c, await readOne(c.id, path, init)]));
    const ok = got.filter(([, j]) => j.providers);
    if (!ok.length) return got.some(([, j]) => j.down) ? { down: true } : { refused: true };
    const many = ok.length > 1, providers = [];
    for (const [c, j] of ok) for (const p of j.providers) providers.push(many && !p.computer ? { ...p, computer: serverLabel(c.id) || c.label || c.id } : p);
    return { ...ok[0][1], providers };
}

/** One read for every mounted card. A refusal or a failed first read leaves the card hidden. */
export function readQuota() {
    if (reading) return reading;
    reading = (async () => {
        const j = await read('/api/quota', { cache: 'no-store' });
        if (j && j.providers) { data = j; failed = false; } else if (j && j.refused) data = null; // a refusal: none shown
        paint();
    })().finally(() => { reading = null; });
    return reading;
}

export async function refreshQuota() {
    if (busy) return;
    busy = true; note = ''; paint();
    const j = await read('/api/quota/refresh', { method: 'POST' });
    busy = false;
    if (j && j.providers) { data = j; failed = false; note = 'Quota refreshed.'; } else if (j && j.refused) { data = null; } else failed = !!data;
    if (failed) note = 'Could not refresh quota.';
    paint();
}

function arm() {
    clearTimeout(timer); timer = null;
    if (![...hosts.keys()].some(h => h.isConnected)) return;
    timer = setTimeout(async () => { timer = null; if (!document.hidden) await readQuota(); arm(); }, POLL_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && hosts.size) readQuota(); });
document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-quota-refresh]');
    if (b && [...hosts.keys()].some(h => h.contains(b))) refreshQuota();
});

/** Draw the quota into `host` (hidden until a subscription provider is listed). full: the Usage page's expanded card. Safe to call again for the same host. */
export function mountQuota(host, { full = false } = {}) {
    if (!host) return;
    hosts.set(host, { full });
    host.hidden = true;
    if (data) paint();
    readQuota().then(arm);
}
