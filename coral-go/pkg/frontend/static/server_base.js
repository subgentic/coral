import { importOnce } from './import_once.js';
/* Server routing helpers for the multi-server hub.
 *
 * Identity of an agent, terminal or team is (server, name). `server` is the
 * registered remote's id, or "local" (the default) for the hub itself. Every
 * helper treats a missing/empty server as "local", so single-server behaviour
 * and legacy stored keys are unchanged.
 *
 * Uses shared state and the dependency-free account reader, so it can be
 * imported from any module without creating import cycles. api.js re-exports
 * everything here. */

import { state } from './state.js';
import { readAccount } from './account_info.js';

export const LOCAL_SERVER = 'local';

/** Normalise a server id: undefined/null/""/"local" all mean the hub itself. */
export function normServer(server) {
    return (!server || server === LOCAL_SERVER) ? LOCAL_SERVER : String(server);
}

export function isLocalServer(server) {
    return normServer(server) === LOCAL_SERVER;
}

/** URL prefix for HTTP calls to `server`: "" for local, "/api/remote/{id}" otherwise. */
export function serverBase(server) {
    const s = normServer(server);
    return s === LOCAL_SERVER ? '' : `/api/remote/${encodeURIComponent(s)}`;
}

/** WebSocket origin + prefix for `server`, e.g. "wss://host/api/remote/ws1". */
export function serverWsBase(server) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${serverBase(server)}`;
}

/** Routes a connector must never be asked about from the Cloud Hub: they configure or
 *  administer the machine itself (the hub's route table refuses them anyway; this keeps the UI
 *  from even trying). */
const CLOUD_NEVER = /^\/api\/(system|settings|webhooks|servers)(\/|\?|$)/;
/** The one machine-settings route the hub does expose: the changed-files comparison base (Interact tier, three validated values). */
const CLOUD_ALLOWED = /^\/api\/settings\/git-diff-mode$/;

/** The one /api/system route the hub exposes (Launch tier): the New Agent dialog's CLI check. The tunnel's allowlist is `type` (one of these agent types) and `source=cli_recheck`
 *  (pkg/tunnel/routes_query.go, GET /api/system/cli-check), and never a `binary` path; anything else is refused here too, so the UI does not send what the hub would drop. */
const CLI_CHECK_TYPES = ['claude', 'agy', 'antigravity', 'gemini', 'codex', 'pi', 'opencode', 'hermes'];
export function cloudCliCheckAllowed(url) {
    let u;
    try { u = new URL(String(url), 'http://x.invalid'); } catch { return false; }
    if (u.origin !== 'http://x.invalid' || u.pathname !== '/api/system/cli-check' || u.hash) return false;
    const keys = [...u.searchParams.keys()];
    if (new Set(keys).size !== keys.length || keys.some(k => k !== 'type' && k !== 'source')) return false;
    if (!CLI_CHECK_TYPES.includes(u.searchParams.get('type'))) return false;
    return !u.searchParams.has('source') || u.searchParams.get('source') === 'cli_recheck';
}

/** The dashboard's link to a Coral-managed artifact. The `?v=2` form (v1.4.12) is new on purpose:
 *  before 1.4.12 the bare /api/artifacts/<digest> was served inline without a sandbox and cached
 *  for a year, so a link made now never matches such a cache entry. The server accepts both forms. */
export function artifactPath(digest) {
    return `/api/artifacts/${digest}?v=2`;
}

/** Prefix an absolute-path API url ("/api/...") for `server`. In cloud mode a route from
 *  CLOUD_NEVER is never sent through /api/remote: it is pointed at a path the hub 404s. */
export function serverUrl(url, server) {
    if (isCloud() && !isLocalServer(server) && CLOUD_NEVER.test(url) && !CLOUD_ALLOWED.test(url) && !cloudCliCheckAllowed(url)) return '/api/cloud-unavailable';
    const full = serverBase(server) + url;
    if (!isLocalServer(server)) assertInProxy(full, serverBase(server));
    return full;
}

/** Resolve dot segments in a path the way a server routes it (backslashes count as slashes). */
function resolveDots(path) {
    const out = [];
    for (const seg of path.replace(/\\/g, '/').split('/').slice(1)) {
        if (seg === '.') continue;
        if (seg === '..') { out.pop(); continue; }
        out.push(seg);
    }
    return '/' + out.join('/');
}

/** A request for a registered server must stay inside its proxy: its path, with dot segments resolved and percent-escapes decoded (up to three layers, so
 *  %252e%252e is seen too), still starts with /api/remote/<server>/. A value that came from another machine (an id, a name, a path) must never walk a hub request out of
 *  the proxy to the hub's own routes (/api/servers/..., /api/settings/...): this is the last check, whatever built the URL (Security, #4551). Throws when it does not. */
function assertInProxy(full, base) {
    const raw = String(full);
    const refuse = why => { throw new Error(`refused a request that would leave the proxy of ${base || 'a server'} (${why})`); };
    if (!raw.startsWith(base + '/')) refuse('not under the proxy');
    let path = raw.split(/[?#]/)[0];
    // The browser drops TAB, LF and CR from a URL before it reads it (so ".\t." is ".."), and a space or any other control character has no place in a path Coral builds
    // (its own values are escaped): refuse them outright, and below resolve the path with them stripped as well, at every layer of decoding.
    if (/[\u0000-\u0020\u007f]/.test(path)) refuse('a control character or a space in the path');
    let root = base;
    for (let layer = 0; layer < 4; layer++) {
        if (!resolveDots(path.replace(/[\t\n\r]/g, '')).startsWith(root + '/')) refuse('dot segments leave it');
        let nextPath, nextRoot;
        try { nextPath = decodeURIComponent(path); nextRoot = decodeURIComponent(root); } catch { refuse('a bad percent escape'); }
        if (nextPath === path) return full;
        path = nextPath;
        root = nextRoot;
    }
    refuse('too many layers of escaping');
}

/** fetch() against `server`. Same contract as fetch (returns the Response); a URL that would leave the proxy is refused, as a rejected promise. */
export function serverFetch(server, url, options) {
    let target;
    try { target = serverUrl(url, server); } catch (e) { return Promise.reject(e); }
    return fetch(target, options);
}

function apiTargetInit(url, options) {
    let target = url, init = options, server;
    if (options && ('server' in options || 'json' in options)) {
        const { server: s, json, ...rest } = options;
        server = s;
        if (s !== undefined) target = serverUrl(url, s);
        if (json !== undefined) {
            const hdr = rest.headers instanceof Headers ? Object.fromEntries(rest.headers) : (rest.headers || {});
            init = { method: 'POST', ...rest, headers: { 'Content-Type': 'application/json', ...hdr }, body: JSON.stringify(json) };
        } else {
            init = Object.keys(rest).length ? rest : undefined;
        }
    }
    return { target, init, server };
}

/** Thin wrapper around fetch that checks resp.ok and parses JSON. Throws on non-2xx.
 *  `options.server` routes through the hub proxy; `options.json` sets Content-Type, JSON body, and defaults method to POST. */
export async function apiFetch(url, options) {
    const { target, init, server } = apiTargetInit(url, options);
    const resp = await fetch(target, init);
    if (!resp.ok) throw await (await importOnce('./computer_update_error.js')).httpError(resp, server);
    if (resp.status === 204 || resp.headers?.get?.('content-length') === '0') return {};
    if (typeof resp.json === 'function') {
        const mayBeEmpty = !!(init?.method && !/^(GET|HEAD)$/i.test(init.method));
        const clone = mayBeEmpty && typeof resp.clone === 'function' ? resp.clone() : null;
        try {
            const data = await resp.json();
            if (clone) try { clone.body?.cancel?.().catch?.(() => {}); } catch { /* ignore */ }
            return data;
        } catch (err) {
            if (clone && typeof clone.text === 'function' && !(await clone.text().catch(() => ''))) return {};
            throw err;
        }
    }
    if (typeof resp.text === 'function') {
        const text = await resp.text().catch(() => '');
        return text ? JSON.parse(text) : {};
    }
    return {};
}

/** Optional JSON read: returns parsed JSON on 2xx, or null on non-2xx, invalid JSON, or network error. */
export async function apiRead(url, options) {
    try {
        const { target, init } = apiTargetInit(url, options);
        const resp = await fetch(target, init);
        if (!resp.ok) return null;
        return await resp.json();
    } catch {
        return null;
    }
}

export async function sharedAreaNotice(response, server, area) {
    if (!sharedComputersOn() || ![403, 404].includes(response?.status)) return '';
    const data = await response.clone().json().catch(() => null);
    // The Queues tab reads Resources on a linked computer. Use the named
    // switch if the computer explicitly refuses the Queues area there.
    if (area === 'resources' && response.status === 403 && data?.area === 'queues') area = 'queues';
    return (await importOnce('./computer_update_error.js')).sharedAreaMessage(server, area, response.status, data);
}

/** Decode only an explicit version refusal; successful reads keep the error code lazy. */
export async function responseUpdateError(response, server) {
    return response.status === 409 ? (await importOnce('./computer_update_error.js')).responseUpdateError(response, server) : null;
}

/** An id that goes into a request path: a positive safe integer, as a number, or an error. Ids come from lists a registered server sent, and that is another machine: an id
 *  such as "1/../../x" must never become part of a URL (Security, #4551). */
export function pathId(v) {
    const n = Number(v);
    if ((typeof v !== 'number' && typeof v !== 'string') || !Number.isSafeInteger(n) || n <= 0 || String(v) !== String(n)) throw new Error('not a valid id');
    return n;
}

/** The server a session/agent object belongs to ("local" when untagged). */
export function sessionServer(session) {
    return normServer(session && session.server);
}

/** Stable string key for (server, name). Local keys are the bare name, so keys
 *  persisted before the hub existed keep working. Remote keys can never equal a
 *  local name because server ids are slugs and contain no "/" or "@". */
export function identityKey(server, name) {
    const s = normServer(server);
    return s === LOCAL_SERVER ? String(name ?? '') : `@${s}/${name ?? ''}`;
}

/** The team key of a board named on a computer, for a caller that has the computer and the board's own name (a key that already names its computer, '@m1/team', is kept). */
export const boardTeamKey = (server, board) => (String(board).startsWith('@') ? String(board) : identityKey(server, board));

/** DOM-id/attribute-safe version of identityKey. */
export function identityDomId(server, name) {
    return identityKey(server, name).replace(/[^A-Za-z0-9_-]/g, '_');
}

/** Path of the single-agent popout page: /agent/{id} (local) or /agent/{server}/{id}. */
export function agentPath(server, id) {
    const s = normServer(server);
    return s === LOCAL_SERVER
        ? `/agent/${encodeURIComponent(id)}`
        : `/agent/${encodeURIComponent(s)}/${encodeURIComponent(id)}`;
}

/** Parse /agent/{id} or /agent/{server}/{id}. Returns {server, id} or null. */
export function parseAgentPath(pathname) {
    const m = String(pathname || '').match(/^\/agent\/([^/]+)(?:\/([^/]+))?\/?$/);
    if (!m) return null;
    try {
        if (m[2] === undefined) return { server: LOCAL_SERVER, id: decodeURIComponent(m[1]) };
        return { server: normServer(decodeURIComponent(m[1])), id: decodeURIComponent(m[2]) };
    } catch { return null; }
}

/** Server of the currently selected session. */
export function currentServer() {
    return sessionServer(state.currentSession);
}

/** Server of the currently open team/board context (set when a board is opened). */
export function boardServer() {
    return normServer(state.currentBoardServer);
}

/** Resolve the server for a live session by its (unique) session id, falling
 *  back to a unique name match, then to the current selection. */
export function serverForSession(name, sessionId) {
    const list = state.liveSessions || [];
    if (sessionId) {
        const byId = list.find(s => s.session_id === sessionId);
        if (byId) return sessionServer(byId);
    }
    if (name) {
        const cur = state.currentSession;
        if (cur && cur.name === name) return sessionServer(cur);
        const byName = list.filter(s => s.name === name);
        if (byName.length === 1) return sessionServer(byName[0]);
    }
    return currentServer();
}

/* ── Team / group keys ─────────────────────────────────────────────────
 * Teams (boards) and sidebar groups are per-server too, so the UI keys them
 * with identityKey(server, name). Handlers that receive such a key unpack it
 * with splitKey() to learn which server to call. Local keys are the bare name,
 * so everything stored before the hub existed (collapse state, group order,
 * accent colours, folder tags) keeps matching. */

// A legacy server slug (<= 32 chars) or a hub server id (a UUID). Without the UUID form a hub server's
// folder showed up as its raw key, "@<uuid>/folder", instead of the folder name.
const SERVER_ID_RE = /^(?:[a-z0-9-]{1,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** In-server Inbox actions use the computer route. Account controls still require ownership. */
export function personalInboxSources() {
    return (state.servers || []).filter(s => s && typeof s.id === 'string' && s.id !== LOCAL_SERVER && SERVER_ID_RE.test(s.id));
}
export function personalInboxAllowed(server, write = false) {
    if (!isCloud()) return true;
    const source = personalInboxSources().find(s => s.id === server);
    return (source?.owner === true || (sharedComputersOn() && source?.shared === true)) && source.status === 'online'
        && (!write || ['interact', 'launch'].includes(source.effective_mode));
}
export function personalInboxNotice(noun) {
    if (!isCloud()) return '';
    const sources = personalInboxSources();
    if (!sources.length) return 'Waiting for computer ownership information.';
    return sources.filter(s => !personalInboxAllowed(s.id)).map(s =>
        (sharedComputersOn() && s.shared === true) ? `${s.label || s.id} is offline; its ${noun} are not shown.` : s.owner === false ? `Only this computer's owner sees ${noun} on ${s.label || s.id}.`
        : s.owner !== true ? `Ownership is not known for ${s.label || s.id}; ${noun} are not shown.`
        : `${s.label || s.id} is offline; its ${noun} are not shown.`).join(' ');
}

