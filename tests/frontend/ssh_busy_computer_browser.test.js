// Task #26559 (the Operator's photo: a computer's Stop answered "something is already in progress for that server" in an error box, over "Nothing more was done. You can start again; a setup that
// already finished its e…" cut off at the edge). At 1280 and 390 px, against a fake hub answered in the page (no real computer, no ssh):
// 1. When the hub is doing something on that computer (a user's stuck start, v2.1.46), Start Coral says what (Starting Coral on this computer since HH:MM) in a status line, with Watch it, Cancel it and Close (44 px on a phone); no
//    error box, no bare 409 text.
// 2. Watch it shows that plan's steps and keeps watching it.
// 3. Cancel it cancels that plan, then makes this action's plan (the Connect step follows).
// 4. A failure is never cut off: every line of the failed view wraps inside the page, at its full text.
// Screenshots with CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const LONG = 'The new release could not be started on that computer: its start command ended with code 9, and the old release was stopped first, so that computer runs no Coral until you start it again or choose Upgrade here once more.';
const HUB = `(() => {
  const row = { id: 'ssh-box', label: 'Build box', url: 'ssh://user@box.example.com:22', status: 'unreachable', transport: 'ssh', ssh_target: 'user@box.example.com:22', allow_private: false, created_at: '2026-10-30T10:00:00Z', last_seen: null, last_error: null };
  const steps = s => [['connect', 'Connect over SSH and check the host key'], ['identity', 'Check it is the computer that was set up'], ['install', 'Download, verify and install this hub\\'s release']].map(([n, t]) => ({ name: n, title: t, state: (s || {})[n] || 'pending', detail: '' }));
  const world = { servers: [row], busy: true, failPlan: false, deleted: [], plans: [] };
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
      if (world.failPlan) return json({ error: ${JSON.stringify(LONG)} }, 400);
      if (world.busy) return json({ error: 'Coral is already doing something on this computer.', code: 'in_progress', plan: 'p9', kind: 'start', phase: 'running', started: '2026-12-14T10:41:00Z' }, 409);
      return json({ plan: 'p2', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: body.action, phase: 'planned', steps: steps() }, 201); }
    if (method === 'DELETE') { world.deleted.push(u.split('/').pop()); world.busy = false; return json({ status: 'cancelled' }); }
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
            const cut = await ev(`(() => { const host = document.getElementById('servers-tab-body').getBoundingClientRect(); const right = Math.min(host.right, window.innerWidth) + 1;
                return [...document.querySelectorAll('.ssh-setup, .ssh-setup p, .ssh-setup .servers-form-error')].map(n => { const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
                    return { text: n.textContent.slice(0, 40), right: Math.round(r.right), limit: Math.round(right), over: n.scrollWidth > n.clientWidth + 1, nowrap: cs.whiteSpace === 'nowrap', ellipsis: cs.textOverflow === 'ellipsis', lines: Math.round(r.height / parseFloat(cs.lineHeight || 20)) }; })
                    .filter(x => x.right > x.limit || x.over || x.nowrap || x.ellipsis).concat(document.documentElement.scrollWidth > window.innerWidth + 1 ? [{ page: document.documentElement.scrollWidth }] : []); })()`);
            assert.deepEqual(cut, [], `${label}: every line of the failure wraps inside the page`);
            assert.equal(await ev(`document.querySelector('.ssh-setup .servers-form-error').textContent`), LONG, `${label}: the whole failure text`);
            await openDetails(label, /^Nothing more was done\. You can start again; a setup that already finished its earlier steps skips them\.$/);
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

        }
        console.log('PASS the computer says what it is doing, with Watch it and Cancel it; a failure wraps in full; 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
