// #26923: drag the agent dock to full width, including the list above the preview.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const shot = require('./helpers/scene_shots')(Page, 'agent-panel');
    const size = width => Emulation.setDeviceMetricsOverride({ width, height: 840, deviceScaleFactor: 1, mobile: width === 390 });
    const handle = "document.getElementById('task-bar-resize-handle')";
    const stage = "document.getElementById('main-stage')";
    const dock = "document.getElementById('agentic-state')";
    const drag = async x => {
        const start = await ev(`(() => { const r = ${handle}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', ...start });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y: start.y, button: 'left', buttons: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x, y: start.y, button: 'left', clickCount: 1 });
        await ev(framesJs(3));
    };
    const key = async (key, vk) => {
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, text: key === 'Enter' ? '\r' : undefined });
        await client.Input.dispatchKeyEvent({ type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk });
        await ev(framesJs(3));
    };
    const open = async () => {
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);
        await ev(`window.__m.add('Planner', 'Plan', 8, { sleeping: false, board_project: 'Design' }); T.render.renderLiveSessions(T.state.liveSessions); true`);
        await select('Planner');
        await waitFor(`${dock}.dataset.page === 'agent'`, 'agent page');
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await size(1280);
        await open();
        await ev(`(() => {
            const real = window.fetch, id = 'd'.repeat(64);
            const file = { id, name: 'policy_test_plan.md', uri: 'coral://artifacts/' + id, media_type: 'text/markdown', size: 249, available: true, created_at: new Date().toISOString() };
            window.fetch = async (u, o) => {
                const path = new URL(String(u), location.href).pathname;
                if (path === '/api/session-artifacts' || path.endsWith('/artifacts')) return Response.json({ project: 'Design', session_id: 'Planner-id', artifacts: [file], total: 1, all: 1, has_more: false });
                if (path === '/api/artifacts/' + id + '/meta') return Response.json(file);
                if (path === '/api/artifacts/' + id) return new Response('# Policy test plan\\n\\nCheck that each team can read its own reports. Open a second workspace and confirm the report stays private.\\n\\n## Review checklist\\n\\n- Verify team access\\n- Check the activity log', { headers: { 'Content-Type': file.media_type } });
                return real(u, o);
            };
            window.switchAgenticTab('artifacts', 'top');
        })()`);
        const row = "document.querySelector('#agentic-panel-artifacts tbody .dt-primary')";
        await waitFor(`!!${row}`, 'artifact row');
        await ev(`${row}.click()`);
        await waitFor("document.getElementById('preview-pane').innerText.includes('Policy test plan')", 'markdown preview');
        const left = await ev(`${dock}.parentElement.getBoundingClientRect().left`);
        const full = `${stage}.offsetWidth === 0 && ${dock}.offsetWidth + ${handle}.offsetWidth === ${dock}.parentElement.clientWidth`;
        assert.ok(await ev(`${stage}.offsetWidth > 0 && !document.getElementById('dock-chat-toggle')`));
        await shot('before');
        await drag(left);
        assert.ok(await ev(full), 'dragging to the edge hides chat and fills the row');
        assert.ok(await ev(`${row}.offsetWidth && document.getElementById('preview-pane').offsetHeight`));
        assert.ok(await ev(`${handle}.offsetWidth >= 8`), 'visible grip at the edge');
        assert.equal(await ev(`${handle}.getAttribute('role')`), 'separator');
        assert.equal(await ev(`${handle}.tabIndex`), 0);
        const value = () => ev(`Number(${handle}.getAttribute('aria-valuenow'))`);
        assert.equal(await value(), 100);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 700, y: 400 });
        await waitFor(`!${handle}.matches(':hover') && !${handle}.getAnimations().length`, 'divider at rest');
        await shot('after');
        await drag(800);
        await waitFor(`${stage}.offsetWidth > 0 && ${dock}.offsetWidth === 480`, 'drag back to 480px');
        assert.equal(await ev("localStorage.getItem('coral-taskbar-width')"), '480');
        await ev(`${handle}.focus()`);
        const start = await value();
        await key('ArrowLeft', 37);
        assert.ok(await value() > start);
        await key('ArrowRight', 39);
        assert.equal(await value(), start);
        await ev("document.getElementById('preview-dock-btn').click()");
        await waitFor("document.getElementById('preview-column').offsetWidth > 0", 'preview in column');
        await drag(left);
        await waitFor("!!document.querySelector('#agentic-state #preview-pane')?.offsetHeight", 'column follows the list');
        await ev("import((window.__coralStatic || '/static/') + 'utils.js').then(u => u.showView('history-session-view'))");
        assert.ok(await ev(`${stage}.offsetWidth > 0`), 'history keeps its stage');
        await open();
        await waitFor(full, 'full width after reload');
        await ev(`${handle}.focus()`);
        await key('ArrowRight', 39);
        assert.ok(await ev(`${stage}.offsetWidth >= 230`), 'keyboard restores usable chat');
        await key('Home', 36);
        await waitFor(`${dock}.offsetWidth === 280`, 'Home narrows the panel');
        await key('End', 35);
        await waitFor(full, 'End expands again');
        await ev("document.getElementById('panel-toggle-btn').click()");
        await waitFor(`${stage}.offsetWidth > 0 && ${handle}.tabIndex < 0`, 'top control closes dock and restores chat');
        await ev("document.getElementById('panel-toggle-btn').click()");
        await waitFor(full, 'top control reopens full dock');
        await size(390);
        await waitFor(`!${handle}.offsetWidth && ${stage}.offsetWidth > 0`, 'phone keeps its stage');
        await ev("document.getElementById('panel-toggle-btn').click()");
        await waitFor(`${dock}.offsetWidth >= 389 && !${handle}.offsetWidth`, 'phone overlay');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
