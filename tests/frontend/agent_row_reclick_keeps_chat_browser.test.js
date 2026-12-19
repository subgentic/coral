// Task #28003 (the Operator: "clicking on the team view here is causing odd flickering on the chat. It looks like the image is getting repainted", "its clicking the row that is already open").
// A click on the open agent's own row in the sidebar re-entered the agent (v2.1.52 had it too): the chat was rebuilt and its image fetched again. The click must leave the chat as it is (every
// message node and the image keep their identity, no fetch, no text selected) and still put the cursor in the composer, as a click on a row always has. The Teams list's team row has its own test.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {waitStable, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const {client, Page, Emulation, ev, waitFor, PRELOAD, install} = await connect();
    const {Input} = client;
    // a real mouse press and release on the control, so the list's pointerdown handler runs as it does for a person
    const clickAt = async (selector, action, what) => {
        const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({block: 'nearest'}); const r = e.getBoundingClientRect(), x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2;
            return {x, y, on: document.elementFromPoint(x, y)?.closest('[data-on-click]')?.dataset.onClick || ''}; })()`);
        assert.ok(b, `${what} is on screen`);
        assert.equal(b.on, action, `the click lands on ${what}`);
        await Input.dispatchMouseEvent({type: 'mouseMoved', x: b.x, y: b.y});
        await Input.dispatchMouseEvent({type: 'mousePressed', x: b.x, y: b.y, button: 'left', clickCount: 1});
        await Input.dispatchMouseEvent({type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1});
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        await Emulation.setDeviceMetricsOverride({width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
        await Page.navigate({url: BASE + '/'});
        await Page.loadEventFired();
        await install();
        // a team of two; the Orchestrator's chat holds a user turn with a pasted image, served from /api/upload/ (counted here)
        await ev(`(() => {
            window.__uploads = 0;
            const f = window.fetch;
            window.fetch = (input, init) => {
                const u = String(input?.url || input);
                if (u.includes('/api/upload/')) { window.__uploads++; return f((window.__coralStatic || '/static/') + 'coral-icon-88x88.png'); }
                return f(input, init);
            };
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            const o = m.add('Orchestrator', 'O', 6, {board_project: 'hub-team', display_name: 'Orchestrator', board_is_orchestrator: true, sleeping: false});
            o.msgs.splice(2, 0, {type: 'user', content: '[Image #1] this flickers', attachments: [{name: '[Image #1]', file: 'shot.png'}]});
            m.add('Builder', 'B', 4, {board_project: 'hub-team', display_name: 'Builder', board_is_orchestrator: false, sleeping: false});
            T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        const row = `.desktop-team-agents .session-group-item[data-session-id="Orchestrator-id"]`;
        await waitFor(`!!document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]')`, 'the team row', 8000);
        await ev(`(() => { const b = document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        await waitFor(`!!document.querySelector('${row}')`, "the Orchestrator's row", 8000);
        await ev(`document.querySelector('${row}').click(), true`);
        const img = `#live-history-messages .chat-attachment-thumb img`;
        await waitFor(`T.state.currentSession?.name === 'Orchestrator' && !!document.querySelector('${img}')?.complete && document.querySelector('${img}').naturalWidth > 0`, "the Orchestrator's chat with its image", 10000);
        await waitStable(ev, `document.querySelectorAll('#live-history-messages *').length`, 'the chat drawn and still');

        const mark = () => ev(`(() => { window.__kept = [...document.querySelectorAll('#live-history-messages *')]; window.__img = document.querySelector('${img}'); window.__seen = window.__uploads; window.getSelection().removeAllRanges(); return window.__kept.length; })()`);
        const check = async what => {
            await ev(framesJs(10, 1000));
            // whatever the click starts (a re-enter rebuilds the chat and fetches the image) has run once the chat and the fetch count hold still
            await waitStable(ev, `[document.querySelectorAll('#live-history-messages *').length, window.__kept.filter(e => !e.isConnected).length, window.__uploads, T.state.currentSession?.name].join()`, what + ': the chat holds still', 800);
            const r = await ev(`(() => { const now = [...document.querySelectorAll('#live-history-messages *')], i = document.querySelector('${img}');
                return {gone: window.__kept.filter(e => !e.isConnected).length, added: now.filter(e => !window.__kept.includes(e)).length, sameImg: i === window.__img, src: !!i && i.getAttribute('src') === window.__img?.getAttribute('src'),
                    fetched: window.__uploads - window.__seen, selected: window.getSelection().toString(), agent: T.state.currentSession?.name}; })()`);
            assert.equal(r.agent, 'Orchestrator', `${what}: the Orchestrator's chat stays open ${JSON.stringify(r)}`);
            assert.deepEqual({gone: r.gone, added: r.added}, {gone: 0, added: 0}, `${what}: every node of the chat keeps its identity, none rebuilt ${JSON.stringify(r)}`);
            assert.ok(r.sameImg && r.src, `${what}: the image is the same node with the same source ${JSON.stringify(r)}`);
            assert.equal(r.fetched, 0, `${what}: the image is not fetched again ${JSON.stringify(r)}`);
            assert.equal(r.selected, '', `${what}: the click selects no text ${JSON.stringify(r)}`);
        };
        const n = await mark();
        assert.ok(n > 10, `the chat has its nodes (${n})`);
        await ev(`document.activeElement?.blur(), true`);
        await clickAt(row, 'session-open', "the Orchestrator's row");
        await check("a click on the open agent's own row");
        assert.equal(await ev(`document.activeElement?.id || ''`), 'command-input', 'the click puts the cursor in the composer, as before');
        console.log("PASS: a click on the open agent's row leaves its chat and image as they are, selects no text, and puts the cursor in the composer");
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
