// Task #27505: a long press on a team's Tasks or Artifacts row, and on the shared data table's row (Needs you), at 390 selects it even when the browser runs the 450 ms long-press timer late. Under load (phone_lists under
// --stress on frontier) the timer ran 300 ms late or after the finger lifted, while the lift itself was handled at once, so a finger held 700 ms selected
// nothing. Here the page holds every 450 ms timer until after the lift: a 700 ms hold must still select the row (the lift is the long press), the lift's click must not
// open the row, and the late timer must not select a second time. Real tasks on the isolated server; the artifacts list stubbed in the page, as phone_lists does. Drives Chrome over CDP through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'lplate-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (m, path, body) => ev(`fetch('/api/board/${B}' + ${JSON.stringify(path)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
    const stubArtifacts = `(() => { const hex = n => n.toString(16).padStart(64, '0'), items = [1, 2, 3].map(i => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - i * 60000).toISOString(), source: 'upload', available: true, tags: [], produced_by: 'Boss', task_id: i, task_title: 'Task ' + i, uri: 'coral://artifacts/' + hex(i) }));
        const original = window.fetch; window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin); if ((opts.method || 'GET') === 'GET' && u.pathname === '/api/board/${B}/artifacts') return Promise.resolve(new Response(JSON.stringify({ project: '${B}', artifacts: items, has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })); return original(url, opts); }; })();`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator' });
        for (const t of ['Build the thing', 'Fix the bug', 'Write docs']) check((await api('POST', '/tasks', { subscriber_id: 'Operator', title: t, created_by: 'Operator', priority: 'medium', assigned_to: 'Boss' })).status < 300, 'made task ' + t);
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        for (const tab of ['tasks', 'artifacts']) {
        const P = `#team-panel-${tab}`, W = `390 ${tab}`;
        const stub = tab === 'artifacts' ? (await Page.addScriptToEvaluateOnNewDocument({ source: stubArtifacts })).identifier : null; // the list route stood in before the page's own scripts
        await Page.navigate({ url: BASE + '/team/' + B + '/' + tab }); await Page.loadEventFired(); await install(); await coralReady(ev);
        if (stub) await Page.removeScriptToEvaluateOnNewDocument({ identifier: stub });
        await waitFor(`document.querySelectorAll('${P} .ir-row').length >= 3`, W + ': the rows', 15000);
        await ev(framesJs(6));
        // the loaded browser: a 450 ms timer is held and runs only when the test says so, after the lift (frontier ran it up to 300 ms late, or after the lift)
        await ev(`(() => { const ST = window.__lpST = window.setTimeout, CT = window.__lpCT = window.clearTimeout, held = window.__lpHeld = new Map(); let n = 0;
            window.setTimeout = function (f, d, ...a) { if (d !== 450) return ST.call(window, f, d, ...a); const id = 'lp' + (++n); held.set(id, () => f(...a)); return id; };
            window.clearTimeout = function (id) { if (held.delete(id)) return; return CT.call(window, id); };
            window.__lpRun = () => { const fs = [...held.values()]; held.clear(); fs.forEach(f => f()); return fs.length; }; return true; })()`);
        const at = await ev(`(() => { const r = document.querySelector('${P} .ir-row .ir-name').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        const tt = type => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y: at.y, id: 1 }] });
        await tt('touchStart'); await new Promise(r => setTimeout(r, 700)); await tt('touchEnd'); // sleep-ok: a long press is a held finger
        const selected = await waitFor(`/1 selected/.test(document.querySelector('${P}')?.textContent || '')`, 'a long press selects the row', 3000).then(() => true, () => false);
        check(selected, W + ': a finger held 700 ms selects the row although the 450 ms timer has not run (no "1 selected" bar)');
        await ev(framesJs(6));
        const after = await ev(`(() => ({ rows: document.querySelectorAll('${P} .ir-row').length, path: location.pathname, text: (document.querySelector('${P}')?.textContent || '').match(/\\d+ selected/)?.[0] || '' }))()`);
        check(after.rows >= 3 && new RegExp('/' + tab + '$').test(after.path), W + ': the lift that ends the long press does not open the row: ' + JSON.stringify(after));
        const ran = await ev('window.__lpRun()'); // the late timer runs now: it must not select again
        await ev(framesJs(4));
        const later = await ev(`(document.querySelector('${P}')?.textContent || '').match(/\\d+ selected/)?.[0] || ''`);
        check(!selected || later === '1 selected', W + ': the late timer does not select again or clear the row: ' + JSON.stringify({ later, ran }));
        await ev(`window.setTimeout = window.__lpST; window.clearTimeout = window.__lpCT; true`);
        }
        // The shared data table's long press (data_table.js: the Needs you list on a phone): a fixture table with selectable.longPress, the same late timer
        const MOD = `(window.__coralStatic || '/static/')`;
        await ev(`(async () => { const DT = await import(${MOD} + 'data_table.js'); document.getElementById('dt-lp')?.remove();
            const host = document.createElement('div'); host.id = 'dt-lp'; host.style.cssText = 'position:fixed;inset:300px 10px 10px 10px;overflow:auto;background:var(--bg-primary);z-index:2147483000'; document.body.append(host);
            window.__lpKeys = []; const t = DT.dataTable({ label: 'Fixture', columns: [{ key: 'name', label: 'Name', primary: true, field: 'name' }], rows: [{ id: 1, name: 'alpha' }, { id: 2, name: 'bravo' }, { id: 3, name: 'charlie' }], rowKey: r => 'r' + r.id, rowName: r => r.name,
                open: () => { window.__lpOpened = (window.__lpOpened || 0) + 1; }, selectable: { contextKey: 'lp', longPress: true, onChange: keys => { window.__lpKeys = [...keys]; }, actions: [] } });
            host.append(t.el); return true; })()`);
        await ev(framesJs(4));
        await ev(`(() => { const ST = window.__lpST = window.setTimeout, CT = window.__lpCT = window.clearTimeout, held = window.__lpHeld = new Map(); let n = 0;
            window.setTimeout = function (f, d, ...a) { if (d !== 450) return ST.call(window, f, d, ...a); const id = 'lp' + (++n); held.set(id, () => f(...a)); return id; };
            window.clearTimeout = function (id) { if (held.delete(id)) return; return CT.call(window, id); };
            window.__lpRun = () => { const fs = [...held.values()]; held.clear(); fs.forEach(f => f()); return fs.length; }; return true; })()`);
        const dp = await ev(`(() => { const row = [...document.querySelectorAll('#dt-lp tr')].find(r => r.getClientRects().length && r.textContent.includes('alpha')); if (!row) return null; const r = row.getBoundingClientRect(), p = { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height / 2) }; const hit = document.elementFromPoint(p.x, p.y); return { ...p, onRow: !!hit && hit.closest('tr') === row }; })()`);
        check(!!dp && dp.onRow, '390 data table: the press lands on the fixture row alpha: ' + JSON.stringify(dp));
        const dt = type => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: dp.x, y: dp.y, id: 1 }] });
        await dt('touchStart'); await new Promise(r => setTimeout(r, 700)); await dt('touchEnd'); // sleep-ok: a long press is a held finger
        const dsel = await waitFor(`window.__lpKeys.length === 1`, 'the data table long press', 3000).then(() => true, () => false);
        check(dsel, '390 data table: a finger held 700 ms selects the row although the 450 ms timer has not run: ' + JSON.stringify(await ev(`({ keys: window.__lpKeys, held: window.__lpHeld.size, checks: document.querySelectorAll('#dt-lp .dt-check input').length, hit: (e => e && (e.tagName + '.' + e.className + ' in ' + (e.closest('#dt-lp') ? 'table' : 'elsewhere')))(document.elementFromPoint(${dp.x}, ${dp.y})), rows: document.querySelectorAll('#dt-lp tbody tr').length })`)));
        await ev(framesJs(4));
        const dran = await ev('window.__lpRun()');
        await ev(framesJs(4));
        const dlater = await ev(`({ keys: window.__lpKeys, opened: window.__lpOpened || 0 })`);
        check(!dsel || (dlater.keys.length === 1 && !dlater.opened), '390 data table: the lift does not open the row and the late timer does not select again: ' + JSON.stringify({ ...dlater, ran: dran }));
        await ev(`window.setTimeout = window.__lpST; window.clearTimeout = window.__lpCT; document.getElementById('dt-lp')?.remove(); true`);
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('long_press_late_timer_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
