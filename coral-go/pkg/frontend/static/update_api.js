/* Everything the auto-update UI says to the server, in one place (#5275), so the final route names drop in here and nowhere else. The two routes of the design (Security's section 13 of #5231) are
 * GET /api/system/update and POST /api/system/update/relaunch {ack}; the two below them are PROVISIONAL (the design has no local route to check now or to save the two switches yet).
 *
 * The status, as the server sends it:
 *   { enabled, installed, state: none|staged|applying|failed,
 *     staged: { version, staged_at, days_ready, verified },
 *     relaunch: { available, reason, hub_allowed, restarts: [{ session_id, name, state, after?, resumes? }], wake_cap?, tmux_agents_restart, ack },
 *     last_result: { at, from, to, result: relaunched|refused|failed_rolled_back, by },
 *     checked_at?, install_kind? (homebrew|unsupported), upgrade_command?, auto? }
 * The fields marked ? are not in the design yet; the UI treats each as absent when it is not sent. */

import { serverBase, isLocalServer, apiFetch } from './server_base.js';
import { importOnce } from './import_once.js';
import { setUpdatesEnabled } from './update_flag.js';
const { noteRelaunchSent } = await importOnce('./relaunch_badge.js'); // lazy modules load the others they need through importOnce

const ROUTES = {
    status: '/api/system/update',
    relaunch: '/api/system/update/relaunch', // a machine behind Coral Hub: the hub's owner relaunches it
    relaunchLocal: '/api/system/update/relaunch-local', // this computer, from its own dashboard (#5280 step 3): same acknowledgement, a route of its own
    cloudStatus: '/api/cloud/status', // GET: hub_relaunch_updates is where the saved switch is read
    hubRelaunch: '/api/cloud/hub-relaunch', // PUT {allow}: the switch Coral Hub may relaunch this Coral (#5280)
    check: '/api/system/update/check', // POST: one background check, local only
    install: '/api/system/update/install', // POST {version}: Windows installs from this computer's own dashboard only (#166, #7338); Windows Installer then asks the person (UAC)
    prefs: '/api/system/update/settings', // PUT {auto}: check for updates automatically, local only
};

/** What the server serves beyond the status, the relaunch and the hub switch. Both are off until a route is registered (QA, #5302): Check now and the auto switch are not drawn, and nothing is sent to a path that answers 404. */
export const serverHas = { check: true, autoPref: true }; // the server has both routes now (#5280 step 3 B); they answer 404 only where the update feature is off, and then the whole UI is off too

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const INSTALL_KINDS = ['app', 'msi', 'portable', 'tarball', 'homebrew', 'unwritable'];
const CHECKED_RESULTS = ['up_to_date', 'staged', 'already_staged', 'not_promoted', 'failed', 'rate_limited', 'unknown'];
const HUB_STATES = ['hub_relaunch_off', 'checking', 'failed', 'staged', 'not_checked', 'up_to_date']; // the closed words a computer's status through Coral Hub carries (hub_state, #13258)
const NOT_READY = ['not_checked', 'up_to_date', 'not_promoted', 'backoff', 'rate_limited', 'check_failed', 'unsupported_install', 'switch_off', 'applying'];
const ROLLBACK_REASONS = ['did_not_start', 'not_healthy', 'swap_failed', 'verify_failed', 'other'];
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const SOURCE_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;
/** Where Coral's releases are: the only address the update prompt links to, a constant of this page and never the status's own word (#6292: the status names the repository, this page decides what it links). */
export const RELEASES_REPO = 'subgentic/coral';
export const RELEASES_URL = `https://github.com/${RELEASES_REPO}`;

/** The one action's two names (#7360): "Update and relaunch" on macOS and Linux, "Install update" on Windows (it installs from this page and does not relaunch). Every button, control and title says one of them. */
export const ACT_RELAUNCH = 'Update and relaunch';
export const ACT_INSTALL = 'Install update';
export const actName = (s) => (installsLocally(s) ? ACT_INSTALL : ACT_RELAUNCH);
/** The release notes of a version on the one repository this page links to (a constant of this page; the version is checked to be a plain version word); '' when the word is not one. */
export function releaseNotesUrl(version) { return /^[0-9][0-9A-Za-z.+-]{0,40}$/.test(String(version || '')) ? `${RELEASES_URL}/releases/tag/v${version}` : ''; }


