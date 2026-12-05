// Ready is installed AND signed in, on every screen that says it (task #24057, the Codex getting-started walk #24050): with Codex signed out the first-team card said "installed but not signed in" with
// Sign in to Codex, while New agent showed "✓ Codex: ready (detected)" and Settings > Providers "Installed". For Claude and for Codex, signed out and signed in, the three screens now agree: the first-team card,
// New agent's provider cards ("Codex: not signed in" with the same notice and Sign in action) and Settings > Providers ("Not signed in", the same notice). And the "Auto mode" notice is not shown for a team that
// runs in another mode (the one-click Codex team uses Accept edits, its summary said it asks first, and the chat's strip said Auto mode); an agent in Auto still brings it. 1280 and 390 px.
// The provider answers are the page's stubs (GET /api/system/cli-check, its signin=1 answer, POST /api/system/cli-signin and GET /api/launch-disclosure); nothing is launched or signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const { install: installNA, stubModels } = require('./helpers/new_agent');

const CARD = { claude: 'Claude', codex: 'Codex' }, FULL = { claude: 'Claude Code', codex: 'Codex' };
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => assert.ok(ok, what);
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // A fresh page with one provider installed, signed in or not; every other CLI missing. Settings writes are answered here, not saved.
    const load = async (w, h, mobile, type, signedIn) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNA(ev); await stubModels(ev);
        await ev(`(() => { window.__has = ${JSON.stringify({ type, signedIn })}; window.__posts = []; const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/system/cli-check') { const t = url.searchParams.get('type'); if (t !== window.__has.type) return json({ agent_type: t, found: false, status: 'missing', install_command: '' });
                    return json({ agent_type: t, found: true, supported: true, status: 'available', probe: 'ok', path: '/usr/local/bin/' + t, version: '1.0.0', ...(url.searchParams.get('signin') === '1' ? { signed_in: window.__has.signedIn } : {}) }); }
                if (url.pathname === '/api/system/cli-signin') { window.__posts.push(url.pathname + url.search); return json({ started: true }); }
                if (url.pathname === '/api/settings' && o.method === 'PUT') return json({ ok: true });
                if (url.pathname === '/api/launch-disclosure') return json({ id: 'auto-v1', text: 'Agents launch in auto mode.', seen: false });
                return R(u, o); };
            return true; })()`);
    };
    const notice = root => ev(`(() => { const n = document.querySelector(${JSON.stringify(root)} + ' .provider-signout'); if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect();
        return { lead: n.querySelector('.provider-signout-lead').textContent, buttons: [...n.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.textContent), fits: r.left >= 0 && r.right <= innerWidth + 1 }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            for (const type of ['claude', 'codex']) for (const signedIn of [false, true]) {
                const tag = `${w}px ${type} ${signedIn ? 'signed in' : 'signed out'}`, out = !signedIn, lead = `${FULL[type]} is installed but not signed in.`;

                // 1. the first-team card: the reference wording
                await load(w, h, mobile, type, signedIn);
                const ft = await ev(`import(${S} + 'first_team.js').then(m => m.detect(false, ['claude', 'codex', 'agy']))`);
                check(out ? ft.kind === 'signin' && ft.type === type : ft.kind === 'ready' && ft.type === type, `${tag}: the first-team card's answer: ${JSON.stringify(ft)}`);

                await ev(`T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_setup: 'on', inbox_welcome_done: '', inbox_first_team: 'on' }; T.state.liveSessions = []; window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
                await waitFor(`document.querySelector('.nl-row:has(.first-team-content)')?.getClientRects().length > 0 && document.querySelector('.first-team-state')?.dataset.state === '${out ? 'signin' : 'ready'}'`, `${tag}: first-team visible state`);
                check(await ev(`document.querySelector('.first-team-go')?.textContent === ${JSON.stringify(out ? 'Sign in to '+FULL[type] : 'Launch')}`), `${tag}: first-team action`);

                if (out) await shot(`provider_${type}_out_first_team_${w}`);

                // 2. New agent: the provider cards
                await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="agent"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
                await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, `${tag}: the folder step`, 8000);
                await ev(`(() => { const i = document.getElementById('launch-dir'); if (!i.value) { i.value = '/tmp'; i.dispatchEvent(new Event('input', { bubbles: true })); } document.getElementById('launch-agent-next').click(); document.getElementById('launch-agent-next').click(); return true; })()`);
                await waitFor(`document.getElementById('launch-agent-pick')?.dataset.probed === '1' && document.getElementById('launch-agent-pick').getClientRects().length > 0`, `${tag}: the provider cards`, 10000);
                const want = out ? `!${CARD[type]}: not signed in` : `✓${CARD[type]}: ready (detected)`;
                const headText = `(() => { const h = document.querySelector('#launch-agent-pick .provider-card-head.is-sole-ready'); return h ? [...h.childNodes].filter(n => n.nodeType === 3 || getComputedStyle(n).display !== 'none').map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim() : ''; })()`;
                await waitFor(`${headText} === ${JSON.stringify(want)}`, `${tag}: New agent says ${want}`, 8000).catch(async () => check(false, `${tag}: New agent's provider line: ${JSON.stringify(await ev(headText))}, wanted ${JSON.stringify(want)}`));
                const na = await notice('#launch-agent-pick');
                check(await ev(`!document.querySelector('#launch-agent-pick [data-blocks-launch]')`), `${tag}: the provider notice adds no launch blocker`);
                if (out) {
                    check(na && na.lead.startsWith(lead) && na.buttons.join() === `Sign in to ${FULL[type]},Check again` && na.fits, `${tag}: New agent's notice has the first-team words and Sign in: ${JSON.stringify(na)}`);
                    check(await ev(`!document.querySelector('.launch-signin-notice') || document.querySelector('.launch-signin-notice').hidden`), `${tag}: no second sign-in notice above the cards`);
                    await ev(`[...document.querySelectorAll('#launch-agent-pick .provider-signout button')].find(b => b.textContent.startsWith('Sign in')).click(); true`);
                    await waitFor(`window.__posts.length === 1`, `${tag}: Sign in asks for the terminal sign-in`, 4000).catch(() => {});
                    check(JSON.stringify(await ev(`window.__posts`)) === JSON.stringify([`/api/system/cli-signin?type=${type}&terminal=1`]), `${tag}: Sign in is the first-team card's action: ${JSON.stringify(await ev(`window.__posts`))}`);
                } else check(na === null, `${tag}: signed in: no sign-in notice in New agent: ${JSON.stringify(na)}`);
                check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${tag}: New agent: nothing scrolls sideways`);
                if (out) { check(await ev(`!document.querySelector('#launch-agent-pick [data-blocks-launch]')`), `${tag}: Sign in adds no launch blocker`); await shot(`provider_${type}_out_new_agent_${w}`); }
                if (out) {
                    await ev(`window.__has.signedIn = true; document.querySelector('#launch-agent-pick .provider-signout-again').click(); true`);
                    await waitFor(`!document.querySelector('#launch-agent-pick .provider-signout') && document.querySelector('#launch-agent-pick .provider-ready')?.textContent === ': ready (detected)'`, `${tag}: New agent Check again becomes ready`).catch(async e => { console.error(await ev(`JSON.stringify({notice:document.querySelector('#launch-agent-pick .provider-signout')?.textContent,blocks:[...document.querySelectorAll('#launch-step-agent [data-blocks-launch]')].map(n=>({id:n.id,text:n.textContent})),head:document.querySelector('#launch-agent-pick .is-sole-ready')?.textContent,has:window.__has})`)); throw e; });
                }
                await ev(`window.hideLaunchModal?.(); true`);

                // 3. Settings > Providers
                await ev(`window.__has.signedIn = ${signedIn}; window.__posts = []; window.showSettingsModal('providers'); true`);
                const card = `document.querySelector('#settings-pane-providers .prov-card[data-provider="${type}"]')`;
                await waitFor(`!!${card} && ['installed', 'signed-out'].includes(${card}.dataset.state) && (${card}.dataset.state === 'signed-out') === ${out} && ${card}.querySelector('.prov-card-status')?.textContent === '${out ? 'Not signed in' : 'Ready'}'`, `${tag}: Settings > Providers settles`, 8000).catch(() => {});
                const st = await ev(`({ state: ${card}?.dataset.state, status: ${card}?.querySelector('.prov-card-status')?.textContent })`);
                check(out ? st.state === 'signed-out' && st.status === 'Not signed in' : st.state === 'installed' && st.status === 'Ready', `${tag}: Settings > Providers: ${JSON.stringify(st)}`);
                const sp = await notice(`#settings-pane-providers .prov-card[data-provider="${type}"]`);
                if (out) check(sp && sp.lead.startsWith(lead) && sp.buttons.join() === `Sign in to ${FULL[type]},Check again` && sp.fits, `${tag}: Settings' notice has the same words and Sign in: ${JSON.stringify(sp)}`);
                else check(sp === null, `${tag}: signed in: no notice in Settings: ${JSON.stringify(sp)}`);
                await ev(`${card}.scrollIntoView({ block: 'center' }); true`);
                check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${tag}: Settings: nothing scrolls sideways`);
                if (out) await shot(`provider_${type}_out_settings_${w}`);
                if (out) { // Check again after signing in: the card says Installed and the notice goes
                    await ev(`window.__has.signedIn = true; [...${card}.querySelectorAll('.provider-signout button')].find(b => b.textContent === 'Check again').click(); true`);
                    await waitFor(`${card}.dataset.state === 'installed' && !${card}.querySelector('.provider-signout')`, `${tag}: Check again after signing in`, 6000).catch(() => check(false, `${tag}: Check again did not clear the notice`));
                }
                await ev(`window.hideSettingsModal?.(); true`);
            }

            // 4. The Auto mode notice: not for a team that runs in another mode (Claude uses Default and Codex uses Accept edits), still for an agent in Auto
            for (const bannerType of ['claude', 'codex']) {
            await load(w, h, mobile, bannerType, true);
            const strip = async mode => {
                await ev(`T.state.settings = { ...T.state.settings, default_permission_mode: '' }; T.state.liveSessions = [{ session_id: 's-${mode}', name: 'Orchestrator', agent_type: '${bannerType}', board_project: 'demo-team', permission_mode: ${JSON.stringify(mode)} }]; true`);
                await ev(`import(${S} + 'launch_disclosure.js').then(m => m.refreshLaunchDisclosure()).then(() => true)`);
                return ev(`(() => { const b = document.getElementById('launch-disclosure-banner'); return b && b.getClientRects().length ? b.querySelector('summary')?.textContent.replace('\\u00d7', '').trim() : null; })()`);
            };
            const launchedMode = bannerType === 'codex' ? 'acceptEdits' : 'default';
            const dflt = await strip(launchedMode);
            check(dflt === null, `${w}px: a team in its asking mode shows no "Auto mode" notice: ${JSON.stringify(dflt)}`);
            await ev(`window.__m.add('first-codex', 'Orchestrator', 0, { sleeping: false }); { const r = T.state.liveSessions.find(s => s.name === 'first-codex'); r.agent_type = '${bannerType}'; r.permission_mode = '${launchedMode}'; r.working_directory = '/sample/demo-team'; r.staleness_seconds = 5; } window.selectLiveSession('first-codex', '${bannerType}', 'first-codex-id', 'local'); true`);
            await waitFor(`document.querySelector('#live-history-messages .chat-empty-hint')?.textContent.includes('${bannerType === 'codex' ? 'Accept edits mode: workspace sandbox that asks before it acts' : 'Default mode: asks before acting'}')`, `${w}px ${bannerType}: chat explains the actual asking mode`);
            await shot(`provider_banner_${bannerType}_default_${w}`);
            const auto = await strip('auto');
            check(auto === 'Auto mode', `${w}px ${bannerType}: an agent in Auto still shows the notice: ${JSON.stringify(auto)}`);
            if (bannerType === 'codex') check(await strip('default') === 'Auto mode', `${w}px: ordinary Codex Default still uses Auto and keeps its notice`);
            await ev(`T.state.settings.default_permission_mode = 'default'; import(${S} + 'launch_disclosure.js').then(m => m.refreshDefaultNotice()).then(() => true)`);
            check(await ev(`!document.getElementById('launch-disclosure-banner')`), `${w}px ${bannerType}: a non-Auto saved default hides the Auto notice`);
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'signed-out providers:\n  ' + problems.join('\n  '));
    console.log('PASS signed out and signed in, Claude and Codex: the first-team card, New agent and Settings > Providers agree, with the same notice and Sign in; no Auto mode notice for the first team’s asking mode; 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
