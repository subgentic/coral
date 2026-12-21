/* Settings > Coral Hub and remote access > Live (v2.2.0, task #28294): the two switches, "Allow Live from the Hub" and "Allow public links".
 * Both are off until a person turns them on here; the Hub can only turn them off. This computer's own routes only (GET and PUT /api/live/settings,
 * never tunneled): when the page is shown through a Hub or for another computer the read is refused and the group stays hidden.
 * What the Hub (or a Hub account's label) supplied is untrusted text: it is set with textContent, never as markup. */
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';

const settingsCall = async body => (await importOnce('./live_needs.js')).liveSettings(body);

const NOTICE_KEY = 'coral-live-hub-notice-dismissed'; // the same key as the Inbox strip: dismissing one dismisses both
const NAMES = { allow_live_from_hub: 'Allow Live from the Hub', allow_public: 'Allow public links' };
const $ = id => document.getElementById(id);
let busy = false;

const label = s => String(s || '').slice(0, 40);
const ago = at => {
    const m = Math.max(0, Math.round((Date.now() / 1000 - at) / 60));
    return m < 1 ? 'just now' : m === 1 ? '1 minute ago' : m < 60 ? `${m} minutes ago` : m < 120 ? '1 hour ago' : `${Math.round(m / 60)} hours ago`;
};
const stoppedWords = n => (n > 0 ? ` ${n} live ${n === 1 ? 'link was' : 'links were'} stopped.` : '');

function icon(name) { const i = document.createElement('span'); i.className = 'material-icons'; i.setAttribute('aria-hidden', 'true'); i.textContent = name; return i; }

function paint(v) {
    const root = $('settings-live');
    if (!root) return;
    root.hidden = false;
    loadStyles('live_controls.css');
    const rows = [['allow_live_from_hub', v.allow_live_from_hub, v.live_from_hub_via, v.live_from_hub_by, 'settings-live-from-hub'],
                  ['allow_public', v.allow_public, v.public_via, v.public_by, 'settings-live-public']];
    for (const [key, on, via, by, id] of rows) {
        const box = $(id); if (box) box.checked = !!on;
        const src = $(`${id}-src`); if (!src) continue;
        // Where it last changed: said whenever the Hub set it, on or off, while it still stands
        const hub = via === 'hub';
        src.hidden = !hub;
        if (hub) {
            const n = v.hub_notice && v.hub_notice.switch === key ? v.hub_notice : null;
            src.replaceChildren(icon('cloud'), document.createTextNode(`Turned ${on ? 'on' : 'off'} from the Hub${by ? ' by ' + label(by) : ''}${n && !on ? ', ' + ago(n.at) : ''}`));
        }
    }
    paintNotice(v.hub_notice);
}

function paintNotice(n) {
    const box = $('settings-live-notice');
    if (!box) return;
    const key = n ? `${n.switch}:${n.at}` : '';
    if (!n || !NAMES[n.switch] || browserLocal.get(NOTICE_KEY) === key) { box.hidden = true; box.replaceChildren(); return; }
    const t = document.createElement('div');
    const h = document.createElement('p'); const b = document.createElement('strong'); b.textContent = `${NAMES[n.switch]} was turned off from the Hub`; h.append(b);
    const s = document.createElement('p'); s.className = 'coral-live-muted'; s.textContent = `By ${label(n.by)}, ${ago(n.at)}.${stoppedWords(n.stopped)}`;
    t.append(h, s);
    const x = document.createElement('button'); x.type = 'button'; x.className = 'coral-live-hubx'; x.setAttribute('aria-label', 'Dismiss'); x.textContent = '✕';
    x.onclick = () => { browserLocal.set(NOTICE_KEY, key); paintNotice(null); };
    box.replaceChildren(icon('info'), t, x);
    box.hidden = false;
}

function say(text) { const m = $('settings-live-msg'); if (m) { m.textContent = text; m.hidden = !text; } }

export async function loadLiveSwitches() {
    try {
        const r = await settingsCall();
        if (!r.ok) { const root = $('settings-live'); if (root) root.hidden = true; return; }
        paint(await r.json());
    } catch { const root = $('settings-live'); if (root) root.hidden = true; }
}

async function change(box) {
    if (busy) { box.checked = !box.checked; return; } // a second change while one is in flight: put it back, the page never shows a state the server did not get
    busy = true; say('');
    const want = box.checked;
    try {
        const r = await settingsCall({ [box.dataset.liveSwitch]: want });
        if (!r.ok) throw new Error();
        paint(await r.json());
    } catch { box.checked = !want; say('That switch could not be changed. Try again.'); } finally { busy = false; }
}

export function initLiveSwitches() {
    const root = $('settings-live');
    if (!root) return;
    if (!root.dataset.bound) {
        root.dataset.bound = '1';
        root.querySelectorAll('input[data-live-switch]').forEach(b => b.addEventListener('change', () => change(b)));
        document.addEventListener('coral-settings-group', e => { if (e.detail?.id === document.getElementById('settings-pane-network')?.dataset.group) loadLiveSwitches(); }); // only this group's pane re-reads
    }
    loadLiveSwitches();
}