/** Unpack a key made by identityKey(): {server, name}. */
export function splitKey(key) {
    const k = String(key ?? '');
    if (k.startsWith('@')) {
        const i = k.indexOf('/');
        if (i > 1 && SERVER_ID_RE.test(k.slice(1, i))) return { server: k.slice(1, i), name: k.slice(i + 1) };
    }
    return { server: LOCAL_SERVER, name: k };
}

/** Display name of a key (drops the server part). */
// Board labels (#3536): a board's KEY (its id; for a board made before ids, its name) is what
// the API, URLs and state use; its LABEL is what people read. The views note the labels that
// come with their payloads (board_label next to board_project / project), and keyLabel shows
// them. Keyed by identity key, since two servers can each have a board with the same id.
const _boardLabels = new Map();   // identity key -> label
const _labelKeys = new Map();     // label (lower-case) -> Set of identity keys carrying it

const _labelListeners = new Set();

/** Call fn() whenever a known board label changes (a view that showed a key before its label
 *  arrived shows the label then). */
export function onBoardLabelsChanged(fn) { _labelListeners.add(fn); }

function _labelsChanged() {
    for (const fn of _labelListeners) { try { fn(); } catch (e) { console.error('board labels', e); } }
}

/** Note the label a payload gave for a board key on server. A row without one (a board with
 *  no label) leaves what is known. */
