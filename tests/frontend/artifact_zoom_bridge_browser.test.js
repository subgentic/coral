// #24145: real opaque host/child frames, scripts-enabled only; no live artifacts or agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { bind } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, ev } = await connect();
    const { coralReady, waitFor, waitStable } = bind(ev);
    const percent = `document.querySelector('.artifact-preview-zoom button:nth-child(2)').textContent`;
    // Debugger access observes opaque documents without granting the dashboard same-origin access.
    async function inside(child, expression) {
        const { targetInfos } = await client.Target.getTargets();
        const target = targetInfos.find(t => t.type === 'iframe' && /artifact_host\.html/.test(t.url));
        assert.ok(target, 'real host target');
        const { sessionId } = await client.Target.attachToTarget({ targetId: target.targetId, flatten: true });
        try {
            const { frameTree } = await client.send('Page.getFrameTree', {}, sessionId);
            const frame = child ? frameTree.childFrames?.[0]?.frame : frameTree.frame;
            assert.ok(frame, 'real child frame');
            const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'zoom-probe' }, sessionId);
            const r = await client.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true }, sessionId);
            if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
            return r.result.value;
        } finally { await client.Target.detachFromTarget({ sessionId }); }
    }
    const send = m => inside(true, `parent.postMessage(${JSON.stringify(m)}, '*'); true`);
    const unchanged = async label => assert.equal(await waitStable(percent, label, 200), '100%', label);
    try {
        await Page.enable(); await Page.navigate({ url: BASE }); await Page.loadEventFired(); await coralReady();
        await ev(`(async () => {
            const d = document.createElement('div'); d.id = 'zoom-test-dialog';
            d.innerHTML = '<button class="artifact-viewer-fullscreen">Full screen</button><div class="artifact-viewer-body"><div class="artifact-linked-preview" style="height:400px"></div></div>';
            document.body.append(d);
            const scripts = await import('/static/artifact_scripts.js'), zoom = await import('/static/artifact_zoom.js');
            window.__zoomFrame = scripts.drawScripted(d.querySelector('.artifact-linked-preview'), { html: '<input id="typing"><p id="ready">Preview</p>', name: 'test.html', hex: 'a'.repeat(64), turnOff() {} });
            zoom.attachArtifactZoom(d); return true;
        })()`);
        await waitFor(`document.querySelector('.artifact-preview-zoom:not([hidden])')`, 'zoom controls');
        await waitFor(`!!window.__zoomFrame.contentWindow`, 'host window');
        // The host-ready message precedes child creation; wait for its load notification via CDP.
        await waitFor(`performance.getEntriesByType('resource').some(r => r.name.includes('artifact_host.html'))`, 'host resource loaded');
        assert.equal(await inside(true, `!!document.getElementById('ready')`), true);
        assert.equal(await ev(`__zoomFrame.getAttribute('sandbox')`), 'allow-scripts allow-forms');
        assert.equal(await inside(false, `document.querySelector('iframe').getAttribute('sandbox')`), 'allow-scripts allow-forms');
        assert.equal(await inside(true, `document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.includes("connect-src 'none'")`), true, 'network restriction retained');
        assert.equal(await inside(true, `(() => { const e = new WheelEvent('wheel', {ctrlKey:true, deltaY:-20, cancelable:true}); document.dispatchEvent(e); return e.defaultPrevented; })()`), true);
        await waitFor(`${percent} === '125%'`, 'Ctrl-wheel zoom');
        await inside(true, `document.dispatchEvent(new KeyboardEvent('keydown', {key:'0', metaKey:true, cancelable:true})); true`);
        await waitFor(`${percent} === '100%'`, 'focused-frame reset');
        assert.equal(await inside(true, `(() => { const e = new WheelEvent('wheel', {deltaY:20, cancelable:true}); document.dispatchEvent(e); return e.defaultPrevented; })()`), false, 'ordinary wheel stays with artifact');
        assert.equal(await inside(true, `(() => { const e = new KeyboardEvent('keydown', {key:'a', ctrlKey:true, cancelable:true}); document.dispatchEvent(e); return e.defaultPrevented; })()`), false, 'nonzoom keys unchanged');
        await send({type:'coral-artifact-zoom',op:'in',extra:'forbidden'}); await unchanged('host rejects extra fields');
        await inside(true, `parent.postMessage(Object.assign([], {type:'coral-artifact-zoom',op:'in'}), '*'); true`); await unchanged('host rejects array payload');
        await send({type:'coral-artifact-zoom',op:'other'}); await unchanged('host rejects malformed operation');
        await ev(`(() => { const f = document.createElement('iframe'); f.id=f.name='rogue-zoom'; window.addEventListener('message', e => { if(e.source === f.contentWindow) window.__rogueZoomSent = true; }); document.body.append(f); return true; })()`);
        const { frameTree: siblingTree } = await Page.getFrameTree();
        const sibling = siblingTree.childFrames.find(f => f.frame.name === 'rogue-zoom');
        assert.ok(sibling, 'rogue sibling frame exists');
        const { executionContextId: siblingContext } = await Page.createIsolatedWorld({ frameId: sibling.frame.id, worldName: 'sibling-probe' });
        await client.Runtime.evaluate({ contextId: siblingContext, expression: `parent.postMessage({type:'coral-artifact-zoom',op:'in'}, '*')` });
        await waitFor(`window.__rogueZoomSent === true`, 'actual sibling sent message');
        await unchanged('rogue sibling cannot zoom dashboard');
        await inside(false, `dispatchEvent(new MessageEvent('message', {source:parent, data:{type:'coral-artifact-zoom',op:'in'}})); true`);
        await unchanged('host rejects sibling/parent source');
        await ev(`dispatchEvent(new MessageEvent('message', {source:__zoomFrame.contentWindow, data:{type:'coral-artifact-zoom',op:'in',extra:1}})); true`);
        await unchanged('dashboard independently rejects extra fields');
        await inside(true, `for(let i=0;i<1000;i++) parent.postMessage({type:'coral-artifact-zoom',op:'in'}, '*'); true`);
        let flooded = await waitStable(percent, 'flood settles within clamp', 200);
        assert.ok(parseInt(flooded) >= 125 && parseInt(flooded) <= 300, 'flood is bounded');
        await send({type:'coral-artifact-zoom',op:'out'});
        assert.equal(await waitStable(percent, 'over-budget message ignored', 200), flooded);
        await ev(`for(let i=0;i<1000;i++) dispatchEvent(new MessageEvent('message',{source:__zoomFrame.contentWindow,data:{type:'coral-artifact-zoom',op:'in'}})); true`);
        const dashboardFlood = await waitStable(percent, 'dashboard independently coalesces flood', 200);
        assert.equal(parseInt(dashboardFlood), Math.min(300, parseInt(flooded) + 25));
        flooded = dashboardFlood;
        await ev(`dispatchEvent(new MessageEvent('message',{source:__zoomFrame.contentWindow,data:{type:'coral-artifact-zoom',op:'out'}})); true`);
        assert.equal(await waitStable(percent, 'dashboard rejects over-budget operation', 200), flooded);
        await ev(`document.getElementById('zoom-test-dialog').hidden=true; dispatchEvent(new MessageEvent('message',{source:__zoomFrame.contentWindow,data:{type:'coral-artifact-zoom',op:'out'}})); true`);
        assert.equal(await waitStable(percent, 'hidden dialog ignores messages', 200), flooded);
        await ev(`document.getElementById('zoom-test-dialog').hidden=false; window.__oldZoomWindow=__zoomFrame.contentWindow; __zoomFrame.remove(); true`);
        await waitFor(`document.querySelector('.artifact-preview-zoom').hidden`, 'removed frame disabled zoom');
        await ev(`dispatchEvent(new MessageEvent('message',{source:__oldZoomWindow,data:{type:'coral-artifact-zoom',op:'in'}})); true`);
        assert.equal(await ev(`document.querySelector('.artifact-preview-zoom').hidden`), true, 'stale frame stays inactive');
        await ev(`window.__oldZoomDialog=document.getElementById('zoom-test-dialog'); __oldZoomDialog.remove(); dispatchEvent(new MessageEvent('message',{source:__oldZoomWindow,data:{type:'coral-artifact-zoom',op:'in'}})); true`);
        assert.equal(await ev(`__oldZoomDialog.querySelector('.artifact-preview-zoom button:nth-child(2)').textContent`), flooded, 'message after close has no effect');
        console.log('PASS gesture bridge, fixed payload, source checks, flood cap, stale and closed frames');
    } finally {
        await ev(`document.getElementById('zoom-test-dialog')?.remove(); document.getElementById('rogue-zoom')?.remove(); true`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
