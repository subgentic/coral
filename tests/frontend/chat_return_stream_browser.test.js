'use strict';
// #28008: returning to an agent's live chat after switching to another screen must land
// at the bottom with autoScroll on, catch up on messages that arrived while away (skipping
// #27265's tall-reply stop for catch-up rows while preserving it for live tall replies),
// and keep streaming live — including in WKWebView when document.hidden=true or when
// display:none -> flex dispatches scroll(scrollTop=0).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { viewModeJs } = require('./helpers/live_view_mode');
const { framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

if (process.platform === 'win32') { console.log('SKIP shell mock wrapper on Windows'); process.exit(0); }

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coral-28008-')));
    const frames = framesJs(3);
    let originalCli;
    const launched = [];

    const sendTo = async (agent, text) => {
        const r = await api('POST', `/api/sessions/live/${encodeURIComponent(agent.session_name || agent.name)}/send`, {
            command: text, agent_type: 'claude', session_id: agent.session_id,
        });
        assert.equal(r.status, 200, `send ${text}: ${JSON.stringify(r)}`);
    };

    const waitBackendHas = async (agent, token, timeoutMs = 15000) => {
        const deadline = Date.now() + timeoutMs;
        let lastSummary = [];
        while (Date.now() < deadline) {
            const r = await api('GET', `/api/sessions/live/${encodeURIComponent(agent.session_name || agent.name)}/chat?session_id=${encodeURIComponent(agent.session_id)}&agent_type=claude&working_directory=${encodeURIComponent(dir)}&after=0&limit=120`);
            const msgs = (r.data && r.data.messages) || [];
            lastSummary = msgs.slice(-4).map(m => ({ type: m.type, text: String(m.text || m.content || '').slice(-80) }));
            if (msgs.some(m => JSON.stringify(m).includes(token))) return r.data.total;
            await new Promise(res => setTimeout(res, 80));
        }
        throw new Error(`Backend transcript never received ${token}; last=${JSON.stringify(lastSummary)}`);
    };

    // Match delivered transcript bubbles only (never WebSocket .pending echoes).
    const waitTranscriptDomHas = (token, label, timeoutMs = 6000) => waitFor(
        `(() => { const c = document.getElementById('live-history-messages'); return !!c && [...c.querySelectorAll('.chat-bubble:not(.pending) .message-text')].some(e => e.textContent.includes(${JSON.stringify(token)})); })()`,
        label || `transcript has ${token}`,
        timeoutMs,
    );

    const scrollState = () => ev(`(async () => {
        const st = await import((window.__coralStatic || '/static/') + 'state.js');
        const c = document.getElementById('live-history-messages');
        const jumpBtn = document.querySelector('#chat-jump-latest button');
        return {
            autoScroll: st.state.autoScroll,
            scrollTop: Math.round(c.scrollTop),
            scrollHeight: c.scrollHeight,
            clientHeight: c.clientHeight,
            dist: Math.round(c.scrollHeight - c.scrollTop - c.clientHeight),
            jumpHidden: jumpBtn ? jumpBtn.hidden : true,
        };
    })()`);

    try {
        await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady();

        const tallReply = (prefix, endMarker) => Array.from(
            { length: 80 },
            (_, i) => `${prefix}_${String(i + 1).padStart(2, '0')}: detailed status update from mock-agent`,
        ).join('\n\n') + `\n\n${endMarker}`;
        const burstReply = (n) => Array.from(
            { length: 12 },
            (_, i) => `BURST_${n}_LINE_${String(i + 1).padStart(2, '0')}: multi-line output line`,
        ).join('\n') + `\nBURST_${n}_END`;

        const replies = [
            { when: 'BIG_TALL_AWAY', text: tallReply('TALL_AWAY', 'TALL_AWAY_END') },
            { when: 'WATCHING_TALL', text: tallReply('TALL_WATCH', 'TALL_WATCH_END') },
            ...Array.from({ length: 6 }, (_, i) => ({ when: `BURST_${i + 1}`, text: burstReply(i + 1) })),
        ];
        const repliesPath = path.join(dir, 'replies.json');
        fs.writeFileSync(repliesPath, JSON.stringify(replies));

        const settings = (await api('GET', '/api/settings')).data;
        originalCli = (settings.settings || settings).cli_path_claude;
        assert.ok(originalCli && /mock-agent/.test(originalCli), 'isolated runner mock CLI');
        const wrapper = path.join(dir, 'claude');
        fs.writeFileSync(wrapper, `#!/bin/sh\nMOCK_AGENT_READY=1 MOCK_AGENT_REPLIES='${repliesPath.replace(/'/g, "'\\''")}' exec '${originalCli.replace(/'/g, "'\\''")}' "$@"\n`, { mode: 0o755 });
        assert.equal((await api('PUT', '/api/settings', { cli_path_claude: wrapper })).status, 200);

        const rA = await api('POST', '/api/sessions/launch', { working_dir: dir, agent_type: 'claude', display_name: 'Agent Alpha' });
        assert.equal(rA.status, 200, 'launch A: ' + JSON.stringify(rA));
        launched.push(rA.data);
        const rB = await api('POST', '/api/sessions/launch', { working_dir: dir, agent_type: 'claude', display_name: 'Agent Bravo' });
        assert.equal(rB.status, 200, 'launch B: ' + JSON.stringify(rB));
        launched.push(rB.data);

        await waitFor(`(window._coralGetLiveSessions?.()||[]).filter(s=>s.working_directory===${JSON.stringify(dir)}&&!s.starting).length >= 2`, 'both mock agents ready', 30000);
        const sessions = await ev(`window._coralGetLiveSessions().filter(s=>s.working_directory===${JSON.stringify(dir)})`);
        const agentA = sessions.find(s => s.session_id === rA.data.session_id);
        const agentB = sessions.find(s => s.session_id === rB.data.session_id);
        assert.ok(agentA && agentB, 'found both live sessions');

        await ev(`(async () => { await window.selectLiveSession(${JSON.stringify(agentA.name)}, 'claude', ${JSON.stringify(agentA.session_id)}, ''); await ${viewModeJs('chat')}; return true; })()`);
        await sendTo(agentA, 'SEED_START');
        await waitBackendHas(agentA, 'You said: SEED_START', 15000);
        await waitTranscriptDomHas('You said: SEED_START', 'initial seed rendered', 8000);
        await ev(frames);
        const startState = await scrollState();
        assert.equal(startState.autoScroll, true, 'starts pinned');

        // Scenario A: single tall reply (>1 screen) arrives while in Inbox.
        // Returning to the chat must land at the bottom with autoScroll on, and subsequent live
        // output must keep advancing the chat.
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'switched to Inbox (Scenario A)', 5000);
        await sendTo(agentA, 'BIG_TALL_AWAY');
        await waitBackendHas(agentA, 'TALL_AWAY_END', 20000);

        await ev(`document.getElementById('nav-tab-agents').click(); true`);
        await waitFor(`document.getElementById('live-session-view')?.style.display !== 'none'`, 'returned to Agents (Scenario A)', 5000);
        await waitTranscriptDomHas('TALL_AWAY_END', 'Scenario A tall reply rendered', 6000);
        await ev(frames);
        const afterTallReturn = await scrollState();
        assert.equal(afterTallReturn.autoScroll, true, `Scenario A: autoScroll must stay on after return (${JSON.stringify(afterTallReturn)})`);
        assert.ok(afterTallReturn.dist <= 2, `Scenario A: must land at bottom after tall away reply (${JSON.stringify(afterTallReturn)})`);
        assert.equal(afterTallReturn.jumpHidden, true, `Scenario A: jump-to-latest hidden at bottom (${JSON.stringify(afterTallReturn)})`);

        await sendTo(agentA, 'LIVE_AFTER_TALL_1');
        await waitBackendHas(agentA, 'LIVE_AFTER_TALL_1', 15000);
        await waitTranscriptDomHas('LIVE_AFTER_TALL_1', 'Scenario A live turn delivered', 6000);
        await ev(frames);
        const afterTallLive = await scrollState();
        assert.equal(afterTallLive.autoScroll, true, `Scenario A live: autoScroll on (${JSON.stringify(afterTallLive)})`);
        assert.ok(afterTallLive.dist <= 2, `Scenario A live: chat advances to bottom (${JSON.stringify(afterTallLive)})`);
        console.log('PASS scenario_a_tall_away');

        // Control for #27265: a tall reply arriving WHILE the person is watching still stops at its first line.
        await sendTo(agentA, 'WATCHING_TALL');
        await waitBackendHas(agentA, 'TALL_WATCH_END', 20000);
        await waitTranscriptDomHas('TALL_WATCH_END', 'watching tall reply rendered', 6000);
        await ev(frames);
        const afterWatchingTall = await scrollState();
        assert.equal(afterWatchingTall.autoScroll, false, `#27265 control: live tall reply unpins (${JSON.stringify(afterWatchingTall)})`);
        assert.ok(afterWatchingTall.dist > 100, `#27265 control: stopped at top of tall reply (${JSON.stringify(afterWatchingTall)})`);
        assert.equal(afterWatchingTall.jumpHidden, false, `#27265 control: jump-to-latest shows (${JSON.stringify(afterWatchingTall)})`);
        await ev(`document.querySelector('#chat-jump-latest button').click(); true`);
        await waitFor(`(async () => { const st = await import((window.__coralStatic || '/static/') + 'state.js'); const c = document.getElementById('live-history-messages'); return st.state.autoScroll && (c.scrollHeight - c.scrollTop - c.clientHeight) <= 2; })()`, 're-pinned via jump-to-latest', 5000);
        console.log('PASS tall_reply_while_watching_control');

        // Scenario B (control): 6 multi-line turns (>1 screen total) arrive while in Inbox.
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'switched to Inbox (Scenario B)', 5000);
        for (let i = 1; i <= 6; i++) {
            await sendTo(agentA, `BURST_${i}`);
            await waitBackendHas(agentA, `BURST_${i}_END`, 15000);
        }
        await ev(`document.getElementById('nav-tab-agents').click(); true`);
        await waitFor(`document.getElementById('live-session-view')?.style.display !== 'none'`, 'returned to Agents (Scenario B)', 5000);
        await waitTranscriptDomHas('BURST_6_END', 'Scenario B burst rendered', 6000);
        await ev(frames);
        const afterBurst = await scrollState();
        assert.equal(afterBurst.autoScroll, true, `Scenario B: autoScroll on (${JSON.stringify(afterBurst)})`);
        assert.ok(afterBurst.dist <= 2, `Scenario B: at bottom (${JSON.stringify(afterBurst)})`);
        await sendTo(agentA, 'LIVE_AFTER_BURST_1');
        await waitBackendHas(agentA, 'LIVE_AFTER_BURST_1', 15000);
        await waitTranscriptDomHas('LIVE_AFTER_BURST_1', 'Scenario B live turn delivered', 6000);
        await ev(frames);
        const afterBurstLive = await scrollState();
        assert.equal(afterBurstLive.autoScroll, true, `Scenario B live: autoScroll on (${JSON.stringify(afterBurstLive)})`);
        assert.ok(afterBurstLive.dist <= 2, `Scenario B live: at bottom (${JSON.stringify(afterBurstLive)})`);
        console.log('PASS scenario_b_burst_control');

        const verifySwitch = async (label, leave, waitLeft, back, waitBack) => {
            await leave();
            await waitLeft();
            const m1 = `AWAY1_${label}`;
            const m2 = `AWAY2_${label}`;
            const m3 = `LIVE3_${label}`;
            await sendTo(agentA, m1);
            await waitBackendHas(agentA, m1);
            await sendTo(agentA, m2);
            await waitBackendHas(agentA, m2);
            await back();
            await waitBack();
            await waitTranscriptDomHas(m1, `${label}: 1st away message delivered`, 6000);
            await waitTranscriptDomHas(m2, `${label}: 2nd away message delivered`, 3000);
            await sendTo(agentA, m3);
            await waitBackendHas(agentA, m3);
            await waitTranscriptDomHas(m3, `${label}: 3rd live message streamed`, 6000);
            await ev(frames);
            const sc = await scrollState();
            assert.equal(sc.autoScroll, true, `${label}: autoScroll stayed pinned (${JSON.stringify(sc)})`);
            assert.ok(sc.dist <= 2, `${label}: stayed at bottom (${JSON.stringify(sc)})`);
            console.log('PASS', label);
        };

        await verifySwitch('inbox_back',
            () => ev(`document.getElementById('nav-tab-hub-inbox').click(); true`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'inbox_back left', 5000),
            () => ev(`history.back(); true`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display !== 'none'`, 'inbox_back returned', 5000));

        await verifySwitch('other_agent_sidebar',
            () => ev(`document.querySelector('.session-group-item[data-session-id="${agentB.session_id}"]')?.click(); true`),
            () => waitFor(`(async () => (await import((window.__coralStatic || '/static/') + 'state.js')).state.currentSession?.session_id === ${JSON.stringify(agentB.session_id)})()`, 'switched to Agent B', 5000),
            () => ev(`document.querySelector('.session-group-item[data-session-id="${agentA.session_id}"]')?.click(); true`),
            () => waitFor(`(async () => (await import((window.__coralStatic || '/static/') + 'state.js')).state.currentSession?.session_id === ${JSON.stringify(agentA.session_id)})()`, 'returned to Agent A', 5000));

        // WKWebView display:none -> flex scroll-reset race: resetting scrollTop=0 + scroll event
        // on return must NOT unpin autoScroll or freeze the viewport at the top.
        await verifySwitch('webkit_scroll_reset',
            () => ev(`document.getElementById('nav-tab-hub-inbox').click(); true`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'webkit_scroll_reset left', 5000),
            () => ev(`(() => {
                document.getElementById('nav-tab-agents').click();
                const c = document.getElementById('live-history-messages');
                c.scrollTop = 0;
                c.dispatchEvent(new Event('scroll'));
                return true;
            })()`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display !== 'none'`, 'webkit_scroll_reset returned', 5000));

        // Native macOS WKWebView with document.hidden=true: polling and agentViewVisible must
        // keep working for native apps instead of freezing chat updates on screen return.
        await ev(`(async () => {
            const { platform } = await import((window.__coralStatic || '/static/') + 'platform/detect.js');
            platform.isNative = true;
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
            document.dispatchEvent(new Event('visibilitychange'));
            return true;
        })()`);

        await verifySwitch('native_wkwebview_hidden',
            () => ev(`document.getElementById('nav-tab-hub-inbox').click(); true`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'native_wkwebview_hidden left', 5000),
            () => ev(`document.getElementById('nav-tab-agents').click(); true`),
            () => waitFor(`document.getElementById('live-session-view')?.style.display !== 'none'`, 'native_wkwebview_hidden returned', 5000));
    } finally {
        for (const a of launched) {
            await api('POST', `/api/sessions/live/${encodeURIComponent(a.session_name)}/kill`, { agent_type: 'claude', session_id: a.session_id }).catch(() => {});
        }
        if (originalCli) await api('PUT', '/api/settings', { cli_path_claude: originalCli }).catch(() => {});
        fs.rmSync(dir, { recursive: true, force: true });
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