/** The status with every field present and of its type (an older or newer server never throws in the UI). */
export function normalizeStatus(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const staged = raw.staged && typeof raw.staged === 'object' ? { version: str(raw.staged.version), stagedAt: str(raw.staged.staged_at), days: Math.max(0, Math.floor(num(raw.staged.days_ready))), verified: raw.staged.verified === true } : null;
    const r = raw.relaunch && typeof raw.relaunch === 'object' ? raw.relaunch : {};
    const last = raw.last_result && typeof raw.last_result === 'object' ? { at: str(raw.last_result.at), from: str(raw.last_result.from), to: str(raw.last_result.to), result: str(raw.last_result.result), by: str(raw.last_result.by) } : null;
    return {
        enabled: raw.enabled === true,
        hubState: HUB_STATES.includes(raw.hub_state) ? raw.hub_state : '', // through Coral Hub only: what the computer says about updating it from there
        relaunching: raw.relaunching === true, // through Coral Hub: strict boolean while the hub has a forwarded relaunch in flight (#5355, #29506)
        installed: str(raw.installed),
        state: ['none', 'staged', 'applying', 'failed'].includes(raw.state) ? raw.state : 'none',
        staged,
        relaunch: normalizeRelaunch(r),
        last,
        // The fields the server sends beyond the design's (#5388), each only when it knows, in a fixed vocabulary; one that is absent is unknown, never "up to date"
        checkedAt: str(raw.checked_at),
        installKind: INSTALL_KINDS.includes(raw.install_kind) ? raw.install_kind : '',
        upgradeCommand: raw.install_kind === 'homebrew' ? str(raw.upgrade_command) : '',
        notReady: NOT_READY.includes(raw.not_ready_reason) ? raw.not_ready_reason : '',
        checkedResult: CHECKED_RESULTS.includes(raw.checked_result) ? raw.checked_result : '', // what the last check found (#9726), in its own closed vocabulary
        newest: VERSION_RE.test(str(raw.newest)) ? raw.newest : '', // the newest release that check saw
        latest: VERSION_RE.test(str(raw.latest)) ? raw.latest : '',
        rollback: raw.last_rollback && typeof raw.last_rollback === 'object' ? { at: str(raw.last_rollback.at), from: str(raw.last_rollback.from), to: str(raw.last_rollback.to), reason: ROLLBACK_REASONS.includes(raw.last_rollback.reason) ? raw.last_rollback.reason : 'other', restartFailed: raw.last_rollback.restart_failed === true } : null,
        auto: typeof raw.auto === 'boolean' ? raw.auto : null,
        // Install when idle (#11170): the server's own word for what the rule is doing (state and a reason in words); an older server sends none and nothing about it is drawn.
        autoInstall: raw.auto_install && typeof raw.auto_install === 'object' && AUTO_INSTALL_STATES.includes(raw.auto_install.state) ? { on: raw.auto_install.on === true, state: raw.auto_install.state, reason: str(raw.auto_install.reason).slice(0, 200), retryAt: str(raw.auto_install.retry_at) } : null,
        source: raw.staged && SOURCE_RE.test(str(raw.staged.source)) ? raw.staged.source : '', // staged.source: the repository the staged update came from, sent by the server only for a verified update (#6292); anything but owner/name is ignored
        // Release channels (#5558; the server's #5557): the fields are optional, an older server sends none and the pane then draws no channel group.
        hubRelaunch: raw.relaunch_available === true, // #7343: Coral Hub's relaunch exists in this build; without it Settings draws no Hub row
        localInstall: raw.local_install === true, // #7338: this computer's own dashboard may install (the server says so only to a request from here, on Windows); through Coral Hub it is never true
        hasChannel: raw.channel === 'approved' || raw.channel === 'agentic',
        channel: raw.channel === 'agentic' ? 'agentic' : 'approved', // anything else is read as approved: the safe side wins
        approved: raw.approved && typeof raw.approved === 'object' && VERSION_RE.test(str(raw.approved.version)) ? { version: raw.approved.version, approvedAt: Date.parse(str(raw.approved.approved_at)) ? str(raw.approved.approved_at) : '' } : null,
        pastApproved: raw.past_approved === true,
        waiting: Array.isArray(raw.waiting) ? raw.waiting.filter(w => w && typeof w === 'object' && VERSION_RE.test(str(w.version))).slice(0, 5).map(w => ({ version: w.version, publishedAt: Date.parse(str(w.published_at)) ? str(w.published_at) : '', notes: str(w.notes).slice(0, 2000) })) : [],
        checking: raw.checking === true, // a check is running now (downloading or verifying), whoever started it (#15770)
        progress: Number.isFinite(Number(raw.progress)) ? Math.min(100, Math.max(0, Math.round(Number(raw.progress)))) : null, // provisional: percent of a download in progress
    };
}

