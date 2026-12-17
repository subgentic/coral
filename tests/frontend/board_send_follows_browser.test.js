// Task #27242 (Operator, live): after sending in the team chat (the side panel) the list did not move and new messages piled up below it. Send goes to the latest post, from
// wherever the reader is, and the list follows from there; a picture that loads late at the bottom does not stop it; a reader who is scrolled up and not sending stays put. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { framesJs, coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";
const HEX = i => 'c'.repeat(62) + String(i).padStart(2, '0'); // a file of its own per picture, so none comes from another's cache
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#4a7"/></svg>').toString('base64');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch } = client;
    const B = 'sendfollow-' + Date.now().toString(36), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    const MSGS = '#board-panel-msgs', ROWS = `document.querySelectorAll('${MSGS} > .mb-message[data-message-id]')`;
    // the pictures: held while `hold`, then all sent
    let hold = true; const held = [];
    const sendPicture = id => Fetch.fulfillRequest({ requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }, { name: 'Cache-Control', value: 'no-store' }], body: SVG }).catch(() => {});
    safePaused(client, ({ requestId }) => { if (hold) held.push(requestId); else return sendPicture(requestId); });
    const release = async () => { hold = false; for (const id of held.splice(0)) await sendPicture(id); };
    const gap = () => ev(`(() => { const s = document.querySelector('${MSGS}'); return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight); })()`);
    const top = () => ev(`Math.round(document.querySelector('${MSGS}').scrollTop)`);
    const up = px => ev(`(() => { const s = document.querySelector('${MSGS}'); s.scrollTop = s.scrollHeight - s.clientHeight - ${px}; return true; })()`).then(() => ev(framesJs(5)));
    const post = c => api(`/api/board/${B}/messages`, { subscriber_id: 'Writer', content: c });
    const shown = async text => { await waitFor(`document.querySelector('${MSGS}').textContent.includes(${JSON.stringify(text)})`, `the post "${text.slice(0, 30)}" is drawn`, 15000); await ev(framesJs(5)); };
    const send = async text => { await ev(`(async () => { const i = document.getElementById('board-panel-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await ev(framesJs(5)); /* the box has its height before Send, as for a person who typed */ await ev(`window.__coral._sendBoardChat('${B}').then(() => true)`); await shown(text); };
    const open = async (view, w, h, mobile, dock) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { const v = document.getElementById('live-session-view'); if (v) v.style.display = ''; try { localStorage.setItem('coral.board.view', '${view}'); } catch {}
            let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
            p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
            (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
        await waitFor(`${ROWS}.length >= 20`, `${w} ${view}: the panel's rows`, 20000); await ev(framesJs(10));
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Fetch.enable({ patterns: [{ urlPattern: `*/api/artifacts/cccccccc*`, requestStage: 'Request' }] });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        for (let i = 0; i < 30; i++) await post(`Post ${i}: ${'the next slice is ready for the gate. '.repeat(1 + (i % 3))}`);
        let n = 0;
        for (const [w, h, mobile, dock] of [[1280, 900, false, 420], [390, 844, true, 390]]) {
            await open('chat', w, h, mobile, dock);
            await up(0); await up(300);
            const place = await top();
            await post(`news ${w} while reading`); await shown(`news ${w} while reading`);
            check(await top() === place, `${w} chat: a reader scrolled up is not moved by a new post`, { place, now: await top() });
            for (const px of [40, 300]) {
                await up(px);
                await send(`send ${w} from ${px} up`);
                check(await gap() <= 1, `${w} chat: Send from ${px} px up lands at the latest post`, await gap());
                await post(`reply ${w} ${px} ` + 'long words that wrap '.repeat(40)); await shown(`reply ${w} ${px}`);
                check(await gap() <= 1, `${w} chat: and the next post is followed`, await gap());
            }
            await up(0); hold = true;
            const k = ++n;
            await post(`picture ${w}\n\n![shot](coral://artifacts/${HEX(k)})`); await shown(`picture ${w}`);
            const before = await ev(`document.querySelector('${MSGS}').scrollHeight`);
            await release();
            await waitFor(`document.querySelector('${MSGS}').scrollHeight > ${before} + 100`, `${w}: the late picture grows its row`, 15000); await ev(framesJs(5));
            check(await gap() <= 1, `${w} chat: a picture that loads late at the bottom keeps the list at the bottom`, await gap());
            await post(`after picture ${w}`); await shown(`after picture ${w}`);
            check(await gap() <= 1, `${w} chat: and the next post is followed`, await gap());

            // the team page's Chat view (Beta's item 3): at the latest post, a picture loading late keeps it there
            await ev(`(async () => { document.getElementById('agentic-panel-board')?.remove(); try { localStorage.setItem('coral.board.view', 'chat'); } catch {} await window.selectBoardProject('${B}'); return true; })()`);
            await waitFor(`document.querySelectorAll('#mb-messages > .mb-message').length >= 20`, `${w}: the team page's rows`, 20000);
            const pageGap = () => ev(`(() => { const s = document.getElementById('mb-messages'); return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight); })()`);
            const pageShown = async text => { await waitFor(`document.getElementById('mb-messages').textContent.includes(${JSON.stringify(text)})`, `the team page draws "${text}"`, 15000); await ev(framesJs(5)); };
            await ev(`(() => { const s = document.getElementById('mb-messages'); s.scrollTop = s.scrollHeight; return true; })()`); await ev(framesJs(5));
            hold = true;
            const j = ++n;
            await post(`page picture ${w}\n\n![shot](coral://artifacts/${HEX(j)})`); await ev(`window.__coral.pollBoardNow()`); await pageShown(`page picture ${w}`);
            const tall = await ev(`document.getElementById('mb-messages').scrollHeight`);
            await release();
            await waitFor(`[...document.querySelectorAll('#mb-messages img')].some(i => i.src.includes('${HEX(j)}') && i.complete && i.naturalWidth > 0)`, `${w}: the team page's late picture has loaded`, 15000); await ev(framesJs(5));
            check(await pageGap() <= 1, `${w} team page: a picture that loads late at the bottom keeps the list at the bottom`, await pageGap());
            await post(`page after picture ${w}`); await ev(`window.__coral.pollBoardNow()`); await pageShown(`page after picture ${w}`);
            check(await pageGap() <= 1, `${w} team page: and the next post is followed`, await pageGap());

            await open('table', w, h, mobile, dock); // newest first: the latest post is at the top
            await ev(`document.querySelector('${MSGS}').scrollTop = 300; true`); await ev(framesJs(5));
            await send(`table send ${w}`);
            check(await top() === 0, `${w} table: Send from 300 px down lands at the newest post`, await top());
        }
        assert.deepEqual(problems, [], 'the team chat follows after a send');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS the team chat goes to the latest post on Send and follows it');
})().catch(e => { console.error(e); process.exit(1); });
