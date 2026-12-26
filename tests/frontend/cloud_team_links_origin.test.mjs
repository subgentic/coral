// Hub #9885 / #382828 / #382849 / #382858 / #29642 / #29643:
// 1. In Cloud Hub mode on a custom Hub origin (with query & fragment), all /team-links entry points are gated
//    on strict `relay_available === true` from the page's single cached `readAccount()` (`GET /api/account`,
//    zero additional `/api/account`, `/api/people`, or `cross-team-state` requests):
//    - Reachable Team settings -> Messaging "Link a team on another Coral" button (team_cross_team_fields.js,
//      including when the links list is empty),
//    - Conditional Team settings -> Messaging "Manage in Coral Hub" link (team_cross_team_fields.js),
//    - Synthetic "Manage in Coral Hub" link in team_link_dialog.js (forced directly; Hub 1134eb6e omits
//      `team_link_dialog` so the normal Cloud dialog entry stays hidden).
// 2. When `relay_available === true`, links resolve to same-origin '/team-links' (no query/fragment/account/team/token).
// 3. When `relay_available` is omitted, false, non-boolean ("true", 1), or `/api/account` fails/unavailable, all
//    /team-links links are hidden while existing visibility/owner checks and Linked teams tab separation stay intact.
// 4. Local (non-Cloud) regression check preserves 'https://app.coralhub.dev/team-links', zero `/api/account` reads,
//    and local `cross-team-state` behavior unchanged.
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

const caseIdx = process.argv.indexOf('--case');
const modeCase = caseIdx >= 0 ? process.argv[caseIdx + 1] : null;

if (modeCase === 'local') {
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
    const hostReady = document.body.appendChild(document.createElement('div'));
    await fields.mountMessaging(hostReady, 'b-localteam1', {
        state: { status: { state: 'ready', text: '1 team linked' }, links: [{ team_label: 'alpha', server_label: 'box', server_id: 'srv-1' }] },
        settings: { cross_team_messaging: true, cross_team_artifacts: false },
    });
    assertLinkAttrs(hostReady.querySelector('a.xt-primary'), LOCAL_URL, LOCAL_URL, 'local team_cross_team_fields primary (ready)');
    assertLinkAttrs(hostReady.querySelector('.xt-links a.update-link'), LOCAL_URL, LOCAL_URL, 'local team_cross_team_fields Manage in Coral Hub');

    const hostEmpty = document.body.appendChild(document.createElement('div'));
    await fields.mountMessaging(hostEmpty, 'b-localteam2', {
        state: { status: { state: 'waiting', text: 'No links yet' }, links: [] },
        settings: { cross_team_messaging: true, cross_team_artifacts: false },
    });
    assertLinkAttrs(hostEmpty.querySelector('a.xt-primary'), LOCAL_URL, LOCAL_URL, 'local team_cross_team_fields primary (empty links)');

    const dlg = await importUi('team_link_dialog');
    assert.equal(dlg.hubLinksUrl(), LOCAL_URL, 'local hubLinksUrl()');
    await dlg.showTeamLinkDialog('b-localteam1', { cloud: false });
    const manage = document.querySelector('#team-link-dialog a.team-link-manage');
    assertLinkAttrs(manage, LOCAL_URL, LOCAL_URL, 'local team_link_dialog Manage in Coral Hub');
    assert.ok(calls.some(c => c === 'GET /api/board/b-localteam1/cross-team-state'), 'local dialog preserves cross-team-state read');
    assert.ok(calls.every(c => !/\/api\/account/.test(c)), 'local mode never reads /api/account');
    process.exit(0);
}

