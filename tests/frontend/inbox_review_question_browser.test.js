// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// The question an agent put on a file for review shows in Needs you (#11555's field review_question, shown here: v2.0.20): under the file's name on a wide row (the question first, then who uploaded it and their team: the uploader's
// name stays beside it, Security's condition), on a phone's second line in place of the words "For review", and in the viewer's line under the title. One line, text only, hidden characters written out (a U+202E shows
// <U+202E>, never raw); a file with no question says what it said before. Stubbed review rows, 1440 and 390. Drives Chrome through agent_view_harness.js against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, mobile] of [[1440, false], [390, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`fetch('/api/board/qn${__boardRun}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, name, q) => ({ id: hex(i), name, media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Writer', session_id: 's' + i, ...(q ? { review_question: q } : {}) });
                window.__items = [item(1, 'plan-a.md', 'Which port should the test server use?'), item(2, 'plan-b.md', 'Ship the second\\u202e design?'), item(3, 'plan-c.md', ''), item(4, 'plan-d.md', 'Read coral://artifacts/' + hex(9) + ' first')];
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'qn${__boardRun}': window.__items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                    if (u.pathname.endsWith('/comments')) return json({comments:[{id:9,parent_id:null,body:'Please add the table.',anchor:{whole:true},mine:true,author:{kind:'owner',name:'You'},created_at:new Date().toISOString(),can:{reply:true,resolve:true}}],you:{can_comment:true,can_lock:true},locked:false});
                    if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                    if (!/^\\/api\\/board\\/qn${__boardRun}\\/artifacts$/.test(u.pathname)) return original(url, opts);
                    return json({ project: 'qn${__boardRun}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false }); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-file').length === 4`, at + 'four review rows', 15000); // Needs you is the ledger (#22094) on the row library (task #22474): a file row's question is the quoted line under its name (.ir-quote in .ir-context), its uploader the avatar at its side (.ir-agent, titled with the name)
            const rowText = n => ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row.nl-file')].find(x => x.textContent.includes(${JSON.stringify(n)})); const sub = r.querySelector('.ir-quote-line .ir-quote, .ir-quote-line .nl-file-question, .nl-meta .ir-quote, .nl-file-question'), from = r.querySelector('.nl-side .ir-agent'), seen = x => x && getComputedStyle(x).display !== 'none' && x.getBoundingClientRect().width > 1 && x.getBoundingClientRect().height > 1; return { all: r.textContent.replace(/\\s+/g, ' '), sub: sub ? sub.textContent.replace(/^["“]|["”]$/g, '') : '', ask: sub ? sub.textContent : '', kind: (r.querySelector(':scope > .ir-kind') || {}).getAttribute?.('aria-label') || '', status: [...r.querySelectorAll('.ir-status > .chip')].map(x => x.textContent.trim()).join(' + '), from: seen(from) ? from.getAttribute('title') || from.textContent : '', shown: [sub].filter(seen).map(x => x.textContent).join(' | ') }; })()`);
            const a = await rowText('plan-a.md'), b = await rowText('plan-b.md'), c = await rowText('plan-c.md');
            if (mobile) {
                check(a.from === 'Writer' && /Which port should the test server use\?/.test(a.shown) && !/For review/.test(a.shown), at + 'a phone row has the uploader beside it and the question under the name, not "For review": ' + JSON.stringify(a));
                check(!/For review/.test(c.shown) && !c.ask && c.kind === 'Document' && c.status === 'New + To review', at + 'a file with no question has no "For review" line on a phone either (the icon names the kind, #13795, and the status says To review, after New while it is unread: task #22510; a file is a Document, task #22548): ' + JSON.stringify(c));
            } else {
                check(a.sub === 'Which port should the test server use?' && a.from === 'Writer', at + 'the line under the name is the question, and the uploader stays beside it (Security\'s condition, #11719): ' + JSON.stringify(a));
                check(!c.ask && c.kind === 'Document' && c.status === 'New + To review', at + 'a file with no question has no question line; the icon says it is a file and the status To review, after New while it is unread (the row library, tasks #22474 and #22510): ' + JSON.stringify(c));
            }
            check(/<U\+202E>/.test(b.all) && !b.all.includes('\u202e'), at + 'a hidden character in a question is written out, never drawn raw: ' + JSON.stringify(b.all.slice(0, 160)));

            if (!mobile) { // a coral://artifacts link in a question is a link that opens that file (#15338, walk 23)
                const link = await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row.nl-file')].find(x => x.textContent.includes('plan-d.md')), l = r.querySelector('.nl-file-question .inbox-question-link'); return l ? { text: l.textContent, tag: l.tagName, title: l.title, inButton: !!l.closest('.nl-file-open'), sub: r.querySelector('.nl-file-question').textContent.replace(/^["“]|["”]$/g, '') } : null; })()`);
                check(!!link && link.tag === 'BUTTON' && !link.inButton && link.title === 'coral://artifacts/' + '0'.repeat(63) + '9' && /^Read file 0{8} first$/.test(link.sub), at + 'the question\'s coral://artifacts reference is a link: ' + JSON.stringify(link));
                await ev(`[...document.querySelectorAll('${T} .nl-row.nl-file')].find(x => x.textContent.includes('plan-d.md')).querySelector('.inbox-question-link').click(); true`);
                await waitFor(`!!document.querySelector('.artifact-viewer-close')`, at + 'the link opens the file in the viewer', 8000);
                await waitFor(`!!document.querySelector('.ac-card[data-id="9"]')`, at + 'linked file comment loaded', 8000);
                check(await ev(`!!document.querySelector('.ac-card[data-id="9"] .ac-ask-open')`), at + 'the question file link keeps its team so Send to agent is offered');
                await ev(`document.querySelector('.artifact-viewer-close')?.click(); true`);
            }
            // the viewer says it too
            await ev(`[...document.querySelectorAll('${T} .nl-row.nl-file')].find(x => x.textContent.includes('plan-a.md')).querySelector('.nl-file-open').click(); true`);
            await waitFor(`!!document.querySelector('.artifact-viewer-from') && !document.querySelector('.artifact-viewer-from').hidden`, at + 'the viewer opens with its from line', 8000);
            const from = await ev(`document.querySelector('.artifact-viewer-from').textContent`);
            check(/Which port should the test server use\?/.test(from) && /from Writer/.test(from), at + 'the viewer\'s line under the title has the question and the uploader: ' + JSON.stringify(from));
            await ev(`document.querySelector('.artifact-viewer-close')?.click(); true`);
            await removeBoards(ev, ["qn" + __boardRun]).catch(() => {});
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_review_question_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
