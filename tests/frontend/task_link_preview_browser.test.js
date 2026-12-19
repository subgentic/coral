// The sidebar's task link shows the same preview card a task link in chat shows, on hover and keyboard focus, and has no native title to draw over it (task #23893); a chat link and an Inbox task
// link the same. On a phone the tap opens the task: no card. Drives Chrome over CDP (agent_view_harness); run_cdp_suites.mjs finds it by its name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(), shot = sceneShots(Page);
    const TITLE = 'Guest checkout: address form';
    const card = `document.querySelector('.ref-preview')`;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            const mobile = width === 390, list = mobile ? '#mobile-agent-list' : '#live-sessions-list';
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => {
                localStorage.clear();
                const real = fetch; window.fetch = (url, opts) => { const p = new URL(String(url), location.href).pathname; if (p.endsWith('/api/board/shop-site/tasks/412')) return Promise.resolve(new Response(JSON.stringify({ id: 412, board_id: 'shop-site', title: ${JSON.stringify(TITLE)}, status: 'in_progress', priority: 'high', assigned_to: 'Frontend Dev', body: 'One field a line.' }), { headers: { 'Content-Type': 'application/json' } })); return real(url, opts); };
                const m = window.__m, base = m.entry;
                m.entry = a => { const e = base.call(m, a); return a.name === 'dev' ? { ...e, board_task: { id: 412, title: ${JSON.stringify(TITLE)}, status: 'in_progress' } } : e; };
                m.add('dev', 'P', 2, { sleeping: false, board_project: 'shop-site', display_name: 'Frontend Dev' });
                T.render.renderLiveSessions(T.state.liveSessions); return true;
            })()`);
            if (mobile) await ev(`(async () => { const mob = await import((window.__coralStatic||'/static/')+'mobile.js'); mob.syncMobileAgentList(); })()`);
            await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
            const link = `document.querySelector('${list} .task-id-link, .mobile-agent-list .task-id-link')`;
            await waitFor(`!!${link}`, `${width}: the task line is drawn`, 5000);
            assert.equal(await ev(`${link}.getAttribute('title')`), null, `${width}: no native tooltip on the task link`);
            assert.equal(await ev(`${link}.getAttribute('aria-label')`), 'Open task #412', `${width}: it keeps its name`);
            await waitFor(`performance.getEntriesByType('resource').some(e => /chat_ref_preview\\.css/.test(e.name))`, `${width}: the card is loaded with the task line`, 5000);
            if (!mobile) {
                const at = await ev(`(() => { const r = ${link}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
                await ev(`window.__t0 = performance.now(); true`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y });
                await waitFor(`${card}?.textContent.includes(${JSON.stringify(TITLE)})`, 'hover shows the card with the title', 5000);
                assert.ok(await ev(`performance.now() - window.__t0 >= 350`), 'after the chat card\'s delay');
                assert.ok(await ev(`/task #412/.test(${card}.textContent) && !!${card}.querySelector('.ref-preview-open') && !!${card}.querySelector('.ref-preview-copy')`), 'the same card: number, Copy link, Open task');
                await ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } }); ${card}.querySelector('.ref-preview-copy').click(); true`);
                await waitFor(`!!window.__copied`, 'Copy link copies', 3000);
                assert.equal(await ev(`window.__copied`), BASE + '/inbox/tasks/shop-site/412', 'the task\'s own address');
                await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`); // the list redraws every few seconds
                assert.ok(await ev(`!!${card} && ${link}.isConnected`), 'a redraw of the list keeps the card and its link');
                await shot('task-link-preview-sidebar-1280');
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await waitFor(`!${card}`, 'Escape closes it', 3000);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 });
                await ev(`document.activeElement?.blur(); ${link}.focus(); true`);
                await waitFor(`${card}?.textContent.includes(${JSON.stringify(TITLE)})`, 'keyboard focus shows it too', 5000);
                for (const type of ['keyDown', 'keyUp']) await client.Input.dispatchKeyEvent({ type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                assert.ok(await ev(`${card}.contains(document.activeElement)`), 'Tab goes into the card');
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await waitFor(`!${card}`, 'Escape closes it again', 3000);
                // a chat link and an Inbox task link: the card, no native tooltip over it
                await ev(`(async () => { const s = window.__coralStatic || '/static/'; const box = document.createElement('div'); box.id = 'refs'; box.style.cssText = 'position:fixed;left:500px;top:400px;z-index:5'; box.textContent = 'see task #412 '; document.body.append(box);
                    const refs = await import(s + 'chat_task_refs.js'); refs.linkTaskRefs(box, 'shop-site', 'local');
                    const { numbered } = await import(s + 'goal_task_words.js'); const b = document.createElement('button'); b.id = 'row-task'; numbered(b, 'task', 412, ${JSON.stringify(TITLE)}, 'shop-site'); box.append(b); return true; })()`);
                for (const sel of ['#refs a.chat-task-ref', '#row-task']) {
                    assert.equal(await ev(`document.querySelector('${sel}').getAttribute('title')`), null, sel + ': no native tooltip');
                    assert.ok(await ev(`/412/.test(document.querySelector('${sel}').getAttribute('aria-label'))`), sel + ': named');
                    await ev(`document.activeElement?.blur(); document.querySelector('${sel}').focus(); true`);
                    await waitFor(`${card}?.textContent.includes('Copy link')`, sel + ': the card', 5000);
                    await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                    await waitFor(`!${card}`, sel + ': closed', 3000);
                }
            } else {
                await ev(`${link}.click(); true`);
                await waitFor(`location.pathname.includes('412')`, 'a tap opens the task', 5000);
                assert.equal(await ev(`!!${card}`), false, '390: no card on a tap');
            }
            console.log(`   ✓ ${width}`);
        }
        console.log('PASS task_link_preview_browser: the sidebar task link shows the chat\'s card; a phone tap opens the task');
    } finally {
        await client.close();
    }
})().catch(err => { console.error(err); process.exit(1); });
