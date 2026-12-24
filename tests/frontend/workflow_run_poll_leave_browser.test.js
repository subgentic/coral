// Task #28947 (FE audit 7): workflow run 3s poll stops when leaving Automations (or hiding #workflows-view),
// and unchanged poll ticks skip innerHTML rebuilds so title/output DOM nodes and text selection stay intact.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const STUB = `(() => {
    const realFetch = window.fetch.bind(window);
    const realSI = window.setInterval.bind(window);
    const realCI = window.clearInterval.bind(window);
    window.__runReads = 0;
    window.__wfPolls = new Set();
    window.__trackWfPoll = false;
    window.__runData = null;
    const initRunData = () => {
        const now = Date.now();
        return {
            id: 77,
            workflow_id: 9,
            workflow_name: 'Audit build',
            status: 'running',
            trigger_type: 'ui',
            started_at: new Date(now - 5000).toISOString(),
            finished_at: null,
            steps: [
                { name: 'Checkout', type: 'shell', status: 'completed', started_at: new Date(now - 5000).toISOString(), finished_at: new Date(now - 3000).toISOString(), exit_code: 0, output_tail: 'checked out main' },
                { name: 'Compile', type: 'shell', status: 'running', started_at: new Date(now - 3000).toISOString(), finished_at: null, output_tail: 'line 1: starting build\\nline 2: compiling module\\nline 3: linking binary' },
            ],
        };
    };
    window.setInterval = (fn, ms, ...rest) => {
        if (window.__trackWfPoll && ms === 3000) {
            const id = realSI(fn, 80, ...rest);
            window.__wfPolls.add(id);
            return id;
        }
        return realSI(fn, ms, ...rest);
    };
    window.clearInterval = id => { window.__wfPolls.delete(id); return realCI(id); };
    window.__probeSilence = ticks => {
        window.__probeTicks = 0;
        const id = realSI(() => {
            window.__probeTicks++;
            if (window.__probeTicks >= ticks) realCI(id);
        }, 50);
    };
    window.fetch = (input, init) => {
        const u = String(typeof input === 'string' ? input : (input && input.url) || '');
        const m = (init && init.method) || 'GET';
        if (m === 'GET' && /\\/api\\/workflows\\/runs\\/77(?:\\?|$)/.test(u)) {
            if (!window.__runData) window.__runData = initRunData();
            window.__runReads++;
            return Promise.resolve(new Response(JSON.stringify(window.__runData), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return realFetch(input, init);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);

        // Open Automations -> Workflows and open the running run #77 via window.selectWorkflowRun
        await ev(`window.switchNavTab('automations'); true`);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'automations' && typeof window.selectWorkflowRun === 'function'`, 'automations tab active', 10000);
        await ev(`(async () => {
            window.__trackWfPoll = true;
            try { await window.selectWorkflowRun(77, { workflowId: 9 }); }
            finally { window.__trackWfPoll = false; }
            return true;
        })()`);
        await waitFor(`window.__runReads >= 1 && !!document.querySelector('#wf-run-detail .wf-run-title')`, 'run #77 rendered', 10000);
        assert.equal(await ev(`window.__wfPolls.size`), 1, 'running run started one 3s poll');

        // 1. Expand step 2 output, select text inside it, and verify unchanged polls do NOT rebuild innerHTML or wipe selection,
        // while live elapsed clocks ('running Ns' in meta and active step timing) still advance in place.
        const beforeClock = await ev(`(() => {
            const toggles = document.querySelectorAll('#wf-run-detail .wf-run-step-output-toggle');
            toggles[1].click();
            const out = document.getElementById(toggles[1].getAttribute('aria-controls'));
            const tn = out.firstChild;
            const start = tn.textContent.indexOf('compiling module');
            const range = document.createRange();
            range.setStart(tn, start);
            range.setEnd(tn, start + 'compiling module'.length);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            window.__titleNode = document.querySelector('#wf-run-detail .wf-run-title');
            window.__outNode = out;
            window.__timingNode = document.querySelector('#wf-run-detail .wf-timing-active');
            window.__clockStart = Date.now();
            window.__readsBeforeTick = window.__runReads;
            return {
                meta: document.querySelector('#wf-run-detail .wf-run-meta')?.textContent || '',
                timing: window.__timingNode?.textContent || '',
            };
        })()`);
        await waitFor(`Date.now() - window.__clockStart >= 1500`, 'elapsed wall clock advanced >=1.5s', 8000);
        await ev(`window.__readsAfterClock = window.__runReads; true`);
        await waitFor(`window.__runReads >= window.__readsAfterClock + 1 && window.__runReads >= window.__readsBeforeTick + 2`, 'at least 1 unchanged poll tick after clock advance', 8000);
        const unchanged = await ev(`(() => {
            const titleNow = document.querySelector('#wf-run-detail .wf-run-title');
            const toggles = document.querySelectorAll('#wf-run-detail .wf-run-step-output-toggle');
            const outNow = document.getElementById(toggles[1].getAttribute('aria-controls'));
            const timingNow = document.querySelector('#wf-run-detail .wf-timing-active');
            return {
                sameTitle: titleNow === window.__titleNode,
                sameOut: outNow === window.__outNode,
                sameTiming: timingNow === window.__timingNode,
                selection: window.getSelection().toString(),
                expanded: outNow && outNow.classList.contains('wf-expanded'),
                meta: document.querySelector('#wf-run-detail .wf-run-meta')?.textContent || '',
                timing: timingNow?.textContent || '',
            };
        })()`);
        assert.equal(unchanged.sameTitle, true, 'unchanged poll keeps identical .wf-run-title DOM node: ' + JSON.stringify(unchanged));
        assert.equal(unchanged.sameOut, true, 'unchanged poll keeps identical .wf-run-step-output DOM node: ' + JSON.stringify(unchanged));
        assert.equal(unchanged.sameTiming, true, 'unchanged poll updates .wf-timing-active in place: ' + JSON.stringify(unchanged));
        assert.equal(unchanged.selection, 'compiling module', 'unchanged poll preserves user text selection: ' + JSON.stringify(unchanged));
        assert.equal(unchanged.expanded, true, 'output stays expanded: ' + JSON.stringify(unchanged));
        const mBefore = beforeClock.meta.match(/running\s+(\d+)\s*s/);
        const mAfter = unchanged.meta.match(/running\s+(\d+)\s*s/);
        assert.ok(mBefore && mAfter && Number(mAfter[1]) > Number(mBefore[1]), `expected meta running Ns to advance on unchanged tick: before=${JSON.stringify(beforeClock.meta)} after=${JSON.stringify(unchanged.meta)}`);
        const sBefore = beforeClock.timing.match(/^(\d+)\s*s\.\.\.$/);
        const sAfter = unchanged.timing.match(/^(\d+)\s*s\.\.\.$/);
        assert.ok(sBefore && sAfter && Number(sAfter[1]) > Number(sBefore[1]), `expected active step timing to advance on unchanged tick: before=${JSON.stringify(beforeClock.timing)} after=${JSON.stringify(unchanged.timing)}`);

        // 2. When step output actually changes, DOM updates and preserves open output toggle.
        await ev(`(() => {
            window.__runData = {
                ...window.__runData,
                steps: [
                    window.__runData.steps[0],
                    { ...window.__runData.steps[1], output_tail: window.__runData.steps[1].output_tail + '\\nline 4: packaging' },
                ],
            };
            return true;
        })()`);
        await waitFor(`(document.querySelectorAll('#wf-run-detail .wf-run-step-output')[1]?.textContent || '').includes('line 4: packaging')`, 'changed output renders on next poll', 8000);
        assert.equal(await ev(`document.querySelectorAll('#wf-run-detail .wf-run-step-output')[1].classList.contains('wf-expanded')`), true, 'expanded output stays open after real update');

        // 3. Switching away from Automations (to Docs) stops the 3s poll immediately and sends zero off-screen fetches.
        await ev(`window.switchNavTab('docs'); true`);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'docs' && document.getElementById('workflows-view').style.display === 'none'`, 'switched to Docs', 10000);
        assert.equal(await ev(`window.__wfPolls.size`), 0, 'leaving Automations clears the workflow run poll timer immediately');
        const readsAfterLeave = await ev(`window.__runReads`);
        await ev(`window.__probeSilence(7); true`);
        await waitFor(`window.__probeTicks >= 7`, 'waited >4 accelerated poll periods on Docs', 5000);
        assert.equal(await ev(`window.__runReads`), readsAfterLeave, 'zero /api/workflows/runs/77 reads while off Automations');

        // 4. Non-tab view hide (e.g. clicking an agent / direct showView hiding #workflows-view) also self-stops polling with zero fetches.
        await ev(`window.switchNavTab('automations'); true`);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'automations'`, 'back on Automations', 10000);
        await ev(`(async () => {
            window.__trackWfPoll = true;
            try { await window.selectWorkflowRun(77, { workflowId: 9 }); }
            finally { window.__trackWfPoll = false; }
            window.__readsOnReturn = window.__runReads;
            return true;
        })()`);
        await waitFor(`window.__runReads >= window.__readsOnReturn + 1`, 'poll resumed after returning to run #77', 8000);
        const readsBeforeHide = await ev(`(() => {
            document.getElementById('workflows-view').style.display = 'none';
            return window.__runReads;
        })()`);
        await waitFor(`window.__wfPolls.size === 0`, 'poll self-stopped when #workflows-view was hidden', 5000);
        await ev(`window.__probeSilence(5); true`);
        await waitFor(`window.__probeTicks >= 5`, 'waited >3 accelerated poll periods with hidden view', 5000);
        assert.equal(await ev(`window.__runReads`), readsBeforeHide, 'hiding #workflows-view triggers zero off-screen run fetches');

        console.log('   ✓ unchanged polls skip innerHTML rebuild and preserve selection');
        console.log('   ✓ changed output still updates DOM while keeping step output expanded');
        console.log('   ✓ leaving Automations or hiding #workflows-view stops polling with zero fetches');
        console.log('PASS workflow_run_poll_leave_browser');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
