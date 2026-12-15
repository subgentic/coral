// cdp-timeout: 420 (50 rounds of everything: 40 to 60 s on a Mac, 170 to 185 s on windows-latest, where it hit the 180 s limit and passed only on its retry in four runs; #25203)
// Nothing is left running when a view, panel or dialog closes (#5310). A long-lived dashboard opens and shuts the same things all day: Settings (every pane), the artifact viewer,
// the agent panel (switching agents), the agent list rebuilding as agents come and go, preview tabs (an artifact, files, a diff) and every dialog that
// opens without arguments. After a warm-up, 50 rounds of all of it may not grow what a missed teardown grows: live setInterval timers, long setTimeouts, open WebSockets,
// observers still observing (counted by wrapping the constructors in the page), and, after a forced GC, event listeners, DOM nodes, documents and the heap. Each is compared with
// its value after the warm-up. Measured when written (50 rounds): every count flat except the heap (+0.5 MB) and 8 listeners from a first use; the bounds below sit
// above that noise and well under what one missed removeEventListener per round (+50) or one stray interval per round (+50) adds.
// CYCLES=n runs more rounds; TEARDOWN_HANG_SELFTEST=1 makes round 3 wait on a promise that never settles (the suite must fail within TEARDOWN_STEP_ms naming the step); TEARDOWN_LEAK_SELFTEST=1 adds a deliberate leak (a listener on window, an interval, a ResizeObserver per round) the bounds must catch; TEARDOWN_NODE_MUTANT=attached|detached leaks one element with a text child (2 nodes) per round (left in the page, or held in a JS array, never attached) and the nodes bound must catch it.
// nodes (#21381): what our code can leak, not Chrome's Nodes metric. That metric also counts removed nodes Chrome itself keeps for a while with no JS object, about 100 on a slow runner (a heap snapshot of a red run: 2500 DOM objects in the heap against 12 100 counted, nothing detached growing), so it stepped +102 on a cold first run with the DOM and the mutations identical to a green run. The count here is every node in the document (elements, text, comments, shadow roots) plus detached nodes of the fixed classes below that a script can still reach after a forced GC. Chrome's number is printed for information.
const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const HEX = 'a'.repeat(64);
const MD = '# Title\n\ntext [link](https://example.test)\n\n```js\nconst x = 1;\n```\n';
const PANES = ['general', 'agents', 'files', 'terminal', 'notifications', 'network', 'security', 'cleanup', 'updates'];
const DIALOGS = ['showLaunchModal', 'showCreateTaskModal', 'showDefaultPromptsModal', 'showServersModal', 'showOpenFolderModal', 'showTeamWizardModal', 'showJobModal', 'showAgentTaskDetailModal'];
// Fixed coverage for script-held detached nodes. Review additions/removals explicitly:
// never derive this list from the current document. Live document nodes of every
// class are counted separately; detached instances of unlisted classes are not.
const DETACHED_NODE_CLASSES = Object.freeze([
    'Text', 'Comment', 'DocumentFragment', 'ShadowRoot', 'HTMLElement',
    'HTMLHtmlElement', 'HTMLHeadElement', 'HTMLBodyElement', 'HTMLTitleElement',
    'HTMLMetaElement', 'HTMLLinkElement', 'HTMLStyleElement', 'HTMLScriptElement',
    'HTMLDivElement', 'HTMLSpanElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLAnchorElement', 'HTMLLabelElement', 'HTMLParagraphElement', 'HTMLHeadingElement',
    'HTMLBRElement', 'HTMLHRElement', 'HTMLPreElement', 'HTMLQuoteElement',
    'HTMLLIElement', 'HTMLUListElement', 'HTMLOListElement', 'HTMLDListElement',
    'HTMLSelectElement', 'HTMLOptionElement', 'HTMLOptGroupElement', 'HTMLDataListElement',
    'HTMLTextAreaElement', 'HTMLImageElement', 'HTMLTableElement', 'HTMLTableSectionElement',
    'HTMLTableRowElement', 'HTMLTableCellElement', 'HTMLTableCaptionElement',
    'HTMLFormElement', 'HTMLFieldSetElement', 'HTMLLegendElement', 'HTMLDialogElement',
    'HTMLDetailsElement', 'HTMLTemplateElement', 'HTMLCanvasElement', 'HTMLIFrameElement',
    'SVGElement', 'SVGSVGElement', 'SVGPathElement', 'SVGRectElement', 'SVGCircleElement',
    'SVGLineElement', 'SVGGElement', 'SVGDefsElement', 'SVGUseElement', 'SVGTextElement',
]);
const CYCLES = Number(process.env.CYCLES || 50), SELFTEST = !!process.env.TEARDOWN_LEAK_SELFTEST;
// obs: 1 (#13132): launch_cards.js (#13109) keeps ONE IntersectionObserver on a goal card that is drawn but hidden, until it is shown; the warm-up has no hidden card, so the end has one standing watcher. It does not grow with the rounds
// (+1 at 10, 50 and 100 rounds); a leak per round (the self-test adds one) is far past it.
const BOUNDS = { listeners: 30, nodes: 60, documents: 0, intervals: 0, timeouts: 0, ws: 0, obs: 1, heapMB: 2 };
// The terminal view is left out by default: on a Linux runner about 3 runs in 20 stalled in setLiveViewMode('chat') right after the terminal view (the page answered nothing and ran no script, 20 s, the 131 gate), the
// same class as #5107 in heap_growth_browser, which loops the real terminals and has its own retry; this suite is about Settings, the viewer, tabs, dialogs and agent switching. TEARDOWN_TERMINAL=1 puts it back.
const TERMINAL = process.env.TEARDOWN_TERMINAL === '1';
const wait = ms => new Promise(r => setTimeout(r, ms)); // a settle for the page's own debounces, not a condition

