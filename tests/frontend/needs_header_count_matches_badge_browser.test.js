// Task #26981 (v2.1.48 scroll walk, SHOULD 5): the Needs you list's head said "16 items" while the sidebar badge and the Inbox tab said 18. The head's "N items" counts the rows listed and its "M new" the
// unread ones; the badge is the unread count. With the Getting started tiles on (a new install) and files waiting, the two must say the same unread number (the tiles in both or in neither), at 1280 and 390.
// Task #27009: the same for a Hub's request to connect, drawn as a card above the list.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = require('./helpers/wait').bind(ev);
    const guard = await guardSettings();
    const S = `(window.__coralStatic || '/static/')`, team = 'head-badge-' + Date.now().toString(36);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const w of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w < 768 }); await Emulation.setTouchEmulationEnabled({ enabled: w < 768 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(Response.json(b)), hex = n => n.toString(16).padStart(64, '0');
                window.__rows = [1, 2, 3].map(i => ({ id: hex(i), name: 'file-' + i + '.md', uri: 'coral://artifacts/' + hex(i), produced_by: 'Dev', session_id: 'p' + i, created_at: new Date(Date.now() - i * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], starred: false, series_id: 'series-' + i, version: 1 }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { '${team}': window.__rows })); if (u.pathname === '/api/board/${team}/artifacts') return json({ artifacts: window.__rows, has_more: false }); if (opts.method === 'PUT' && /\\/artifacts\\/[0-9a-f]{64}\\/tags$/.test(u.pathname)) { const row = window.__rows.find(r => u.pathname.includes(r.id)); if (row) row.tags = JSON.parse(opts.body).tags; return json({ ok: true, tags: row ? row.tags : [] }); } if (opts.method === 'POST' && /\\/artifacts\\/[0-9a-f]{64}\\/review$/.test(u.pathname)) { const i = window.__rows.findIndex(r => u.pathname.includes(r.id)); if (i >= 0) window.__rows.splice(i, 1); return json({ ok: true }); } return original(url, opts); }; return true; })()`);
            await ev(`(() => { const real = window.fetch.bind(window); window.fetch = (url, opts) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/needs-you' && u.searchParams.get('kind') === 'device_key') return Promise.resolve(Response.json({ items: u.searchParams.get('after') > '2000' ? [] : [1, 2].map(i => ({ kind: 'device_key', id: 'dk-' + i, line: 'A device ' + i + ' asked for access', at: new Date(Date.now() - i * 60000).toISOString() })) })); if (u.pathname === '/api/cloud/link-requests') return Promise.resolve(Response.json({ requests: [{ id: 'join-1', hub: 'https://hub.example.net', cap_asked: 'view', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 300000).toISOString(), links: 0 }] })); return real(url, opts); }; return true; })()`); // two device-key notices (the access slot) and one Hub's join request
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .needs-ledger .nl-row').length >= 3`, `${w}: the rows`, 15000);
            await settle(1500, 600);
                        const numbers = () => ev(`(() => { const txt = e => e ? e.textContent.replace(/\\s+/g, ' ').trim() : '', row = [...document.querySelectorAll('.view-list-item')].find(r => /Needs you/.test((r.querySelector('.view-list-label') || {}).textContent || ''));
                return { totalRows: document.querySelectorAll('#group-table-view .needs-ledger .nl-row').length, badge: (document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent, summary: txt(document.querySelector('#group-table-view .nl-summary')), phone: txt(document.querySelector('#top-phone-bar .nl-phone-count')), folder: row ? row.getAttribute('aria-label') : '', rows: [...document.querySelectorAll('#group-table-view .needs-ledger .nl-row')].filter(r => !r.querySelector('.inbox-welcome-name')).length }; })()`);
            await waitFor(`!!document.querySelector('.hub-join-requests')?.textContent.includes('hub.example.net')`, `${w}: the join card`, 10000);
            await settle(1500, 600);
            const n = await numbers();
            const badge = Number(n.badge), sum = /^(\d+)\+? items?\s*· (\d+) unread/.exec(n.summary || ''), phone = /^(\d+)\+? · (\d+) unread$/.exec(n.phone || '');
            assert.equal(badge, 6, `${w}: the badge counts the three files, the two device notices and the join request: ${JSON.stringify(n)}`);
            assert.deepEqual((w < 768 ? phone : sum)?.slice(1).map(Number), [6, 6], `${w}: the list's head says the number the badge says, notices included: ${JSON.stringify(n)}`);
            if (process.env.PROBE) require('node:fs').appendFileSync(process.env.PROBE, w + ': ' + JSON.stringify(n) + '\n');
        }
    } finally { await ev(`fetch('/api/board/${team}', { method: 'DELETE' })`).catch(() => {}); await client.close(); await guard.restore(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
