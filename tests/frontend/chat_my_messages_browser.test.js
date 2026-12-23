// Task #24560 (the Operator: "a way to jump in the chat to my previous comments, not Coral's. It should be a hotkey"): Cmd/Ctrl+Shift+Up goes to the message the person typed before the view, Cmd/Ctrl+Shift+Down to the next. Agent
// replies, tool output and what Coral typed into the agent (a board notice, "You have unread messages", a health check, flagged coral_notice by the server) are skipped; a "[Coral ...]" the person typed is theirs (coral_notice false).
// With no earlier message loaded, older history is fetched until one comes. The message is scrolled to near the top and marked. Keys while a message is being typed are left alone; the empty box lets them through. Works in the live
// agent's chat (paged by ?before) and a past chat (paged by ?offset). The keys are in the shortcuts list. 1280 px, isolated dev server, no live agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

// 250 messages: the person writes message i when i % 10 === 0 (Question i), Coral types a notice at i % 10 === 5, an agent reply fills the rest; message 40 is a person's own "[Coral ...]" line (coral_notice false)
const NOTICE = n => `You have ${n} unread messages on the message board. Run 'coral-board read' to see them.`; // the count makes each turn unique; words after "see them." on the line would be typed text (#28737)
const all = Array.from({ length: 250 }, (_, i) => i === 40 ? { type: 'user', content: '[Coral test] my own bracket line 40', coral_notice: false }
    : i % 10 === 0 ? { type: 'user', content: `Question ${i}`, coral_notice: false }
    : i % 10 === 5 ? { type: 'user', content: NOTICE(i), coral_notice: true }
    : { type: 'assistant', text: `Answer ${i}` });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 700, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const st = window.__coralStatic || '/static/';
            const T = window.T = { state: (await import(st + 'state.js')).state, chat: await import(st + 'live_chat.js') };
            Object.defineProperty(document, 'hidden', { get: () => false });
            window.__all = ${JSON.stringify(all)}; window.__asked = [];
            const real = window.fetch;
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), q = p.searchParams;
                if (p.pathname === '/api/sessions/history/qa-past') {
                    const limit = Number(q.get('limit')) || 0, offset = Math.max(0, Number(q.get('offset')) || 0), end = Math.max(window.__all.length - offset, 0), start = Math.max(end - limit, 0);
                    return Promise.resolve(json({ session_id: 'qa-past', agent_type: 'claude', messages: limit ? window.__all.slice(start, end) : window.__all, total: window.__all.length, start: limit ? start : 0 })); }
                return real(u, o); };
            return true; })()`);
        const mac = await ev(`/Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '')`);
        const key = (k, extra = {}, target = 'document') => ev(`(${target}).dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true, shiftKey: true, ${mac ? 'metaKey' : 'ctrlKey'}: true, ...${JSON.stringify(extra)} })); true`);
        const markedText = () => ev(`document.querySelector('.chat-search-target .message-text')?.textContent.trim() || null`);
        const SC = `(c => { for (let n = c; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowY; if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n; } return document.scrollingElement; })`;
        const gapOf = box => `(() => { const c = document.getElementById('${box}'), s = ${SC}(c), b = c.querySelector('.chat-search-target'); return b ? Math.round(b.getBoundingClientRect().top - (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top)) : null; })()`;
        const topGap = box => ev(gapOf(box));
        const settled = box => waitFor(`(() => { const g = ${gapOf(box)}; return g !== null && Math.abs(g - 12) < 6; })()`, 'the message scrolled to near the top', 6000, `JSON.stringify((() => { const c = document.getElementById('${box}'), b = c.querySelector('.chat-search-target'); return { mark: b && b.textContent.slice(0, 30), gap: b && Math.round(b.getBoundingClientRect().top - c.getBoundingClientRect().top), st: c.scrollTop, sh: c.scrollHeight, ch: c.clientHeight }; })())`);

        for (const [label, box, open] of [
            ['live chat', 'live-history-messages', `(async () => { localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('mm', 'mm', 0, { sleeping: false }); window.__m.agents['mm-id'].msgs = window.__all.slice(); await window.selectLiveSession('mm', 'claude', 'mm-id', 'local'); return true; })()`],
            ['past chat', 'history-messages', `(window.selectHistorySession('qa-past'), true)`]]) {
            await ev(open);
            await waitFor(`document.querySelectorAll('#${box} .chat-bubble.human').length >= 2`, `${label}: the latest page`, 8000);
            await ev(`(() => { const c = document.getElementById('${box}'); c.scrollTop = c.scrollHeight; c.dispatchEvent(new Event('scroll')); return true; })()`);
            const people = await ev(`[...document.querySelectorAll('#${box} .chat-bubble.human .message-text')].map(e => e.textContent.trim())`);
            assert.ok(people.every(t => /^Question \d+$/.test(t) || t.startsWith('[Coral test]')), `${label}: only the person's turns are bubbles of theirs: ${JSON.stringify(people)}`);
            assert.equal(await ev(`document.querySelectorAll('#${box} .chat-system').length > 0`), true, `${label}: Coral's notices are drawn as notices`);

            // Up from the bottom: a message of the person's above the top edge, then the one before it, skipping replies and notices; Down comes back
            const num = t => /^Question (\d+)$/.test(t) ? Number(RegExp.$1) : t.startsWith('[Coral test]') ? 40 : NaN;
            await key('ArrowUp'); await settled(box);
            const first = await markedText();
            assert.ok(num(first) >= 200 && num(first) <= 240, `${label}: Up from the bottom is one of the person's last messages: ${first}`);
            assert.ok(Math.abs(await topGap(box) - 12) < 6, `${label}: it sits near the top of the chat`);
            await key('ArrowUp'); await waitFor(`document.querySelector('.chat-search-target .message-text')?.textContent.trim() !== ${JSON.stringify(first)}`, `${label}: the one before`, 6000);
            await settled(box);
            const second = await markedText();
            assert.equal(num(second), num(first) - 10, `${label}: the one before is the person's previous message (replies and Coral's notices between are skipped): ${first} then ${second}`);
            await key('ArrowDown'); await waitFor(`document.querySelector('.chat-search-target .message-text')?.textContent.trim() === ${JSON.stringify(first)}`, `${label}: Down goes to the next`, 6000);
            assert.equal(await ev(`document.querySelectorAll('.chat-search-target').length`), 1, `${label}: one message is marked`);
            await waitFor(`!document.querySelector('.chat-search-target')`, `${label}: the mark goes after a moment`, 4000);

            // walk up to the oldest loaded message of the person's and past it: older history is loaded until the next one comes
            for (let i = 0; i < 45 && (await ev(`document.querySelector('#${box} .chat-bubble.human .message-text')?.textContent.trim()`)) !== 'Question 0'; i++) {
                await key('ArrowUp'); await ev(`new Promise(r => setTimeout(r, 120))`); // sleep-ok: the jump scrolls smoothly and the next press reads where the view is
                await waitFor(`!window.__busyMine`, 'ok', 3000).catch(() => {});
            }
            const walked = await markedText();
            assert.ok(!Number.isNaN(num(walked)), `${label}: the walk ended on one of the person's messages: ${walked}`);
            assert.equal(await ev(`[...document.querySelectorAll('#${box} .chat-bubble.human .message-text')].some(e => e.textContent.includes('Question 0'))`), true, `${label}: older pages were loaded on the way up to the first message`);
            assert.equal(await ev(`[...document.querySelectorAll('#${box} .chat-bubble.human .message-text')].some(e => e.textContent.includes('[Coral test] my own bracket line 40'))`), true, `${label}: a "[Coral ...]" line the person typed is theirs`);

            // from the top there is nothing earlier: no jump, no error (a press more than a moment after the last jump goes by where the view is)
            await ev(`new Promise(r => setTimeout(r, 1800))`); // sleep-ok: the chain of quick presses ends after 1.5 s
            await ev(`(() => { const c = document.getElementById('${box}'); c.scrollTop = 0; return true; })()`);
            const before = await ev(`document.getElementById('${box}').scrollTop`);
            await key('ArrowUp'); await ev(`new Promise(r => setTimeout(r, 400))`); // sleep-ok: nothing is meant to happen; a jump would take about this long
            assert.equal(await ev(`document.getElementById('${box}').scrollTop`), before, `${label}: with no earlier message the view stays`);
        }

        // typing: a message being typed keeps its cursor keys; the empty box lets the jump through
        await ev(`(async () => { await window.selectLiveSession('mm', 'claude', 'mm-id', 'local'); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble.human').length >= 2`, 'live chat again', 8000);
        await ev(`(() => { const c = document.getElementById('live-history-messages'); c.scrollTop = c.scrollHeight; c.dispatchEvent(new Event('scroll')); document.querySelectorAll('.chat-search-target').forEach(e => e.classList.remove('chat-search-target')); return true; })()`);
        const box = `document.getElementById('command-input')`;
        await ev(`${box}.value = 'half a message'; ${box}.focus(); true`);
        await key('ArrowUp', {}, box); await ev(`new Promise(r => setTimeout(r, 500))`); // sleep-ok: nothing is meant to happen
        assert.equal(await markedText(), null, 'a message being typed keeps Up and Down');
        await ev(`${box}.value = ''; true`);
        await key('ArrowUp', {}, box); await waitFor(`!!document.querySelector('.chat-search-target')`, 'the empty message box lets the jump through', 6000);

        // Alt+Up and Down are still the agents; the shortcut list names the new keys
        await ev(`import((window.__coralStatic||'/static/')+'shortcuts.js').then(m => m.showShortcuts())`);
        await waitFor(`!!document.querySelector('.kbd-list')`, 'the shortcuts dialog opened', 6000);
        const text = await ev(`document.querySelector('.kbd-list').closest('[role="dialog"], .modal, .modal-overlay')?.textContent.replace(/\\s+/g, ' ') || document.body.textContent.replace(/\\s+/g, ' ')`);
        assert.ok(/Your previous or next message in a chat/.test(text), 'the shortcuts dialog names the keys: ' + text.slice(0, 300));
        console.log('PASS the person\'s own messages are jumped to with Mod+Shift+Up and Down, in the live and the past chat, loading older history on the way');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
