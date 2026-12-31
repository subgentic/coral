// Only the person-gated list supplies scope. An ask is a pointer, never authority.
import { boardFetch, identityKey, isCloud, isLocalServer, serverHasCapability, serverRow, sessionServer } from './server_base.js';
import { markHidden } from './visible_marks.js';
import { state } from './state.js';
import { el } from './dom_el.js';
import { pollEvery } from './overload.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
const { requestHint } = await importOnce('./auth_request_notice.js');

await loadStyles('auth_request_card.css');

const groups = new Map();
const safe = text => markHidden(text, { strict: true });
const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const positive = i => Number.isSafeInteger(i) && i > 0;

function allowed(server) {
    if (isLocalServer(server)) return !isCloud(); // local session permissions checked by the endpoint
    const row = serverRow(server);
    return serverHasCapability(row, 'operator_auth_request/1') &&
        ((row.owner === true && !row.shared && row.effective_mode !== 'view') ||
         (row.shared === true && !row.owner && row.effective_mode === 'launch'));
}

function valid(r, board) {
    return r?.board === board && r.state === 'pending' && positive(r.id) && positive(r.message_id) &&
        hash(r.scope_digest) && typeof r.worker === 'string' && r.worker &&
        typeof r.action === 'string' && /^[a-z][a-z0-9_.-]{1,47}$/.test(r.action) && typeof r.destination === 'string' &&
        /^(?:[a-z0-9._-]+|https?:\/\/[a-zA-Z0-9.:[\]-]+(?:\/[!-~]*)?)$/.test(r.destination) &&
        positive(r.pending_ttl_s) && positive(r.valid_ttl_s) && Number.isFinite(Date.parse(r.expires_at)) &&
        Array.isArray(r.items) && r.items.length && r.items.every(i => hash(i?.sha256));
}

function card(group, r) {
    const root = el('article', 'auth-card');
    const scope = el('div', 'auth-scope');
    const host = r.destination.replace(/^https?:\/\//, '').split('/')[0];
    const title = el('strong');
    title.append(el('bdi', '', safe(r.worker)), ' requests ', el('code', '', r.action));
    const count = r.items.length + (r.items.length === 1 ? ' item' : ' items');
    scope.append(el('small', '', safe(group.board) + ' · Request #' + r.id + ' · ' + count), title,
        el('strong', '', 'Destination host: ' + host));
    if (host !== r.destination) scope.append(el('code', '', r.destination));
    const items = el('details');
    items.append(el('summary', '', 'File details · once per file'));
    for (const i of r.items) {
        const item = el('p');
        item.append(el('bdi', '', safe(i.name) || 'Unnamed'), ' · ' + i.size + ' bytes', el('code', '', 'SHA-256 ' + i.sha256));
        items.append(item);
    }
    scope.append(items, el('span', '', 'Names are the worker’s words. Sizes are also worker claims. SHA-256 identifies the claimed content.'));
    if (r.summary) {
        const summary = el('div');
        summary.append('Worker says: ', el('bdi', '', safe(r.summary)));
        scope.append(summary);
    }
    scope.append(el(r.non_default_ttl ? 'strong' : 'span', '',
        (r.non_default_ttl ? 'Custom limits. ' : '') + 'Pending for ' + r.pending_ttl_s + ' seconds, expires ' +
        new Date(r.expires_at).toLocaleString() + '. Valid for ' + r.valid_ttl_s + ' seconds after approval.'),
        el('span', '', 'Use is self-reported. Coral cannot verify the bytes or destination or prevent other actions. Approval does not override the worker’s separate tool permission check.'));
    const actions = el('div', 'auth-actions');
    for (const label of ['Approve', 'Deny']) {
        const button = el('button', label === 'Approve' ? 'btn btn-primary' : 'btn', label);
        button.type = 'button';
        button.disabled = group.busy.has(r.id);
        button.addEventListener('click', () => {
            if (root.isConnected && allowed(group.server)) decide(group, r, label.toLowerCase());
        });
        actions.append(button);
    }
    root.append(scope, actions);
    return root;
}

function render(group) {
    for (const [node, matches] of group.views) {
        if (!node.isConnected) { group.views.delete(node); continue; }
        const children = [];
        const cards = new Map();
        for (const r of group.rows.filter(matches)) {
            const old = group.cards.get(node)?.get(r);
            const child = old || card(group, r);
            cards.set(r, child);
            children.push(child);
        }
        group.cards.set(node, cards);
        for (const [id, result] of group.results) {
            if (!matches({ id, ...result })) continue;
            const status = el('div', 'auth-result', result.text);
            status.setAttribute('role', 'status');
            children.push(status);
        }
        if (children.length !== node.childNodes.length || children.some((c, i) => node.childNodes[i] !== c)) node.replaceChildren(...children);
    }
    if (!group.views.size && !group.busy.size) {
        clearInterval(group.timer);
        groups.delete(group.key);
    }
}

function clear(group) {
    group.version++;
    group.rows = [];
    group.results.clear();
    render(group);
}

async function refresh(group) {
    if (!allowed(group.server)) { clear(group); return; }
    if (group.loading || group.busy.size) return;
    group.loading = true;
    const version = group.version;
    try {
        const res = await boardFetch(group.key, '/auth-requests?state=pending', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
        const data = res.ok ? await res.json() : null;
        if (version !== group.version) return;
        if (!allowed(group.server) || !Array.isArray(data?.requests)) { clear(group); return; }
        const rows = data.requests.filter(r => valid(r, group.board));
        group.rows = rows.map(r => group.rows.find(old => old.id === r.id && old.scope_digest === r.scope_digest) || r);
        group.results.clear();
        render(group);
    } catch {
        if (version === group.version) clear(group);
    } finally { group.loading = false; }
}

async function decide(group, r, decision) {
    if (group.busy.has(r.id) || !group.rows.includes(r)) return;
    group.busy.add(r.id);
    group.version++;
    group.cards = new WeakMap();
    render(group);
    let text = 'Decision unconfirmed. Refresh to check the request.';
    try {
        const res = await boardFetch(group.key, '/auth-requests/' + r.id + '/decide', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ decision, scope_digest: r.scope_digest }), signal: AbortSignal.timeout(15000),
        });
        if ([401, 403].includes(res.status)) { clear(group); return; }
        const body = await res.json();
        if (res.ok && body.id === r.id && body.state === (decision === 'approve' ? 'approved' : 'denied')) {
            text = decision === 'approve' ? 'Approved.' : 'Denied.';
        } else if (res.status === 409) {
            text = body.code === 'scope_changed' ? 'Scope changed. Review the new request before deciding.' :
                body.code === 'expired' ? 'Request expired.' : 'Request already decided or closed.';
        } else if (res.status === 404) text = 'Request no longer available.';
    } catch { /* A lost reply does not establish a decision. Never retry a write. */ }
    finally {
        group.busy.delete(r.id);
        group.version++;
        if (allowed(group.server) && group.rows.includes(r)) {
            group.rows = group.rows.filter(row => row.id !== r.id);
            group.results.set(r.id, { worker: r.worker, message_id: r.message_id, text: 'Request #' + r.id + ' · ' + text });
        }
        render(group);
        importOnce('./operator_asks.js').then(m => m.refreshOperatorAsks(true)).catch(() => {});
    }
}

