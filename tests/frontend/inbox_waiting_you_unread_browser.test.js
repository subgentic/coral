// #27875: six listed files, three unread; the tab counts unread and hides at zero.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch; window.__asked = [];
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
            window.__read = new Set([3,4,5]);
            const hex = i => (i.toString(16) + 'd').padEnd(64, 'e').slice(0, 64);
            const art = i => ({ id: 'a-' + i, uri: 'coral://artifacts/' + hex(i), tags: ['for review', ...(window.__read.has(i) ? ['read'] : [])], name: 'report-' + i + '.md', created_at: new Date(Date.UTC(2026, 10, 4) - i * 1000).toISOString(), available: true, produced_by: 'Dev', session_id: 's-1' });
            window.fetch = (u, o) => { const url = new URL(String(u), location.href), p = url.pathname; window.__asked.push(p + url.search);
                if (p.startsWith('/api/board/t1/artifacts/') && p.endsWith('/tags')) { const i = parseInt(p.split('/')[5][0],16); if (JSON.parse(o.body).tags.includes('read')) window.__read.add(i); else window.__read.delete(i); return Promise.resolve(json({})); }
                if (p === '/api/team-artifacts' && url.searchParams.get('waiting') === '1') return Promise.resolve(json({ total: window.__empty ? 0 : 6-window.__read.size, artifacts: [], has_more: false }));
                if (p === '/api/team-artifacts') return Promise.resolve(json(window.__reviewFixturePage(url, location.href, {t1:Array.from({length:window.__empty ? 0 : 6},(_,i)=>art(i))})));
                if (p === '/api/board/projects') return Promise.resolve(json([{ project: 't1' }]));
                if (p === '/api/board/t1/artifacts') { const tag = url.searchParams.get('tag'); return Promise.resolve(json(tag === 'for review' ? { has_more: false, artifacts: Array.from({ length: window.__empty ? 0 : 6 }, (_, i) => art(i)) } : { has_more: false, artifacts: [] })); }
                return real(u, o); }; })();` });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        // 1: the badge says 3 with the Inbox never opened
        await waitFor(`(document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent === '3'`, 'the badge counts three unread before opening Inbox', 12000);
        const asked = await ev(`window.__asked`);
        const counts = asked.filter(p => p.startsWith('/api/team-artifacts') && /waiting=1/.test(p));
        assert.equal(counts.length, 1, 'one count read: ' + counts.join(' '));
        for (const w of ['muted=0', 'versions=newest', 'limit=1', 'tag=for%20review']) assert.ok(counts[0].includes(w), `the count read says ${w}: ${counts[0]}`);
        assert.equal(asked.filter(p => /^\/api\/board\/[^/]+\/artifacts/.test(p)).length, 0, 'no page of any team was read to show the badge');
        // 2: the Inbox opened: its full read runs and the badge keeps the same number
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view .nl-file').length >= 6`, 'the 6 files are listed', 10000);
        assert.equal(await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`), '3', 'the badge is the full read\'s number now, the same');
        const chip = `document.querySelector('[data-needs-tab="you"] .inbox-needs-tab-count')`;
        // The header keeps both the total and unread; reading does not remove rows.
        const text = await ev(`document.querySelector('#group-table-view .nl-summary').innerText`);
        assert.match(text, /6 items[\s\S]*3 unread/, 'header keeps total and unread: ' + text);
        if (process.env.CORAL_COUNT_SHOT) { const png = (await Page.captureScreenshot({format:'png'})).data; require('node:fs').writeFileSync('/tmp/fd3-count-'+process.env.CORAL_COUNT_SHOT+'.png', Buffer.from(png,'base64')); }
        assert.equal(await ev(`${chip}?.textContent`), '3', 'six listed, three unread in the tab');
        for (const [id, n] of [[0,2],[1,1],[2,0]]) {
            await ev(`document.querySelector('[aria-label="Mark read: report-${id}.md"]').click(); true`);
            await waitFor(n ? `${chip}?.textContent === '${n}'` : `!${chip}`, 'tab follows read update to '+n, 10000);
            assert.equal(await ev(`!!${chip}?.getClientRects().length`), n>0, 'zero unread omits the chip');
            assert.equal(await ev(`document.querySelector('[data-needs-tab=you]').getAttribute('aria-label')`), n ? 'Waiting on you, '+n+' unread' : 'Waiting on you', 'spoken count matches visible unread');
            assert.match(await ev(`document.querySelector('#group-table-view .nl-summary').innerText`), new RegExp('6 items[\\s\\S]*'+n+' unread'), 'header retains six items');
        }
        // First launch: the first-team row is attention in the existing header and welcomeN badge hook too.
        await Page.addScriptToEvaluateOnNewDocument({ source: `window.__empty = true;` });
        await Page.navigate({url: BASE + '/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async()=>{const W=await import((window.__coralStatic||'/static/')+'welcome_items.js');W.holdFirstTeam(true);window.__qaState.settings={...window.__qaState.settings,inbox_first_team:'on'};document.dispatchEvent(new CustomEvent('coral:welcome-changed'));window.switchNavTab('hub-inbox');await(await import((window.__coralStatic||'/static/')+'inbox_tab.js')).selectInboxTab('needs');return true;})()`);
        await waitFor(`!!document.querySelector('#group-table-view .inbox-welcome-actions') && ${chip}?.textContent === '1'`, 'first team row and unread chip', 10000);
        await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '1' && document.querySelector('#inbox-nav-list [data-key="needs"] .view-list-count')?.textContent === '1'`, 'first team attention matches sidebar and Inbox badge', 10000);
        assert.match(await ev(`document.querySelector('#group-table-view .nl-summary').innerText`), /1 item[\s\S]*1 unread/, 'first launch retains the existing header decision');
        console.log('PASS six listed / three unread; Mark read to hidden zero; first launch keeps one unread in tab, header, sidebar and Inbox badge');

    } finally { try { client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exitCode = 1; });
