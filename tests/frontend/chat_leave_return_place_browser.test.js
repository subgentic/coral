// The chat keeps the reader's place when they leave and come back (task #27260; Beta Tester 1's jump hunt 27232, task 27260's report). Scrolled up mid-history, a reader who opens the Inbox, Docs or another agent and returns
// finds the message they were reading where it was (within 2 px); a reader at the end is still at the end. 1280 and 390 px, a real chat page (the agent's transcript is served by an in-page mock).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(2);
    const problems = [];
    const dist = () => ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
    // On a slower machine the older pages are still loading when the reader scrolls up: the scroll stops at the top of the first page. Scroll again until the place is really reached (task #27383).
    const scrollToDist = async d => { await waitFor(`(() => { const c = ${C}; c.scrollTop = c.scrollHeight - c.clientHeight - ${d}; c.dispatchEvent(new Event('scroll')); return Math.abs(c.scrollHeight - c.scrollTop - c.clientHeight - ${d}) <= 2; })()`, `${d} px from the end`, 10000); await ev(frames); };
    const stamp = () => ev(`(() => { const c = ${C}, cr = c.getBoundingClientRect(); c.querySelectorAll('[data-qa]').forEach(e => delete e.dataset.qa); const el = [...c.querySelectorAll('.chat-bubble')].find(e => e.getBoundingClientRect().bottom > cr.top + 40); el.dataset.qa = 'A'; el.dataset.msg = el.textContent.slice(0, 40); return { off: Math.round(el.getBoundingClientRect().top - cr.top), msg: el.dataset.msg }; })()`);
    // The message that was being read, found by its words: the chat is drawn again, and a message drawn above it since must not stand in for it (task #27383).
    const where = msg => ev(`(() => { const c = ${C}, cr = c.getBoundingClientRect(); const el = [...c.querySelectorAll('.chat-bubble')].find(e => e.textContent.slice(0, 40) === ${JSON.stringify(msg)}); return el ? { off: Math.round(el.getBoundingClientRect().top - cr.top), msg: el.textContent.slice(0, 40) } : null; })()`);
    const chatBack = id => waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && T.state.currentSession?.session_id === '${id}'`, 'the chat is back', 10000).catch(async e => { throw new Error(e.message + ' ' + await ev(`JSON.stringify({ sid: T.state.currentSession?.session_id, sh: ${C}.scrollHeight, ch: ${C}.clientHeight, tab: document.body.dataset.navTab, wrap: document.getElementById('capture-wrapper')?.className, disp: getComputedStyle(document.getElementById('live-history-messages')).display, mode: localStorage.getItem('coral-live-view-mode'), path: location.pathname, cur: T.state.currentSession?.type, team: T.state.selectedTeam, views: [...document.querySelectorAll('.view, [id$=-view], #welcome-screen, #mobile-agent-list')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.id), hidden: (() => { const out = []; for (let e = document.getElementById('live-history-messages'); e; e = e.parentElement) if (getComputedStyle(e).display === 'none' || e.hidden) out.push(e.id || e.className); return out; })() })`)); });
    const REOPEN = `Promise.resolve(window.matchMedia('(max-width: 700px)').matches ? window.selectLiveSession('jl', 'claude', 'jl-id', 'local') : 0).then(() => true)`;
    const leaves = {
        Inbox: { out: `window.switchNavTab('hub-inbox'); true`, back: `window.switchNavTab('agents'); ${REOPEN}` },
        Docs: { out: `window.switchNavTab('docs'); true`, back: `window.switchNavTab('agents'); ${REOPEN}` },
        'another agent': { out: `window.selectLiveSession('jl2', 'claude', 'jl2-id', 'local'); true`, back: `window.selectLiveSession('jl', 'claude', 'jl-id', 'local'); true` },
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('jl', 'jl', 150, { sleeping: false }); window.__m.add('jl2', 'jl2', 40, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('jl', 'claude', 'jl-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            for (const [name, go] of Object.entries(leaves)) {
                await scrollToDist(3977);
                const a0 = await stamp();
                await ev(go.out); await waitFor(`${C}.offsetParent === null || T.state.currentSession?.session_id === 'jl2-id'`, `${at}${name}: left`, 8000);
                await ev(framesJs(3, 300));
                await ev(go.back); await chatBack('jl-id'); await ev(frames);
                await waitFor(`!!(() => { const c = ${C}; return c.scrollHeight > c.clientHeight * 3; })()`, 'laid out', 5000);
                const now = await where(a0.msg);
                if (!now || now.msg !== a0.msg || Math.abs(now.off - a0.off) > 2) problems.push(`${at}scrolled up, left to ${name} and back: the message being read is ${now ? `"${now.msg}" at ${now.off}` : '(gone)'}, was "${a0.msg}" at ${a0.off}; ${await dist()} px from the end`);
                await scrollToDist(0);
                await ev(go.out); await ev(framesJs(3, 300));
                await ev(go.back); await chatBack('jl-id'); await ev(frames);
                const end = await dist();
                if (end > 2) problems.push(`${at}at the end, left to ${name} and back: ${end} px short of the end`);
            }
            // Messages that start alike ("yes", a repeated status): the place is found by the message's id, not by its first words (task #27365).
            await ev(`(() => { const a = window.__m.add('jd', 'jd', 60, { sleeping: false }); a.msgs.forEach((m, i) => { const words = 'Status: still working on the same thing, no news to report yet, will say when there is some. ' + i; if (m.type === 'user') m.content = words; else m.text = words; m.key = 'k' + i; }); return true; })()`);
            await ev(`window.selectLiveSession('jd', 'claude', 'jd-id', 'local'); true`);
            await chatBack('jd-id');
            await scrollToDist(1200);
            const top = () => ev(`(() => { const c = ${C}, cr = c.getBoundingClientRect(); const el = [...c.querySelectorAll('.chat-bubble[data-msg-key]')].find(e => e.getBoundingClientRect().bottom > cr.top + 40); return { key: el.dataset.msgKey, off: Math.round(el.getBoundingClientRect().top - cr.top) }; })()`);
            const d0 = await top();
            await ev(`window.selectLiveSession('jl2', 'claude', 'jl2-id', 'local'); true`); await ev(framesJs(3, 300));
            await ev(`window.selectLiveSession('jd', 'claude', 'jd-id', 'local'); true`); await chatBack('jd-id'); await ev(frames);
            const d1 = await ev(`(() => { const c = ${C}, el = c.querySelector('.chat-bubble[data-msg-key="${d0.key}"]'); return el ? Math.round(el.getBoundingClientRect().top - c.getBoundingClientRect().top) : null; })()`);
            if (d1 === null || Math.abs(d1 - d0.off) > 2) problems.push(`${at}messages that start alike: message ${d0.key} is ${d1 === null ? '(gone)' : 'at ' + d1}, was at ${d0.off}`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'the chat lost its place:\n  ' + problems.join('\n  '));
    console.log('PASS the chat keeps the reader\'s place across the Inbox, Docs and another agent');
})().catch(e => { console.error(e); process.exit(1); });