export function noteBoardLabel(server, key, label) {
    if (_setBoardLabel(server, key, label)) _labelsChanged();
}

function _setBoardLabel(server, key, label) {
    if (!key || typeof label !== 'string' || !label) return false;
    const k = identityKey(server, key);
    const prev = _boardLabels.get(k);
    if (prev === label) return false;
    if (prev !== undefined) _labelKeys.get(prev.toLowerCase())?.delete(k);
    _boardLabels.set(k, label);
    const lk = label.toLowerCase();
    if (!_labelKeys.has(lk)) _labelKeys.set(lk, new Set());
    _labelKeys.get(lk).add(k);
    return true;
}

/** Note the labels of a list of rows: keyField holds the board key, board_label its label,
 *  and the row's server (or `server`) the server it is on. */
export function noteBoardLabels(rows, keyField = 'board_project', server = null) {
    let changed = false;
    for (const r of Array.isArray(rows) ? rows : []) {
        if (r && r[keyField] && _setBoardLabel(server ?? r.server, splitKey(r[keyField]).name, r.board_label)) changed = true;
    }
    if (changed) _labelsChanged();
}

/** Whether a label is known for this key. */
export function hasBoardLabel(key) {
    return _boardLabels.has(String(key ?? ''));
}

/** A board's key as data (the name part of an identity key): for comparing with another key,
 *  never for showing. */