// What happens to an agent after the restart (the server's `after`, from auto_wake's own rule): one of these, or '' when the server does not say. An older server's `resumes` stands in for it.
const AFTER = new Set(['wakes', 'asks', 'stays_asleep', 'new_conversation', 'new_terminal']);
const afterOf = (a) => AFTER.has(str(a && a.after)) ? a.after : a && a.resumes === true ? 'wakes' : a && a.resumes === false ? 'new_conversation' : '';

function normalizeRelaunch(r) {
    const cap = Number(r.wake_cap);
    return {
        available: r.available === true,
        reason: str(r.reason),
        restarts: (Array.isArray(r.restarts) ? r.restarts : []).map((a) => ({ sessionId: str(a && a.session_id), name: str(a && a.name), state: str(a && a.state), after: afterOf(a) })),
        wakeCap: Number.isInteger(cap) && cap >= 1 && cap <= 50 ? cap : 0, // auto_wake_cap's own range; 0 when not sent
        tmuxRestart: r.tmux_agents_restart === true,
        ack: str(r.ack),
    };
}

/** What a reason says to the person, for the status's `relaunch.reason` and the refusals of a relaunch (the machine's own and Coral Hub's). A reason this build does not know says that Coral did not say why (UNKNOWN_REASON_TEXT): never the server's word, which may be anything. */
const REASON_TEXT = {
    max_mode: 'This Coral is not allowed to restart agents from here.',
    owner_only: 'Only this computer\'s owner can relaunch it from Coral Hub (collaborators need Launch access on a Coral that supports collaborator updates).',
    hub_relaunch_off: 'Relaunching from Coral Hub is switched off on this computer. Change it in Settings > Coral Hub and remote access.',
    relink_needed: 'This computer was linked to Coral Hub before it recorded its owner. Link it to Coral Hub again to update it from here.',
    switch_off: 'Relaunching from Coral Hub is switched off on this computer. Change it in Settings > Coral Hub and remote access.',
    nothing_staged: 'There is no update ready to install.',
    not_verified: 'The update has not been verified, so it was not installed.',
    busy: 'Another relaunch is already running.',
    applying: 'The update is being installed.',
    unsupported_install: 'This install cannot update itself.',
    already_relaunched: 'This update was already tried. Relaunch from this computer, or wait for a newer version.',
    mode_too_low: 'Needs Launch access on this computer.',
    hub_off: 'Relaunching from Coral Hub is switched off for this computer.',
    fleet_busy: 'Other computers are relaunching. Try again in a few minutes.',
    relaunch_fleet_busy: 'Try again in a few minutes.',
    too_soon: 'Try again in a few minutes.',
    label_missing: 'This computer is not set up for relaunching from Coral Hub.',
    reauth_required: 'Sign in again to relaunch this Coral.',
    revoked: 'Your access to update this computer was revoked or is no longer allowed. Nothing was changed.',
    collab_revoked: 'Your access to update this computer was revoked or is no longer allowed. Nothing was changed.',
    access_revoked: 'Your access to update this computer was revoked or is no longer allowed. Nothing was changed.',
    stale_ack: 'Your update confirmation expired or your access changed. Close this dialog and try again.',
    missing_ack: 'Update confirmation unavailable. Check status again shortly.',
    restart_unknown: 'Restart status unknown. Check status again shortly.',
    no_run_record: 'Coral could not be restarted automatically on this computer, so it cannot relaunch itself here.', // #5419
    local_approval_needed: 'Installing an update on Windows needs someone at this computer to approve it: use Install update in Settings there.', // #166: Coral Hub cannot do it
    // the refusals of POST /api/system/update/install (#7338)
    network: 'Coral could not be reached. Nothing was changed.',
    stale_version: 'The update that is ready changed since this page showed it. Look at it again before you install.',
    not_newer: 'The update that was ready is not newer than this Coral, so it was not installed. Nothing was changed.',
    apply_not_enabled: 'Installing updates from here is not turned on yet. Coral keeps running as it is.',
    updates_off: 'Updates are turned off for this Coral. It keeps running as it is.',
    install_not_supported: 'This Coral was not installed with the installer, so it cannot update itself. Update it from its installer.',
    updater_unavailable: 'The updater could not be reached. Coral keeps running as it is.',
    updater_not_started: 'The updater could not be started. Coral is still running and nothing was changed.',
    install_unavailable: 'This Coral cannot hand itself to the updater. Update it from its installer.',
    unsupported_platform: 'This computer installs updates another way.',
    operator_only: 'Only the person at this computer can install an update.',
};
/** Set while the person is away signing in again (the hub's 401 reauth_required): on return the dashboard reads the status afresh and shows the dialog again. */
export const RESUME_KEY = 'coral-update-resume';
/** A reason this build does not know still gets a sentence (#7338): that Coral did not say why, and that nothing was changed. */
const UNKNOWN_REASON_TEXT = 'Coral did not say why. Nothing was changed.';
export const reasonText = (reason) => (Object.hasOwn(REASON_TEXT, reason) ? REASON_TEXT[reason] : UNKNOWN_REASON_TEXT);
/** Shown when status reports relaunch.available=true without a confirmation ack (e.g. Hub collaborator capacity full, #29495). */
export const MISSING_ACK_TEXT = REASON_TEXT.missing_ack;
/** Shown when POST /api/system/update/relaunch returns 502 and the follow-up status read fails or cannot confirm the restart outcome (#29506). */
export const RESTART_UNKNOWN_TEXT = REASON_TEXT.restart_unknown;
/** True when status carries a non-empty relaunch confirmation token. */
export const hasRelaunchAck = (s) => !!s && !!s.relaunch && typeof s.relaunch.ack === 'string' && s.relaunch.ack.trim().length > 0;
/** True when status says relaunch is available but omits the confirmation ack (preserve readable status, disable relaunch, allow status refresh). */
export const relaunchAckMissing = (s) => !!s && !installsLocally(s) && s.relaunch.available === true && !hasRelaunchAck(s);
/** Windows installs from this computer's own dashboard (#7338): the status says local_approval_needed and, only to a request from here, local_install. A relaunch is never offered there. */
export const installsLocally = (s) => !!s && s.localInstall === true && s.relaunch.reason === 'local_approval_needed';
/** Whether the person can start the update from this page now: a relaunch the server offers with a confirmation ack, or Windows's local install. */
export const canStart = (s) => !!s && !s.relaunching && (installsLocally(s) || (s.relaunch.available && hasRelaunchAck(s)));
/** Classifies a status re-read after an ambiguous 502 relaunch POST (#29506): 'installed', 'applying', 'rolled_back', or 'unknown'. */
export function classifyRelaunchOutcome(status, targetVersion, { prevLastAt = '' } = {}) {
    if (!status) return 'unknown';
    const bare = (v) => String(v || '').replace(/^v/, '');
    const want = bare(targetVersion);
    if (want && bare(status.installed) === want) return 'installed';
    if (status.relaunching === true || status.state === 'applying' || status.relaunch.reason === 'applying' || status.relaunch.reason === 'busy') return 'applying';
    if (status.last && status.last.result === 'failed_rolled_back' && (!want || bare(status.last.to) === want) && (!prevLastAt || status.last.at !== prevLastAt)) return 'rolled_back';
    if (status.last && status.last.result === 'relaunched' && (!want || bare(status.last.to) === want) && (!prevLastAt || status.last.at !== prevLastAt)) return 'applying';
    return 'unknown';
}
/** One wording for a relaunch that is offered but cannot be used now (the top-bar control, the Settings card): "Not available right now: <why>". */
export const notAvailable = (reason) => `Not available right now: ${reasonText(reason)}`;

