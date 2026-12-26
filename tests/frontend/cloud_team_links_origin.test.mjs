// Hub #9885 / #382828 / #382849 / #29642:
// 1. Reachable Team settings -> Messaging links (team_cross_team_fields.js) on a custom Hub origin
//    resolve to same-origin '/team-links' with no query string, fragment, account, team, or token data.
// 2. Normal Cloud test preserves Hub 1134eb6e's absence of `team_link_dialog` on GET /api/account and
//    confirms the Link team dialog entry stays hidden (`teamLinkOffered(...) === false`).
// 3. Linked teams tab (team_linked_teams.js) stays separate and unchanged in Cloud mode (local-only
//    'other' note, no /team-links anchor, zero cross-team-state or /api/people reads).
// 4. Synthetic coverage for team_link_dialog.js (forced directly since Hub 1134eb6e omits team_link_dialog)
//    verifies same-origin '/team-links' on a custom Hub origin with zero cross-team-state or /api/people reads.
// 5. Local (non-Cloud) regression check preserves 'https://app.coralhub.dev/team-links' and local reads.
// Run: node cloud_team_links_origin.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from './helpers/child_process.js';
import { fileURLToPath } from 'node:url';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const LOCAL_URL = 'https://app.coralhub.dev/team-links';
const CLOUD_ORIGIN = 'https://hub.example.invalid:8443';
const CLOUD_PAGE = `${CLOUD_ORIGIN}/some/page?foo=1&token=secret#bar`;
const LOCAL_PAGE = 'http://127.0.0.1:8420/some/page?foo=1#bar';

function patchDialog(win) {
    const proto = win.HTMLDialogElement && win.HTMLDialogElement.prototype;
    if (!proto) return;
    if (!proto.showModal) proto.showModal = function () { this.open = true; };
    if (!proto.close) proto.close = function () { this.open = false; this.dispatchEvent(new win.Event('close')); };
}

function assertLinkAttrs(a, expectedAttr, expectedResolved, label) {
    assert.ok(a, `${label}: anchor exists`);
    assert.equal(a.getAttribute('href'), expectedAttr, `${label}: raw href attribute`);
    assert.equal(a.href, expectedResolved, `${label}: resolved href`);
    const u = new URL(a.href);
    assert.equal(u.search, '', `${label}: no query string carried over`);
    assert.equal(u.hash, '', `${label}: no fragment carried over`);
    assert.equal(a.target, '_blank', `${label}: target="_blank" preserved`);
    assert.equal(a.rel, 'noopener noreferrer', `${label}: rel="noopener noreferrer" preserved`);
}