export function boardKeyName(key) {
    return splitKey(key).name;
}

/** The short form of a board key, shown after a label two boards share: a new board's id is
 *  "b-" plus 10 characters, so its first 6 are plenty; an older board's key is its name. */
function shortKey(name) {
    return /^b-[a-z0-9]{6,}$/.test(name) ? name.slice(0, 6) : name;
}

/** A board's label as known (no short id), or the key's name. */
export function boardLabel(key) {
    const k = String(key ?? '');
    return _boardLabels.get(k) || splitKey(k).name;
}

/** Whether an answer that names the board `answered` is the answer for `project`: the key the page asked with is the board's id, or its label when the team was opened by name (/team/<name>, #8798),
 *  which the server resolves to the board's id before it answers. A label the page does not know, or another board's id, is not it. */
export function isBoardAnswer(project, answered) {
    const { server, name } = splitKey(project), id = String(answered ?? '');
    if (!id) return false;
    if (id === name) return true;
    return boardLabel(identityKey(server, id)).toLowerCase() === name.toLowerCase();
}

/** A name-based answer cannot be checked until either its id's label or that name's board is known on the same server. Never defer a mismatch for an id, an empty answer, or a known name. */
export function isBoardAnswerPending(project, answered) {
    const { server, name } = splitKey(project), id = String(answered ?? '');
    return !!id && !isBoardAnswer(project, id) && !/^b-[a-z0-9]{6,}$/.test(name)
        && !hasBoardLabel(identityKey(server, id))
        && ![...(_labelKeys.get(name.toLowerCase()) || [])].some(key => splitKey(key).server === server);
}

