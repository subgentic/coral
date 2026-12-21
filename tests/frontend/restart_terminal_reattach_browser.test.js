// Task #28382: After restarting an agent onto another model (e.g. Codex -> gpt-6.3-astra),
// switching to Terminal view must attach to the replacement session (not the stale pre-restart
// session), render its terminal output instead of a blank screen with stuck green "Terminal connected",
// and join ownership for the new session so pane resize works. Also covers external restarts
// delivered over the live feed while Terminal view is open.
// Drives Chrome over CDP through agent_view_harness.js; run_cdp_suites.mjs finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();

    // Fake WebSocket mirroring real wsTerminalAdmit:
    // - Live session IDs open and send terminal_size + binary replay + terminal_hello.
    // - Stale/dead session IDs accept (onopen) and immediately close with 1008 PolicyViolation,
    //   matching real server routes/websocket.go wsTerminalAdmit.
    const MOCK = `(() => {
        window.__tw = {
            liveIds: new Set(['orch-old-id']),
            replays: {
                'orch-old-id': 'OLD CODEX SESSION\\r\\n',
                'orch-new-id': 'CODEX gpt-6.3-astra READY\\r\\n',
                'orch-ext-id': 'CODEX EXT RESTART READY\\r\\n',
                'orch-hidden-ext-id': 'CODEX HIDDEN RESTART READY\\r\\n',
            },
            sockets: [],
            restarts: 0,
            restartLive: false,
        };
        const OrigWS = window.WebSocket;
        class MockTerminalWS {
            constructor(url) {
                this.url = String(url);
                this.readyState = 0; // CONNECTING
                this.binaryType = 'blob';
                this._sent = [];
                this._closed = false;
                if (!this.url.includes('/ws/terminal/')) return new OrigWS(url);
                const parsed = new URL(this.url, location.origin);
                const sid = parsed.searchParams.get('session_id') || '';
                const rec = { url: this.url, path: parsed.pathname, sid, closed: false, code: null, sent: this._sent, ws: this };
                window.__tw.sockets.push(rec);
                queueMicrotask(() => {
                    if (this._closed) return;
                    this.readyState = 1; // OPEN
                    this.onopen && this.onopen({ type: 'open' });
                    if (!window.__tw.liveIds.has(sid)) {
                        // Mirror real wsTerminalAdmit: Accept then immediate 1008 PolicyViolation close.
                        queueMicrotask(() => {
                            if (this._closed) return;
                            this._closed = true;
                            this.readyState = 3;
                            rec.closed = true;
                            rec.code = 1008;
                            this.onclose && this.onclose({ code: 1008, reason: 'session is not live' });
                        });
                        return;
                    }
                    const text = window.__tw.replays[sid] || ('LIVE ' + sid + '\\r\\n');
                    const bytes = new TextEncoder().encode('\\x1b[2J\\x1b[3J\\x1b[H' + text);
                    this.onmessage && this.onmessage({ data: JSON.stringify({ type: 'terminal_size', cols: 85, rows: 45, initial: true }) });
                    this.onmessage && this.onmessage({ data: bytes.buffer });
                    this.onmessage && this.onmessage({ data: JSON.stringify({ type: 'terminal_hello', input_acks: true }) });
                });
            }
            send(data) { this._sent.push(data); }
            close(code = 1000, reason = '') {
                if (this._closed) return;
                this._closed = true;
                this.readyState = 3;
                const rec = window.__tw.sockets.find(s => s.ws === this);
                if (rec) { rec.closed = true; rec.code = code; }
                queueMicrotask(() => { this.onclose && this.onclose({ code, reason }); });
            }
        }
        MockTerminalWS.CONNECTING = 0;
        MockTerminalWS.OPEN = 1;
        MockTerminalWS.CLOSING = 2;
        MockTerminalWS.CLOSED = 3;
        window.WebSocket = MockTerminalWS;

        const m0 = window.__m;
        const entry0 = m0.entry.bind(m0);
        m0.entry = a => ({ ...entry0(a), tmux_session: a.tmux_session || (a.agent_type + '-' + a.session_id), model: a.model || '' });

        const prevFetch = window.fetch;
        const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
        window.fetch = (url, opts = {}) => {
            const u = String(url);
            const method = (opts.method || 'GET').toUpperCase();
            if (/\\/api\\/sessions\\/live\\/[^/?]+\\/restart$/.test(u) && method === 'POST') {
                window.__tw.restarts++;
                const body = JSON.parse(opts.body || '{}');
                window.__tw.liveIds.delete(body.session_id);
                window.__tw.liveIds.add('orch-new-id');
                delete m0.agents[body.session_id];
                const qa = window.__qaState; window.__qaState = null;
                const next = m0.add('coral-hub', 'O', 2, {
                    sleeping: false,
                    agent_type: 'codex',
                    session_id: 'orch-new-id',
                    display_name: 'Orchestrator',
                });
                next.tmux_session = 'codex-orch-new-id';
                next.model = body.model || 'gpt-6.3-astra';
                window.__qaState = qa;
                T.ws.handleCoralMessage({ type: 'coral_diff', changed: [m0.entry(next)], removed: [body.session_id] });
                return Promise.resolve(json({ ok: true, session_id: 'orch-new-id', session_name: 'codex-orch-new-id', agent_name: 'coral-hub' }));
            }
            if (/\\/api\\/sessions\\/live\\/[^/?]+\\?session_id=/.test(u)) {
                return Promise.resolve(window.__tw.restartLive ? json({ ok: true }) : json({ error: 'starting' }, 404));
            }
            return prevFetch(url, opts);
        };
    })()`;

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await ev(`localStorage.clear(); localStorage.setItem('coral-live-view-mode', 'terminal')`);
        await ev(MOCK);

        // Seed initial Codex agent (pre-restart) and select it in Terminal view.
        await ev(`(() => {
            const a = window.__m.add('coral-hub', 'O', 2, {
                sleeping: false,
                agent_type: 'codex',
                session_id: 'orch-old-id',
                display_name: 'Orchestrator',
            });
            a.tmux_session = 'codex-orch-old-id';
            a.model = 'gpt-5.4';
            T.state.liveSessions = [window.__m.entry(a)];
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);

        await ev(`window.selectLiveSession('coral-hub', 'codex', 'orch-old-id', 'local')`);
        await waitFor(`(async () => {
            const x = await import((window.__coralStatic || '/static/') + 'xterm_renderer.js');
            return x.terminalScreenText().includes('OLD CODEX SESSION');
        })()`, 'initial terminal output before restart', 10000);

        // 1. Restart onto gpt-6.3-astra via confirmRestart()
        await ev(`(() => { window.__tw.restartLive = true; window.confirmRestart(); return true; })()`);
        await waitFor(`T.state.currentSession && T.state.currentSession.session_id === 'orch-new-id'`, 'currentSession updated to restarted id', 5000);
        // Wait for watchRestarted to clear restarting overlay
        await waitFor(`import((window.__coralStatic || '/static/') + 'session_overlay.js').then(m => !m.isRestarting('orch-new-id'))`, 'restart overlay to clear', 5000);

        const socketsBeforeSwitch = await ev(`window.__tw.sockets.length`);

        // 2. Switch to Terminal view after restart — MUST connect to orch-new-id (never orch-old-id!)
        await ev(`(() => { window.showTerminalView(); return true; })()`);
        await waitFor(`window.__tw.sockets.length > ${socketsBeforeSwitch} && window.__tw.sockets[window.__tw.sockets.length - 1].ws.readyState >= 1`, 'terminal WS reconnect after restart', 5000);
        // Wait until either the replacement output renders or the stale socket closes (reproducing the blank-screen bug).
        await waitFor(`(async () => {
            const last = window.__tw.sockets[window.__tw.sockets.length - 1];
            if (last?.closed) return true;
            const x = await import((window.__coralStatic || '/static/') + 'xterm_renderer.js');
            const o = await import((window.__coralStatic || '/static/') + 'ownership.js');
            return x.terminalScreenText().includes('CODEX gpt-6.3-astra READY') && o.ownershipSessionId() === 'orch-new-id' && x.mayResizePane();
        })()`, 'replacement terminal output or stale close', 5000);

        const afterRestart = await ev(`(async () => {
            const x = await import((window.__coralStatic || '/static/') + 'xterm_renderer.js');
            const o = await import((window.__coralStatic || '/static/') + 'ownership.js');
            const last = window.__tw.sockets[window.__tw.sockets.length - 1];
            const stateText = document.querySelector('#terminal-statusbar .terminal-statusbar-state-text')?.textContent || '';
            return {
                lastPath: last?.path,
                lastSid: last?.sid,
                lastClosed: last?.closed,
                lastCode: last?.code,
                screen: x.terminalScreenText(),
                ownerSid: o.ownershipSessionId(),
                mayResize: x.mayResizePane(),
                stateText,
            };
        })()`);

        assert.equal(afterRestart.lastSid, 'orch-new-id', `must connect to replacement session, got ${JSON.stringify(afterRestart)}`);
        assert.equal(afterRestart.lastPath, '/ws/terminal/codex-orch-new-id', `must connect to replacement tmux session, got ${JSON.stringify(afterRestart)}`);
        assert.equal(afterRestart.lastClosed, false, `replacement socket must stay open: ${JSON.stringify(afterRestart)}`);
        assert.match(afterRestart.screen, /CODEX gpt-6\.3-astra READY/, `restarted terminal must not be blank: ${JSON.stringify(afterRestart)}`);
        assert.equal(afterRestart.ownerSid, 'orch-new-id', `ownership must move to replacement session: ${JSON.stringify(afterRestart)}`);
        assert.equal(afterRestart.mayResize, true, `restarted agent pane must be resizable: ${JSON.stringify(afterRestart)}`);
        assert.equal(afterRestart.stateText, 'Terminal connected');
        console.log('✓ 1. Dashboard restart onto gpt-6.3-astra reattaches Terminal to replacement session with output and ownership');

        // 3. External restart delivered over the live feed while Terminal view is open
        await ev(`(() => {
            window.__tw.liveIds.delete('orch-new-id');
            window.__tw.liveIds.add('orch-ext-id');
            const m0 = window.__m;
            delete m0.agents['orch-new-id'];
            const qa = window.__qaState; window.__qaState = null;
            const ext = m0.add('coral-hub', 'O', 2, {
                sleeping: false,
                agent_type: 'codex',
                session_id: 'orch-ext-id',
                display_name: 'Orchestrator',
            });
            ext.tmux_session = 'codex-orch-ext-id';
            ext.model = 'gpt-6.3-astra';
            window.__qaState = qa;
            // Sync name back to 'coral-hub' as the live feed row carries it
            T.state.currentSession.name = 'coral-hub';
            T.ws.handleCoralMessage({ type: 'coral_diff', changed: [m0.entry(ext)], removed: ['orch-new-id'] });
            return true;
        })()`);

        await waitFor(`(async () => {
            const x = await import((window.__coralStatic || '/static/') + 'xterm_renderer.js');
            return x.terminalScreenText().includes('CODEX EXT RESTART READY');
        })()`, 'terminal to reattach after external feed restart', 8000);

        const afterExt = await ev(`(async () => {
            const last = window.__tw.sockets[window.__tw.sockets.length - 1];
            const o = await import((window.__coralStatic || '/static/') + 'ownership.js');
            return { lastPath: last?.path, lastSid: last?.sid, lastClosed: last?.closed, ownerSid: o.ownershipSessionId() };
        })()`);
        assert.equal(afterExt.lastSid, 'orch-ext-id');
        assert.equal(afterExt.lastPath, '/ws/terminal/codex-orch-ext-id');
        assert.equal(afterExt.lastClosed, false);
        assert.equal(afterExt.ownerSid, 'orch-ext-id');
        console.log('✓ 2. External restart over live feed reattaches Terminal to replacement session');

        // 4. External restart while user is on another tab (#28434): adopt session_id in place
        // without hijacking the active tab, then reattach Terminal + ownership when returning to Agents.
        await ev(`(() => { window.switchNavTab('hub-inbox'); return true; })()`);
        await waitFor(`document.getElementById('live-session-view')?.style.display === 'none'`, 'live-session-view hidden on Inbox tab', 5000);
        await ev(`(() => {
            window.__tw.liveIds.delete('orch-ext-id');
            window.__tw.liveIds.add('orch-hidden-ext-id');
            const m0 = window.__m;
            delete m0.agents['orch-ext-id'];
            const qa = window.__qaState; window.__qaState = null;
            const hid = m0.add('coral-hub', 'O', 2, {
                sleeping: false,
                agent_type: 'codex',
                session_id: 'orch-hidden-ext-id',
                display_name: 'Orchestrator',
            });
            hid.tmux_session = 'codex-orch-hidden-ext-id';
            hid.model = 'gpt-6.3-astra';
            window.__qaState = qa;
            T.state.currentSession.name = 'coral-hub';
            T.ws.handleCoralMessage({ type: 'coral_diff', changed: [m0.entry(hid)], removed: ['orch-ext-id'] });
            return true;
        })()`);
        const whileHidden = await ev(`({
            navTab: document.body.getAttribute('data-nav-tab'),
            viewDisplay: document.getElementById('live-session-view')?.style.display,
            curSid: T.state.currentSession?.session_id,
            curTmux: T.state.currentSession?.tmux_session,
        })`);
        assert.equal(whileHidden.navTab, 'hub-inbox', `external restart while hidden must not hijack active tab: ${JSON.stringify(whileHidden)}`);
        assert.equal(whileHidden.viewDisplay, 'none', `live-session-view must stay hidden on Inbox tab: ${JSON.stringify(whileHidden)}`);
        assert.equal(whileHidden.curSid, 'orch-hidden-ext-id', `currentSession must still adopt replacement id while hidden: ${JSON.stringify(whileHidden)}`);
        assert.equal(whileHidden.curTmux, 'codex-orch-hidden-ext-id');

        await ev(`(() => { window.switchNavTab('agents'); return true; })()`);
        await waitFor(`(async () => {
            const x = await import((window.__coralStatic || '/static/') + 'xterm_renderer.js');
            const o = await import((window.__coralStatic || '/static/') + 'ownership.js');
            return x.terminalScreenText().includes('CODEX HIDDEN RESTART READY') && o.ownershipSessionId() === 'orch-hidden-ext-id';
        })()`, 'returning to Agents reattaches Terminal + ownership to hidden-adopted session', 8000);
        const afterReturn = await ev(`(async () => {
            const last = window.__tw.sockets[window.__tw.sockets.length - 1];
            const o = await import((window.__coralStatic || '/static/') + 'ownership.js');
            return { lastPath: last?.path, lastSid: last?.sid, lastClosed: last?.closed, ownerSid: o.ownershipSessionId() };
        })()`);
        assert.equal(afterReturn.lastSid, 'orch-hidden-ext-id');
        assert.equal(afterReturn.lastPath, '/ws/terminal/codex-orch-hidden-ext-id');
        assert.equal(afterReturn.lastClosed, false);
        assert.equal(afterReturn.ownerSid, 'orch-hidden-ext-id');
        console.log('✓ 3. External restart while on Inbox does not hijack tab; returning to Agents attaches Terminal + ownership');

        // 5. Defense-in-depth: if an active-generation WS closes after currentSession.session_id changed,
        // status bar must NOT remain falsely stuck on "Terminal connected".
        await ev(`(() => {
            const last = window.__tw.sockets[window.__tw.sockets.length - 1];
            T.state.currentSession.session_id = 'other-sid-race';
            last.ws.close(1008, 'session is not live');
            return true;
        })()`);
        await waitFor(`(document.querySelector('#terminal-statusbar .terminal-statusbar-state-text')?.textContent || '') !== 'Terminal connected'`, 'status bar to leave connected state on mismatched-session close', 3000);
        console.log('✓ 4. Mismatched-session socket close clears stale Terminal connected status');

        console.log('\nAll restart-terminal-reattach checks passed');
    } finally {
        await client.close();
    }
})().catch(e => {
    console.error(e);
    process.exit(1);
});
