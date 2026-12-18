// Task #26754 (mock v3, Option A, task #26746): the chat's status bar carries the facts, quiet text flush right beside Terminal: "ctx 62%" (amber from 80%, red from 95%, "ctx full" at 100%; a tap opens the
// breakdown and offers /compact, which only fills the message box) and "N shells" (the agent's running background shells, none drawn at 0; a tap lists them with a link to Info). The bar stays 44 px, the chat above
// it does not change height when a fact appears or goes, the targets are 44 px on a phone, Escape closes a popover and gives the focus back. 1280 and 390, dark and light; the agent's transcript is the harness's in-page mock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const S = `(window.__coralStatic || '/static/')`, C = `document.getElementById('live-history-messages')`, frames = framesJs(2);
    const problems = [];
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // the session's facts, then the bar drawn again from them
    const facts = (pct, extra = {}) => ev(`(async () => { const st = (await import(${S} + 'state.js')).state; st.liveSessions = [{ ...st.currentSession, context_pct: ${pct}, context_window: 200000, model: 'claude-sonnet-4', agent_type: 'claude', name: 'sl', ...${JSON.stringify(extra)} }]; (await import(${S} + 'chat_status_bar.js')).syncStatusBar(${C}, st.currentSession); await ${frames}; return true; })()`);
    const read = () => ev(`(() => { const b = document.getElementById('chat-status-bar'), c = ${C}; if (!b) return null; const vis = e => e && !e.hidden && e.getClientRects().length > 0, box = e => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
        const ctx = b.querySelector('.chat-status-ctx'), sh = b.querySelector('.chat-status-shells'), t = b.querySelector('.chat-status-terminal'), pop = b.querySelector('.chat-status-pop');
        return { h: Math.round(b.getBoundingClientRect().height), chatH: c.clientHeight, ctx: vis(ctx) ? { text: ctx.textContent, level: ctx.dataset.level, ...box(ctx), color: getComputedStyle(ctx).color } : null, shells: vis(sh) ? { text: sh.textContent, ...box(sh) } : null,
            terminal: t ? box(t) : null, pop: pop ? { title: pop.querySelector('.chat-status-pop-title')?.textContent, text: pop.textContent, shells: pop.querySelectorAll('.chat-status-pop-shell').length, role: pop.getAttribute('role') } : null, right: ctx && sh && vis(ctx) && vis(sh) ? ctx.getBoundingClientRect().left >= sh.getBoundingClientRect().right - 1 : null }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 900, false, 'dark'], [1280, 900, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']]) {
            const at = `${w}-${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            // the agent's background shells, as the route answers them (two running, one ended)
            await ev(`(() => { window.__jobs = [{ id: 1, command: 'go test -race ./internal/webhook/...', status: 'running', started_at: new Date(Date.now() - 100000).toISOString() }, { id: 2, command: 'vite --host 127.0.0.1 --port 4173', status: 'running', started_at: new Date(Date.now() - 840000).toISOString() }, { id: 3, command: 'sleep 1', status: 'stopped', exit_code: 0, started_at: new Date(Date.now() - 900000).toISOString(), ended_at: new Date(Date.now() - 800000).toISOString() }];
                const priorUsage = window.fetch.bind(window); window.fetch = (u, o) => String(u).includes('/api/token-usage/turns?') ? Promise.resolve(new Response(JSON.stringify(window.__tokenTurns || { turns: [{ num_turns: 1, input_tokens: 321, output_tokens: 654, cache_read_tokens: 987, cache_write_tokens: 123 }] }))) : String(u).includes('/api/token-usage?session_id=') ? Promise.resolve(new Response(JSON.stringify(window.__tokenTotals || { totals: { num_sessions: 1, input_tokens: 12345, output_tokens: 23456, cache_read_tokens: 34567, cache_write_tokens: 45678 } }))) : priorUsage(u,o);
                const prev = window.fetch.bind(window); window.__jobReads = 0; window.fetch = (u, o) => /\\/background-jobs\\?/.test(String(u)) ? (window.__jobReads++, Promise.resolve(new Response(JSON.stringify({ jobs: window.__jobs, quality: 'full' }), { headers: { 'content-type': 'application/json' } }))) : prev(u, o); return true; })()`);
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('sl', 'sl', 150, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('sl', 'claude', 'sl-id', 'local'); true`);
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && !!document.getElementById('chat-status-bar')`, at + 'the chat and its bar', 8000);
            // no context known and no shells yet: nothing but Terminal, 44 px
            await ev(`(async () => { const st = (await import(${S} + 'state.js')).state; delete st.currentSession.context_pct; return true; })()`);
            const none = await read();
            if (none.h !== 44) problems.push(`${at}the bar is ${none.h} px, not 44`);
            if (none.ctx) problems.push(`${at}a context fact is drawn with no context known: ${JSON.stringify(none.ctx)}`);
            const chatH = none.chatH;
            // 62%: quiet text; the two running shells (the ended one is not counted)
            await facts(62);
            await waitFor(`(() => { const s = document.querySelector('#chat-status-bar .chat-status-shells'); return s && !s.hidden; })()`, at + '2 shells', 8000);
            let f = await read();
            if (!f.ctx || f.ctx.text !== 'ctx 62%' || f.ctx.level !== 'ok') problems.push(`${at}62%: ${JSON.stringify(f.ctx)}`);
            if (!f.shells || f.shells.text !== '2 shells') problems.push(`${at}shells: ${JSON.stringify(f.shells)}`);
            if (f.h !== 44) problems.push(`${at}with facts the bar is ${f.h} px, not 44`);
            if (f.chatH !== chatH) problems.push(`${at}the chat's height moved ${chatH} -> ${f.chatH} when the facts appeared`);
            if (f.right === false) problems.push(`${at}ctx is not to the right of the shells`);
            if (mobile) for (const [n, b] of [['ctx', f.ctx], ['shells', f.shells], ['Terminal', f.terminal]]) if (b && (b.w < 44 || b.h < 44)) problems.push(`${at}${n} is ${b.w}x${b.h}, under 44 px`);
            await shot(`chat-facts-${w}-${theme}-idle`);
            // the breakdown: words, /compact fills the box and sends nothing, Escape closes it and gives the focus back
            await ev(`document.querySelector('#chat-status-bar .chat-status-ctx').click(); true`);
            await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-pop')`, at + 'the breakdown opens', 5000);
            f = await read();
            if (f.pop.role !== 'dialog' || !/Context window · 62%/.test(f.pop.title) || !/124k \/ 200k tokens/.test(f.pop.text) || !/Insert \/compact/.test(f.pop.text) || !/Open Info/.test(f.pop.text)) problems.push(`${at}the breakdown says: ${JSON.stringify(f.pop)}`);
            if (f.chatH !== chatH || f.h !== 44) problems.push(`${at}the popover moved the chat or the bar: ${JSON.stringify({ chatH: f.chatH, h: f.h })}`);
            await shot(`chat-facts-${w}-${theme}-ctx-popover`);
            await waitFor(`document.querySelector('.chat-status-pop')?.textContent.includes('Session total')`, at + 'token usage breakdown', 5000);
            const breakdown = await ev(`document.querySelector('.chat-status-pop').textContent`);
            for (const text of ['Last turn', 'Session total', 'Input', 'Output', 'Cache read', 'Cache write', '321', '654', '987', '123', '12,345', '23,456', '34,567', '45,678']) if (!breakdown.includes(text)) problems.push(`${at}missing token detail ${text}`);
            await shot(`chat-facts-${w}-${theme}-token-breakdown`);
            // A provider without cache creation must not inherit the normalized
            // zero; an hourly rollup is not the last turn.
            await ev(`document.querySelector('.chat-status-ctx').click(); window.__tokenTurns = { turns: [{ num_turns: 2, input_tokens: 999 }] }; window.__tokenTotals = { totals: { num_sessions: 1, input_tokens: 7, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 } }; true`);
            await facts(62, { agent_type: 'codex' });
            await ev(`document.querySelector('.chat-status-ctx').click(); true`);
            await waitFor(`document.querySelector('.chat-status-token-usage')?.textContent.includes('Session total')`, at + 'partial provider usage', 5000);
            const partial = await ev(`({ text: document.querySelector('.chat-status-token-usage').textContent, labels: [...document.querySelectorAll('.chat-status-token-usage dt')].map(n => n.textContent), values: [...document.querySelectorAll('.chat-status-token-usage dd')].map(n => n.textContent) })`);
            assert.deepEqual(partial.labels, ['Input', 'Output'], at + 'unknown cache fields omitted');
            assert.deepEqual(partial.values, ['7', '0'], at + 'measured input/output retained');
            assert.ok(!partial.text.includes('Last turn'), at + 'rollup is not a last turn');
            await ev(`document.querySelector('.chat-status-ctx').click(); window.__tokenTurns = { turns: [] }; window.__tokenTotals = { totals: { num_sessions: 0, input_tokens: 0, output_tokens: 0 } }; true`);
            await facts(62, { agent_type: 'terminal' });
            await ev(`document.querySelector('.chat-status-ctx').click(); true`);
            await ev(`(async () => { await ${frames}; return true; })()`);
            assert.equal(await ev(`document.querySelector('.chat-status-token-usage').textContent`), '', at + 'no fabricated zero usage');
            await ev(`document.querySelector('.chat-status-ctx').click(); delete window.__tokenTurns; delete window.__tokenTotals; true`);
            await facts(62);
            await ev(`document.querySelector('.chat-status-ctx').click(); true`);

            await ev(`[...document.querySelectorAll('#chat-status-bar .btn')].find(b => /compact/.test(b.textContent)).click(); true`);
            const box = await ev(`({ value: document.getElementById('command-input').value, open: !!document.querySelector('#chat-status-bar .chat-status-pop'), active: document.activeElement.id })`);
            if (box.value !== '/compact' || box.open || box.active !== 'command-input') problems.push(`${at}Insert /compact: ${JSON.stringify(box)}`);
            await ev(`document.getElementById('command-input').value = ''; document.querySelector('#chat-status-bar .chat-status-ctx').focus(); document.querySelector('#chat-status-bar .chat-status-ctx').click(); true`);
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            const esc = await ev(`({ open: !!document.querySelector('#chat-status-bar .chat-status-pop'), onCtx: document.activeElement.classList.contains('chat-status-ctx') })`);
            if (esc.open || !esc.onCtx) problems.push(`${at}Escape: ${JSON.stringify(esc)}`);
            // the shells: the running two, with their commands and a way to Info
            await ev(`document.querySelector('#chat-status-bar .chat-status-shells').click(); true`);
            await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-pop')`, at + 'the shells open', 5000);
            f = await read();
            if (f.pop.shells !== 2 || !/go test -race/.test(f.pop.text) || !/vite --host/.test(f.pop.text) || /sleep 1/.test(f.pop.text) || !/Open Info/.test(f.pop.text) || !/Background shells \(2 running\)/.test(f.pop.title)) problems.push(`${at}the shells popover: ${JSON.stringify(f.pop)}`);
            await shot(`chat-facts-${w}-${theme}-shells-popover`);
            await ev(`document.querySelector('#chat-status-bar .chat-status-shells').click(); true`);
            // a shell that started after the last read (the beat is 30 s, task #26851): a tap on the fact reads once at once, so the popover shows it, and so does the fact (task #26858)
            await ev(`window.__jobs.push({ id: 4, command: 'npm run dev', status: 'running', started_at: new Date().toISOString() }); window.__jobReads = 0; document.querySelector('#chat-status-bar .chat-status-shells').click(); true`);
            await waitFor(`/\\(3 running\\)/.test(document.querySelector('#chat-status-bar .chat-status-pop-title')?.textContent || '')`, at + 'opening the shells reads them fresh: the new shell is listed', 3000);
            f = await read();
            const reads = await ev(`window.__jobReads`);
            if (f.pop.shells !== 3 || !/npm run dev/.test(f.pop.text) || f.shells?.text !== '3 shells' || reads !== 1) problems.push(`${at}a fresh read on open: ${JSON.stringify({ pop: f.pop, shells: f.shells, reads })}`);
            await ev(`document.querySelector('#chat-status-bar .chat-status-shells').click(); window.__jobs = window.__jobs.filter(j => j.id !== 4); true`);
            // the levels: amber at 80, red at 95, "ctx full" at 100; the words say it too
            let colours = {};
            for (const [pct, words, level] of [[79, 'ctx 79%', 'ok'], [86, 'ctx 86%', 'warn'], [95, 'ctx 95%', 'full'], [97, 'ctx 97%', 'full'], [100, 'ctx full', 'full']]) {
                await facts(pct); f = await read();
                if (!f.ctx || f.ctx.text !== words || f.ctx.level !== level) problems.push(`${at}${pct}%: ${JSON.stringify(f.ctx)}`);
                colours[level] = colours[level] || f.ctx?.color;
                if (pct === 86) await shot(`chat-facts-${w}-${theme}-warn`);
            }
            if (new Set(Object.values(colours)).size !== 3) problems.push(`${at}ok, warn and full are not three colours: ${JSON.stringify(colours)}`);
            // Usage may clear and the agent type may arrive after selection.
            await ev(`T.state.currentSession.agent_type = null; true`);
            await facts(null, {agent_type: null});
            f = await read();
            if (f.ctx || f.shells) problems.push(at + 'the previous facts stayed after the session data cleared');
            await facts(62);
            await waitFor(`!document.querySelector('#chat-status-bar .chat-status-shells').hidden`, at + 'shells read when Claude becomes known', 5000);
            // the shells end: the fact goes, nothing else moves
            await ev(`window.__jobs = window.__jobs.map(j => ({ ...j, status: 'stopped', exit_code: 0, ended_at: new Date().toISOString() })); true`);
            await ev(`(async () => { const st = (await import(${S} + 'state.js')).state, b = document.getElementById('chat-status-bar'); clearInterval(b._shellTimer); b._shellKey = null; (await import(${S} + 'chat_status_bar.js')).syncStatusBar(${C}, st.currentSession); return true; })()`);
            await waitFor(`(() => { const s = document.querySelector('#chat-status-bar .chat-status-shells'); return !s || s.hidden; })()`, at + 'no shells, none drawn', 8000);
            f = await read();
            if (f.shells || f.h !== 44 || f.chatH !== chatH) problems.push(`${at}with the shells ended: ${JSON.stringify(f)}`);
        }
        assert.equal(problems.join('\n'), '', 'the chat status bar facts:');
        console.log('PASS chat_status_facts: ctx and shells in the bar, popovers, levels, 44 px, nothing shifts');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