/** What people read for a board or team key: its label, or the key's name when no label is
 *  known; with a short id when another known board has the same label (#3536). */
export function keyLabel(key) {
    const k = String(key ?? '');
    const name = splitKey(k).name;
    if (name === '~no-team') return 'Not on a team';
    const label = _boardLabels.get(k) || name;
    const same = _labelKeys.get(label.toLowerCase());
    return same && same.size > 1 && label !== name ? `${label} (${shortKey(name)})` : label;
}

/** Team key of a session ("" when it is not on a board). */
export function sessionTeamKey(s) {
    return s && s.board_project ? identityKey(sessionServer(s), s.board_project) : '';
}

/** The folder a team works in (#9970): the working directory of one of its agents, found by the team's KEY ("@server/name" for a team on another computer, the bare name here), not by the session's bare board name:
 *  over the Hub the two differ, the folder came back empty and Add agent asked for one. '' when none of its agents has one. */
export function teamWorkDir(sessions, teamKey) {
    const s = (sessions || []).find(x => x && x.working_directory && sessionTeamKey(x) === teamKey);
    return s ? s.working_directory : '';
}

/** The folder Add agent and Add terminal start a team's agent in (#11083): the team's home folder (#10815) if one is set, else the first of its sessions that has a working directory (a terminal, a finished or a stale row may have none, and the first row of the list is not the only one to ask), else ''. */
export function pickTeamFolder(home, sessions) {
    const h = String(home || '').trim();
    if (h) return h;
    const s = (sessions || []).find(x => x && x.working_directory);
    return s ? s.working_directory : '';
}

/** The team key of a waiting agent's goal: the session's own team (qualified for another server), else the goal's board; '' when neither. */
export function goalTeamKey(s) {
    return sessionTeamKey(s) || String((s && s.goal && s.goal.board) || '');
}

/** The team keys whose board spend can be read: every team with an agent on the list, and every team with a board (`boardKeys`, qualified keys). Through the Cloud Hub only this computer's teams: its tunnel never carries another computer's /api/board/<team>/spend, so a remote team would only say "Spend could not be read" (#8693). */
export function spendTeamKeys(sessions, cloud, boardKeys = []) {
    const keys = new Set();
    for (const s of sessions || []) {
        const key = sessionTeamKey(s);
        if (key && !(cloud && !isLocalServer(sessionServer(s)))) keys.add(key);
    }
    for (const key of boardKeys || []) { // the teams with a board on a computer (#8811), running agents or not: a team with spend and nobody running is still one to look at
        if (key && !(cloud && !isLocalServer(splitKey(key).server))) keys.add(String(key));
    }
    return [...keys];
}

/** True when session `s` belongs to the team identified by `teamKey`. */
export function inTeam(s, teamKey) {
    return !!teamKey && sessionTeamKey(s) === String(teamKey);
}

/** Folder-group key of a session (standalone agents are grouped by folder name). */
export function sessionFolderKey(s) {
    return identityKey(sessionServer(s), (s && s.name) || 'unknown');
}

/** fetch for a board endpoint: boardFetch(teamKey, '/messages', opts) ->
 *  /api/board/{name}/messages on the team's server. */
export function boardFetch(teamKey, suffix, options) {
    const { server, name } = splitKey(teamKey);
    return fetch(serverUrl(`/api/board/${encodeURIComponent(name)}${suffix || ''}`, server), options);
}

/** Moves the walk to the next page of `data` (a page's answer); false when that was the last. It advances by what the computer returned, never by what was asked: an older Coral answers 200, a newer one 50, and the cursor, when there is one, is the place. */
export function nextArtifactPage(at, data) {
    const list = (data && data.artifacts) || [];
    at.seen = (at.seen || 0) + list.length; // everything the walk has been given so far
    if (!data || !data.has_more || !list.length) return false;
    if (data.next_cursor) at.cursor = data.next_cursor;
    else { at.cursor = ''; at.offset = at.seen; } // a page with no cursor after one with a cursor (a computer that changed under the walk): the walk goes on by offset from what it has, it does not ask for the same cursor again
    return true;
}

// ── Validated GETs (#3439) ───────────────────────────────────────────────
// A poll whose answer is often unchanged sends the last answer's validator back (If-None-Match)
// and, on a 304, reuses that answer: no body crosses the network, through Coral Hub too (which
// drops ETag; Coral sends the same validator in X-Coral-Validator). The answer is kept as TEXT and
// parsed again for each caller, so a caller that changes the objects it got never changes what a
// later 304 hands back. A validator is used only when it is the opaque token Coral sends (at most
// 128 bytes of printable ASCII, coral-hub's rule).
const VALIDATOR_RE = /^[\x21-\x7e]{1,128}$/;
const VALIDATED_MAX = 32;
const _validated = new Map(); // key -> { tag, text }

