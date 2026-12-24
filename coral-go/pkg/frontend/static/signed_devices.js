/* A computer's "Require a trusted device for Hub actions" switch (Settings › Coral Hub on that computer, #21883) on the Computers list and on a computer's page (task #25487, coral-hub #21947).
 * The state is the computer's own GET /api/device-keys/list require_trusted_device. On or Off only when it is a real boolean; anything else (the field missing or not a boolean, a refusal, an error,
 * an offline computer) is Unavailable, never Off. Every row kind uses this one cell: this computer, a remote one and a Hub-linked one. */
import { serverFetch } from './server_base.js';

/** The column's and the fact's label: the switch's own name, shortened. */
export const SIGNED_LABEL = 'Trusted device required';
const WORDS = { on: 'On', off: 'Off', unavailable: 'Unavailable', checking: 'Checking' };
const TITLES = {
    on: 'This computer refuses Hub actions that are not signed by a trusted device.',
    off: 'This computer accepts Hub actions without a device signature.',
    unavailable: 'Coral could not read this setting from the computer.',
    checking: 'Reading this setting from the computer.',
};
const FRESH_MS = 60000; // the list redraws every few seconds; a computer is asked once a minute
const reads = new Map(); // server id -> { at, state, done, promise }

/** The state a /api/device-keys/list answer says: 'on' and 'off' only for a real boolean. */
export const signedState = body => (body && typeof body === 'object' && typeof body.require_trusted_device === 'boolean' ? (body.require_trusted_device ? 'on' : 'off') : 'unavailable');

function read(id, online) {
    if (!online) { reads.delete(id); return { state: 'unavailable', done: true }; }
    const had = reads.get(id);
    if (had && (!had.done || Date.now() - had.at < FRESH_MS)) return had;
    const r = { at: Date.now(), state: had ? had.state : 'checking', done: false };
    r.promise = serverFetch(id, '/api/device-keys/list', { cache: 'no-store' })
        .then(res => (res.ok ? res.json() : null))
        .then(signedState, () => 'unavailable')
        .then(s => { r.state = s; r.done = true; return s; });
    reads.set(id, r);
    return r;
}

function paint(el, state) {
    el.className = `signed-devices signed-devices-${state}`;
    el.dataset.signedDevices = state;
    el.textContent = WORDS[state];
    el.title = TITLES[state];
}

/** The state as one word in a span, for a row's cell and a page's fact. id is the computer ('local' for this one); online false reads nothing and says Unavailable. */
export function signedDevicesEl(id, online) {
    const r = read(id || 'local', online === true);
    const el = document.createElement('span');
    paint(el, r.state);
    if (!r.done) r.promise.then(s => paint(el, s));
    return el;
}

/** Forget what was read, so the next draw asks again (a computer's page opening). A read still in flight is kept: it is already fresh, and opening a page from the keyboard and by a click both forget. */
export function forgetSignedDevices(id) { const r = reads.get(id); if (r && r.done) reads.delete(id); }

/** What the column sorts by: On, then Off, then Unavailable (and a computer not read yet). Every header but Tags sorts. */
export function signedSortValue(id) { const r = reads.get(id || 'local'); return r && r.state === 'on' ? 2 : r && r.state === 'off' ? 1 : 0; }
