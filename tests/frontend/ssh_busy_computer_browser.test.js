// Task #26559 (the Operator's photo: a computer's Stop answered "something is already in progress for that server" in an error box, over "Nothing more was done. You can start again; a setup that
// already finished its e…" cut off at the edge). At 1280 and 390 px, against a fake hub answered in the page (no real computer, no ssh):
// 1. When the hub is doing something on that computer (a user's stuck start, v2.1.46), Start Coral says what (Starting Coral on this computer since HH:MM) in a status line, with Watch it, Cancel it and Close (44 px on a phone); no
//    error box, no bare 409 text.
// 2. Watch it shows that plan's steps and keeps watching it.
// 3. Cancel it cancels that plan, then makes this action's plan (the Connect step follows).
// 4. A failure is never cut off: every line of the failed view wraps inside the page, at its full text.
// 5. Task #26574: when the hub is already doing 4 things on other computers, Start Coral lists each (what, which computer, since when) with Watch and Cancel,
//    not "finish or cancel a setup in progress first"; Cancel on one cancels it and goes on with this Start (the Connect step follows); Watch shows its steps.
// Screenshots with CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const LONG = 'The new release could not be started on that computer: its start command ended with code 9, and the old release was stopped first, so that computer runs no Coral until you start it again or choose Upgrade here once more.';
const HUB = `(() => {
  const row = { id: 'ssh-box', label: 'Build box', url: 'ssh://user@box.example.com:22', status: 'unreachable', transport: 'ssh', ssh_target: 'user@box.example.com:22', allow_private: false, created_at: '2026-10-30T10:00:00Z', last_seen: null, last_error: null };
  const steps = s => [['connect', 'Connect over SSH and check the host key'], ['identity', 'Check it is the computer that was set up'], ['install', 'Download, verify and install this hub\\'s release']].map(([n, t]) => ({ name: n, title: t, state: (s || {})[n] || 'pending', detail: '' }));
  const world = { servers: [row], busy: true, failPlan: false, full: false, deleted: [], plans: [] };
  const others = [['pa', 'setup', 'web-1', 'Web 1'], ['pb', 'upgrade', 'ssh-db', 'Database'], ['pc', 'start', 'ssh-ci', 'CI runner'], ['pd', 'remove', 'ssh-old', 'Old box']]
    .map(([plan, kind, server_id, label], i) => ({ plan, kind, server_id, label, phase: 'running', started: '2026-12-14T10:4' + i + ':00Z' }));
  window.__hub = world;
  const real = window.fetch.bind(window);
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init = {}) => {
    const u = String(url), method = (init && init.method) || 'GET', body = init && init.body ? JSON.parse(init.body) : null;
    if (u === '/api/servers' && method === 'GET') return json(world.servers);
    if (!u.startsWith('/api/servers/provision')) return real(url, init);
    if (u === '/api/servers/provision' && method === 'GET') return json({ plans: [] });
    if (u.endsWith('/options')) return json({ hosts: [], acceptance_label: 'hub-owner@my-mac', records_acceptance: true });
    if (u.endsWith('/plan')) { world.plans.push(body);
      if (world.full) return json({ error: 'Coral is already doing 4 things on other computers. Watch or cancel one, or wait for one to finish.', code: 'setup_in_progress', plans: others }, 429);
      if (world.failPlan) return json({ error: ${JSON.stringify(LONG)} }, 400);
      if (world.busy) return json({ error: 'Coral is already doing something on this computer.', code: 'in_progress', plan: 'p9', kind: 'start', phase: 'running', started: '2026-12-14T10:41:00Z' }, 409);
      return json({ plan: 'p2', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: body.action, phase: 'planned', steps: steps() }, 201); }
    if (method === 'DELETE') { world.deleted.push(u.split('/').pop()); world.busy = false; world.full = false; return json({ status: 'cancelled' }); }
    if (u.endsWith('/pb') && method === 'GET') return json({ plan: 'pb', target: 'user@db.example.com:22', server_id: 'ssh-db', label: 'Database', kind: 'upgrade', phase: 'running', steps: steps({ connect: 'ok', identity: 'running' }) });
    if (u.endsWith('/p9') && method === 'GET') return json({ plan: 'p9', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: 'start', phase: 'running', steps: steps({ connect: 'ok', identity: 'ok', install: 'running' }) });
    return json({ error: 'no such setup' }, 404);
  };
  return true;
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    const shot = require('./helpers/browser_shot')(Page);
    const btn = label => `[...document.querySelectorAll('#servers-tab-body button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    const press = action => async () => {
        await waitFor(`!!document.querySelector('[data-action="${action}"]')`, 'the computer page', 8000);
        await ev(`document.querySelector('[data-action="${action}"]').click(); true`);
    };
    const openStop = press('ssh-stop'), openStart = press('ssh-start');
    // The least text that works (Operator 2026-12-14): the help is behind Details, closed at first, a 44 px target on a phone; opened, its full sentence shows and wraps inside the page.
    const openDetails = async (label, said) => {
        const d = await ev(`(() => { const d = document.querySelector('.ssh-setup details.ssh-details'); if (!d) return null; const r = d.querySelector('summary').getBoundingClientRect();
            return { open: d.open, summary: d.querySelector('summary').textContent, h: Math.round(r.height), w: Math.round(r.width) }; })()`);
        assert.ok(d, `${label}: a Details expander`);
        assert.deepEqual([d.open, d.summary], [false, 'Details'], `${label}: Details starts closed: ${JSON.stringify(d)}`);
        if (label === '390') assert.ok(d.h >= 44 && d.w >= 44, `${label}: Details is a 44 px target: ${JSON.stringify(d)}`);
        await ev(`document.querySelector('.ssh-setup details.ssh-details summary').click(); true`);
        const help = await ev(`(() => { const p = document.querySelector('.ssh-setup details.ssh-details p'), r = p.getBoundingClientRect(); return { text: p.textContent, shown: r.height > 0, inside: r.right <= Math.min(document.getElementById('servers-tab-body').getBoundingClientRect().right, window.innerWidth) + 1 }; })()`);
        assert.match(help.text, said, `${label}: the full help text`);
        assert.deepEqual([help.shown, help.inside], [true, true], `${label}: opened, it shows inside the page: ${JSON.stringify(help)}`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(HUB);
            await ev(`(async () => { const S = (n) => import((window.__coralStatic || '/static/') + n); const st = (await S('state.js')).state; st.hub = true; st.servers = [{ id: 'ssh-box', label: 'Build box', status: 'unreachable' }];
                (await S('servers_tab.js')).updateServersTabVisibility(); window.switchNavTab('servers'); return true; })()`);
            await waitFor(`!!document.getElementById('server-row-ssh-box')`, 'the computer row', 10000);
            await ev(`document.getElementById('server-row-ssh-box').querySelector('[data-action="open"]').click(); true`);

            // 4 (checked first). a failure is never cut off
            await ev(`window.__hub.failPlan = true; true`);
            await openStop();
            await waitFor(`!!document.querySelector('.ssh-setup .servers-form-error')`, `${label}: the failure`, 8000);
            // The failure is a one-line summary with the whole text behind Details (7e112138e7, "Explain SSH failures", the Operator's least-text rule): opened, the whole text shows and wraps inside the page.
            const said = (t) => new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
            await openDetails(label, said(LONG));
            const cut = await ev(`(() => { const host = document.getElementById('servers-tab-body').getBoundingClientRect(); const right = Math.min(host.right, window.innerWidth) + 1;
                return [...document.querySelectorAll('.ssh-setup, .ssh-setup p, .ssh-setup .servers-form-error')].map(n => { const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
                    return { text: n.textContent.slice(0, 40), right: Math.round(r.right), limit: Math.round(right), over: n.scrollWidth > n.clientWidth + 1, nowrap: cs.whiteSpace === 'nowrap', ellipsis: cs.textOverflow === 'ellipsis', lines: Math.round(r.height / parseFloat(cs.lineHeight || 20)) }; })
                    .filter(x => x.right > x.limit || x.over || x.nowrap || x.ellipsis).concat(document.documentElement.scrollWidth > window.innerWidth + 1 ? [{ page: document.documentElement.scrollWidth }] : []); })()`);
            assert.deepEqual(cut, [], `${label}: every line of the failure wraps inside the page`);
            assert.equal(await ev(`document.querySelector('.ssh-setup .servers-form-error').textContent`), 'Stop Coral did not finish.', `${label}: the summary line`);
            assert.deepEqual(await ev(`[...document.querySelectorAll('.ssh-setup details.ssh-details p')].map(p => p.textContent)`), [LONG, 'Nothing more was done. You can start again; a setup that already finished its earlier steps skips them.'], `${label}: the whole failure text, then what was left`);
            await shot(`ssh-failed-${label}`);
            await ev(`window.__hub.failPlan = false; document.querySelector('[data-action="ssh-back"]').click(); true`);

            // 1. busy: what, since when, Watch it / Cancel it / Close; no error box
            await openStart();
            await waitFor(`!!document.querySelector('.ssh-busy') || !!document.querySelector('.ssh-setup .servers-form-error')`, `${label}: the answer to Start Coral`, 8000);
            const busy = await ev(`(() => { const b = document.querySelector('.ssh-busy'); const t = document.querySelector('.ssh-setup').textContent;
                return { line: b ? b.textContent : '', role: b ? b.getAttribute('role') : '', alert: !!document.querySelector('.ssh-setup [role="alert"]'), bare: /already in progress for that server/.test(t), nothingMore: /Nothing more was done/.test(t) }; })()`);
            assert.match(busy.line, /^Starting Coral on this computer since \d{1,2}:\d{2}( ?[AP]M)?\.$/, `${label}: says what the hub is doing there, and since when: ${JSON.stringify(busy)}`);
            assert.deepEqual([busy.role, busy.alert, busy.bare, busy.nothingMore], ['status', false, false, false], `${label}: a status, not an error: ${JSON.stringify(busy)}`);
            const sizes = await ev(`['Watch it', 'Cancel it', 'Close'].map(l => { const b = ${btn('X').replace('"X"', 'l')}; if (!b) return null; const r = b.getBoundingClientRect(); return { l, h: Math.round(r.height), w: Math.round(r.width) }; })`);
            assert.ok(sizes.every(Boolean), `${label}: Watch it, Cancel it and Close: ${JSON.stringify(sizes)}`);
            if (mobile) assert.ok(sizes.every(b => b.h >= 44 && b.w >= 44), `${label}: 44 px targets: ${JSON.stringify(sizes)}`);
            await openDetails(label, /^One thing runs on a computer at a time\./);
            await shot(`ssh-busy-${label}`);

            // 2. Watch it: that plan's steps, live
            await ev(`${btn('Watch it')}.click(); true`);
            await waitFor(`document.querySelectorAll('.ssh-step').length === 3 && !!document.querySelector('.ssh-progress[aria-live="polite"]')`, `${label}: the start's steps`, 8000);
            assert.equal(await ev(`/Start Coral on that computer/.test(document.querySelector('.ssh-setup h4').textContent)`), true, `${label}: it is the start that is shown`);

            // 3. Cancel it: the running start is cancelled, then this Start's own plan is made
            await ev(`document.querySelector('[data-action="ssh-back"]').click(); true`);
            await openStart();
            await waitFor(`!!${btn('Cancel it')}`, `${label}: busy again`, 8000);
            await ev(`${btn('Cancel it')}.click(); true`);
            await waitFor(`!!${btn('Connect')}`, `${label}: Start's plan after the cancel`, 8000);
            assert.deepEqual(await ev(`window.__hub.deleted`), ['p9'], `${label}: the start was cancelled`);
            await ev(`window.__hub.busy = true; window.__hub.deleted = []; true`);

            // 5. the hub is doing 4 things on other computers: each named, with Watch and Cancel
            await ev(`document.querySelector('[data-action="ssh-back"]').click(); window.__hub.busy = false; window.__hub.full = true; true`);
            await openStart();
            await waitFor(`!!document.querySelector('.ssh-full-row') || !!document.querySelector('.ssh-setup .servers-form-error')`, `${label}: the answer at the limit`, 8000);
            const full = await ev(`(() => { const l = document.querySelector('.ssh-setup .ssh-busy'); const t = document.querySelector('.ssh-setup').textContent;
                return { line: l ? l.textContent : '', role: l ? l.getAttribute('role') : '', alert: !!document.querySelector('.ssh-setup [role="alert"]'), old: /finish or cancel a setup in progress first/.test(t),
                    rows: [...document.querySelectorAll('.ssh-full-row')].map(r => ({ what: r.querySelector('.ssh-full-what').textContent, buttons: [...r.querySelectorAll('button')].map(b => { const x = b.getBoundingClientRect(); return { l: b.textContent, h: Math.round(x.height), w: Math.round(x.width), name: b.getAttribute('aria-label') }; }) })) }; })()`);
            assert.equal(full.line, 'Coral is already doing 4 things on other computers.', `${label}: one line says why: ${JSON.stringify(full)}`);
            assert.deepEqual([full.role, full.alert, full.old], ['status', false, false], `${label}: a status, not the old error: ${JSON.stringify(full)}`);
            assert.deepEqual(full.rows.map(r => r.what.replace(/ since \d{1,2}:\d{2}( ?[AP]M)?$/, '')), ['Setting up Web 1', 'Upgrading Coral on Database', 'Starting Coral on CI runner', 'Removing Coral from Old box'], `${label}: each action named, oldest first: ${JSON.stringify(full.rows)}`);
            assert.ok(full.rows.every(r => / since \d{1,2}:\d{2}( ?[AP]M)?$/.test(r.what)), `${label}: since when: ${JSON.stringify(full.rows)}`);
            for (const r of full.rows) {
                assert.deepEqual(r.buttons.map(b => b.l), ['Watch', 'Cancel'], `${label}: Watch and Cancel on each: ${JSON.stringify(r)}`);
                assert.ok(r.buttons.every(b => b.name && b.name.includes(r.what.split(' since ')[0])), `${label}: each button names its action for a screen reader: ${JSON.stringify(r)}`);
                if (mobile) assert.ok(r.buttons.every(b => b.h >= 44 && b.w >= 44), `${label}: 44 px targets: ${JSON.stringify(r)}`);
            }
            assert.ok(!!(await ev(`!!${btn('Try again')} && !!${btn('Close')}`)), `${label}: Try again and Close`);
            const fit = await ev(`[...document.querySelectorAll('.ssh-full-row, .ssh-full-row *')].filter(n => n.getBoundingClientRect().right > Math.min(document.getElementById('servers-tab-body').getBoundingClientRect().right, window.innerWidth) + 1).length + (document.documentElement.scrollWidth > window.innerWidth + 1 ? 1 : 0)`);
            assert.equal(fit, 0, `${label}: every row fits inside the page`);
            await openDetails(label, /^Up to 4 things run at once across your computers\./);
            await shot(`ssh-full-${label}`);
            // Watch: that action's steps
            await ev(`document.querySelectorAll('.ssh-full-row')[1].querySelectorAll('button')[0].click(); true`);
            await waitFor(`document.querySelectorAll('.ssh-step').length === 3 && !!document.querySelector('.ssh-on')`, `${label}: the upgrade's steps`, 8000);
            assert.equal(await ev(`document.querySelector('.ssh-on').textContent`), 'On Database.', `${label}: another computer's action names that computer`);
            assert.equal(await ev(`/Upgrade/.test(document.querySelector('.ssh-setup h4').textContent)`), true, `${label}: it is the upgrade that is shown`);
            // Cancel: that action is cancelled, then this Start's own plan is made
            await ev(`document.querySelector('[data-action="ssh-back"]').click(); true`);
            await openStart();
            await waitFor(`document.querySelectorAll('.ssh-full-row').length === 4`, `${label}: at the limit again`, 8000);
            await ev(`document.querySelectorAll('.ssh-full-row')[2].querySelectorAll('button')[1].click(); true`);
            await waitFor(`!!${btn('Connect')}`, `${label}: Start's plan after the cancel`, 8000);
            assert.deepEqual(await ev(`window.__hub.deleted`), ['pc'], `${label}: that action was cancelled`);
            await ev(`window.__hub.busy = true; window.__hub.full = false; window.__hub.deleted = []; true`);

        }
        console.log('PASS the computer says what it is doing, with Watch it and Cancel it; at the limit each action is named with Watch and Cancel; a failure wraps in full; 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
