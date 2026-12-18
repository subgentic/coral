// Task #26959: the search walk's six SHOULDs, at desktop and phone widths.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shoot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, {recursive:true}); require('node:fs').writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({format:'png'})).data, 'base64')); } };
    const space = async () => { await Input.dispatchKeyEvent({ type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const real = window.fetch; window.fetch = (u, o) => { const url = new URL(String(u), location.origin); const json = v => Promise.resolve(new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } }));
                if (url.pathname === '/api/goals') return json({goals:[{id:501, board_id:'demo', title:'Zebra local fallback'}]});
                if (url.pathname === '/api/jump-search' && url.searchParams.get('q') === 'release') return json({groups:{goals:[{id:'7',board:'demo',team:'Demo',title:'Ship the release',state:'active'}]}});
                if (url.pathname === '/api/jump-search' && url.searchParams.get('q') === 'z') return json({groups:{}});
                if (url.pathname === '/api/jump-search') return json({ groups: { goals: Array.from({length: 9}, (_, i) => ({ id: String(i + 1), board: 'demo', team: 'Demo', title: 'Goal ' + i, snippet: 'tamarind outcome ' + i, state: 'active' })), tasks: url.searchParams.get('q') === '#145' ? [{id:'145', board:'demo', team:'Demo', title:'Invoice check'}] : [], artifacts: [], messages: [{id: '44', board: 'demo', team: 'Demo', title: 'live 5: the billing export moved', state: 'Builder'}] } });
                if (url.pathname === '/api/sessions/history' && url.searchParams.has('q')) return json({sessions: [{session_id: 'board:abc', title: '', snippet: 'tamarind retry conversation'}]});
                return real(u,o); }; return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'search_access.js').then(m => m.openSearchAccess({name:'Builder', id:123, level:'all'})); true`);
            await waitFor(`document.getElementById('search-access-dialog')?.open`, 'search access');
            assert.equal(await ev(`document.activeElement.value`), 'all', `${width}: checked level has focus`);
            await space();
            assert.equal(await ev(`document.querySelector('#search-access-dialog input:checked').value`), 'all', `${width}: Space keeps access`);
            await ev(`document.getElementById('search-access-dialog').close(); true`);
            if (width === 390) {
                await waitFor(`!![...document.querySelectorAll('[aria-controls="nav-more-menu"]')].find(b => b.getClientRects().length)`, 'visible phone drawer button');
                await ev(`window.__searchOpener = [...document.querySelectorAll('[aria-controls="nav-more-menu"]')].find(b => b.getClientRects().length); window.__searchOpener.focus(); window.__searchOpener.click(); true`);
                await waitFor(`!![...document.querySelectorAll('#nav-more-menu button')].find(b => b.textContent.includes('Search everywhere'))`, 'phone search entry');
                await shoot('phone-search-drawer-after');
                await ev(`[...document.querySelectorAll('#nav-more-menu button')].find(b => b.textContent.includes('Search everywhere')).click(); true`);
            } else await ev(`import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo()); true`);
            await waitFor(`document.activeElement.id === 'jump-input'`, 'search box');
            await Input.insertText({text: 'release'});
            await waitFor(`!![...document.querySelectorAll('#jump-list .jump-option')].find(e => e.textContent.startsWith('Goal #7 · Ship the release'))`, `${width}: goal found by name from the search response`);
            await ev(`document.getElementById('jump-input').value = ''; true`);
            await Input.insertText({text: 'tamarind'});
            await waitFor(`document.querySelectorAll('#jump-list .jump-option').length === 11`, 'all nine goals plus message and chat');
            const all = await ev(`[...document.querySelectorAll('#jump-list .jump-option')].map(e => e.textContent)`);
            assert.ok(all.some(t => /Builder/.test(t) && /billing export moved/.test(t)), `${width}: message has author and sentence`);
            assert.ok(all.some(t => /tamarind outcome 8/.test(t)), `${width}: goals explain outcome matches`);
            assert.ok(all.some(t => /tamarind retry conversation/.test(t)), `${width}: chat explains its match`);
            if (width === 390) assert.ok(await ev(`(() => { const box = document.getElementById('jump-tabs').getBoundingClientRect(); return [...document.querySelectorAll('#jump-tabs button')].filter(b => !b.hidden).every(b => { const r = b.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right + 1 && r.height >= 44; }); })()`), 'all phone scopes fit');
            await shoot(`search-scopes-${width}`);
            await ev(`document.getElementById('jump-tab-goals').click(); true`);
            await waitFor(`document.querySelectorAll('#jump-list .jump-option').length === 10`, 'nine goals and see all');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#jump-list .jump-option')].slice(0,-1).map(e => e.textContent)`), all.slice(0,9), `${width}: All and Goals have identical goal rows`);
            await ev(`document.getElementById('jump-tab-all').click(); document.getElementById('jump-input').value = '#145'; document.getElementById('jump-input').dispatchEvent(new Event('input', {bubbles:true})); true`);
            await waitFor(`/Task #145/.test(document.querySelector('#jump-list .jump-option')?.textContent || '')`, 'exact task number first');
            await ev(`document.getElementById('jump-input').value = 'z'; document.getElementById('jump-input').dispatchEvent(new Event('input', {bubbles:true})); true`);
            await waitFor(`!![...document.querySelectorAll('#jump-list .jump-option')].find(e => e.textContent.includes('Zebra local fallback'))`, 'one-letter local goal survives server answer');
            await waitFor(`!![...document.querySelectorAll('#jump-list .jump-option')].find(e => e.textContent.includes('tamarind retry conversation'))`, 'one-letter response settled');
            assert.ok(await ev(`document.getElementById('jump-list').textContent.includes('Zebra local fallback')`), `${width}: short query keeps local goals`);
            await ev(`document.getElementById('jump-modal').style.display = 'none'; true`);
            if (width === 390) await waitFor(`document.activeElement === window.__searchOpener && document.activeElement.getClientRects().length > 0`, 'phone search returns focus to its visible drawer button');
        }
        console.log('PASS search walk SHOULDs at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