/** fetchValidated(key, doFetch): doFetch(headers) makes the request. Resolves to
 *  { ok: true, text, notModified } or { ok: false, resp } for the caller's own error handling. */
export async function fetchValidated(key, doFetch) {
    const last = _validated.get(key);
    const resp = await doFetch(last ? { 'If-None-Match': last.tag } : {});
    if (resp.status === 304 && last) return { ok: true, text: last.text, notModified: true };
    if (!resp.ok) return { ok: false, resp };
    const text = await resp.text();
    const tag = resp.headers.get('ETag') || resp.headers.get('X-Coral-Validator') || '';
    _validated.delete(key);
    if (VALIDATOR_RE.test(tag)) {
        _validated.set(key, { tag, text });
        if (_validated.size > VALIDATED_MAX) _validated.delete(_validated.keys().next().value);
    }
    return { ok: true, text, notModified: false };
}

/** Gives up the body of a response nobody will read (a failed poll): an unread body keeps its loader and buffer until the response is collected (#5050). */
export function dropBody(resp) {
    try { if (resp && resp.body && !resp.bodyUsed) resp.body.cancel().catch(() => {}); } catch { /* already closed or locked */ }
}

/** fetch for any team-scoped endpoint whose path embeds the bare board name:
 *  teamFetch(teamKey, n => `/api/teams/detail/${encodeURIComponent(n)}/knowledge`). */
export function teamFetch(teamKey, pathFn, options) {
    const { server, name } = splitKey(teamKey);
    return fetch(serverUrl(pathFn(name), server), options);
}

/** Server of whatever the user is looking at: the open team if any, else the
 *  selected agent. Use for resources (artifacts, files) that belong to the
 *  current view rather than to a named agent or team. */
export function contextServer() {
    return state.selectedTeam ? splitKey(state.selectedTeam).server : currentServer();
}

/* ── Hub mode ──────────────────────────────────────────────────────────
 * Hub features are a runtime switch on the server (coral --hub / CORAL_HUB=1).
 * /api/health reports {hub: bool}; it is read once at startup into state.hub.
 * With hub=false the UI never touches /api/servers or /api/remote/*. */

let _hubPromise = null;

/* ── Boot data ─────────────────────────────────────────────────────────
 * The server renders <script type="application/json" id="coral-boot">{"mode":...}</script>.
 * It is data, not code, so it works under a CSP without 'unsafe-inline'.
 * mode "cloud" = the Cloud Hub (account-owned servers, no local agents);
 * anything else = a standalone Coral or a self-hosted hub. */

let _boot = null;

/** Parsed boot data ({} when absent or malformed). */
 function bootConfig() {
    if (_boot) return _boot;
    _boot = {};
    try {
        const el = typeof document !== 'undefined' ? document.getElementById('coral-boot') : null;
        const v = el ? JSON.parse(el.textContent) : null;
        if (v && typeof v === 'object') _boot = v;
    } catch { /* keep {} */ }
    return _boot;
}

/** True when the server asked this page for the test surface (window.__coralTest, test_hooks.js): a dev build started with CORAL_TEST_HOOKS=1 (#5015). */
export function testHooksOn() {
    return bootConfig().testHooks === true;
}

export const sharedComputersOn = () => isCloud() && bootConfig().sharedComputers === true;

/** True when HTML artifact scripts are enabled for this page: always locally, and in Cloud Hub only when `#coral-boot` advertises `artifact_scripts === true` (#29573). */
export function artifactScriptsOn() {
    return !isCloud() || bootConfig().artifact_scripts === true;
}

let _serversFeedEpoch = 0;
let _hasWsServersFeed = false;

/** Monotonic epoch bumped on every live WS server inventory update or WS disconnect (#29588). */
export function serversFeedEpoch() {
    return _serversFeedEpoch;
}

function _stripTrustPreviewSigned(rows) {
    return (rows || []).map(s => {
        if (!s || !('trust_preview_signed' in s || 'people_self_name_hub' in s)) return s;
        const copy = { ...s };
        delete copy.trust_preview_signed;
        delete copy.people_self_name_hub;
        return copy;
    });
}

function _isLiveServerRow(row) {
    return (row?.status === 'online' || (row?.status === undefined && row?.online === true)) && row?.online !== false;
}

