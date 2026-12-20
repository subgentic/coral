// Task #28185 (Operator, 2026-12-19: "Seems to be stuck on loading"): Inbox > Needs you > Waiting on an agent with nothing waiting on an agent said "0 items · 0 unread" and under it
// "Loading review files…" for good. The review files are what waits on the Operator (the other tab); this tab's list being empty must end in its own empty state once the reads end, whatever
// those reads say: more files on a computer (has_more), a slow read, a read that failed (an error with Retry, never an endless Loading). Invented rows through a fetch stub on the isolated server.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const stamp = Date.now().toString(36), A = 'agent-load-a-' + stamp, failures = [];
    const check = require('./helpers/browser_check')(failures);
    const V = '#group-table-view';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `localStorage.removeItem('coral-inbox-agent-state');localStorage.removeItem('coral-inbox-agent-group');localStorage.removeItem('coral-inbox-needs-filters');localStorage.setItem('coral-inbox-needs-tab','agent');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        // a fresh page whose review-file reads answer as asked: 'more' (a file waiting on you, and more on the computer), 'slow' (each read ends after 1.5 s), 'failed' (each read is refused)
        const state = async mode => {
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${A}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Load Writer',job_title:'Writer'})}).then(r=>r.status)`);
            await ev(`(() => {
                const mode = ${JSON.stringify(mode)}, ago = m => new Date(Date.now() - m * 60000).toISOString();
                const mine = { id: (3).toString(16).padStart(64, '0'), name: 'Waits on you.txt', media_type: 'text/plain', size: 30, created_at: ago(30), task_id: 0, source: 'upload', available: true, session_id: 'sess-load', produced_by: 'Load Writer', tags: ['for review'] };
                window.__items = { '${A}': mode === 'more' ? [mine] : [] };
                const original = window.fetch, json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
                const answer = body => mode === 'failed' ? json({ error: 'boom' }, 500) : mode === 'slow' ? new Promise(r => setTimeout(() => r(json(body)), 1500)) : json(mode === 'more' ? { ...body, has_more: true, next_cursor: 'c-' + Math.random().toString(36).slice(2) } : body);
                window.fetch = (url, opts = {}) => {
                    const pu = new URL(String(url), location.href); if (pu.pathname === '/api/team-artifacts') (window.__reads = window.__reads || []).push(pu.search); const first = new URL(pu); first.searchParams.delete('cursor'); /* a next page here is the same rows again: the fixture knows only its own cursors */ const page = pu.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(first, location.href, window.__items) : null; if (page) return answer(page);
                    const u = window.__reviewFixtureURL(String(url), location.origin);
                    if (u.pathname === '/api/settings' && opts.method === 'PUT') return json({ ok: true });
                    if (u.pathname === '/api/waiting-on-agent') return json({ items: [] });
                    if (u.pathname === '/api/board/${A}/artifacts') { const t = u.searchParams.get('tag'); return answer({ project: '${A}', artifacts: window.__items['${A}'].filter(a => !t || a.tags.includes(t)), has_more: false }); }
                    return original(url, opts);
                }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('${V} [data-needs-tab="agent"]')`, `${mode}: the Needs you tabs`, 15000);
            await ev(`document.querySelector('${V} [data-needs-tab="agent"]').click(); true`);
            const words = `(() => { const v = document.querySelector('${V}'), out = [], w = document.createTreeWalker(v, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode())) { const p = t.parentElement; if (!p || p.closest('.inbox-folder-toolbar') || !p.getClientRects().length) continue; const s = t.nodeValue.trim(); if (s) out.push(s); } return out.join(' ').slice(0, 500); })()`;
            // the bounded wait: the reads end within 1.5 s here; 8 s is the most a person should see "Loading" for them
            const settled = mode === 'failed'
                ? `!/Loading review files|More review files are available/.test(${words}) && /could not be refreshed/i.test(${words}) && /could not be read/i.test(${words}) && [...document.querySelectorAll('${V} button')].some(b => b.getClientRects().length && /^Retry\\b/.test((b.getAttribute('aria-label') || b.textContent).trim()))`
                : `!/Loading review files/.test(${words}) && /Nothing waiting on an agent/.test(${words})`;
            const ok = await waitFor(settled, `${mode}: settled`, 8000).then(() => true, () => false);
            await ev(framesJs(4));
            const list = await ev(words);
            if (mode === 'more' && ok) { // task #28205: a computer with more pages keeps Show more and says some files are not read yet (a file sent back for changes may be on a later page), never a bare "Nothing"
                const more = `[...document.querySelectorAll('${V} button')].find(b => b.getClientRects().length && /^Show more$/.test(b.textContent.trim()))`;
                const offered = /not read yet/.test(list) && await ev(`!!${more}`);
                if (!offered) return { ok: false, list: list + ' | no Show more, or nothing says some files are not read yet' };
                await ev(`window.__reads = []; ${more}.click(); true`);
                const read = await waitFor(`(window.__reads || []).some(q => /[?&]cursor=c-/.test(q))`, 'more: Show more reads the next page', 8000).then(() => true, () => false);
                return { ok: read, list: list + (read ? '' : ' | Show more did not read the next page: ' + JSON.stringify(await ev('window.__reads'))) };
            }
            if (mode !== 'failed' || !ok) return { ok, list };
            // Retry reads again: with the computer answering now, the tab ends in its empty state
            await ev(`(() => { window.__items['${A}'] = []; const f = window.fetch; window.fetch = (url, opts) => { const p = new URL(String(url), location.href).pathname; return p === '/api/team-artifacts' || p === '/api/board/${A}/artifacts' ? Promise.resolve(new Response(JSON.stringify(p === '/api/team-artifacts' ? window.__reviewFixturePage(new URL(String(url), location.href), location.href, window.__items) : { project: '${A}', artifacts: [], has_more: false }), { headers: { 'Content-Type': 'application/json' } })) : f(url, opts); }; [...document.querySelectorAll('${V} button')].find(b => b.getClientRects().length && /^Retry\\b/.test((b.getAttribute('aria-label') || b.textContent).trim())).click(); return true; })()`);
            const again = await waitFor(`!/Loading review files|could not be/.test(${words}) && /Nothing waiting on an agent/.test(${words})`, 'failed: Retry', 8000).then(() => true, () => false);
            return { ok: ok && again, list: list + ' | after Retry: ' + await ev(words) };
        };
        for (const mode of ['more', 'slow', 'failed']) {
            const m = await state(mode); console.log(`${mode} ` + JSON.stringify(m));
            check(m.ok && !/Loading review files/.test(m.list), mode === 'failed'
                ? `failed: a refused review-file read on an empty Waiting on an agent says it could not be read, with Retry, never an endless "Loading review files…": ${m.list}`
                : `${mode}: an empty Waiting on an agent ends in "Nothing waiting on an agent" once its reads end, not "Loading review files…": ${m.list}`);
        }
    } finally { await removeBoards(ev, [A]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('inbox_agent_tab_loading_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
