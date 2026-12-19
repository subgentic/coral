// Task #25884: the one-agent Coral Live button and page, built from the Operator-approved mock of task #25840 with Security's conditions (board message #328108).
// Every state at 1280 and 390, against a FAKE server answered in the page (never the real Hub, ~/.coral or :8420): the header's Go live / Live / Stop sharing / Live paused, the page as it opens
// (link made, the Hub's list read, kept names offered), the preview and the box, Go live, a person added and confirmed, Pause and confirm again, Stop with no confirm, the Needs you row, the Hub
// down or refusing (never looks live), the list changing on the Hub before Go live, a Hub that cannot make the link (paste step), not at this computer, no Hub connection (no Go live at all), and emails as text only.
// Task #26582 (the Operator: "Go live notifications is still showing on remote Coral servers connected to self hosted local", over a photo of "Go live works only at the computer this agent runs on."):
// an agent on another computer, through the self-hosted hub or through Coral Hub, with this computer linked to a Hub or not, shows NOTHING of Go live: no button, no line. Only a link that is live there
// shows Live and Stop.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;

const FAKE = `(() => {
    const H = window.__lh = { links: [], viewers: [], kept: ['ana@example.com'], calls: [], hub: true, hubDown: false, createRefuse: '', seq: 0 };
    const now = () => new Date().toISOString();
    const linkView = l => ({ ...l, agents: [{ key: 'Lead Developer', role: 'Lead Developer', status: 'working', chat: false, in_view: true, draft_chat: false }],
        viewers: (l.state === 'live' || l.state === 'paused') ? (H.hubDown ? { count: 0, read: false } : { count: H.viewers.length, read: true }) : undefined });
    const vv = () => ({ viewers: H.viewers, count: H.viewers.length, max: 25, kept: H.kept.filter(e => !H.viewers.some(v => v.email === e)), kept_where: "On this computer, in Coral's data folder (live_kept_viewers.json)." });
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
    const err = (status, error) => json({ error }, status);
    const prev = window.fetch;
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin); const raw = url.pathname; const at = raw.indexOf('/api/live/'); const p = at > 0 ? raw.slice(at) : raw; const m = (o.method || 'GET').toUpperCase();
        if (!p.startsWith('/api/live/') && p !== '/api/cloud/links') return prev(u, o);
        const body = o.body ? JSON.parse(o.body) : null;
        const far = at > 0 || url.origin !== location.origin; H.calls.push(m + ' ' + p); if (far) (H.remote = H.remote || []).push(m + ' ' + url.origin + raw);
        if (far && H.hubMissing) return err(404, 'not_found');
        if (p === '/api/live/links/stop-targets') return far ? json({ links: H.links.filter(l => l.state === 'live' || l.state === 'paused').map(l => ({ id: l.id, team: l.team, agent_key: l.draft.agent_key, state: l.state })) }) : err(404, 'not_found');
        if (p === '/api/cloud/links') return json({ links: H.hub ? [{ link_id: 'lnk-0123abcd', state: 'active', label: 'Coral Hub (app.coralhub.dev)' }] : [] });
        if (p === '/api/live/links' && m === 'GET') return json({ links: H.links.map(linkView), team_open: false });
        if (p === '/api/live/links' && m === 'POST') {
            H.created = body;
            if (H.createRefuse && !body.hub_link) return err(H.createRefuse === 'try_later' ? 503 : 409, H.createRefuse); // the server makes the id; only that create is refused
            const l = { id: 'lv' + (++H.seq), team: body.team, hub: body.hub_link || 'srv-' + H.seq, state: 'draft', paused_reason: '', created_by: 'Operator', expires_in: 'none', delay_s: 30, period_days: 7,
                draft: { agent_key: body.agent_key, chat_key: '', period_days: 7, expires_in: 'none', delay_s: 30 }, via: { id: 'lnk-0123abcd', name: 'Coral Hub (app.coralhub.dev)', active: true } };
            H.links.push(l); return json(linkView(l));
        }
        const mm = p.match(/^\\/api\\/live\\/links\\/([^/]+)(\\/.*)?$/); const l = mm && H.links.find(x => x.id === mm[1]); const tail = mm?.[2] || '';
        if (!l) return err(404, 'not_found');
        if (tail === '/views') { H.views = body; l.draft.period_days = body.period_days; return json(linkView(l)); }
        if (tail === '/viewers' && m === 'GET') return H.hubDown ? err(502, 'hub_unavailable') : json(vv());
        if (tail === '/viewers' && m === 'POST') {
            if (H.hubDown) return err(502, 'hub_unavailable');
            const e = String(body.email).trim().toLowerCase(); if (!/^[^@\\s]+@[^@\\s]+$/.test(e)) return err(400, 'bad_viewer');
            H.viewers.push({ id: 'v' + (++H.seq), email: e, added_by: 'computer' }); return json(vv());
        }
        const rm = tail.match(/^\\/viewers\\/([^/]+)\\/remove$/); if (rm) { H.viewers = H.viewers.filter(v => v.id !== decodeURIComponent(rm[1])); return json(vv()); }
        if (tail === '/preview') return json({ hash: 'h-' + H.seq, frame: { v: 1, seq: 1, agents: [{ role: 'Lead Developer', status: 'working', task: 'Export times out over 500 lines' }], posts: [] } });
        if (tail === '/go-live' || tail === '/resume' || tail === '/reconfirm') {
            H[tail.slice(1)] = body;
            if (H.hubDown) return err(502, 'hub_unavailable');
            const t = new Date(Date.now() - 1000).toISOString();
            Object.assign(l, { state: 'live', paused_reason: '', live_since: l.live_since || t, confirmed_at: t, reconfirm_due: new Date(Date.now() + 6 * 86400000).toISOString(), last_viewed_age_s: 120 });
            return json(linkView(l));
        }
        if (tail === '/pause') { Object.assign(l, { state: 'paused', paused_reason: 'owner' }); return json(linkView(l)); }
        if (tail === '/stop') { Object.assign(l, { state: 'stopped' }); return json(linkView(l)); }
        return err(404, 'not_found');
    };
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    const shot = async name => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', captureBeyondViewport: false })).data, 'base64')); };
    const text = sel => ev(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); return n ? n.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
    const click = async sel => { await waitFor(`!!document.querySelector(${JSON.stringify(sel)}) && !document.querySelector(${JSON.stringify(sel)}).disabled`, `enabled ${sel}`); await ev(`document.querySelector(${JSON.stringify(sel)}).click(); true`); };
    const fill = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); return true; })()`);
    // The Live entry as an icon (task #27994): its tag, name, title, the icon and its centre (hollow off, filled live, bars paused), and its box the size of a neighbouring header icon button.
    const liveIcon = sel => `(() => { const n = document.querySelector('#agent-live-slot ${sel}'); if (!n) return null; const r = n.getBoundingClientRect();
        const near = [...document.querySelectorAll('.terminal-header-actions .terminal-header-btn.btn-icon')].find(b => !b.closest('#agent-live-slot') && b.getClientRects().length > 0);
        const nr = near?.getBoundingClientRect(); const c = n.querySelector('svg .agent-live-icon-centre');
        return { tag: n.tagName, label: n.getAttribute('aria-label'), title: n.title, svg: !!n.querySelector('svg'), centre: n.querySelector('.agent-live-icon-pause') ? 'pause' : c ? (c.getAttribute('fill') === 'none' ? 'none' : 'filled') : null,
            sameAsNeighbour: !!nr && Math.abs(nr.width - r.width) <= 1 && Math.abs(nr.height - r.height) <= 1, quiet: n.classList.contains('btn-quiet') && n.classList.contains('btn-icon') }; })()`;
    const noEmailOutsidePage = async label => {
        const out = await ev(`(() => { const page = document.querySelector('dialog.alp'); const outside = [...document.body.querySelectorAll('*')].filter(n => !page || !page.contains(n)).filter(n => n.children.length === 0 && /@example\\.com/.test(n.textContent)); const attrs = [...document.querySelectorAll('[title],[aria-label]')].filter(n => /@example\.com/.test((n.title || '') + (n.getAttribute('aria-label') || ''))); return { outside: outside.map(n => n.textContent), attrs: attrs.length, title: /@/.test(document.title) }; })()`);
        assert.deepEqual(out, { outside: [], attrs: 0, title: false }, `${label}: no email outside the Live page, in a title or an aria-label`);
    };
    // Task #26421: the phone's two-row viewer header keeps Go live (or Live + Stop sharing) as its own item; at 390, 360 and 200% text every item stays inside the phone, none overlaps.
    const headerFits = async label => {
        const m = await ev(`(() => { const h = document.querySelector('#live-session-view .terminal-header'); const vis = e => e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 1;
            const box = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
            const items = [['identity', h.querySelector('.terminal-header-left')]].concat([...h.querySelectorAll('.terminal-header-actions > *')].map(e => [e.id || e.className, e])).filter(([, e]) => vis(e)).map(([n, e]) => [n, box(e)]);
            return { items, live: vis(document.getElementById('agent-live-slot')), sideways: document.documentElement.scrollWidth - innerWidth, w: innerWidth }; })()`);
        assert.ok(m.live, `${label}: the Live item is in the header`);
        assert.ok(m.sideways <= 0 && m.items.every(([, b]) => b.l >= 0 && b.r <= m.w), `${label}: every header item inside the phone: ${JSON.stringify(m)}`);
        const over = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
        for (let i = 0; i < m.items.length; i++) for (let j = i + 1; j < m.items.length; j++) assert.ok(!over(m.items[i][1], m.items[j][1]), `${label}: ${m.items[i][0]} and ${m.items[j][0]} overlap: ${JSON.stringify(m.items)}`);
    };
    const phoneSizes = async label => {
        for (const [w, fs] of [[390, 16], [360, 16], [360, 32]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: false });
            await ev(`document.documentElement.style.fontSize = '${fs}px'; true`);
            await waitFor(`innerWidth === ${w} && getComputedStyle(document.documentElement).fontSize === '${fs}px'`, `${label}: the page at ${w}@${fs}`); // reading the boxes below lays the header out at this size
            await headerFits(`${label} ${w}@${fs}`);
        }
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
        await ev(`document.documentElement.style.fontSize = ''; true`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            const theme = width === 1280 ? 'dark' : 'light';
            const tag = `${width}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await setTheme(ev, theme);
            await ev(FAKE);
            await ev(`(async () => {
                const root = window.__coralStatic || '/static/';
                window.__rs = (await import(root + 'state.js')).state;
                window.__rh = await import(root + 'header_context.js');
                window.__le = await import(root + 'agent_live_entry.js');
                const agent = window.__m.add('Lead Developer', 'LD', 2, { session_id: 'live-sid', board_project: 'billing-team', board_subscriber_id: 'Lead Developer' });
                window.__rs.liveSessions = [window.__m.entry(agent)];
                await window.selectLiveSession('Lead Developer', 'claude', 'live-sid', 'local');
                window.toggleAgenticPanel?.(false);
                window.__rh.updateHeaderContext(window.__rs.currentSession);
            })()`);

            // 1. The header, not live: Go live, in view without opening a menu. Task #27994 (the Operator: "Go live should probably just be an icon here"): an icon button the size and style of
            // its neighbours, its name in its aria-label and title, no words on it.
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-go')`, 'Go live in the header');
            assert.equal(await text('#agent-live-slot'), '', `${tag}: no words on the Live entry`);
            assert.deepEqual(await ev(liveIcon('.agent-live-go')), { tag: 'BUTTON', label: 'Go live: share a read-only view of Lead Developer', title: 'Go live', svg: true, centre: 'none', sameAsNeighbour: true, quiet: true }, `${tag}: Go live is an icon like its neighbours`);
            const box = await ev(`(() => { const r = document.querySelector('.agent-live-go').getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right, top: !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.agent-live-go') }; })()`);
            assert.ok(box.w > 0 && box.right <= width && box.top, `${tag}: Go live is visible and reachable: ${JSON.stringify(box)}`);
            if (width === 390) assert.ok(box.h >= 44, `${tag}: a 44px target on a phone`);
            await shot(`live-1-header-off-${tag}`);
            if (width === 390) await phoneSizes('Go live');

            // 2. The page as it opens: the link is made here (a Coral-made id, scoped to this agent), the Hub's list is read, the kept name is offered with its own Add, nothing is ticked.
            await ev(`window.__lh.viewers = [{ id: 'v-m', email: 'maya@example.com', added_by: 'owner' }, { id: 'v-j', email: 'jonas@example.com', added_by: 'owner' }]; true`);
            await click('.agent-live-go');
            await waitFor(`document.querySelectorAll('dialog.alp .alp-vrow').length === 3`, 'two viewers and one kept name');
            const created = await ev(`window.__lh.created`);
            assert.equal(created.hub_link, undefined, 'no id sent: the server makes it and creates the link on the Hub (task #25891)');
            assert.deepEqual([created.team, created.agent_key], ['billing-team', 'Lead Developer'], 'scoped to this one agent');
            assert.ok((await ev(`window.__lh.calls`)).includes('GET /api/live/links/lv1/viewers'), 'the list is read from the Hub on open');
            assert.equal(await text('dialog.alp .alp-title'), 'Share a live view of this agent');
            assert.equal(await text('.alp-vrow-kept .alp-em'), 'ana@example.com', 'a name kept after Stop is offered in the same step');
            assert.match(await text('.alp-kept-where'), /kept on this computer, in Coral's data folder \(live_kept_viewers\.json\)/, 'says where kept names are stored');
            assert.equal(await ev(`window.__lh.viewers.some(v => v.email === 'ana@example.com')`), false, 'the kept name is not shared until added');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.alp-period option')].map(o => o.textContent)`), ['7 days', '3 days', '1 day'], '"Ask me again" starts at 7 days, which is the top; no never');
            assert.equal(await ev(`document.querySelector('.alp-read').disabled && document.querySelector('.alp-go').disabled`), true, 'box and Go live are off before the preview is read');
            assert.match(await text('.alp-pv'), /Load preview/);
            await noEmailOutsidePage(`${tag} open`);
            await shot(`live-2-open-${tag}`);

            // 3. The preview is what the frame holds: role, status and task title, no chat, no terminal, no posts. Then the box.
            await click('.alp-load');
            await waitFor(`!!document.querySelector('.alp-pub .alp-pubtask')`, 'preview drawn');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.alp-pub b, .alp-pub .alp-pub-mute, .alp-pub .alp-av, .alp-pubtask')].map(n => n.textContent)`), ['billing-team', 'Live · read only', 'LD', 'Lead Developer', 'Working', 'Current taskExport times out over 500 lines', 'Nothing else is on this page.'], 'preview shows role, status and task title only');
            assert.equal(await ev(`/chat|terminal|post/i.test(document.querySelector('.alp-pub').textContent)`), false, 'no chat, terminal or posts in the preview');
            assert.equal(await text('.alp-chk span'), 'I read the preview. Share it with the 2 people named above.');
            await click('.alp-read');
            await waitFor(`!document.querySelector('.alp-go').disabled`, 'Go live on after the box');
            await shot(`live-3-ready-${tag}`);

            // 4. The Hub's list changed elsewhere before Go live: the new list is shown and the box asked again; nothing goes live.
            await ev(`window.__lh.viewers.push({ id: 'v-x', email: 'other@example.com', added_by: 'owner' }); true`);
            await click('.alp-go');
            await waitFor(`/changed on Coral Hub/.test(document.querySelector('.alp-error')?.textContent || '')`, 'list change caught');
            assert.equal(await ev(`window.__lh['go-live']`), undefined, 'no go-live sent');
            assert.equal(await ev(`document.querySelector('.alp-read').checked`), false, 'box unticked');
            assert.equal(await text('.alp-chk span'), 'I read the preview. Share it with the 3 people named above.');
            await ev(`[...document.querySelectorAll('dialog.alp .alp-vrow')].find(r => r.textContent.includes('other@'))?.querySelector('.alp-x').click(); true`);
            await waitFor(`document.querySelectorAll('dialog.alp .alp-vrow:not(.alp-vrow-kept)').length === 2`, 'other removed');

            // 5. The Hub down at Go live: refused, the page and the header never look live.
            await ev(`window.__lh.hubDown = true; true`);
            await click('.alp-read'); await click('.alp-go');
            await waitFor(`/did not answer/.test(document.querySelector('.alp-error')?.textContent || '')`, 'hub down said');
            assert.equal(await ev(`!!document.querySelector('.alp-card') || /Live view/.test(document.querySelector('.alp-title').textContent)`), false, 'no live state while the Hub is down');
            assert.equal(await ev(`!!document.querySelector('#agent-live-slot .agent-live-chip')`), false, 'header not live');
            await shot(`live-5-hub-down-${tag}`);
            await ev(`window.__lh.hubDown = false; window.__lh.links.forEach(l => { l.state = 'draft'; }); true`);
            await ev(`document.querySelector('dialog.alp').close(); true`);
            await click('.agent-live-go');
            await waitFor(`!!document.querySelector('.alp-load')`, 'reopened');
            await click('.alp-load'); await waitFor(`!!document.querySelector('.alp-pubtask')`, 'preview again');

            // 6. Go live: the hash of the preview read, read:true; the page and header show live.
            await click('.alp-read'); await click('.alp-go');
            await waitFor(`!!document.querySelector('.alp-card .alp-stop')`, 'live card');
            const gl = await ev(`window.__lh['go-live']`);
            assert.ok(/^h-\d+$/.test(gl.hash) && gl.read === true && Object.keys(gl).length === 2, `go-live sends the preview's hash and read:true: ${JSON.stringify(gl)}`);
            assert.equal(await text('dialog.alp .alp-title'), 'Live view of this agent');
            assert.match(await text('.alp-card'), /Live since .+ todayStarted by you at this computer.*Coral asks you again in 6 days\. Last watched 2 minutes ago, as the Hub reports\./);
            assert.deepEqual(await ev(`[...document.querySelectorAll('.alp-card .alp-acts button')].map(b => b.textContent)`), ['Stop sharing now', 'Pause'], 'Stop and Pause (no copy link until the Hub page exists)');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.alp-vrow .alp-watched')].map(n => n.textContent)`), ['named last time'], 'no per-person watch time: the Hub rows carry none');
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-chip') && /Stop sharing/.test(document.querySelector('#agent-live-slot').textContent)`, 'header Live + Stop sharing');
            assert.deepEqual(await ev(liveIcon('.agent-live-chip')), { tag: 'BUTTON', label: 'Live: open the page', title: 'Live: open the page', svg: true, centre: 'filled', sameAsNeighbour: true, quiet: true }, `${tag}: Live is the same icon, its centre filled`);
            assert.equal(await ev(`getComputedStyle(document.querySelector('#agent-live-slot .agent-live-chip')).color === getComputedStyle(document.querySelector('#agent-live-slot .agent-live-stop')).color`), true, `${tag}: Live is in the live colour without a hover`);
            if (width === 390) await phoneSizes('Live + Stop sharing');
            await shot(`live-6-live-page-${tag}`);

            // 7. A person added while live can watch at once (the Hub holds nobody back): the row says "added since last confirm" and Confirm, which reads the Hub's list again first, records the check.
            await fill('.alp-who .alp-addrow .alp-inp', 'Sam@Example.com');
            await click('.alp-add');
            await waitFor(`!!document.querySelector('.alp-vrow-new')`, 'new person row');
            assert.equal(await text('.alp-vrow-new .alp-chip-amb'), 'added since last confirm');
            assert.equal(await text('.alp-notice'), 'Sam can watch now. Confirm to record that you checked. Confirm 3 viewers');
            await shot(`live-7-added-${tag}`);
            const before = await ev(`window.__lh.calls.length`);
            await click('.alp-confirm');
            await waitFor(`!document.querySelector('.alp-notice')`, 'confirmed');
            const after = await ev(`window.__lh.calls.slice(${before})`);
            assert.ok(after.indexOf('GET /api/live/links/lv1/viewers') > -1 && after.indexOf('GET /api/live/links/lv1/viewers') < after.indexOf('POST /api/live/links/lv1/reconfirm'), `the list is read before Confirm: ${after}`);

            // 8. The Needs you row: stays while live, says how many people, never an email.
            await ev(`document.querySelector('dialog.alp').close(); true`);
            await noEmailOutsidePage(`${tag} live`);
            await ev(`(async () => { const root = window.__coralStatic || '/static/'; window.switchNavTab('hub-inbox'); await (await import(root + 'inbox_sidebar.js')).openInboxGroup('needs'); await (await import(root + 'live_needs.js')).refreshLiveAttention(); })()`);
            const R = '#group-table-view .coral-live-nrow';
            await waitFor(`!!document.querySelector('${R}')`, 'the row in Needs you');
            assert.deepEqual(await ev(`[...document.querySelector('${R}').children].map(n => n.textContent)`).then(a => a.slice(0, 1).concat(a.slice(2, 5))), ['Live', 'Stays here while live', 'Review', 'Stop sharing now']);
            assert.equal(await text(`${R} .coral-live-nmain b`), 'Lead Developer is live for 3 people');
            assert.match(await text(`${R} .coral-live-nmain .coral-live-muted`), /^Since .+ · started by you · last watched 2 minutes ago · 3 people can watch$/);
            assert.equal(await ev(`/@/.test(document.querySelector('${R}').textContent)`), false, 'no email in the Needs you row');
            assert.equal(await ev(`!!document.querySelector('${R} [data-dismiss], ${R} .dismiss')`), false, 'cannot be dismissed');
            await noEmailOutsidePage(`${tag} needs you`);
            await shot(`live-8-needs-you-${tag}`);
            await ev(`window.switchNavTab('agents'); true`);
            await ev(`(async () => { await window.selectLiveSession('Lead Developer', 'claude', 'live-sid', 'local'); window.__rh.updateHeaderContext(window.__rs.currentSession); })()`);
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-chip')`, 'back on the agent');
            await shot(`live-8b-header-live-${tag}`);

            // 9. Pause, then the paused page: confirm again reads the preview, ticks the box and resumes with the hash.
            await click('#agent-live-slot .agent-live-chip');
            await click('.alp-pause');
            await waitFor(`!!document.querySelector('.alp-card-warn')`, 'paused card');
            await waitFor(`document.querySelector('#agent-live-slot .agent-live-chip-paused')?.getAttribute('aria-label') === 'Live paused'`, 'header paused');
            assert.deepEqual(await ev(liveIcon('.agent-live-chip-paused')), { tag: 'SPAN', label: 'Live paused', title: 'Live paused', svg: true, centre: 'pause', sameAsNeighbour: true, quiet: true }, `${tag}: Live paused is a mark, Review beside it`);
            await shot(`live-9-paused-${tag}`);
            await ev(`document.querySelector('dialog.alp').close(); true`);
            await shot(`live-9b-header-paused-${tag}`);
            await click('#agent-live-slot .agent-live-review');
            await waitFor(`!!document.querySelector('.alp-card-warn .alp-read-confirm')`, 'Review opens the paused page');
            await click('.alp-read-confirm');
            await waitFor(`!!document.querySelector('.alp-resume')`, 'box for resume');
            assert.match(await text('.alp-chk span'), /^I read the preview\. Go on sharing it with the 3 people named above for 7 more days\.$/);
            await click('.alp-read'); await click('.alp-resume');
            await waitFor(`!!document.querySelector('.alp-card:not(.alp-card-warn)')`, 'live again');
            assert.equal((await ev(`window.__lh.resume`)).hash.startsWith('h-'), true);
            await ev(`document.querySelector('dialog.alp').close(); true`);

            // 10. Stop from the header: no confirm, at once; the header is back to Go live and says what happened.
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-stop')`, 'stop in header');
            await ev(`window.__confirmed = 0; window.confirm = () => { window.__confirmed++; return true; }; true`);
            await click('#agent-live-slot .agent-live-stop');
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-go') && /Sharing stopped at/.test(document.getElementById('agent-live-note')?.textContent || '')`, 'stopped');
            assert.equal(await ev(`window.__confirmed + document.querySelectorAll('dialog[open]').length`), 0, 'no are-you-sure');
            assert.match(await text('#agent-live-note'), /^Sharing stopped at .+\. The page is closed for all 3 viewers\. What a viewer already saw cannot be taken back\.$/);
            await shot(`live-10-stopped-${tag}`);

            // 11. The next Go live makes a new link and offers the names kept after Stop again, never re-sharing them silently.
            await ev(`window.__lh.kept = window.__lh.viewers.map(v => v.email); window.__lh.viewers = []; true`);
            await click('.agent-live-go');
            await waitFor(`document.querySelectorAll('.alp-vrow-kept').length === 3`, 'kept offered');
            assert.deepEqual(await ev(`(() => { const ls = window.__lh.links; return [ls.length > 1, new Set(ls.map(l => l.hub)).size === ls.length, 'hub_link' in window.__lh.created]; })()`), [true, true, false], 'a new link (and Hub id) after Stop');
            assert.equal(await ev(`window.__lh.viewers.length`), 0, 'nobody shared again by itself');
            assert.equal(await text('.alp-chk span'), 'I read the preview. Share it with the 0 people named above.');
            await click('.alp-vrow-kept .alp-kept-add');
            await waitFor(`document.querySelectorAll('.alp-vrow-kept').length === 2 && document.querySelectorAll('.alp-vrow:not(.alp-vrow-kept)').length === 1`, 'one added back by the person');

            // 12. Emails are text only: markup in an email from the Hub is shown as text, never parsed.
            await ev(`window.__lh.viewers.push({ id: 'v-h', email: '<img src=x onerror=window.__pwned=1>@example.com', added_by: 'owner' }); true`);
            await ev(`document.querySelector('dialog.alp').close(); true`);
            await click('.agent-live-go');
            await waitFor(`[...document.querySelectorAll('.alp-em')].some(n => n.textContent.startsWith('<img'))`, 'markup as text');
            assert.equal(await ev(`!!document.querySelector('dialog.alp img') || !!window.__pwned`), false, 'no element made from an email');
            await ev(`document.querySelector('dialog.alp').close(); window.__lh.links.forEach(l => { l.state = 'stopped'; }); true`);

            // 13. A Hub that is busy: it says so, nothing is made, and no paste step. A Hub that cannot make the link (create_unavailable): the paste-a-link-id step, with the pointer to the opt-in.
            await ev(`window.__lh.createRefuse = 'try_later'; true`);
            await click('.agent-live-go');
            await waitFor(`/could not make the change just now/.test(document.querySelector('dialog.alp')?.textContent || '')`, 'try later said');
            assert.equal(await ev(`!!document.querySelector('#alp-hub-link') || !!document.querySelector('.alp-card')`), false, 'busy Hub: no paste step, never live');
            await ev(`document.querySelector('dialog.alp').close(); true`);
            await ev(`window.__lh.createRefuse = 'create_unavailable'; true`);
            await click('.agent-live-go');
            await waitFor(`!!document.querySelector('#alp-hub-link')`, 'paste step');
            assert.match(await text('.alp-linkstep small'), /turn on "the computer may manage viewers", make the link, then paste its id here/);
            await fill('#alp-hub-link', 'not-an-id');
            assert.equal(await ev(`document.querySelector('.alp-linkstep .btn').disabled`), true, 'only a link id is taken');
            await ev(`window.__lh.createRefuse = ''; true`);
            await fill('#alp-hub-link', '0F8FAD5B-D9CB-469F-A165-70867728950E');
            await click('.alp-linkstep .btn');
            await waitFor(`!document.querySelector('#alp-hub-link') && !!document.querySelector('.alp-who')`, 'pasted link used');
            assert.equal((await ev(`window.__lh.created`)).hub_link, '0f8fad5b-d9cb-469f-a165-70867728950e');
            await shot(`live-13-paste-${tag}`);
            await ev(`document.querySelector('dialog.alp').close(); window.__lh.links.forEach(l => { l.state = 'stopped'; }); true`);

            // 14. No Hub connection (task #26536, the Operator): no Go live at all: no button, no line, no Connect, and the slot takes no room.
            await ev(`window.__lh.hub = false; window.__le.syncLiveEntry(window.__rs.currentSession); true`);
            await waitFor(`document.getElementById('agent-live-slot').hidden && !document.querySelector('#agent-live-slot > *')`, 'no hub: no Go live');
            assert.deepEqual(await ev(`(() => { const n = document.getElementById('agent-live-note'), r = document.getElementById('agent-live-slot').getBoundingClientRect();
                return { note: !!n && !n.hidden && n.getClientRects().length > 0, connect: !!document.querySelector('.agent-live-link'), needs: /needs Coral Hub/.test(document.body.innerText), w: r.width, h: r.height }; })()`),
                { note: false, connect: false, needs: false, w: 0, h: 0 }, 'no line, no Connect, no empty space');
            await shot(`live-14-no-hub-${tag}`);

            // 15. Not at this computer (task #26582): a remote set up through the self-hosted hub, or one through Coral Hub, with this computer linked to a Hub or not: no Go live, no line, no room taken;
            //     nothing local is read.
            const nothing = `(() => { const n = document.getElementById('agent-live-note'), slot = document.getElementById('agent-live-slot'), r = slot.getBoundingClientRect();
                return { hidden: slot.hidden, kids: slot.childElementCount, note: !!n && !n.hidden && n.getClientRects().length > 0, said: /Go live/.test(document.getElementById('capture-wrapper')?.innerText || ''), w: r.width, h: r.height }; })()`;
            for (const [hub, server] of [[false, 'https://ssh-box.local:8420'], [true, 'https://ssh-box.local:8420'], [true, 'https://other.example:8420']]) {
                await ev(`window.__lh.hub = ${hub}; window.__lh.calls = []; window.__le.syncLiveEntry({ ...window.__rs.currentSession, server: ${JSON.stringify(server)} }); true`);
                await waitFor(`window.__lh.calls.length > 0 && document.getElementById('agent-live-slot').hidden`, `not local (${server}, hub ${hub}): nothing`);
                assert.deepEqual(await ev(nothing), { hidden: true, kids: 0, note: false, said: false, w: 0, h: 0 }, `not local (${server}, hub ${hub}): no Go live and no line`);
                assert.deepEqual(await ev(`window.__lh.calls`), ['GET /api/live/links/stop-targets'], 'from another computer only the narrow stop-targets read');
            }
            await shot(`live-15-not-local-${tag}`);

            // 16. Live there, opened from a phone or another computer through Coral Hub: Live and Stop only (task #25887's Stop, task #25896's read). Go live, the page and the viewers stay at that computer.
            await ev(`window.__lh.links[window.__lh.links.length - 1].state = 'live'; window.__lh.calls = []; window.__lh.remote = []; window.__le.syncLiveEntry({ ...window.__rs.currentSession, server: 'https://other.example:8420' }); true`);
            await waitFor(`!!document.querySelector('#agent-live-slot .agent-live-stop') && document.querySelector('#agent-live-slot .agent-live-chip')?.getAttribute('aria-label') === 'Live'`, 'remote Live + Stop');
            assert.equal(await ev(`document.querySelector('#agent-live-slot .agent-live-chip').tagName`), 'SPAN', 'the Live mark opens nothing from there');
            assert.equal(await ev(`!!document.querySelector('#agent-live-slot .agent-live-go, #agent-live-slot .agent-live-review')`), false, 'no Go live or Review from there');
            await shot(`live-16-remote-stop-${tag}`);
            await click('#agent-live-slot .agent-live-stop');
            await waitFor(`document.getElementById('agent-live-slot').hidden && /Sharing stopped at/.test(document.getElementById('agent-live-note')?.textContent || '')`, 'stopped from the phone');
            assert.equal(await ev(`/Go live/.test(document.getElementById('capture-wrapper')?.innerText || '')`), false, 'stopped there: the line says so, and no Go live comes back (task #26582)');
            const remote = await ev(`window.__lh.remote`);
            assert.ok(remote.some(c => /^POST \S+\/api\/remote\/https%3A%2F%2Fother\.example%3A8420\/api\/live\/links\/lv\d+\/stop$/.test(c)), `Stop went to that computer, through the Hub's proxy: ${remote}`);
            assert.deepEqual(await ev(`window.__lh.calls.filter(c => !/stop-targets$/.test(c))`).then(a => a.map(c => c.replace(/lv\d+/, 'ID'))), ['POST /api/live/links/ID/stop'], 'nothing but the read and Stop through the Hub');
            assert.equal(await ev(`window.__confirmed`), 0, 'no are-you-sure from a phone either');

            // 17. The Hub has not opened the rows yet (its missing-route 404): nothing can be read or stopped from here, so nothing is shown (task #26582), never an error.
            await ev(`window.__lh.links[window.__lh.links.length - 1].state = 'live'; window.__lh.hubMissing = true; window.__lh.calls = []; window.__le.syncLiveEntry({ ...window.__rs.currentSession, server: 'https://other.example:8420' }); true`);
            await waitFor(`window.__lh.calls.length > 0 && document.getElementById('agent-live-slot').hidden`, 'missing route: nothing');
            assert.deepEqual(await ev(nothing), { hidden: true, kids: 0, note: false, said: false, w: 0, h: 0 }, 'no Go live, no Stop, no line');
            assert.equal(await ev(`!!document.querySelector('dialog.alp')`), false, 'no page');
            await shot(`live-17-hub-missing-${tag}`);
            await ev(`window.__lh.hubMissing = false; true`);
            console.log(`agent_live_button ${tag}: ok`);
        }
        console.log('agent_live_button_browser: ok (17 states at 1280 and 390)');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