function mount(node, server, board, matches) {
    if (!node.isConnected || !board || /[/\\]|^\.{1,2}$/.test(board)) return;
    const key = identityKey(server, board);
    let group = groups.get(key);
    if (!group) {
        group = { key, server, board, rows: [], views: new Map(), results: new Map(), cards: new WeakMap(), version: 0, busy: new Set() };
        groups.set(key, group);
        group.timer = pollEvery(() => {
            for (const host of group.views.keys()) if (!host.isConnected) group.views.delete(host);
            if (!group.views.size) render(group);
            else if ([...group.views.keys()].some(host => host.getClientRects().length)) refresh(group);
        }, 15000, { machine: () => server });
    }
    group.views.set(node, matches);
    render(group);
    if (allowed(server) && !group.rows.length && !group.results.size) refresh(group);
}

export function mountAsk(node, ask) {
    const id = requestHint(ask);
    if (positive(id)) mount(node, sessionServer(ask), ask.board, r => r.id === id && r.message_id === ask.id);
}

let chat;
function detach() {
    if (!chat) return;
    chat.node.remove();
    for (const group of groups.values()) if (group.views.delete(chat.node)) render(group);
    chat = null;
}
document.addEventListener('coral:agent-selected', detach);
document.addEventListener('coral:servers-updated', () => {
    for (const group of groups.values()) {
        if (!allowed(group.server)) clear(group);
        else if (!isLocalServer(group.server) && !group.rows.length) refresh(group);
    }
});

export function mountChat(container, session) {
    if (session !== state.currentSession || !container.isConnected) return;
    if (chat?.session === session && chat.node.isConnected) return;
    detach();
    if (!session?.board_project) return;
    const node = el('div', 'auth-chat');
    container.before(node);
    chat = { node, session };
    mount(node, sessionServer(session), session.board_project,
        r => session.board_is_orchestrator === true || session.board_subscriber_id === r.worker);
}