(async () => {
    const { client, Page, Emulation, ev: rawEv, waitFor, PRELOAD, install } = await connect();
    const { HeapProfiler, Performance, Runtime } = client;
    // A step that never answers names itself (#5310 on the 131 gate: about 1 run in 10 hung until the runner's 180 s): every page call is raced against STEP_MS, and says which step, in which round, and what
    // dialogs the page had opened (a native alert or confirm blocks every evaluation until it is answered).
    const STEP_MS = Number(process.env.TEARDOWN_STEP_MS || 20000);
    let round = -1, lastStep = 'start'; const dialogs = [];
    Page.javascriptDialogOpening(async d => { dialogs.push(`${d.type}: ${String(d.message).slice(0, 120)}`); try { await Page.handleJavaScriptDialog({ accept: false }); } catch { /* already gone */ } });
    // Is the page running a script (a loop in the app), or not running one (a promise that never settles, a blocked renderer)? A pause request interrupts a running script and a page that runs none never pauses.
    const diagnose = async () => {
        const bound = ms => new Promise(r => setTimeout(r, ms)); // a limit raced against a call that may never answer, not a wait for a condition
        try {
            const { Debugger } = client; const paused = new Promise(r => Debugger.paused(r));
            await Promise.race([Debugger.enable(), bound(1500)]); await Promise.race([Debugger.pause(), bound(1000)]);
            const e = await Promise.race([paused, bound(2500).then(() => null)]);
            return e ? 'the page is running script, paused in: ' + e.callFrames.slice(0, 8).map(f => `${f.functionName || '(anon)'} ${String(f.url).split('/').pop()}:${f.location.lineNumber + 1}`).join(' < ') : 'the page is running no script (a promise that never settles, or a renderer that does not answer)';
        } catch (err) { return 'no diagnosis: ' + err.message; }
    };
    const ev = (expression, ...rest) => {
        lastStep = `round ${round}: ${String(expression).replace(/\s+/g, ' ').slice(0, 110)}`;
        let timer;
        const stalled = new Promise((_, reject) => { timer = setTimeout(async () => reject(new Error(`stalled ${STEP_MS} ms in ${lastStep}; dialogs the page opened: ${JSON.stringify(dialogs)}; ${await diagnose()}`)), STEP_MS); });
        return Promise.race([rawEv(expression, ...rest), stalled]).finally(() => clearTimeout(timer));
    };
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await HeapProfiler.enable(); await Performance.enable();
        await client.Network.disable().catch(() => {}); // DevTools keeps every response body while its Network domain is on: the tool's memory, not the page's
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `;(() => {
            const T = window.__t = { intervals: new Set(), timeouts: new Set(), ws: new Set(), obs: new Set() };
            const si = window.setInterval, ci = window.clearInterval, st = window.setTimeout, ct = window.clearTimeout;
            window.setInterval = (f, ms, ...a) => { const id = si(f, ms, ...a); T.intervals.add(id); return id; };
            window.clearInterval = id => { T.intervals.delete(id); return ci(id); };
            window.setTimeout = (f, ms, ...a) => { const id = st(function () { T.timeouts.delete(id); return typeof f === 'function' ? f.apply(this, arguments) : undefined; }, ms, ...a); if (ms > 5000) T.timeouts.add(id); return id; };
            window.clearTimeout = id => { T.timeouts.delete(id); return ct(id); };
            for (const K of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
                const O = window[K];
                window[K] = class extends O { constructor(...a) { super(...a); this.__live = 0; T.obs.add(this); }
                    observe(t, ...r) { this.__live++; return super.observe(t, ...r); } disconnect() { this.__live = 0; T.obs.delete(this); return super.disconnect(); } };
            }
            const WS = window.WebSocket;
            window.WebSocket = class extends WS { constructor(...a) { super(...a); T.ws.add(this); this.addEventListener('close', () => T.ws.delete(this)); } };
        })();` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`(() => { for (let i = 0; i < 6; i++) window.__m.add('td-' + i, String.fromCharCode(65 + i), 50, { sleeping: false }); T.render.renderLiveSessions(T.state.liveSessions);
            const real = window.fetch; window.fetch = (u, o) => { const s = String(u && u.url || u); if (s.includes('/api/artifacts/${HEX}')) return Promise.resolve(new Response(${JSON.stringify(MD)}, { headers: { 'Content-Type': 'text/markdown' } })); return real(u, o); }; return true; })()`);
        const within = (p, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`stalled ${STEP_MS} ms in ${what}`)), STEP_MS); })]).finally(() => clearTimeout(t)); };
        // Settings' panes arm a watcher that waits until the pane is first laid out (whenPaneShown, settings_fill.js): a pane shown for 10 ms in a round may not be laid out before the next, so whether the two on Storage and cleanup (and the providers' two) are still waiting when the count is taken depended on timing (+2, about 1 run in 8: #18996). It is one standing watcher per key whatever the rounds, not a leak: every pane is shown long enough to be laid out before each count.
        const settlePanes = async () => { for (const p of [...PANES.filter(x => x !== 'cleanup'), 'cleanup']) { await ev(`window.showSettingsModal(${JSON.stringify(p)}); true`); await wait(p === 'cleanup' ? 400 : 60); } await ev(`window.hideSettingsModal(); true`); await wait(50); }; // Storage and cleanup is shown last and longest: its watchers are armed when its fill runs, a moment after it shows, and must see it laid out
        // Every node in the document, shadow roots included, plus detached Node objects of the fixed classes that the page can still reach (queryObjects over each listed prototype, after the GC the caller just ran).
        const ourNodes = async () => {
            const live = await ev(`(() => { let n = 0; const walk = root => { const w = document.createTreeWalker(root, NodeFilter.SHOW_ALL); for (let x = w.currentNode; x; x = w.nextNode()) { n++; if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document); return n; })()`);
            let detached = 0;
            for (const k of DETACHED_NODE_CLASSES) {
                const proto = await within(Runtime.evaluate({ expression: k + '.prototype', objectGroup: 'nodes' }), 'metrics: prototype');
                const arr = await within(Runtime.queryObjects({ prototypeObjectId: proto.result.objectId, objectGroup: 'nodes' }), 'metrics: queryObjects');
                const r = await within(Runtime.callFunctionOn({ objectId: arr.objects.objectId, returnByValue: true, functionDeclaration: 'function () { let n = 0; for (const e of this) { try { if (!e.isConnected) n++; } catch { /* the prototype object of each class is in the list and is not a node */ } } return n; }' }), 'metrics: count');
                if (typeof (r.result && r.result.value) !== 'number') throw new Error('queryObjects count for ' + k + ' is not a number: ' + JSON.stringify(r).slice(0, 300));
                detached += r.result.value;
                await Runtime.releaseObjectGroup({ objectGroup: 'nodes' });
            }
            if (!Number.isFinite(live + detached)) throw new Error('node count is not a number: ' + JSON.stringify({ live, detached, classes: DETACHED_NODE_CLASSES }));
            return live + detached;
        };
        const metrics = async () => {
            await settlePanes();
            await within(HeapProfiler.collectGarbage(), 'metrics: collectGarbage'); await within(HeapProfiler.collectGarbage(), 'metrics: collectGarbage');
            const m = Object.fromEntries((await within(Performance.getMetrics(), 'metrics: getMetrics')).metrics.map(x => [x.name, x.value]));
            const t = await ev(`(() => { const T = window.__t; return { intervals: T.intervals.size, timeouts: T.timeouts.size, ws: [...T.ws].filter(w => w.readyState < 2).length, obs: [...T.obs].filter(o => o.__live > 0).length }; })()`);
            const nodes = await ourNodes();
            return { heapMB: m.JSHeapUsedSize / 1048576, nodes, chromeNodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents, ...t };
        };
        const cycle = async n => {
            round = n;
            if (process.env.TEARDOWN_HANG_SELFTEST && n === 3) await ev(`new Promise(() => {})`); // a step that never answers: the suite must fail naming it, not wait for the runner's timeout
            for (const p of PANES) { await ev(`window.showSettingsModal(${JSON.stringify(p)}); true`); await wait(10); }
            await ev(`window.hideSettingsModal(); true`);
            // (the import is awaited and the viewer waited for: the first import is a request, slower on a CI runner than the 40 ms a fire-and-forget gave it, #5310 on the 130 gate)
            await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer(${JSON.stringify(HEX)}, { filename: 'a.md' }))`);
            await waitFor(`!!document.querySelector('.artifact-viewer-close') && !document.querySelector('.artifact-viewer-close').closest('[hidden]')`, 'the artifact viewer', 8000);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
            await ev(`(() => { const s = T.state.liveSessions[${n} % 6]; window.selectLiveSession(s.name, 'claude', s.session_id, ''); return true; })()`);
            for (const v of TERMINAL ? ['chat', 'terminal', 'chat'] : ['chat', 'chat']) { await ev(viewModeJs(v)); await wait(15); }
            await ev(`(async () => { const m = await import(${S} + 'preview_pane.js');
                m.openArtifactTab('coral://artifacts/${HEX}', { filename: 'a.md' }); m.openPreviewTab('/tmp/x/readme.md', 1); m.openPreviewTab('/tmp/x/code.js', 3, { diff: true });
                await new Promise(r => setTimeout(r, 50)); m.closeAllTabs(); return true; })()`);
            await ev(`(async () => { for (const f of ${JSON.stringify(DIALOGS)}) {
                try { const p = window[f] && window[f](); if (p && p.then) await Promise.race([p, new Promise(r => setTimeout(r, 30))]); } catch { /* one that needs arguments */ }
                await new Promise(r => setTimeout(r, 10));
                for (let i = 0; i < 2; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                document.querySelectorAll('.modal-overlay.active, .modal.active, dialog[open]').forEach(e => { if (e.close) e.close(); else e.classList.remove('active'); }); }
                return true; })()`);
            await ev(`(() => { T.state.liveSessions = []; window.__m.agents = {}; T.render.renderLiveSessions(T.state.liveSessions);
                for (let i = 0; i < 6; i++) window.__m.add('td-' + i, String.fromCharCode(65 + i), 50, { sleeping: false }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            if (process.env.TEARDOWN_NODE_MUTANT === 'attached') await ev(`(() => { const d = document.createElement('div'); d.textContent = 'x'; document.body.appendChild(d); return true; })()`);
            if (process.env.TEARDOWN_NODE_MUTANT === 'detached') await ev(`(() => { const d = document.createElement('div'); d.textContent = 'x'; (window.__held = window.__held || []).push(d); return true; })()`);
            if (SELFTEST) await ev(`(() => { window.addEventListener('resize', () => {}); setInterval(() => {}, 60000); new ResizeObserver(() => {}).observe(document.body); return true; })()`);
        };
        for (let n = 0; n < 10; n++) await cycle(n);
        console.log('detached-node classes', JSON.stringify(DETACHED_NODE_CLASSES));
        const base = await metrics();
        for (let n = 0; n < CYCLES; n++) await cycle(n);
        const end = await metrics();
        const grew = Object.fromEntries(Object.keys(BOUNDS).map(k => [k, +(end[k] - base[k]).toFixed(2)]));
        console.log('(nodes = the document plus what scripts hold, chromeNodes = Chrome\'s own count, information only)\nafter the warm-up', JSON.stringify(base), '\nafter', CYCLES, 'more rounds', JSON.stringify(end), '\ngrew', JSON.stringify(grew));
        const over = Object.keys(BOUNDS).filter(k => grew[k] > BOUNDS[k]);
        if (SELFTEST) { assert.ok(over.includes('listeners') && over.includes('intervals') && over.includes('obs'), `the deliberate leak is caught (over: ${over})`); console.log('teardown_stability selftest: ok'); }
        else assert.deepEqual(over, [], `grew past its bound: ${over.map(k => `${k} +${grew[k]} (bound ${BOUNDS[k]})`).join(', ')}`);
        console.log('teardown_stability: ok');
        await client.close(); process.exit(0);
    } catch (e) { console.error('FAIL', e && e.stack || e); await client.close().catch(() => {}); process.exit(1); }
})();
