// #27393. A scroll gesture cancels pointer events before the finger lifts.
// Measure the actual partly visible first question, even if its node is replaced.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [390, 1280]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, mobile: width === 390, deviceScaleFactor: 1 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(async () => {
                const base = window.__coralStatic || '/static/', original = window.fetch;
                localStorage.setItem('coral-inbox-group-mode', 'none');
                T.state.settings = {...T.state.settings, inbox_welcome:'off'};
                let id = 0;
                const asks = [];
                window.postQuestions = (n, delayed) => {
                    // A late batch from another agent sorts just below the partly visible question.
                    const when = delayed && Date.parse(asks.find(a => a.id === delayed).at) - 500;
                    for (let i = 0; i < n; i++) asks.unshift({ kind:'ask', board:'writing', board_label:'writing', id:++id,
                        asker:'Writer ' + id % 3, text:'Question ' + id + ' about the release schedule', at:new Date(when || Date.now() - (500-id)*1000).toISOString() });
                };
                postQuestions(40);
                window.fetch = (u,o) => new URL(String(u?.url || u),location.href).pathname === '/api/operator-asks'
                    ? Promise.resolve(Response.json(asks)) : original(u,o);
                window.switchNavTab('hub-inbox');
                await (await import(base + 'inbox_tab.js')).selectInboxTab('needs');
                window.refreshAsks = (await import(base + 'operator_asks.js')).refreshOperatorAsks;
                await refreshAsks(true);
                window.sc = document.getElementById('group-table-view');
                window.questions = () => [...sc.querySelectorAll('.nl-question')];
                await document.fonts.ready;
                return true;
            })()`);
            await waitFor('questions().length === 40', 'questions');
            await ev(framesJs(8));
            for (const delayed of [true, false]) for (const held of [false, true]) {
                const before = await ev(`(() => {
                    window.delayedIndex = ${held ? 13 : 18};
                    const r = questions()[delayedIndex];
                    sc.scrollTop += r.getBoundingClientRect().top - sc.getBoundingClientRect().top + 20;
                    window.key = r.dataset.needsKey;
                    window.readID = Number(/Question (\\d+)/.exec(r.textContent)[1]);
                    window.readY = () => questions().find(n => n.dataset.needsKey === key)?.getBoundingClientRect().top;
                    window.start = readY();
                    window.peak = 0;
                    window.watch = true;
                    function sample() {
                        if (!watch) return;
                        peak = Math.max(peak, Math.abs((readY() ?? -10000) - start));
                        requestAnimationFrame(sample); // raf-ok: measure visible drift during the bounded refresh
                    }
                    sample();
                    return { n: questions().length, y: start, edge: sc.getBoundingClientRect().top, top: sc.scrollTop };
                })()`);
                assert.ok(before.top > 500 && Math.abs(before.y - before.edge + 20) < 2, JSON.stringify(before));
                await ev(framesJs(3));
                if (held) await ev(`(() => {
                    const r = questions()[delayedIndex];
                    r.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));
                    r.dispatchEvent(new Event('touchstart',{bubbles:true}));
                    r.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerType:'touch'}));
                    return true;
                })()`);
                await ev(`postQuestions(12, ${delayed} && readID); refreshAsks(true).then(() => true)`);
                await ev(framesJs(6));
                const during = await ev('questions().length');
                if (held) await ev("document.dispatchEvent(new Event('touchend')); true");
                await waitFor('questions().length === ' + (before.n + 12), 'all new posts drawn');
                await ev(framesJs(8));
                const result = await ev('watch = false; ({peak, delta: readY()-start, top:sc.scrollTop})');
                console.log(JSON.stringify({ width, held, delayed, before, during, result }));
                if (result.peak > 2 || (held && during !== before.n)) failures.push({ width, held, delayed, before, during, result });
            }
        }
        assert.deepEqual(failures, [], JSON.stringify(failures));
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
