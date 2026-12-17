// A same-session rewind must keep the old page visible until its replacement is ready (#27254).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`window.agent = __m.add('rewind','R',120,{sleeping:false});
            agent.msgs.forEach((m,i) => m.key = 'row-' + i);
            window.chat = document.getElementById('live-history-messages');
            window.rows = () => [...chat.querySelectorAll('[data-msg-key]')];
            window.topOf = el => el.getBoundingClientRect().top - chat.getBoundingClientRect().top;
            true`);
        await select('rewind');
        await waitFor("rows().length >= 30 && T.state.autoScroll", 'latest messages');
        await ev(`chat.scrollTop = chat.scrollHeight - chat.clientHeight - 900; true`);
        await waitFor("!T.state.autoScroll", 'reading above the end');
        for (const [removeAnchor, first] of [[false, 89], [true, 88], [false, 0]]) {
            if (first === 0) {
                await ev("T.liveChat.loadMoreHistory()");
                await waitFor("rows().length === 118", 'older page');
                await ev("chat.scrollTop += topOf(rows()[40]) + 12; true");
            }
            await ev(`(() => {
                const visible = rows().filter(el => topOf(el) + el.offsetHeight > 0);
                const i = agent.msgs.findIndex(m => m.key === visible[0].dataset.msgKey);
                window.anchor = { key: visible[${removeAnchor ? 1 : 0}].dataset.msgKey, y: topOf(visible[0]) };
                agent.msgs.splice(${removeAnchor ? 'i' : 'i - 3'}, 1);
                const original = window.fetch;
                window.releasePage = null;
                window.previous = rows()[0];
                window.fetch = async (url, opts) => {
                    if (String(url).includes('/chat?') && new URL(url, location.href).searchParams.get('after') === '0') {
                        window.fetch = original;
                        await new Promise(resolve => { window.releasePage = resolve; });
                    }
                    return original(url, opts);
                };
                T.liveChat.refreshLiveHistory();
                return true;
            })()`);
            await waitFor("!!window.releasePage", 'replacement page requested', 8000);
            const kept = await ev("rows().some(el => el.dataset.msgKey === anchor.key)");
            await ev("releasePage(); true");
            await waitFor(`!previous.isConnected && rows().length && rows()[0].dataset.msgKey === 'row-${first}'`, 'replacement rows', 8000);
            const result = await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
                const row = rows().find(el => el.dataset.msgKey === anchor.key);
                resolve({ key: anchor.key, drift: row && topOf(row) - anchor.y, pinned: T.state.autoScroll });
            })))`);
            console.log({ kept, removeAnchor, ...result });
            assert.ok(kept && !result.pinned && Math.abs(result.drift) <= 1, 'keep the page and the nearest surviving message in place');
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
