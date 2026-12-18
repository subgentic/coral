// Task #26636: Cmd/Ctrl+K also searches the other computers: each online computer is asked at once for the same words (GET /api/jump-search through its proxy, stubbed here), its rows come under its name and
// never mix into this computer's, a slow one shows "Still searching" and never holds up the rest, then "did not answer in time" with a Retry row that asks that one computer once more; an offline one is named and not
// asked; a refused one says so; a hostile answer (a board key naming another computer, markup in a title, a huge title, too many rows) is cut down. Keyboard only: Tab reaches the Computers scope, Down and Enter
// open a row on its computer. 1280 and 390 (44 px targets), isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const key = (k, code, modifiers = 0) => Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, modifiers }).then(() => Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, modifiers }));
    const shoot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    const STUB = `(() => { const R = window.fetch; window.__opened = []; window.__calls = [];
        const json = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } }));
        const row = (kind, id, title, over = {}) => ({ kind, id, board: 'b-far', team: 'Far Crew', title, state: 'active', at: new Date(Date.now() - 36e5).toISOString(), ...over });
        window.fetch = (u, o) => { const url = new URL(String(u && u.url || u), location.origin), p = url.pathname;
            if (p === '/api/jump-search') return json({ groups: { goals: [{ kind: 'goal', id: '7', board: 'b-here', team: 'Home Crew', title: 'Zebra goal here', state: 'active', at: new Date().toISOString() }], tasks: [], artifacts: [], messages: [] } });
            const m = p.match(/^\\/api\\/remote\\/([^/]+)\\/api\\/jump-search$/);
            if (m) { window.__calls.push(m[1] + url.search);
                if (m[1] === 'fast') return json({ groups: { goals: [row('goal', '3', 'Zebra goal far'), row('goal', '4', 'Hostile board', { board: '@other/b-x' }), row('goal', '5', '<img src=x onerror=window.__pwned=1>' + 'x'.repeat(400))], tasks: [row('task', '9', 'Zebra task far', { state: 'completed' })], artifacts: [], messages: Array.from({ length: 20 }, (_, i) => row('message', String(100 + i), 'far message ' + i)) } });
                if (m[1] === 'slow') return new Promise((res, rej) => { o.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); });
                if (m[1] === 'deny') return json({ error: 'forbidden' }, 403);
                return json({ groups: {} }, 500); }
            if (p === '/api/sessions/history') return json({ sessions: [] });
            return R(u, o); };
        window.openTeamPage = (team, o) => { window.__opened.push(team + ' ' + JSON.stringify(o)); return Promise.resolve(); };
        return true; })()`;
    const COMPUTERS = `import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.hub = true; m.state.servers = [
        { id: 'fast', label: 'Fast Box', status: 'online' }, { id: 'slow', label: 'Slow Box', status: 'online' }, { id: 'off', label: 'Off Box', status: 'offline' }, { id: 'deny', label: 'Deny Box', status: 'online' }]; return true; })`;
    const calls = () => ev(`window.__calls.slice()`);
    const opts = () => ev(`[...document.querySelectorAll('#jump-list [role=option]')].map(o => o.textContent)`);
    const lines = () => ev(`[...document.querySelectorAll('#jump-remote p')].map(p => p.textContent)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile, fs] of [[1280, false, 16], [390, true, 32]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.style.fontSize = '${fs}px'; ${STUB}`); await ev(COMPUTERS);
            await ev(`document.activeElement && document.activeElement.blur(); import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('jump')); true`);
            await waitFor(`!!document.getElementById('jump-modal') && getComputedStyle(document.getElementById('jump-modal')).display !== 'none' && document.activeElement.id === 'jump-input'`, `${w}: the box`, 8000);
            assert.ok(await ev(`!document.getElementById('jump-tab-computers').hidden`), `${w}: the Computers scope is offered when there are other computers`);
            await Input.insertText({ text: 'zebra' });
            // this computer's rows first, at once; the others are being asked
            await waitFor(`document.querySelectorAll('#jump-list [role=option]').length >= 1 && [...document.querySelectorAll('#jump-remote p')].some(p => /Still searching Slow Box/.test(p.textContent))`, `${w}: local rows and "Still searching Slow Box"`, 8000);
            assert.match((await opts())[0], /Zebra goal here/, `${w}: this computer's row is first`);
            // the fast one answers, the slow one still holds: Fast Box rows already show under its name
            await waitFor(`[...document.querySelectorAll('#jump-list .jump-group')].some(h => h.textContent === 'Fast Box')`, `${w}: Fast Box rows`, 8000);
            const heads = await ev(`[...document.querySelectorAll('#jump-list .jump-group')].map(h => h.textContent)`);
            assert.deepEqual(heads, ['Goals', 'Fast Box'], `${w}: this computer's groups, then each computer under its name`);
            const far = (await opts()).slice(1);
            assert.ok(far.some(t => /Zebra goal far.*Goal.*Far Crew/.test(t)) && far.some(t => /Zebra task far.*Task/.test(t)), `${w}: far rows name their kind and team: ${JSON.stringify(far)}`);
            assert.ok(!far.some(t => /Hostile board/.test(t)), `${w}: a row whose board key names another computer is dropped`);
            assert.ok(far.every(t => t.length < 260), `${w}: a huge title is clipped`);
            assert.equal(await ev(`window.__pwned === undefined && !document.querySelector('#jump-list img')`), true, `${w}: far text is text`);
            assert.ok(far.filter(t => /far message/.test(t)).length <= 6, `${w}: at most 6 rows per kind from a far computer`);
            assert.ok((await lines()).some(t => /Off Box is offline/.test(t)) && (await lines()).some(t => /Deny Box does not allow this search/.test(t)), `${w}: an offline and a refusing computer are named: ${JSON.stringify(await lines())}`);
            assert.equal((await calls()).filter(c => c.startsWith('off')).length, 0, `${w}: an offline computer is not asked`);
            assert.ok((await calls()).every(c => /\?q=zebra$/.test(c.replace(/^[a-z]+/, ''))), `${w}: one GET per computer with only the words: ${JSON.stringify(await calls())}`);
            await shoot(`remote-${w}-asking`);
            // the slow one gives up after 2.5 s: a Retry row (a keyboard stop), one request for that computer
            await waitFor(`[...document.querySelectorAll('#jump-list [role=option]')].some(o => /Retry Slow Box/.test(o.textContent) && /did not answer in time/.test(o.textContent))`, `${w}: Slow Box timed out`, 9000);
            assert.ok(!(await lines()).some(t => /Still searching Slow Box/.test(t)), `${w}: "Still searching" is gone`);
            await shoot(`remote-${w}-timeout`);
            const before = (await calls()).filter(c => c.startsWith('slow')).length;
            await ev(`(() => { const i = [...document.querySelectorAll('#jump-list [role=option]')].findIndex(o => /Retry Slow Box/.test(o.textContent)); return i; })()`);
            for (let n = 0; n < 12; n++) { if (/Retry Slow Box/.test(await ev(`(document.querySelector('#jump-list [aria-selected=true]') || {}).textContent || ''`))) break; await key('ArrowDown', 'ArrowDown'); }
            await key('Enter', 'Enter');
            await waitFor(`window.__calls.filter(c => c.startsWith('slow')).length === ${before + 1}`, `${w}: Retry asked Slow Box once more`, 5000);
            assert.ok(await ev(`getComputedStyle(document.getElementById('jump-modal')).display !== 'none'`), `${w}: the box stays open after Retry`);
            assert.equal((await calls()).filter(c => c.startsWith('slow')).length, before + 1, `${w}: exactly one more request`);
            assert.ok((await calls()).filter(c => c.startsWith('fast')).length === 1, `${w}: Fast Box was not asked again`);
            // keyboard only: Tab reaches the Computers scope (the last one), it shows only other computers' rows, Enter opens one on its computer
            for (let n = 0; n < 7; n++) { if (await ev(`document.querySelector('#jump-tabs [aria-selected=true]').textContent`) === 'Computers') break; await key('Tab', 'Tab'); }
            await waitFor(`document.querySelector('#jump-tabs [aria-selected=true]').textContent === 'Computers' && [...document.querySelectorAll('#jump-list .jump-group')].some(h => h.textContent === 'Fast Box')`, `${w}: the Computers scope`, 8000);
            assert.ok(!(await ev(`[...document.querySelectorAll('#jump-list [role=option]')].some(o => /Zebra goal here/.test(o.textContent))`)), `${w}: this computer's rows are not in the Computers scope`);
            if (mobile) {
                assert.ok(await ev(`[...document.querySelectorAll('#jump-tabs [role=tab]')].filter(b => !b.hidden).every(b => b.getBoundingClientRect().height >= 43.5)`), `${w}: each tab is a 44 px target`);
                assert.ok(await ev(`(() => { const t = document.getElementById('jump-tabs'), tops = new Set([...t.children].filter(b => !b.hidden).map(b => Math.round(b.getBoundingClientRect().top))); return tops.size >= 2 && t.scrollWidth <= t.clientWidth + 1; })()`), `${w}: all scopes, the Computers one too, fit without sideways scrolling (v2.1.50's wrapped grid)`);
            }
            await shoot(`remote-${w}-computers`);
            await key('Enter', 'Enter');
            const opened = await ev(`window.__opened.slice()`);
            assert.ok(opened.length === 1 && /^@fast\/b-far \{"tab":"goals","item":3\}$/.test(opened[0]), `${w}: Enter opened the far goal on Fast Box by its own key: ${JSON.stringify(opened)}`);
        }
        // no other computers: no Computers scope, no extra line
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`${STUB}`);
        await ev(`document.activeElement && document.activeElement.blur(); import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('jump')); true`);
        await waitFor(`!!document.getElementById('jump-modal') && getComputedStyle(document.getElementById('jump-modal')).display !== 'none' && document.activeElement.id === 'jump-input'`, 'the box, alone', 8000);
        assert.ok(await ev(`document.getElementById('jump-tab-computers').hidden`), 'alone: no Computers scope');
        console.log('PASS jump_remote: other computers asked at once, labelled, bounded, retried once, keyboard-only');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