/** Why a roll-back happened, from the server's fixed codes (#5388); "other" and anything unknown say nothing more than that it was undone. */
const ROLLBACK_TEXT = {
    did_not_start: 'The new version did not start.',
    not_healthy: 'The new version started but did not become healthy.',
    swap_failed: 'The new version could not be put in place.',
    verify_failed: 'The new version did not pass the check before it was installed.',
};
export const rollbackText = (reason) => (Object.hasOwn(ROLLBACK_TEXT, reason) ? ROLLBACK_TEXT[reason] : '');

/** What the last check found, for Settings (#9726): one sentence from the server's own result word and the newest release it saw, never from the dashboard's own guess. '' when no check has recorded one or it needs no sentence (a staged release has its own notice). */
export function foundText(s) {
    switch (s.checkedResult) {
        case 'up_to_date': return 'Up to date.';
        case 'not_promoted': return s.newest ? `v${s.newest} is out; this Coral can install it once it is signed for updates, usually soon.` : 'A newer release is out; this Coral can install it once it is signed for updates, usually soon.'; // never "up to date" while a release is out with no promotion (#15768)
        case 'rate_limited': return 'Too many checks from this network. Coral checks again later.';
        case 'failed': return 'The check could not finish. Coral tries again later.';
        default: return '';
    }
}

