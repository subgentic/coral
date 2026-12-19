// Sprint D6 (task #25540, from the measurements of task #25435): an agent page left open and idle asks the server little and keeps the CPU quiet.
// A stand-in agent (a shell, never a live model) on its own team board with a few posts; its page is open at 1280 in Chat; nothing happens for IDLE_S
// seconds. Every request the page makes in that window is counted by path (CDP Network, so fetch, XHR and EventSource alike), and the main thread's busy
// time comes from Performance.getMetrics (TaskDuration). Before the fix: about 2 requests a second and 7% of one core (task #25435). The guard holds the
// requests per minute under the number the fix reached, at CPU x1 and x4. Liveness is the job of the chat and board suites; this suite only counts.
// Isolated dev server only (the runner's own data folder, --cloud-url off).
// cdp-timeout: 300 (a 30 s settle after load, then 60 s idle at CPU x1 and 60 s at x4 on the same page: about 3 minutes)
'use strict';
const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { launchStandIn } = require('./helpers/stand_in_agent');

const IDLE_S = Number(process.env.IDLE_S || 60);
// The guard. Main (64b7069e9c) measured 79 a minute at x1 with this suite; the fix 40 to 42 at x1 and 37 at x4 (task #25540). 50 leaves room for a
// loaded machine and still fails the old 3 s board read, which alone made 20 a minute. CPU: this small data set keeps the main thread under 1% either way,
// so its bound only catches a runaway loop (task #25435's 7% came from a much larger seeded install).
const MAX_PER_MIN = Number(process.env.IDLE_MAX_PER_MIN || 50);
const MAX_CPU = Number(process.env.IDLE_MAX_CPU || 5);

async function httpJson(method, p, body, headers = {}) {
    const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
}

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Network, Performance, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    let standIn = null;
    const B = 'idle-' + Date.now().toString(36);
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        standIn = await launchStandIn(httpJson, { displayName: 'Idle Page QA' });
        assert.ok(standIn.sid, 'no stand-in agent: ' + standIn.diag);
        const live = (await httpJson('GET', '/api/sessions/live')).data; const row = (Array.isArray(live) ? live : live.sessions || []).find(s => s.session_id === standIn.sid); assert.ok(row, 'the stand-in is live');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Idle Page QA', job_title: 'Tester', session_name: `${row.agent_type}-${standIn.sid}` })).status < 300, 'subscribed');
        for (let i = 0; i < 5; i++) await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Idle Page QA', content: `Idle page post ${i}` });
        await Page.enable(); await Network.enable(); await Performance.enable();
        const reqs = []; let counting = false, chatReads = 0, chatPolling; const chatTwice = new Promise(r => { chatPolling = r; });
        const calendarFiles = []; // task #25881: a page with no Calendar never asks for its files (the button, its day words, its styles)
        Network.requestWillBeSent(e => { if (/\/chat\?/.test(e.request.url) && ++chatReads >= 2) chatPolling(); if (counting && /^https?:/.test(e.request.url)) reqs.push(e.request.url); if (/\/(calendar_button\.js|cal_days\.js|calendar_filter\.css)(\?|$)/.test(e.request.url)) calendarFiles.push(e.request.url.replace(BASE, '')); });
        Network.webSocketCreated(e => { if (counting) reqs.push('ws ' + e.url); });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-live-view-mode');` });
        const out = {};
        {
            const loaded = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await loaded; await coralReady();
            await require('./helpers/expand_desktop_teams')(ev);
            await waitFor(`!!document.querySelector('.session-group-item[data-session-id="${standIn.sid}"]')`, 'the agent in the list', { timeout: 15000 });
            await ev(`document.querySelector('.session-group-item[data-session-id="${standIn.sid}"]').click(); true`);
            // the chat poll's reads, from CDP Network: the page's resource timing buffer holds 250 entries and a page that loads more stops recording
            // there, so a poll that runs showed one /chat? entry (CI, task #25870: n 250, chat 1)
            let limit; await Promise.race([chatTwice, new Promise((_, no) => { limit = setTimeout(() => no(new Error(`timed out after 20000ms waiting for the chat poll running: ${chatReads} /chat? reads since the load`)), 20000); })]).finally(() => clearTimeout(limit));
            await new Promise(r => setTimeout(r, Number(process.env.IDLE_SETTLE_S || 30) * 1000)); // sleep-ok: the page's start passes (the auto-wake look runs about 35 s after load) end before the idle window opens
        }
        const metric = async () => Object.fromEntries((await Performance.getMetrics()).metrics.map(m => [m.name, m.value]));
        for (const cpu of [1, 4]) {
            await Emulation.setCPUThrottlingRate({ rate: cpu });
            reqs.length = 0; counting = true; const m0 = await metric(); const t0 = Date.now();
            await new Promise(r => setTimeout(r, IDLE_S * 1000)); // sleep-ok: the idle window being measured
            counting = false; const m1 = await metric(); const secs = (Date.now() - t0) / 1000;
            const by = {}; for (const u of reqs) { const k = u.replace(BASE, '').replace(/\?.*$/, '?…').replace(/coral-[\w-]+|[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>'); by[k] = (by[k] || 0) + 1; }
            const perMin = reqs.length * 60 / secs, busy = (m1.TaskDuration - m0.TaskDuration) / secs;
            out[cpu] = { requests: reqs.length, secs: Math.round(secs), perMin: Math.round(perMin * 10) / 10, perSec: Math.round(perMin / 6) / 10, cpuShare: Math.round(busy * 1000) / 10 + '%', script: Math.round((m1.ScriptDuration - m0.ScriptDuration) * 1000), layout: Math.round((m1.LayoutDuration - m0.LayoutDuration) * 1000), style: Math.round((m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000), top: Object.entries(by).sort((a, b) => b[1] - a[1]) };
            console.log(`IDLE x${cpu}: ${reqs.length} requests in ${Math.round(secs)} s (${out[cpu].perSec}/s, ${out[cpu].perMin}/min), main thread ${out[cpu].cpuShare} of one core (script ${out[cpu].script} ms, style ${out[cpu].style} ms, layout ${out[cpu].layout} ms)`);
            for (const [k, n] of out[cpu].top) console.log(`   ${String(n).padStart(4)}  ${k}`);
        }
        await Emulation.setCPUThrottlingRate({ rate: 1 });
        if (process.env.IDLE_OUT) require('node:fs').writeFileSync(process.env.IDLE_OUT, JSON.stringify(out, null, 1));
        for (const cpu of [1, 4]) assert.ok(out[cpu].perMin <= MAX_PER_MIN, `an idle agent page at CPU x${cpu} makes ${out[cpu].perMin} requests a minute, over ${MAX_PER_MIN}: ${JSON.stringify(out[cpu].top.slice(0, 6))}`);
        assert.ok(parseFloat(out[1].cpuShare) <= MAX_CPU, `an idle agent page keeps the main thread ${out[1].cpuShare} busy at CPU x1, over ${MAX_CPU}%`);
        assert.deepEqual(calendarFiles, [], 'the agent page has no Calendar: its files load on the first list that draws one (task #25881)');
        console.log('PASS agent_page_idle_requests');
    } catch (e) {
        console.error(e); process.exitCode = 1;
    } finally {
        if (standIn) await standIn.stop().catch(() => {});
        await httpJson('DELETE', `/api/board/${B}`).catch(() => {});
        await client.close();
    }
})();
