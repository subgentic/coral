// Task #27091 (Beta Tester 1's walk, task #27061, MUST): the Computers page (/servers) reloads its list every 5 s. It drew the whole list again each time (20 times in 100 s on a
// Hub), so an open Hub access dropdown was taken away while the person chose, and focus on Add a computer or the sort direction fell to the page. Across 3 polls: the focused
// control is the same node and keeps focus, nothing is redrawn while the data shown is the same (a Hub's online computers report a new last_seen each time), and the scroll stays.
// On a Hub (the list from the hub's /api/servers, cloud mode) and on a local Coral (its registered computers). 1280 and 390.
// A poll with new data is still drawn while focus is on a button or a computer's page, and focus stays on that control (QA Reviewer 2's MUST on d304e4a6d8: one click on Add a
// computer stopped every update); only an open dropdown waits, and the list is drawn when the dropdown is left.
// Task #27169 (QA Engineer's SHOULDs on 1e42b21a75): a dropdown closed on the choice it already had sends no change, so the polls waited until the keyboard left it: the page cannot
// tell a press that closes it from one that opens it again, so a press or Enter again holds it (QA Reviewer 2 on 5345ba914e), and the poll draws once the hold's 15 s are up. And a local Coral's computer page asks for its trusted-device
// switch on every draw, as a row does: with nothing else new, On after Off is drawn (asked after the comparison, it was never asked again). The page's clock is moved on, not waited for.
const assert = require('node:assert/strict');
const { safePaused } = require('./helpers/paused');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