export function peopleSelfNameAllowed(server) {
    const row = serverRow(server);
    return bootConfig().people_self_name === true && row?.people_self_name_hub === true &&
        _isLiveServerRow(row) && (row.effective_mode === 'interact' || row.effective_mode === 'launch');
}

/** Apply an authoritative live WS server inventory snapshot (`coral_update`). Replaces rows wholesale so omitted fields clear stale values (#29588). */
export function applyWsServers(servers) {
    _serversFeedEpoch++;
    _hasWsServersFeed = true;
    state.serversFresh = true;
    state.servers = Array.isArray(servers) ? servers : [];
    state.serversKnown = true;
}

/** Clear stale `trust_preview_signed` on WS disconnect / socket replacement and bump the feed epoch so in-flight HTTP responses cannot restore obsolete `true` (#29588). */
export function clearWsServerTrustPreviewSigned() {
    _serversFeedEpoch++;
    _hasWsServersFeed = false;
    state.serversFresh = false;
    if (!Array.isArray(state.servers) || !state.servers.some(s => s && ('trust_preview_signed' in s || 'people_self_name_hub' in s))) return false;
    state.servers = _stripTrustPreviewSigned(state.servers);
    return true;
}

/** Reconcile an HTTP server inventory response (`GET /api/servers` or `GET /api/sessions/live`) captured at `startEpoch` against live WS state (#29588):
 *  - If a WS update or disconnect happened since `startEpoch`: never overwrite live WS state and never restore obsolete `trust_preview_signed: true`.
 *  - If live WS already delivered inventory at `startEpoch`: preserve a live WS row's `trust_preview_signed: true` when another Hub node omits it on HTTP, as long as the row stays owned, unshared, and live. */
export function applyHttpServers(servers, startEpoch, { onlyIfUnknown = false } = {}) {
    const incoming = Array.isArray(servers) ? servers : [];
    if (onlyIfUnknown && state.serversKnown) return false;
    if (startEpoch !== _serversFeedEpoch) {
        if (state.serversKnown) return false;
        state.servers = _stripTrustPreviewSigned(incoming);
        state.serversKnown = true;
        return true;
    }
    state.serversFresh = true;
    if (_hasWsServersFeed) {
        const wsTrusted = new Set((state.servers || []).filter(s => s && s.owner === true && s.shared !== true && s.trust_preview_signed === true && _isLiveServerRow(s)).map(s => normServer(s.id)));
        state.servers = incoming.map(s => {
            if (!s || s.trust_preview_signed === true) return s;
            if (s.owner === true && s.shared !== true && _isLiveServerRow(s) && wsTrusted.has(normServer(s.id))) return { ...s, trust_preview_signed: true };
            return s;
        });
        state.serversKnown = true;
        return true;
    }
    state.servers = incoming;
    state.serversKnown = true;
    return true;
}

/** True when HTML artifact scripts may run interactively for `server`: always locally, and in Cloud Hub only when ALL FOUR hold:
 *  `bootConfig().artifact_scripts === true`, `owner === true`, `shared !== true`, and `trust_preview_signed === true` on a live row (#29573, #29588). */
export function artifactScriptsAllowed(server) {
    if (!isCloud()) return true;
    if (bootConfig().artifact_scripts !== true) return false;
    const row = serverRow(server);
    return row?.owner === true && row?.shared !== true && row?.trust_preview_signed === true && _isLiveServerRow(row);
}

/** True on the Cloud Hub. */
export function isCloud() {
    return bootConfig().mode === 'cloud';
}

/** Whether Approve, Request changes and the change-request send are NOT drawn for `server`. Reached by this self-hosted hub's API key the machine sees a script, not a person, and refuses them (#11372);
 *  they work only where the hub can sign the signed-in person's decision (#11378): the live server list says owner_stamp when the hub holds the secret for that computer AND the computer says it holds the
 *  other half. Through Coral Hub (isCloud) the owner's stamp carries the person; the hub's own machine has no key in between. */
export function decisionNeedsPerson(server) {
    if (isLocalServer(server) || isCloud()) return false;
    const live = serverRow(server);
    return !(live && live.owner_stamp === true);
}

/** Live inventory row for `server` from `state.servers`, or null when local or absent. */
export function serverRow(server) {
    const id = normServer(server);
    if (id === LOCAL_SERVER || !Array.isArray(state.servers)) return null;
    return state.servers.find(s => s && normServer(s.id) === id) || null;
}

/** True only when `server`'s inventory row advertises `capability` in its optional `capabilities` string[] (fail-closed when absent, empty, or malformed). */
export function serverHasCapability(server, capability) {
    if (typeof capability !== 'string' || !capability) return false;
    const row = typeof server === 'object' && server !== null ? server : serverRow(server);
    const caps = row?.capabilities;
    return Array.isArray(caps) && caps.every(c => typeof c === 'string') && caps.includes(capability);
}

