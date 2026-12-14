// #26540: changing text size updates the current phone view, without navigation.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: require('./test_base').BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__coralTextSize.set(100); const original = window.fetch.bind(window); window.fetch = (u,o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify([{ board:'size-live', board_label:'Size live', kind:'ask', id:41, asker:'Writer', text:'@Operator Which draft should we use?', at:new Date().toISOString() }]), {headers:{'Content-Type':'application/json'}})) : original(u,o); window.switchNavTab('hub-inbox'); return true; })()`);
        await waitFor(`document.querySelector('#group-table-view .nl-row.nl-inline-act .ir-choices')`, 'Needs you question');
        const view = await ev(`document.body.dataset.navTab`);
        for (const [size, large] of [[200,true],[130,false],[150,true],[100,false]]) {
            await ev(`${size === 200 ? "document.documentElement.style.fontSize = '32px'" : `window.__coralTextSize.set(${size})`}; true`);
            await waitFor(`document.body.classList.contains('large-text') === ${large}`, size + '% class follows size');
            const result = await ev(`(() => { const choices=document.querySelector('#group-table-view .nl-inline-act > .ir-main > .ir-choices'), badge=document.querySelector('.phone-nav-badge'); return { root:getComputedStyle(document.documentElement).fontSize, inline:document.documentElement.style.fontSize, size:window.__coralTextSize.get(), zoom:typeof window._coralAppZoom, large:document.body.classList.contains('large-text'), position:getComputedStyle(choices).position, transform:getComputedStyle(badge).transform, view:document.body.dataset.navTab }; })()`);
            assert.equal(result.large, large, size + '% updates the class: '+JSON.stringify(result));
            assert.equal(result.position === 'absolute', !large, size + '% Needs you actions follow text size');
            assert.equal(result.transform, large ? 'matrix(0.5, 0, 0, 0.5, 0, 0)' : 'none', size + '% phone badge follows text size');
            assert.equal(result.view, view, 'no view switch');
        }
        console.log('PASS live text size: Needs you actions and phone badge follow both directions');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