/** What Settings says when nothing is ready, from the server's own reason (#5388). Absent or unknown: it does not know, and does not say "up to date". */
export function notReadyText(s) {
    switch (s.notReady) {
        case 'up_to_date': return { title: 'Coral is up to date', sub: `You are on ${s.installed}.` };
        case 'not_promoted': return { title: s.latest ? `v${s.latest} is out` : 'A newer Coral is out', sub: 'This Coral can install it once it is signed for updates, usually soon. Installing it is up to you.' }; // #15768
        case 'backoff': return { title: 'Nothing to install right now', sub: 'Coral will check again later.' };
        case 'rate_limited': return { title: 'Coral could not check for updates', sub: 'Too many checks from this network. Coral will try again later. Nothing was changed.' };
        case 'check_failed': return { title: 'Coral could not check for updates', sub: 'It will try again later. Nothing was changed.' };
        case 'not_checked': return { title: 'Coral has not checked for updates yet', sub: `You are on ${s.installed}.` };
        case 'switch_off': return { title: 'Automatic update checks are off', sub: 'Turn on "Check for updates automatically" in Settings > Updates to have updates downloaded and kept ready.' };
        default: return { title: 'Nothing is ready to install', sub: `You are on ${s.installed}.` };
    }
}

/** A sign-in address the hub sent: only a path on this same site is followed (never another host, never a script). */
const safePath = (v) => (typeof v === 'string' && /^\/(?!\/)[^\s\\]*$/.test(v) ? v : '');

/** The status, or null when the server has no updater (a 404) or did not answer. */
export async function fetchUpdateStatus() {
    try {
        const resp = await fetch(ROUTES.status, { headers: { Accept: 'application/json' } });
        if (!resp.ok) { setUpdatesEnabled(false); return null; }
        const s = normalizeStatus(await resp.json());
        setUpdatesEnabled(!!s && s.enabled); // the server says whether the UI is on
        return s;
    } catch { return null; }
}

/** Closed refusal code from a non-OK Hub/computer update reply: reads `code` or `reason`, never raw error text; falls back on 401/403 when neither is sent. */
function closedUpdateCode(status, body) {
    const code = str(body?.code) || str(body?.reason);
    if (code) return code;
    if (status === 403) return 'access_revoked';
    if (status === 401) return 'reauth_required';
    return '';
}

/** Relaunch to install the staged update, acknowledging the agents the user saw. Resolves { ok, status, code, error, relaunch }: relaunch is the server's current list when it answered 409 stale_ack. Never posts without a non-empty ack; on ambiguous 502 never retries the POST and automatically re-reads status once (#29506). */
export async function requestRelaunch(ack, { server = '' } = {}) {
    if (typeof ack !== 'string' || !ack.trim()) return { ok: false, status: 0, code: 'missing_ack', signInUrl: '', relaunch: null };
    try {
        const resp = await fetch(serverBase(server) + (isLocalServer(server) ? ROUTES.relaunchLocal : ROUTES.relaunch), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ack }) });
        if (resp.status === 502) {
            const reread = await fetchUpdateStatusChecked(server);
            return { ok: false, status: 502, code: 'restart_unknown', ambiguous: true, signInUrl: '', relaunch: null, statusAfter: reread.status, statusCode: reread.code, statusHttp: reread.httpStatus };
        }
        if (resp.status === 202 && !isLocalServer(server)) noteRelaunchSent(server); // a machine behind the hub was told to relaunch: its Servers row says Updating (#5355)
        let body = {};
        try { body = await resp.json(); } catch { /* an empty body */ }
        // the hub says why in `reason` (reauth_required, mode_too_low), the machine in `code`; error text is never shown (a reason this build does not know says that Coral did not say why)
        return { ok: resp.ok, status: resp.status, code: resp.ok ? '' : closedUpdateCode(resp.status, body), signInUrl: safePath(body.sign_in_url), relaunch: body.relaunch && typeof body.relaunch === 'object' ? normalizeRelaunch(body.relaunch) : null };
    } catch (e) { return { ok: false, status: 0, code: 'network', signInUrl: '', relaunch: null }; }
}