if (modeCase && modeCase.startsWith('cloud-')) {
    const accountCases = {
        'cloud-on': { ok: true, status: 200, body: { email: 'owner@example.invalid', relay_available: true }, expectLinks: true },
        'cloud-omitted': { ok: true, status: 200, body: { email: 'owner@example.invalid' }, expectLinks: false },
        'cloud-false': { ok: true, status: 200, body: { email: 'owner@example.invalid', relay_available: false }, expectLinks: false },
        'cloud-nonbool-str': { ok: true, status: 200, body: { email: 'owner@example.invalid', relay_available: 'true' }, expectLinks: false },
        'cloud-nonbool-num': { ok: true, status: 200, body: { email: 'owner@example.invalid', relay_available: 1 }, expectLinks: false },
        'cloud-account-fail': { ok: false, status: 500, body: null, expectLinks: false },
    };
    const cfg = accountCases[modeCase];
    assert.ok(cfg, `unknown case: ${modeCase}`);

    const dom = installDom({ mode: 'cloud' });
    dom.reconfigure({ url: CLOUD_PAGE });
    patchDialog(dom.window);
    assert.equal(location.href, CLOUD_PAGE);

    const calls = [];
    globalThis.fetch = window.fetch = async (url, opt = {}) => {
        const s = String(url);
        calls.push(`${(opt.method || 'GET').toUpperCase()} ${s}`);
        if (s === '/api/account') {
            return { ok: cfg.ok, status: cfg.status, json: async () => cfg.body };
        }
        if (s === '/api/relay/links') return { ok: true, status: 200, json: async () => ({ links: [] }) };
        if (s === '/api/servers') return { ok: true, status: 200, json: async () => ({ servers: [] }) };
        if (s === '/api/sessions/live') return { ok: true, status: 200, json: async () => ({ servers: [], sessions: [] }) };
        return { ok: true, status: 200, json: async () => ({}) };
    };

    // Prime the page's single cached GET /api/account read via team_link_flag (normal startup path; Hub 1134eb6e omits team_link_dialog)
    const flag = await importUi('team_link_flag');
    assert.equal(await flag.initTeamLinkFlag(), false, `${modeCase}: Hub 1134eb6e omitting team_link_dialog keeps flag false`);
    assert.equal(flag.teamLinkOffered('@s-own/b-aaaaaaaaaa'), false, `${modeCase}: Link team dialog menu item stays hidden`);
    assert.deepEqual(calls, ['GET /api/account'], `${modeCase}: exactly one /api/account read at startup`);

    // 1. Reachable Team settings -> Messaging (team_cross_team_fields.js): ready + non-empty links
    const fields = await importUi('team_cross_team_fields');
    const hostReady = document.body.appendChild(document.createElement('div'));
    await fields.mountMessaging(hostReady, 'b-cloudteam1', {
        state: {
            status: { state: 'ready', text: '1 team linked' },
            links: [{ team_label: 'partner', server_label: 'box-2', server_id: 'srv-2' }],
            can_change: false,
            owner_path_live: true,
        },
        settings: { cross_team_messaging: true, cross_team_artifacts: false },
    });
    // Preserve owner/access gating regardless of relay_available
    assert.equal(hostReady.querySelector('input[name="cross_team_messaging"]').disabled, true, `${modeCase}: cloud non-owner/locked stays disabled`);
    assert.equal(hostReady.querySelector('input[name="cross_team_artifacts"]').disabled, true, `${modeCase}: cloud files switch stays disabled`);
    assert.match(hostReady.querySelector('.xt-locked').textContent, /only be changed on the computer itself, or by the owner through Coral Hub/);
    assert.equal(hostReady.querySelectorAll('.xt-teams li').length, 1, `${modeCase}: linked team row still shown`);

    if (cfg.expectLinks) {
        assertLinkAttrs(hostReady.querySelector('a.xt-primary'), '/team-links', `${CLOUD_ORIGIN}/team-links`, `${modeCase}: Messaging primary (ready)`);
        assertLinkAttrs(hostReady.querySelector('.xt-links a.update-link'), '/team-links', `${CLOUD_ORIGIN}/team-links`, `${modeCase}: Messaging Manage in Coral Hub`);
    } else {
        assert.equal(hostReady.querySelector('a.xt-primary'), null, `${modeCase}: Messaging primary (ready) hidden`);
        assert.equal(hostReady.querySelector('.xt-links a.update-link'), null, `${modeCase}: Messaging Manage in Coral Hub hidden`);
        assert.equal(hostReady.querySelectorAll('a').length, 0, `${modeCase}: zero /team-links anchors in ready panel`);
    }

    // 2. Reachable Team settings -> Messaging: waiting + EMPTY links list (reachable "Link a team on another Coral" button)
    const hostEmpty = document.body.appendChild(document.createElement('div'));
    await fields.mountMessaging(hostEmpty, 'b-cloudteam2', {
        state: { status: { state: 'waiting', text: 'Waiting' }, links: [], can_change: true, owner_path_live: true },
        settings: { cross_team_messaging: true, cross_team_artifacts: false },
    });
    assert.equal(hostEmpty.querySelector('input[name="cross_team_messaging"]').disabled, false, `${modeCase}: can_change:true stays unlocked`);
    if (cfg.expectLinks) {
        assertLinkAttrs(hostEmpty.querySelector('a.xt-primary'), '/team-links', `${CLOUD_ORIGIN}/team-links`, `${modeCase}: Messaging primary (waiting, empty links)`);
    } else {
        assert.equal(hostEmpty.querySelector('a.xt-primary'), null, `${modeCase}: Messaging primary (waiting, empty links) hidden`);
        assert.equal(hostEmpty.querySelectorAll('a').length, 0, `${modeCase}: zero /team-links anchors in empty-links panel`);
    }

    // 3. Linked teams tab (team_linked_teams.js) stays separate: local-only note, zero anchors
    const linked = await importUi('team_linked_teams');
    const linkedHost = document.body.appendChild(document.createElement('div'));
    await linked.drawLinkedTeams(linkedHost, '@s-own/b-cloudteam1');
    assert.equal(linkedHost.querySelector('.team-links-state')?.dataset.state, 'other', `${modeCase}: Linked teams tab stays local-only note`);
    assert.equal(linkedHost.querySelector('a'), null, `${modeCase}: Linked teams tab renders no /team-links anchor`);

    // 4. [synthetic] team_link_dialog.js Manage in Coral Hub link (forced directly; Hub 1134eb6e omits team_link_dialog)
    const dlg = await importUi('team_link_dialog');
    assert.equal(dlg.hubLinksUrl(), '/team-links', `${modeCase}: [synthetic] hubLinksUrl() returns /team-links`);
    assert.equal(dlg.hubLinksUrl(true), '/team-links', `${modeCase}: [synthetic] hubLinksUrl(true) returns /team-links`);
    assert.equal(dlg.hubLinksUrl(false), LOCAL_URL, `${modeCase}: [synthetic] hubLinksUrl(false) returns public Hub URL`);
    await dlg.showTeamLinkDialog('@s-own/b-aaaaaaaaaa', { cloud: false });
    const manage = document.querySelector('#team-link-dialog a.team-link-manage');
    if (cfg.expectLinks) {
        assertLinkAttrs(manage, '/team-links', `${CLOUD_ORIGIN}/team-links`, `${modeCase}: [synthetic] team_link_dialog Manage in Coral Hub`);
    } else {
        assert.equal(manage, null, `${modeCase}: [synthetic] team_link_dialog Manage in Coral Hub hidden`);
    }

    // ZERO additional /api/account, /api/people, or cross-team-state requests across all 3 surfaces!
    assert.deepEqual(calls, ['GET /api/account'], `${modeCase}: zero additional requests beyond cached startup /api/account`);

    // [synthetic] default cloud dialog view still reads only relay/servers/live, zero /api/people or cross-team-state, and zero extra /api/account
    await dlg.showTeamLinkDialog('@s-own/b-aaaaaaaaaa');
    assert.equal(calls.filter(c => c === 'GET /api/account').length, 1, `${modeCase}: /api/account read strictly once`);
    assert.ok(calls.every(c => !/\/api\/people/.test(c)), `${modeCase}: zero /api/people directory reads`);
    assert.ok(calls.every(c => !/cross-team-state/.test(c)), `${modeCase}: zero cross-team-state reads`);
    process.exit(0);
}

// Parent runner: execute every scenario in an isolated process so readAccount() & bootConfig() caches are fresh per scenario.
const self = fileURLToPath(import.meta.url);
for (const c of ['cloud-on', 'cloud-omitted', 'cloud-false', 'cloud-nonbool-str', 'cloud-nonbool-num', 'cloud-account-fail', 'local']) {
    const r = spawnSync(process.execPath, [self, '--case', c], { encoding: 'utf8' });
    assert.equal(r.status, 0, `case ${c} failed:\n${r.stdout}\n${r.stderr}`);
}
console.log('PASS cloud_team_links_origin: strict relay_available === true gates all 3 Cloud /team-links anchors via cached readAccount() (on/omitted/false/non-bool/fail, zero extra requests, Hub 1134eb6e dialog hidden + synthetic coverage, Linked teams separate, local unchanged)');
process.exit(0);