// Explicit account booleans override the existing boot choices independently.
// Missing/malformed fields and failed reads retain boot behavior for older Hubs.
// Startup bounds this shared cached read; the Hub still authorizes every write.
let _tasksNative = false, _savedNative = false, _inboxReply = false, _savedExpand = false;
let _needsNative = null, _goalPreview = null, _commentWrites = null, _commentSend = null, _accountFlagsInit = null;
export function initCloudAccountFlags() {
    if (!isCloud()) return Promise.resolve();
    if (!_accountFlagsInit) _accountFlagsInit = (async () => {
        let timer;
        try {
            const account = await Promise.race([
                readAccount(),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), 4000); }),
            ]);
            _needsNative = typeof account?.needs_native === 'boolean' ? account.needs_native : null;
            _tasksNative = account?.tasks_native === true;
            _savedNative = account?.saved_native === true;
            _inboxReply = account?.inbox_reply === true;
            _savedExpand = account?.saved_expand === true;
            _goalPreview = typeof account?.goal_preview === 'boolean' ? account.goal_preview : null;
            _commentWrites = typeof account?.comment_writes === 'boolean' ? account.comment_writes : null; // the Hub routes comment writes to the computer (#14549); absent: not offered, as before
            _commentSend = typeof account?.comment_send === 'boolean' ? account.comment_send : null; // the Hub routes the lock and the send to an agent (#14549)
        } finally { clearTimeout(timer); }
    })();
    return _accountFlagsInit; // a late account answer cannot change routing after startup timed out
}

/** Whether the Hub says it routes a comment write (a comment, a reply, a resolve, the lock) to the computer for its owner (the account's comment_writes, #14549). Off when the account does not say so: the
 *  drawer then offers reading only, as it always did. When on, the computer's own answer (can_comment, can, can_lock) says what this person may do; the shell no longer overrides it. */
export function commentWritesOn() {
    return isCloud() && _commentWrites === true;
}

/** Whether the Hub says it routes the lock and Send to agent to the computer for its owner (the account's comment_send, #14549). Only draws the two controls (Send to agent needs the lock's authority on
 *  the computer's answer): the computer stays the authority and refuses a call it does not allow. Off when the account does not say so. */
export function commentSendOn() {
    return isCloud() && _commentSend === true;
}

/** The cloud account boolean selects preview-before-write, falling back to boot. Local writes stay unchanged. */
export function goalPreviewOn() {
    return isCloud() && (_goalPreview ?? (bootConfig().goal_preview === true));
}

/** The Hub-served dashboard draws its own Inbox (Chats folders and Boards) in place of the Hub's framed one, and the top row's Chats and Board tabs go (Goal #100). One switch, set by the Hub's
 *  boot value `inbox: 'native'`; off until the Hub's own pages have moved off /inbox. Read by: the Inbox tab (inbox_tab.js), the folder list and sources (inbox_sidebar.js, inbox_servers.js, mailbox_chats.js)
 *  and the tab filter (nav_tabs.js, through the body class that cloud.js sets). */
export function nativeInbox() {
    return isCloud() && bootConfig().inbox === 'native';
}

/** Independent account-only migrations: missing or malformed flags always keep Hub frames. */
export const nativeTasks = () => nativeInbox() && _tasksNative;
export const nativeSaved = () => nativeInbox() && _savedNative;
export const inboxReplyOn = () => !isCloud() || _inboxReply;
export const savedExpandOn = () => !isCloud() || _savedExpand;

/** Native Needs you requires native Inbox; an account boolean wins, otherwise boot decides. */
export function nativeNeeds() {
    return nativeInbox() && (_needsNative ?? (bootConfig().needs === 'native'));
}

/** Read /api/health once and cache the flag in state.hub. Safe to call often.
 *  The Cloud Hub is always a hub; it does not need /api/health to say so. */
export function initHub() {
    if (isCloud()) { state.hub = true; state.cloud = true; return Promise.resolve(true); }
    if (!_hubPromise) {
        _hubPromise = fetch('/api/health')
            .then(r => (r.ok ? r.json() : {}))
            .then(d => {
                state.hub = d.hub === true;
                // This server's own version, for the Servers tab's Local row (#3152).
                state.localVersion = typeof d.version === 'string' ? d.version : '';
                return state.hub;
            })
            .catch(() => { state.hub = false; return false; });
    }
    return _hubPromise;
}

/** True when this server runs in hub mode (valid after initHub() resolved). */
export function isHub() {
    return state.hub === true;
}
