// Task #26994: phone scroll anchors stay under the reader at 390px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
        await Emulation.setTouchEmulationEnabled({enabled:true});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`window.__m.add('scroll-reader', 'Anchor', 40, {sleeping:false,session_id:'scroll-reader-id'}); true`);
        await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'scroll-reader')`, 'seeded agent');
        await ev(`window.selectLiveSession('scroll-reader','claude','scroll-reader-id','local'); true`);
        await waitFor(`document.querySelector('#live-history-messages .chat-bubble:last-child')?.textContent.includes('Anchor39')`, 'full chat');
        await ev(`document.getElementById('command-input').value = 'draft'; true`);
        await waitFor(`!!document.getElementById('live-history-messages')._keepGap`, 'chat resize observer');
        await ev(`(() => { const s = document.getElementById('live-history-messages'); s.style.overflowAnchor = 'none'; s.scrollTop = s.scrollHeight / 2; return true; })()`);
        await ev(`window.__draftResize = null; window.__draftObserver = new ResizeObserver(() => { if(window.__anchorBubble) window.__draftResize = {h:document.getElementById('command-input').offsetHeight,y:window.__anchorBubble.getBoundingClientRect().top}; }); window.__draftObserver.observe(document.getElementById('command-input')); true`);
        await ev(framesJs(3)); // settle the scroll event and initial ResizeObserver deliveries before changing the draft
        const before = await ev(`(() => { const s = document.getElementById('live-history-messages'); const r = s.getBoundingClientRect(); window.__anchorBubble = [...s.querySelectorAll('.chat-bubble')].find(b => b.getBoundingClientRect().top >= r.top + 20); return {y:window.__anchorBubble.getBoundingClientRect().top, h:document.getElementById('command-input').offsetHeight}; })()`);
        await ev(`document.getElementById('command-input').value = ${JSON.stringify('one\ntwo\nthree\nfour\nfive\nsix')}; true`);
        await waitFor(`document.getElementById('command-input').offsetHeight > ${before.h}`, 'draft grows');
        // ResizeObserver runs after layout. Its recorded pane height identifies the settled pass.
        await waitFor(`window.__draftResize?.h > ${before.h}`, 'draft resize observer settled');
        assert.ok(await ev(`Math.abs(window.__draftResize.y - ${before.y}) < 2`), 'reading anchor survives a growing draft: ' + JSON.stringify(await ev(`window.__draftResize`))); 
        assert.ok(await ev(`document.getElementById('live-history-messages').scrollTop > 0`), 'reader stays scrolled back');
        console.log('PASS phone scroll SHOULDs at 390');
    } finally { await client.close(); }
})().catch(e => {console.error(e);process.exit(1);});