/** Install the staged update on this computer (Windows, #7338): POST {version}, the version the page showed, so the server installs it only when it is still the staged one (409 stale_version otherwise). Local only: never sent for a machine behind Coral Hub. Resolves { ok, status, code }. */
export async function requestInstall(version) {
    try {
        const resp = await fetch(ROUTES.install, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: str(version) }) });
        let body = {};
        try { body = await resp.json(); } catch { /* an empty body */ }
        return { ok: resp.ok, status: resp.status, code: str(body.code) };
    } catch (e) { return { ok: false, status: 0, code: 'network' }; }
}

/** The saved "Coral Hub may relaunch this Coral" switch, or null when it can't be read (the status of the update has no such field; the connector's does). */
export async function fetchHubRelaunch() {
    hubRelaunchAtLaunch = false;
    try {
        const resp = await fetch(ROUTES.cloudStatus);
        if (!resp.ok) return null;
        const d = await resp.json(), v = d.hub_relaunch_updates;
        hubRelaunchAtLaunch = d.hub_relaunch_updates_at_launch === true; // the server was started with --allow-hub-update / CORAL_ALLOW_HUB_UPDATE (#13258): on says so, and an off lasts only until the next start
        return typeof v === 'boolean' ? v : null;
    } catch { return null; }
}
let hubRelaunchAtLaunch = false;
/** Whether the last fetchHubRelaunch read says the server was started with the launch flag (Settings says "On (set at launch)", or that an off lasts only until the next start). */
export const hubRelaunchSetAtLaunch = () => hubRelaunchAtLaunch;

/** Ask the updater to look for a release now (false when the server has no such route). */
export async function requestCheckNow() {
    if (!serverHas.check) return { ok: false, busy: false, tooSoon: false };
    try {
        const r = await fetch(ROUTES.check, { method: 'POST' });
        let code = '';
        if (!r.ok) { try { code = String((await r.json()).code || ''); } catch { /* not JSON */ } }
        return { ok: r.ok, busy: r.status === 409 && code === 'busy', tooSoon: r.status === 429 }; // a check already running or one a moment ago is an answer, not a failure (#15770)
    } catch { return { ok: false, busy: false, tooSoon: false }; }
}

/** What the card says while a check runs: the version it is getting when the status knows it, and the percent when the server sends one (#15770). */
export function checkingWords(s) {
    const v = (s.staged && s.staged.version) || s.latest || s.newest || '';
    const pct = Number.isFinite(s.progress) ? ` (${s.progress} percent)` : '';
    return { title: 'Checking for updates…', sub: v ? `Already checking: downloading Coral ${v}${pct}. It is not finished yet.` : `Already checking${pct}. It is not finished yet.` };
}

/** The one toast a Check now press gets, or null for none: a check already running or one a moment ago is said calmly, never as a failure (#15770). */
export function checkAnswerToast(answer, s) {
    if (answer.ok) return null;
    if (answer.busy) return { text: checkingWords(s || {}).sub.replace(' It is not finished yet.', ''), error: false };
    if (answer.tooSoon) return { text: 'A check just ran. Try again in a minute.', error: false };
    return { text: 'Could not check for updates.', error: true };
}

/** Save "Check for updates automatically". */
export async function savePrefs({ auto }, was = {}) {
    if (serverHas.autoPref && auto !== undefined && !!auto !== (was.auto !== false)) {
        await apiFetch(ROUTES.prefs, { method: 'PUT', json: { auto: !!auto } });
    }
}

const AUTO_INSTALL_STATES = ['off', 'waiting', 'soon', 'backoff', 'started', 'none'];