if (process.argv.includes('--local')) {
    const dom = installDom({ mode: 'local' });
    dom.reconfigure({ url: LOCAL_PAGE });
    patchDialog(dom.window);
    assert.equal(location.href, LOCAL_PAGE);

    const calls = [];
    globalThis.fetch = window.fetch = async (url, opt = {}) => {
        const s = String(url);
        calls.push(`${(opt.method || 'GET').toUpperCase()} ${s}`);
        if (s.endsWith('/cross-team-state')) {
            return { ok: true, status: 200, json: async () => ({ status: { state: 'ready', text: '1 linked' }, links: [{ team_label: 'alpha', server_label: 'box', server_id: 'srv-1' }] }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
    };

    const fields = await importUi('team_cross_team_fields');
    const host = document.body.appendChild(document.createElement('div'));
    await fields.mountMessaging(host, 'b-localteam1', {
        state: { status: { state: 'ready', text: '1 team linked' }, links: [{ team_label: 'alpha', server_label: 'box', server_id: 'srv-1' }] },
        settings: { cross_team_messaging: true, cross_team_artifacts: false },
    });
    assertLinkAttrs(host.querySelector('a.xt-primary'), LOCAL_URL, LOCAL_URL, 'local team_cross_team_fields primary');
    assertLinkAttrs(host.querySelector('.xt-links a.update-link'), LOCAL_URL, LOCAL_URL, 'local team_cross_team_fields Manage in Coral Hub');

    const dlg = await importUi('team_link_dialog');
    assert.equal(dlg.hubLinksUrl(), LOCAL_URL, 'local hubLinksUrl()');
    await dlg.showTeamLinkDialog('b-localteam1', { cloud: false });
    const manage = document.querySelector('#team-link-dialog a.team-link-manage');
    assertLinkAttrs(manage, LOCAL_URL, LOCAL_URL, 'local team_link_dialog Manage in Coral Hub');
    assert.ok(calls.some(c => c === 'GET /api/board/b-localteam1/cross-team-state'), 'local dialog preserves cross-team-state read');
    process.exit(0);
}

// 1. Cloud mode on a custom Hub origin with query string & fragment
const dom = installDom({ mode: 'cloud' });
dom.reconfigure({ url: CLOUD_PAGE });
patchDialog(dom.window);
assert.equal(location.href, CLOUD_PAGE);

const calls = [];
globalThis.fetch = window.fetch = async (url, opt = {}) => {
    const s = String(url);
    calls.push(`${(opt.method || 'GET').toUpperCase()} ${s}`);
    if (s === '/api/account') return { ok: true, status: 200, json: async () => ({ email: 'owner@example.invalid' }) }; // Hub 1134eb6e omits team_link_dialog
    if (s === '/api/relay/links') return { ok: true, status: 200, json: async () => ({ links: [] }) };
    if (s === '/api/servers') return { ok: true, status: 200, json: async () => ({ servers: [] }) };
    if (s === '/api/sessions/live') return { ok: true, status: 200, json: async () => ({ servers: [], sessions: [] }) };
    return { ok: true, status: 200, json: async () => ({}) };
};

// 1a. Normal Cloud Hub (Hub 1134eb6e): GET /api/account omits team_link_dialog -> dialog entry stays hidden
const flag = await importUi('team_link_flag');
assert.equal(await flag.initTeamLinkFlag(), false, 'Hub 1134eb6e omitting team_link_dialog keeps flag false');
assert.equal(flag.teamLinkOffered('@s-own/b-aaaaaaaaaa'), false, 'Link team dialog menu item stays hidden when team_link_dialog is absent');
assert.deepEqual(calls, ['GET /api/account'], 'only /api/account read when team_link_dialog is absent');
calls.length = 0;

// 1b. Reachable Team settings -> Messaging (team_cross_team_fields.js) on custom Hub origin
const fields = await importUi('team_cross_team_fields');
const host = document.body.appendChild(document.createElement('div'));
await fields.mountMessaging(host, 'b-cloudteam1', {
    state: {
        status: { state: 'ready', text: '1 team linked' },
        links: [{ team_label: 'partner', server_label: 'box-2', server_id: 'srv-2' }],
        can_change: false,
        owner_path_live: true,
    },
    settings: { cross_team_messaging: true, cross_team_artifacts: false },
});
assertLinkAttrs(host.querySelector('a.xt-primary'), '/team-links', `${CLOUD_ORIGIN}/team-links`, 'cloud Team settings -> Messaging primary (ready)');
assertLinkAttrs(host.querySelector('.xt-links a.update-link'), '/team-links', `${CLOUD_ORIGIN}/team-links`, 'cloud Team settings -> Messaging Manage in Coral Hub');
// Preserve owner/access gating in Cloud mode
assert.equal(host.querySelector('input[name="cross_team_messaging"]').disabled, true, 'cloud non-owner/locked stays disabled');
assert.equal(host.querySelector('input[name="cross_team_artifacts"]').disabled, true, 'cloud files switch stays disabled when can_change is false');
assert.match(host.querySelector('.xt-locked').textContent, /only be changed on the computer itself, or by the owner through Coral Hub/);

// Also waiting state primary link
const hostWaiting = document.body.appendChild(document.createElement('div'));
await fields.mountMessaging(hostWaiting, 'b-cloudteam2', {
    state: { status: { state: 'waiting', text: 'Waiting' }, links: [], can_change: true, owner_path_live: true },
    settings: { cross_team_messaging: true, cross_team_artifacts: false },
});
assertLinkAttrs(hostWaiting.querySelector('a.xt-primary'), '/team-links', `${CLOUD_ORIGIN}/team-links`, 'cloud Team settings -> Messaging primary (waiting)');
assert.equal(hostWaiting.querySelector('input[name="cross_team_messaging"]').disabled, false, 'cloud can_change:true stays unlocked');
assert.deepEqual(calls, [], 'team_cross_team_fields makes zero network fetches in Cloud mode');

// 1c. Linked teams tab (team_linked_teams.js) stays separate: local-only note in Cloud mode, no /team-links link, zero fetches
const linked = await importUi('team_linked_teams');
const linkedHost = document.body.appendChild(document.createElement('div'));
await linked.drawLinkedTeams(linkedHost, '@s-own/b-cloudteam1');
assert.equal(linkedHost.querySelector('.team-links-state')?.dataset.state, 'other', 'Linked teams tab stays local-only note in Cloud mode');
assert.equal(linkedHost.querySelector('a'), null, 'Linked teams tab renders no /team-links anchor in Cloud mode');
assert.deepEqual(calls, [], 'Linked teams tab makes zero network fetches in Cloud mode');

// 2. Synthetic coverage for team_link_dialog.js (forced directly; Hub 1134eb6e omits team_link_dialog)
const dlg = await importUi('team_link_dialog');
assert.equal(dlg.hubLinksUrl(), '/team-links', '[synthetic] cloud hubLinksUrl() returns /team-links');
assert.equal(dlg.hubLinksUrl(true), '/team-links', '[synthetic] hubLinksUrl(true) returns /team-links');
assert.equal(dlg.hubLinksUrl(false), LOCAL_URL, '[synthetic] hubLinksUrl(false) returns public Hub URL');

// Synthetic fallback link view rendered on a Cloud Hub origin: resolves to same-origin /team-links, zero cross-team-state or /api/people reads
await dlg.showTeamLinkDialog('@s-own/b-aaaaaaaaaa', { cloud: false });
const manage = document.querySelector('#team-link-dialog a.team-link-manage');
assertLinkAttrs(manage, '/team-links', `${CLOUD_ORIGIN}/team-links`, '[synthetic] cloud team_link_dialog Manage in Coral Hub');
assert.deepEqual(calls, [], '[synthetic] cloud origin team_link_dialog fallback makes zero cross-team-state or /api/people reads');

// Synthetic default cloud dialog view calls only relay/servers/live routes, zero /api/people or cross-team-state
await dlg.showTeamLinkDialog('@s-own/b-aaaaaaaaaa');
assert.ok(calls.includes('GET /api/relay/links'), '[synthetic] cloud dialog reads /api/relay/links');
assert.ok(calls.every(c => !/\/api\/people/.test(c)), 'zero /api/people directory reads in Cloud mode');
assert.ok(calls.every(c => !/cross-team-state/.test(c)), 'zero cross-team-state reads in Cloud mode');

// 3. Local (non-Cloud) regression check in a clean process (fresh bootConfig cache)
const sub = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--local'], { encoding: 'utf8' });
assert.equal(sub.status, 0, `local regression subprocess failed:\n${sub.stdout}\n${sub.stderr}`);

console.log('PASS cloud_team_links_origin: custom Hub origin resolves to /team-links (Messaging reachable; team_link_dialog hidden when absent + synthetic coverage; Linked teams stays local-only; local preserves https://app.coralhub.dev/team-links)');
process.exit(0);
