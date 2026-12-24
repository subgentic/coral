// #20378: real ready-mode mock, real hooks/live feed/chat/answer route, one native
// tap at 390. No agent_view_harness or response stubs: those hide launched agents.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const CDP = require('./helpers/cdp');
const { BASE } = require('./test_base');
const { readyMock } = require('./helpers/ready_mock_agent');
const { touchTap } = require('./helpers/touch_tap');
const { openFolded } = require('./helpers/needs_ledger');
if (process.platform === 'win32') { console.log('SKIPPED: ready mock wrapper requires POSIX'); process.exit(0); }
(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, {method:${JSON.stringify(method)}, headers:{'Content-Type':'application/json'}, body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r => ({status:r.status,data:await r.json()}))`);
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    let mock;
    try {
        await Page.enable(); await Runtime.enable();
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'light' }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        mock = await readyMock(api);
        for (const width of [1280,390]) for (const [kind, command] of [['permission', 'MOCK_ASK_PERMISSION']]) {
 await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
            const a = await mock.launch('Real ' + kind + ' mock');
            const id = JSON.stringify(a.session_id);
            const row = `(window._coralGetLiveSessions() || []).find(s => s.session_id === ${id})`;
            await waitFor(`!!(${row}) && !(${row}).starting`, kind + ': real launched agent in live feed', { timeout: 40000 });
            const route = `/api/sessions/live/${encodeURIComponent(a.session_name)}`;
            const sent = await api('POST', route + '/send', { command, agent_type: 'claude', session_id: a.session_id });
            assert.ok([200, 202].includes(sent.status), JSON.stringify(sent.data)); // 202 is accepted and held until ready; wait below requires the real hook prompt.
            await waitFor(`!!(${row})?.waiting_for_input`, kind + ': hooks publish the real prompt', { timeout: 20000 });
            console.log(kind + ': real live row ' + JSON.stringify(await ev(`({waiting:(${row}).waiting_for_input,kind:(${row}).waiting_kind})`)));
            await ev(`window.switchNavTab('hub-inbox');true`);
/*
            await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, 'Inbox in the view dropdown');
            await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
            */
 await waitFor(`document.querySelectorAll('#group-table-view .inbox-answer').length >= 2`, kind + ': real prompt choices in Inbox', { timeout: 15000 });
            // Tap only once the Inbox has stopped changing (#21708). The old wait watched the first choice alone, for 500 ms: a live update that redraws the list after that leaves the touch on a button that is gone,
            // the answer is never sent and the agent stays waiting (a flake on the Linux runner). Now any change under the list (the page's own redraws) restarts the quiet time, and it is checked again at the touch.
            await ev(`if (!window.__inboxMutAt) { window.__inboxMutAt = performance.now(); new MutationObserver(() => { window.__inboxMutAt = performance.now(); }).observe(document.getElementById('group-table-view'), { subtree: true, childList: true, attributes: true, characterData: true }); } true`);
            await openFolded(ev, waitFor); // task #28842: a closed permission row keeps its choices inside Show details
            let point;
            for (let tries = 0; ; tries++) {
                assert.ok(tries < 20, kind + ': the Inbox never stopped changing');
                await waitFor(`performance.now() - window.__inboxMutAt > 700 && document.querySelectorAll('#group-table-view .inbox-answer').length >= 2`, kind + ': choices settled', { timeout: 15000 });
                point = await ev(`(() => {const b=[...document.querySelectorAll('#group-table-view .inbox-answer')].find(x=>x.getClientRects().length);b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,label:b.textContent,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b,stamp:window.__inboxMutAt};})()`);
                if (await ev(`window.__inboxMutAt === ${point.stamp}`)) break; // nothing moved while the point was taken (scrolling it into view is not a redraw of the list)
            }
            assert.ok(point.hit, kind + ': native touch hits the choice');
            await shot('real-' + kind + '-before-390');
            await ev(`window.__answerClicks = 0; if (!window.__answerClickWatch) { window.__answerClickWatch = true; document.addEventListener('click', e => { if (e.target.closest && e.target.closest('.inbox-answer')) window.__answerClicks++; }, true); } true`);
            await ev(`(()=>{window.__measurement={width:innerWidth,kind:'Permission reply',began:performance.now(),first:null,gone:null};const b=[...document.querySelectorAll('#group-table-view .inbox-answer')].find(x=>x.getClientRects().length),r=b.closest('.nl-row');const tick=()=>{const m=window.__measurement,t=Math.round(performance.now()-m.began);if(m.first===null&&(b.disabled||r?.getAttribute('aria-busy')==='true'||!b.isConnected))m.first=t;if(!b.isConnected){m.gone=t;return}if(t<5000)requestAnimationFrame(tick)};requestAnimationFrame(tick);return true})()`); // raf-ok: sample painted action feedback; bounded by the outer waitFor.
            await touchTap(client, point);
            // Never tap again: a tap that reaches nothing is a finding, said as one, not hidden by a second try.
            await waitFor('window.__answerClicks > 0', kind + ': the tap reaches an answer button (the choices were redrawn under the finger: a person tapping then loses the answer too)', { timeout: 5000 });
            await waitFor(`!(${row})?.waiting_for_input`, kind + ': one tap clears real waiting state', { timeout: 20000, diag: `({clicks: window.__answerClicks, answered: [...document.querySelectorAll('#group-table-view .inbox-answered')].map(e => e.textContent), buttons: document.querySelectorAll('#group-table-view .inbox-answer').length})` });
            assert.equal(await ev(`[...document.querySelectorAll('[role="dialog"]')].some(d => d.getClientRects().length && getComputedStyle(d).visibility !== 'hidden')`), false, kind + ': no second choice sheet');
            await shot('real-' + kind + '-answered-390');
            const sample=await ev(`console.log('EXTRA_TIMING:'+JSON.stringify(window.__measurement));window.__measurement`); assert.ok(sample.first !== null && sample.first < 100, JSON.stringify(sample)); console.log('EXTRA_TIMING:'+JSON.stringify(sample));
 console.log('PASS real ' + kind + ': one native tap on ' + point.label + ', hook wait cleared');
        }
    } finally { if (mock) await mock.stop(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