/** Save "Install updates automatically when idle" (an ordinary setting: PUT /api/settings { update_auto_install }). */
export async function saveAutoInstall(on) {
    await apiFetch('/api/settings', { method: 'PUT', json: { update_auto_install: !!on } });
}

/** What the control says about the install that Coral does by itself when it is idle (#11170): a short phrase for the control and a sentence for its name; nothing when the rule is off or not drawn by this server. */
export function idleInstallWords(s) {
    const a = s && s.autoInstall;
    if (!a || !a.on) return { short: '', long: '' };
    if (a.state === 'waiting' || a.state === 'soon') return { short: 'ready, installs when idle', long: `An update is ready. Coral installs it by itself when it is idle, or now if you choose Install now.${a.reason ? ` Waiting: ${a.reason}.` : ''}`, hold: true };
    if (a.state === 'backoff') return { short: 'ready, not installed', long: `An update is ready. Coral tried to install it by itself and it did not finish. ${a.reason}`, hold: true };
    return { short: '', long: '' };
}

/** Save the update channel (an ordinary setting: PUT /api/settings { update_channel }); throws with the server's reason when it refuses. */
export async function saveChannel(channel) {
    await apiFetch('/api/settings', { method: 'PUT', json: { update_channel: channel === 'agentic' ? 'agentic' : 'approved' } });
}

/** How long an update has been ready, as the three states of the control. */
export const ageTier = (days) => (days >= 7 ? 'stale' : days >= 2 ? 'warm' : 'fresh');

/** A computer's update status (local or through Coral Hub) with its closed refusal code on 401/403. Never touches this page's own updates-enabled flag. */
export async function fetchUpdateStatusChecked(server) {
    try {
        const resp = await fetch(serverBase(server) + ROUTES.status, { headers: { Accept: 'application/json' }, cache: 'no-store' });
        let body = null;
        try { body = await resp.json(); } catch { /* empty or non-JSON */ }
        if (!resp.ok) return { status: null, code: closedUpdateCode(resp.status, body), httpStatus: resp.status };
        return { status: normalizeStatus(body), code: '', httpStatus: resp.status };
    } catch { return { status: null, code: 'network', httpStatus: 0 }; }
}

/** Ask a computer behind the hub to check for an update and stage it (POST /api/system/update/check-hub, no body: the computer's own updater decides what to fetch, #13258). Resolves { ok, status, code }. */
export async function requestHubCheck(server) {
    try {
        const resp = await fetch(serverBase(server) + '/api/system/update/check-hub', { method: 'POST' });
        let body = {};
        try { body = await resp.json(); } catch { /* an empty body */ }
        return { ok: resp.ok, status: resp.status, code: resp.ok ? '' : closedUpdateCode(resp.status, body) };
    } catch { return { ok: false, status: 0, code: 'network' }; }
}

/** What the Update button of a computer behind the hub does, from that computer's own status (the words of its hub_state): open the confirmation (an update is staged and verified and the relaunch is open), ask the computer to check first,
 *  wait for a check that is running, or say in words what is missing. The words are this build's; nothing the computer sent is shown. */
export function hubUpdateAction(s) {
    if (!s) return { kind: 'hint', text: 'Could not read that computer\'s update status.' };
    switch (s.hubState) {
        case 'hub_relaunch_off': return { kind: 'hint', text: 'Turn on "relaunch to install updates" in Settings > Coral Hub and remote access on that computer, then try again.' };
        case 'staged':
            if (s.staged && s.staged.verified && s.relaunch.available) return relaunchAckMissing(s) ? { kind: 'dialog', missingAck: true, text: MISSING_ACK_TEXT } : { kind: 'dialog' };
            if (s.staged && !s.staged.verified) return { kind: 'hint', text: 'The update is downloaded but not verified yet. Try again in a moment.' };
            return { kind: 'hint', text: s.relaunch.reason ? reasonText(s.relaunch.reason) : 'That computer cannot update from here right now.' };
        case 'checking': return { kind: 'wait', text: 'That computer is checking for the update…' };
        case 'not_checked': case 'up_to_date': return { kind: 'check' };
        case 'failed': return { kind: 'hint', text: 'That computer could not check for an update. Try again later.' };
        default: return { kind: 'hint', text: 'That computer does not report its update status to Coral Hub.' };
    }
}