const HUB = Array.from({ length: 8 }, (_, i) => ({ id: 'm' + i, label: 'Box ' + i, online: i % 3 !== 2, access_mode: 'follow', local_mode: 'launch', last_seen: '2026-12-16T00:00:00Z' }));
const LOCAL = [{ id: 'local', local: true, label: 'This computer', status: 'online' }, ...Array.from({ length: 8 }, (_, i) => ({ id: 'r' + i, label: 'Remote ' + i, url: `https://10.0.0.${i + 2}:8420`, status: i % 3 === 2 ? 'offline' : 'online' }))];
const PRELOAD_FETCH = `(() => {
    const cloud = sessionStorage.getItem('qa-cloud') === '1';
    const rows = cloud ? ${JSON.stringify(HUB)} : ${JSON.stringify(LOCAL)};
    window.__serverGets = 0; window.__rows = rows; // a case changes the data the next poll brings
    const every = window.setInterval; // the page's 5 s poll comes each second here, so the suite takes a third of the time
    window.setInterval = (fn, ms, ...a) => every(fn, ms === 5000 ? 1000 : ms, ...a);
    const inner = window.fetch;
    window.fetch = (url, opts = {}) => {
        const p = new URL(String(url), location.origin).pathname;
        if (!cloud && p === '/api/health') return inner(url, opts).then(r => r.json()).then(d => new Response(JSON.stringify({ ...d, hub: true }), { status: 200, headers: { 'content-type': 'application/json' } })); // a local Coral that is a hub has the Computers page
        if (p.endsWith('/api/device-keys/list')) return Promise.resolve(new Response(JSON.stringify({ require_trusted_device: !!window.__trust, keys: [] }), { status: 200, headers: { 'content-type': 'application/json' } })); // the trusted-device switch, Off until a case turns it on
        if (p === '/api/servers' && (opts.method || 'GET').toUpperCase() === 'GET') {
            window.__serverGets++;
            if (cloud) for (const s of rows) if (s.online) s.last_seen = new Date().toISOString(); // a hub's online computers check in all the time
            return Promise.resolve(new Response(JSON.stringify(cloud ? { servers: rows } : rows), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        return inner(url, opts);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch, Network } = client;
    const problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    let cloud = false;
    safePaused(client, async e => { // a Hub: the dashboard page says cloud mode and the session is signed in (as servers_table_browser does)
        if (e.request.url.endsWith('/auth/session')) return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify({ authenticated: true, email: 'qa@example.com', csrf: 'qa-csrf' })).toString('base64') });
        if (e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
        const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
        const html = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body).replace('"mode":"local"', '"mode":"cloud"');
        const headers = (e.responseHeaders || []).filter(h => !/^content-(length|encoding)$/i.test(h.name));
        return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(html).toString('base64') });
    });
    const VIEW = '#servers-view';
    /** Marks the node, focuses it, waits 3 polls, and says whether the same node still has focus and how many times the list was drawn again. */
    const across3 = async (sel, what) => {
        const ok = await ev(`(() => { const e = ${sel}; if (!e) return false; e.__qa = 1; e.focus(); window.__drawn = 0; const v = document.querySelector('${VIEW}'); (window.__mo ||= new MutationObserver(l => { for (const r of l) if (r.removedNodes.length) { window.__drawn++; (window.__what ||= []).length < 6 && window.__what.push((r.target.className || r.target.nodeName) + ' lost ' + [...r.removedNodes].slice(0, 2).map(n => n.className || n.nodeName).join(',')); break; } })).observe(v, { childList: true, subtree: true }); window.__top = (document.scrollingElement.scrollTop); return document.activeElement === e; })()`);
        if (!ok) { check(false, `${what}: the control is there and takes focus`, { sel }); return; }
        const g0 = await ev('window.__serverGets');
        await waitFor(`window.__serverGets >= ${g0 + 3}`, `${what}: 3 polls`, 25000);
        await ev(framesJs(5));
        const r = await ev(`(() => { const a = document.activeElement; return { same: !!a && a.__qa === 1 && a.isConnected, focus: a ? (a.id || a.className || a.tagName) : '', drawn: window.__drawn, top: document.scrollingElement.scrollTop, top0: window.__top }; })()`);
        await ev(`window.__mo.disconnect(); true`);
        console.log(`MEASURE ${what}: same node ${r.same}, focus ${r.focus}, list redrawn ${r.drawn} times in 3 polls`);
        check(r.same, `${what}: the focused control is kept across 3 polls`, r);
    };
    /** Focuses a control, changes the data (change: code run in the page), waits 2 polls: the change is on screen and focus is on the same control (drawn again or not): its id, or its action or class and words. */
    const newData = async (sel, what, change, shows) => {
        const key = await ev(`(() => { const e = ${sel}; if (!e) return null; e.focus(); const a = document.activeElement; return a === e ? (a.id ? '#' + a.id : (a.dataset.action || a.className) + '|' + a.textContent.trim().slice(0, 40)) : null; })()`);
        if (!key) { check(false, `${what}: the control is there and takes focus`, { sel }); return; }
        await ev(`(() => { const rows = window.__rows; ${change}; return true; })()`);
        const g0 = await ev('window.__serverGets');
        await waitFor(`window.__serverGets >= ${g0 + 2}`, `${what}: 2 polls`, 20000); await ev(framesJs(5));
        const r = await ev(`(() => { const a = document.activeElement; return { shows: !!(${shows}), focus: a && a !== document.body && document.querySelector('${VIEW}').contains(a) ? (a.id ? '#' + a.id : (a.dataset.action || a.className) + '|' + a.textContent.trim().slice(0, 40)) : String(a && (a.id || a.tagName)) }; })()`);
        console.log(`MEASURE ${what}: new data shown ${r.shows}, focus ${r.focus}`);
        check(r.shows, `${what}: a poll with new data draws it while focus is on the control`, r);
        check(r.focus === key, `${what}: focus stays on the same control`, { want: key, got: r.focus });
    };
    const polls = async (n, what) => { const g0 = await ev('window.__serverGets'); await waitFor(`window.__serverGets >= ${g0 + n}`, `${what}: ${n} polls`, 20000); await ev(framesJs(5)); };
    const later = ms => ev(`(() => { window.__realNow ||= Date.now; Date.now = () => window.__realNow.call(Date) + ${ms}; return true; })()`); // the page's clock moved on
    const ACCESS = `document.querySelector('${VIEW} .cs-col-access select')`;
    try {
        await Promise.all([Page.enable(), Network.enable()]); await Network.setBypassServiceWorker({ bypass: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD_FETCH });
        for (const mode of ['hub', 'local']) {
            cloud = mode === 'hub';
            await Fetch.disable();
            if (cloud) await Fetch.enable({ patterns: [{ urlPattern: `${BASE}/*`, resourceType: 'Document', requestStage: 'Response' }, { urlPattern: `${BASE}/auth/session`, requestStage: 'Request' }] });
            for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
                const tag = `${mode} ${w}`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
                await ev(`sessionStorage.setItem('qa-cloud', '${cloud ? 1 : 0}'); true`);
                const loaded = Page.loadEventFired(); await Page.navigate({ url: BASE + '/servers' }); await loaded; await install();
                await waitFor(`document.querySelectorAll('${VIEW} .dt-row, ${VIEW} tr.cs-row').length >= 8`, `${tag}: the computers`, 20000, `document.querySelector('${VIEW}')?.innerText.slice(0, 300)`);
                await waitFor(`window.__serverGets >= 2`, `${tag}: the first poll`, 15000);
                if (cloud && !mobile) await across3(`document.querySelector('${VIEW} .cs-col-access select')`, `${tag} Hub access dropdown`);
                await across3(cloud ? `document.getElementById('cs-enroll-toggle')` : `document.querySelector('${VIEW} [data-action="add"]')`, `${tag} ${cloud ? 'Add a computer' : 'Add computer'}`);
                { // nobody on the list: a poll that brings nothing new draws nothing
                    await ev(`document.activeElement?.blur(); window.__drawn = 0; window.__what = []; window.__mo.observe(document.querySelector('${VIEW}'), { childList: true, subtree: true }); true`);
                    const g0 = await ev('window.__serverGets'); await waitFor(`window.__serverGets >= ${g0 + 2}`, `${tag}: 2 polls`, 20000); await ev(framesJs(5));
                    const n = await ev(`(() => { const n = window.__drawn; window.__mo.disconnect(); return n; })()`);
                    console.log(`MEASURE ${tag} idle: list redrawn ${n} times in 2 polls ${JSON.stringify(await ev('window.__what'))}`);
                    check(n === 0, `${tag}: an idle poll with the same data draws nothing`, { drawn: n });
                }
                const dir = await ev(`!!document.querySelector('${VIEW} .dt-sortbar-dir')`);
                if (dir) await across3(`document.querySelector('${VIEW} .dt-sortbar-dir')`, `${tag} the sort direction (${await ev(`document.querySelector('${VIEW} .dt-sortbar-dir').textContent.trim()`)})`);
                else console.log(`MEASURE ${tag}: no sort bar at this width`);
                const nine = cloud ? `{ id: 'm8', label: 'Box 8', online: true, access_mode: 'follow', local_mode: 'launch', last_seen: new Date().toISOString() }` : `{ id: 'r8', label: 'Remote 8', url: 'https://10.0.0.10:8420', status: 'online' }`;
                if (cloud && !mobile) { // an open dropdown waits: nothing is drawn under the choice; leaving it draws the new data
                    await ev(`(() => { const s = document.querySelector('${VIEW} .cs-col-access select'); s.__qa = 2; s.focus(); s.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); window.__rows.push({ id: 'm9', label: 'Box 9', online: true, access_mode: 'follow', local_mode: 'launch', last_seen: new Date().toISOString() }); return true; })()`);
                    const g0 = await ev('window.__serverGets'); await waitFor(`window.__serverGets >= ${g0 + 2}`, `${tag}: 2 polls`, 20000); await ev(framesJs(5));
                    const held = await ev(`({ same: document.activeElement?.__qa === 2, shown: document.querySelector('${VIEW}').textContent.includes('Box 9') })`);
                    check(held.same && !held.shown, `${tag} open Hub access dropdown: kept while it is open`, held);
                    await ev(`document.activeElement.blur(); true`); await waitFor(`document.querySelector('${VIEW}').textContent.includes('Box 9')`, `${tag}: the new computer drawn once the dropdown is left`, 8000);
                    check(true, `${tag} open Hub access dropdown: the new data is drawn once it is left`);
                }
                if (cloud && !mobile) { // the dropdown closes on the choice it had: no change event (task #27169)
                    const box = n => `window.__rows.push({ id: 'm${n}', label: 'Box ${n}', online: true, access_mode: 'follow', local_mode: 'launch', last_seen: new Date().toISOString() })`;
                    const press = "s.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))", enter = "s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))";
                    const held = async (what, n) => { await polls(2, `${tag} ${what}`); const r = await ev(`({ shown: document.querySelector('${VIEW}').textContent.includes('Box ${n}'), focus: !!document.activeElement?.matches('.cs-col-access select') })`); check(!r.shown && r.focus, `${tag} ${what}: the polls wait, the list is not redrawn under the choice`, r); };
                    // pressed, closed by a mouse pick of the same choice (the page hears nothing), pressed again: open again (QA Reviewer 2 on 5345ba914e)
                    await ev(`(() => { const s = ${ACCESS}; s.focus(); ${press}; ${press}; ${box(10)}; return true; })()`);
                    await held('the dropdown pressed again after a pick of the same choice', 10);
                    // opened with Enter, the picking Enter taken by the native list, Enter again: open again
                    await ev(`(() => { const s = ${ACCESS}; ${enter}; ${enter}; return true; })()`);
                    await held('the dropdown opened again with Enter', 10);
                    await later(16000); await polls(2, `${tag} 16 s later`);
                    const mouse = await ev(`({ shown: document.querySelector('${VIEW}').textContent.includes('Box 10'), focus: !!document.activeElement?.matches('.cs-col-access select') })`);
                    await ev(`Date.now = window.__realNow; true`);
                    check(mouse.shown && mouse.focus, `${tag} the dropdown closed by a pick of the same choice (no event): the polls draw again once the 15 s are up, and focus stays on it`, mouse);
                    await ev(`document.activeElement?.blur(); true`);
                }
                if (!cloud) { // a computer's page, nothing else new: its trusted-device switch turns on (task #27169)
                    await ev(`(() => { window.__trust = false; document.activeElement?.blur(); document.querySelector('${VIEW} .dt-row[data-key="r0"] [data-action="open"]').click(); return true; })()`);
                    const SIGNED = `document.querySelector('${VIEW} .servers-page .signed-devices')?.dataset.signedDevices`;
                    await waitFor(`${SIGNED} === 'off'`, `${tag}: the computer's page says Off`, 8000, SIGNED);
                    await ev(`window.__trust = true; document.activeElement?.blur(); true`); await later(61000); await polls(3, `${tag} a minute later`);
                    const now = await ev(SIGNED);
                    await ev(`Date.now = window.__realNow; true`);
                    console.log(`MEASURE ${tag} a computer's page, the switch turned on, a minute later: ${now}`);
                    check(now === 'on', `${tag} a computer's page with nothing else new: the trusted-device switch is asked again and On is drawn`, { now });
                    await ev(`document.getElementById('servers-back').click(); true`);
                    await waitFor(`document.querySelectorAll('${VIEW} .dt-row').length >= 8`, `${tag}: back to the list`, 8000);
                }
                await newData(cloud ? `document.getElementById('cs-enroll-toggle')` : `document.querySelector('${VIEW} [data-action="add"]')`, `${tag} ${cloud ? 'Add a computer' : 'Add computer'}, a computer added`,
                    `rows.push(${nine})`, `document.querySelector('${VIEW}').textContent.includes('${cloud ? 'Box 8' : 'Remote 8'}')`);
                if (cloud) { // a computer's page has focus (the page itself) and the computer goes offline
                    await ev(`document.querySelector('${VIEW} [id="server-row-m0"] .cs-open').click(); true`);
                    await waitFor(`document.activeElement?.id === 'server-row-m0' && document.activeElement.matches('.cs-page')`, `${tag}: the computer's page has focus`, 8000);
                    await newData(`document.getElementById('server-row-m0')`, `${tag} a computer's page, the computer goes offline`, `rows[0].online = false`, `document.getElementById('server-row-m0').textContent.includes('Offline')`);
                }
            }
        }
        assert.deepEqual(problems, [], 'the Computers page keeps the control in use across its polls');
    } finally { await client.close(); }
    console.log('PASS the Computers page keeps the focused control and the open dropdown across its 5 s polls');
})().catch(e => { console.error(e); process.exit(1); });
