// Task #27101: the agent page's side panel Board, Table view, at its top with a mouse resting on a post (1280) or a finger down (390): posts arriving above do not slide another
// post under the pointer, as on the team Board page (board_table_pointer_hold_browser.test.js). A mouse that leaves puts the panel back at its top with the new posts.
// board_panel_reader_place_browser.test.js is the pattern (a panel read in the middle).
const { setTheme } = require('./helpers/contrast');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const B = 'panelhold-' + Date.now().toString(36), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    let total = 0;
    const post = () => { const i = total++; return api(`/api/board/${B}/messages`, { subscriber_id: i % 3 ? 'Writer' : 'Reviewer', content: `Post ${i}: ${'the next slice is ready for the gate. '.repeat(1 + (i % 4))}` }); };
    const MSGS = '#board-panel-msgs', ROWS = `document.querySelectorAll('${MSGS} > .mb-message[data-message-id]')`;
    const at = id => ev(`(() => { const s = document.querySelector('${MSGS}'), r = s.querySelector('.mb-message[data-message-id="${id}"]'); if (!r) return null; const b = r.getBoundingClientRect(); return { y: Math.round(b.top - s.getBoundingClientRect().top), x: Math.round(b.left + b.width / 2), mid: Math.round(b.top + Math.min(b.height / 2, 16)), st: Math.round(s.scrollTop) }; })()`);
    const under = (x, y) => ev(`document.elementFromPoint(${x}, ${y})?.closest('.mb-message[data-message-id]')?.dataset.messageId ?? null`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Reviewer', job_title: 'Reviewer' });
        for (let i = 0; i < 30; i++) await post();
        for (const [w, h, mobile, dock] of [[1280, 900, false, 420], [390, 844, true, 390]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { const view = document.getElementById('live-session-view'); if (view) view.style.display = ''; try { localStorage.setItem('coral.board.view', 'table'); } catch {}
                let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
                p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
                (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
            await waitFor(`${ROWS}.length >= 30`, `${w}: the panel's rows`, 20000);
            await waitFor(`(() => { const s = document.querySelector('${MSGS}'); if (s.scrollHeight !== window.__h) { window.__h = s.scrollHeight; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, `${w}: the rows settle`, 15000);
            await ev(`(() => { document.querySelector('${MSGS}').scrollTop = 0; return true; })()`); await ev(framesJs(3));
            const target = await ev(`${ROWS}[2].dataset.messageId`), before = await at(target);
            const what = `${w} ${mobile ? 'finger down' : 'mouse resting'} at the top`;
            if (mobile) await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: before.x, y: before.mid }] });
            else await Input.dispatchMouseEvent({ type: 'mouseMoved', x: before.x, y: before.mid });
            await ev(framesJs(2));
            const rows = await ev(`${ROWS}.length`);
            for (let i = 0; i < 3; i++) await post();
            await waitFor(`${ROWS}.length >= ${rows + 3}`, `${what}: the 3 posts in the panel`, 15000);
            await ev(framesJs(20));
            const after = await at(target);
            console.log(`MEASURE ${what}: row ${target} at ${before.y} -> ${after?.y} px (scrollTop ${before.st} -> ${after?.st})`);
            check(after && Math.abs(after.y - before.y) <= 1, `${what}: the post under the pointer stays under it`, { before, after });
            // #27299. The same live pill as the Board Table, above the composer.
            const pill = ".board-chat-msgs-wrap .mb-new-pill-btn";
            const label = () => ev(`document.querySelector('${pill}:not([hidden])')?.textContent || ''`);
            assert.equal(await label(), '3 new messages, jump to latest', what);
            for (const theme of ['light', 'dark']) {
                await setTheme(ev, theme);
                const hit = await ev(`(() => {
                    const b = document.querySelector('${pill}'), r = b.getBoundingClientRect();
                    const s = document.querySelector('${MSGS}').getBoundingClientRect();
                    const x = r.x + r.width / 2, y = r.y + r.height / 2;
                    return { x, y, center: x - (s.x + s.width / 2), gap: s.bottom - r.bottom,
                        live: !!b.closest('[role=status][aria-live=polite]'), clickable: document.elementFromPoint(x,y) === b };
                })()`);
                assert.ok(hit.live && hit.clickable && Math.abs(hit.center) <= 2 && Math.abs(hit.gap - 10) <= 2, theme + JSON.stringify(hit));
            }
            if (!mobile) {
                check(await under(before.x, before.mid) === target, `${what}: no other post slides under the pointer`, {});
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 });
                await ev(framesJs(3));
                check(await ev(`document.querySelector('${MSGS}').scrollTop < 5`), `${w}: the mouse left: the panel is back at its top with the new posts`, {});
            } else {
                await Input.dispatchTouchEvent({ type: 'touchCancel', touchPoints: [] });
                await ev(`document.querySelector('${MSGS}').scrollTop = 0; true`);
            }
            await waitFor(`!document.querySelector('${pill}:not([hidden])')`, 'returning to the top clears the count');
            for (const theme of ['light', 'dark']) {
                await setTheme(ev, theme);
                await ev(`document.querySelector('${MSGS}').scrollTop = 550; true`); await ev(framesJs(3));
                await post();
                await waitFor(`document.querySelector('${pill}')?.textContent === '1 new message, jump to latest'`, 'singular', 15000);
                await post();
                await waitFor(`document.querySelector('${pill}')?.textContent === '2 new messages, jump to latest'`, 'cumulative', 15000);
                const point = await ev(`(() => { const r = document.querySelector('${pill}').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
                if (mobile) {
                    await Input.dispatchTouchEvent({type:'touchStart',touchPoints:[point]});
                    await Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});
                } else {
                    await Input.dispatchMouseEvent({type:'mouseMoved',...point});
                    for (const type of ['mousePressed','mouseReleased']) await Input.dispatchMouseEvent({type,...point,button:'left',clickCount:1});
                }
                await ev(framesJs(5));
                assert.equal(await label(), '');
                assert.ok(await ev(`document.activeElement === document.querySelector('${MSGS}') && document.activeElement.scrollTop < 1`), theme + ' jump and focus');
            }
        }
        assert.deepEqual(problems, [], 'the side panel Board holds the post under the pointer');
    } finally { await Emulation.setTouchEmulationEnabled({ enabled: false }).catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS the side panel Board holds the post under a resting pointer or finger at its top');
})().catch(e => { console.error(e); process.exit(1); });
