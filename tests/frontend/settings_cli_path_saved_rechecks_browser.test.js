// Task #25804 item 1 (the Windows CLI walk #24731, scenario E3): a CLI path saved in Settings > Providers is checked again at once. The Claude card said "Not installed" and its Advanced row
// "CLI not found" until a reload or Check again, and the Inbox's first-team card, on Close, still said Coral had not found Claude. Now the save re-asks the server, the card says Installed (Ready
// once signed in) with "CLI found", and the pages that list the missing CLIs hear that a path was saved. At 1280 and 390. The CLI check and the settings save are stubbed: no CLI runs.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            // claude is missing until its path is saved; the others are there. The save is answered without the server, which would run the path.
            await ev(`(() => { const real = window.fetch; window.__saved = []; window.__heard = []; window.__claudeThere = false;
                window.addEventListener('coral:cli-path-saved', e => window.__heard.push(e.detail && e.detail.type));
                const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = new URL(String(u), location.href);
                    if (p.pathname === '/api/settings' && o && o.method === 'PUT') { window.__saved.push(JSON.parse(o.body)); return json({}); }
                    if (p.pathname !== '/api/system/cli-check') return real(u, o);
                    const type = p.searchParams.get('type');
                    if (p.searchParams.get('signin') === '1') return json({ found: true, signed_in: true });
                    if (p.searchParams.get('binary')) return json({ found: true, status: 'available', path: p.searchParams.get('binary') });
                    const there = type !== 'claude' || window.__claudeThere;
                    return json(there ? { found: true, status: 'available', path: '/opt/tools/' + type } : { found: false, status: 'missing', install_url: 'https://code.claude.com/docs/en/overview' }); };
                return true; })()`);
            await ev(`window.showSettingsModal('providers'); true`);
            await waitFor(`/^(missing|setup)$/.test(document.getElementById('settings-provider-claude')?.dataset.state || '') && !!document.querySelector('#settings-provider-claude .prov-card-setup button')`, at + 'Claude starts missing (open for setup when it is the default agent, settings_fill.js)', 8000);
            await ev(`document.querySelector('#settings-provider-claude .prov-card-setup button').click(); true`);
            await ev(`(() => { const i = document.getElementById('settings-cli-path-claude'); i.focus(); i.value = '/opt/tools/claude'; i.dispatchEvent(new Event('input', { bubbles: true })); window.__claudeThere = true;
                i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
            await waitFor(`window.__saved.some(p => p.cli_path_claude === '/opt/tools/claude')`, at + 'the path is saved', 5000);
            const card = () => ev(`(() => { const c = document.getElementById('settings-provider-claude'); return { status: c.querySelector('.prov-card-status')?.textContent || '', setup: !!c.querySelector('.prov-card-setup'),
                note: c.querySelector('#settings-provider-advanced-claude > summary .sv-fold-note')?.textContent || '', heard: window.__heard.slice() }; })()`);
            try { await waitFor(`/^(Installed|Ready)$/.test(document.querySelector('#settings-provider-claude .prov-card-status')?.textContent || '')`, at + 'the card follows the saved path', 5000); }
            catch { assert.fail(at + 'after the save the Claude card still says ' + JSON.stringify(await card())); }
            const got = await card();
            assert.equal(got.setup, false, at + 'the "Set up Claude" line is gone: ' + JSON.stringify(got));
            assert.ok(got.note === '' || got.note === ' · CLI found', at + 'the Advanced row does not say "CLI not found": ' + JSON.stringify(got));
            assert.deepEqual(got.heard, ['claude'], at + 'the pages that list missing CLIs hear that Claude\'s path was saved: ' + JSON.stringify(got));
            await ev(`window.hideSettingsModal(true); true`);
        }
        console.log('PASS a saved CLI path is checked again at once: the card says Installed, "Set up" is gone, the first-team card and the Agents panel hear it');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
