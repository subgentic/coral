// Needs you shows ONE row per artifact (#11533, the operator's report): the versions of one artifact (the same uploader, team and name) are one row, the newest, with "N earlier versions" in its line; the count, the badge and
// the rows follow; a file with the same name from another uploader, and another file of the same uploader, are their own rows. Approve acts on the newest (one review, the agent told once) and settles the earlier versions quietly
// (their 'for review' tag comes off through the tags route, no review and no message), so none of them comes back as the newest; when one of those writes fails the person is told and that version stays. The team's artifacts and
// the writes are stubbed in the page. 1280 (the table) and 390 (the phone's rows).
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

const YES = "(()=>{const m=document.getElementById('confirm-modal');if(m&&getComputedStyle(m).display!=='none')document.getElementById('confirm-modal-yes').click();return true})()"; // an unopened file asks 'Approve without opening?' (#11999)
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'ver-' + Date.now().toString(36), team2 = team + 'b';
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = require('./helpers/browser_shot')(Page);
    const T = '#group-table-view';
    const S = `(window.__coralStatic || '/static/')`;
    const hex = n => n.toString(16).padStart(64, '0');
    const rowsOf = () => ev(`[...document.querySelectorAll('${T} .nl-row')].map(tr => ({ text: tr.textContent.replace(/\\s+/g, ' ').trim(), name: (tr.querySelector('.nl-file-open') || {}).textContent || '' }))`);
    const newest = r => /design\.md\s*version 4/.test(r.text); // the newest of design.md names its version in its row (v19: no "earlier versions" link, no row ids)
    const openDesign = async n => { await ev(`[...document.querySelectorAll('${T} .nl-title')].find(b => new RegExp('^design\\\\.md\\\\s*version ${n}').test(b.textContent.trim())).querySelector('.nl-file-open').click(); true`); await waitFor(`!!document.querySelector('.artifact-viewer .artifact-review-approve')`, 'the viewer of design.md v' + n + ' has Approve', 10000); await waitFor(`(() => { const a = document.querySelector('.artifact-review-approve'), st = document.querySelector('.artifact-review-state'); return !!a && !a.disabled && !!st && st.textContent.trim().length > 0; })()`, 'its review state is read', 10000); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Security Reviewer', job_title: 'Security' }) }).then(r => r.status)`);
            await ev(`fetch('/api/board/${team2}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Security Reviewer', job_title: 'Security' }) }).then(r => r.status)`);
            // four versions of design.md (ids 1 to 4, the newest 4), another file of the same uploader (5) and a design.md from someone else (6)
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const item = (n, name, by, session, age, t = '${team}') => ({ team: t, id: hex(n), name, media_type: 'text/markdown', size: 30, created_at: made(age), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(n), produced_by: by, session_id: session });
                window.__rv = { calls: [], failTags: '', items: [item(1, 'design.md', 'Security Reviewer', 's1', 8), item(2, 'design.md', 'Security Reviewer', 's1', 6), item(3, 'design.md', 'Security Reviewer', 's1', 4), item(4, 'design.md', 'Security Reviewer', 's1', 2), item(5, 'notes.md', 'Security Reviewer', 's1', 3), item(6, 'design.md', 'Other Dev', 's2', 1), item(7, 'z', 'A|n', '', 5), item(8, 'n|z', 'A', '', 7), item(9, 'design.md', 'Security Reviewer', 's1', 9, '${team2}')] };
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__rv.items.filter(a=>a.team==='${team}'), '${team2}': window.__rv.items.filter(a=>a.team==='${team2}')}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/(${team}|${team2})\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/), st = window.__rv;
                if (new URL(String(url), location.href).pathname.endsWith('/review-drafts')) return json({drafts_supported:false,drafts:[],count:0,revision:0,can_write:false,can_send:false});
                    const ser = /^[/]api[/]artifacts[/][0-9a-f]{64}[/]versions$/.test(new URL(String(url), location.href).pathname);
                    if (ser && (opts.method || 'GET') === 'GET') { const first = [1, 2, 3, 4].map(n => ({ digest: hex(n), version: n, versions: 4, is_latest: n === 4, name: 'design.md', size: 30, media_type: 'text/markdown', at: made(10 - 2 * n), uploader: 'Security Reviewer', role: 'Security Reviewer', note: n === 2 ? 'added a Copy all button' : n === 3 ? '<b>bold</b> & cut the footer' : '' })); return json(first); } // the series, with the notes the uploads gave (#17119)
                    if (!m) return original(url, opts);
                    if (!m[2]) return json({ project: m[1], artifacts: st.items.filter(a => a.team === m[1] && (!u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag')))), has_more: false });
                    const it = st.items.find(a => a.team === m[1] && a.id === m[2]), body = opts.body ? JSON.parse(opts.body) : {};
                    st.calls.push({ team: m[1], route: m[3], id: m[2], body });
                    if (m[3] === 'review' && body.decision === 'changes') return json({ id: it.id, state: 'changes', changed: true, tags: it.tags, delivered: true, to: 'Security Reviewer', review: { state: 'changes', at: new Date().toISOString() } });
                    if (m[3] === 'review') { it.tags = it.tags.filter(t => t !== 'for review').concat('approved'); return json({ id: it.id, state: 'approved', changed: true, tags: it.tags, delivered: true, to: 'Security Reviewer', review: { state: 'approved', at: new Date().toISOString() } }); }
                    if (st.failTags === m[2]) return json({ error: 'no' }, 500);
                    it.tags = body.tags; return json({ id: it.id, tags: it.tags });
                };
                return true; })()`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 6`, at + 'the review rows', 15000);
            let rows = await rowsOf();
            check(rows.length === 6, at + 'nine uploads are six rows: the four versions of design.md are one, notes.md is one, design.md of another uploader is one, two whose fields would run together with a | are two, and the same uploader and name on ANOTHER team is its own: ' + JSON.stringify(rows.map(r => r.text.slice(0, 60))));
            const design = rows.find(newest);
            check(!!design, at + 'the row of design.md is the NEWEST version and names it, "version 4": ' + JSON.stringify(rows.map(r => r.text.slice(0, 50))));
            check(!rows.some(r => /design\.md\s*version [123]/.test(r.text)), at + 'no older version is a row of its own');
            check(rows.filter(r => /earlier version/.test(r.text)).length === 0, at + 'the v19 file row draws no "N earlier versions" link (the mock has none): the link is in the viewer header (#22258)');
            check(await ev(`(() => { const c = [...document.querySelectorAll('.view-list-item')].filter(r => /Needs you$/.test((r.querySelector('.view-list-label') || {}).textContent || '')).map(r => (r.querySelector('.view-list-count') || {}).textContent); return c.length > 0 && c.every(x => x === '6'); })()`) || mobile, at + 'the sidebar count follows the rows (6)');
            await shot(`inbox-review-versions-${w}`);
            if (!mobile) {
                // "3 earlier versions" is a link in the viewer's header: the list of v1 to v4, oldest first, the newest marked, with Open and (the uploader being known) Restore, which asks first (#15285, #22258)
                await openDesign(4); check(/^3 earlier versions$/.test(await ev(`(document.querySelector('.artifact-viewer .artifact-review-earlier:not([hidden])') || {}).textContent || ''`)), at + 'the viewer header says "3 earlier versions"'); await ev(`document.querySelector('.artifact-viewer .artifact-review-earlier').click(); true`);
                await waitFor(`!!document.querySelector('.version-list-dialog[open] .version-list-entry')`, at + 'the version list opens', 10000);
                await shot(`inbox-versions-list-${w}`); // the list as the approved design draws it (#19824)
                const items = await ev(`[...document.querySelectorAll('.version-list-dialog[open] .version-list-entry')].map(li => ({ n: li.dataset.version, name: li.querySelector('.version-list-name').textContent, current: li.getAttribute('aria-current') === 'true', who: li.querySelector('.version-list-who').textContent + ' ' + (li.querySelector('.version-list-who').title || ''), open: !!li.querySelector('.version-list-open'), restore: !!li.querySelector('.version-list-restore') }))`);
                const notes = await ev(`[...document.querySelectorAll('.version-list-dialog[open] .version-list-entry')].map(li => ({ n: li.dataset.version, note: li.querySelector('.version-list-note')?.textContent || null, markup: !!li.querySelector('.version-list-note b') }))`);
                check(notes[0].note === null && notes[1].note === 'added a Copy all button' && notes[2].note === '<b>bold</b> & cut the footer' && notes[3].note === null && !notes[2].markup, at + 'each version that has a note shows it as text under its line, the others show none: ' + JSON.stringify(notes));
                check(items.length === 4 && items.map(i => i.n).join() === '1,2,3,4' && items[3].current && /newest|Latest/.test(items[3].name) && !items[0].current, at + 'v1 to v4, oldest first, the newest marked: ' + JSON.stringify(items));
                check(items.every(i => i.open && /Security Reviewer, an agent/.test(i.who)) && items.slice(0, 3).every(i => i.restore) && !items[3].restore, at + 'each has Open and who made it; Restore on the older ones only: ' + JSON.stringify(items));
                await ev(`document.querySelector('.version-list-dialog[open] [data-version="2"] .version-list-restore').click(); true`);
                await waitFor(`!!document.querySelector('.version-list-restore-confirm')`, at + 'Restore asks first', 5000);
                check((await ev(`window.__rv.calls.filter(c => c.route === 'review')`)).length === 0, at + 'nothing is sent before the person says yes');
                await ev(`document.querySelector('.version-list-restore-confirm').click(); true`);
                await waitFor(`window.__rv.calls.some(c => c.route === 'review')`, at + 'Restore sends the request', 8000);
                const sent = (await ev(`window.__rv.calls.filter(c => c.route === 'review')`))[0];
                check(sent.id === hex(4) && sent.body.decision === 'changes' && /v2/.test(JSON.stringify(sent.body)) && JSON.stringify(sent.body).includes(hex(2)), at + 'the uploader is asked to put v2 back, on the newest version: ' + JSON.stringify(sent));
                check(/Sent to Security Reviewer/.test(await ev(`document.querySelector('.version-list-dialog[open]').textContent`)), at + 'it says "Sent to <agent>"');
                await ev(`window.__rv.calls = []; document.querySelector('.version-list-dialog[open] .inbox-ask-buttons button').click(); document.querySelector('.artifact-viewer-close').click(); true`);
                // a file sent again by name, with no series, is version 4 in its line, not "version 1" every time
                await ev(`(() => { const a = window.__rv.items[3]; a.file_id = 'f'.repeat(32); a.version_line = 'version 1 of design.md (file ' + a.file_id + ')'; return import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true); })()`);
                const line = await ev(`import(${S} + 'inbox_reviews.js').then(m => (m.reviewItems().find(a => a.hex === '${hex(4)}') || {}).version_line)`);
                check(/^version 4 of design\.md/.test(line || ''), at + 'the newest says "version 4", not "version 1": ' + line);
                // an older version reopened says it is older, with its own state, and does not offer "Approve anyway" (it asked for nothing newer)
                await ev(`(() => { const a = window.__rv.items[0]; a.tags = ['for review', 'changes requested', 'internal']; return import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => import(${S} + 'artifact_viewer.js')).then(v => { v.openArtifactViewer('${hex(1)}', { server: '', filename: 'design.md', board: '${team}' }); return true; }); })()`);
                await waitFor(`/an older version/.test((document.querySelector('.artifact-newer-banner:not([hidden])') || {}).textContent || '')`, at + 'an older version says so, in the banner (#18767)', 10000);
                const old = await ev(`({ state: document.querySelector('.artifact-review-state').textContent, banner: (document.querySelector('.artifact-newer-banner:not([hidden])') || {}).textContent, approve: (document.querySelector('.artifact-review-approve') || {}).textContent })`);
                check(/older version\. v4 is the newest\./.test(old.banner) && /^Changes were asked for on this one\.$/.test(old.state) && old.approve === 'Approve this older version' && !/waiting for a new version/.test(old.state), at + 'its own state, not round 2\'s header: ' + JSON.stringify(old));
                await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
                // the note shows whenever a newer version exists, even when the newest is not in Needs you, and Open vN opens it (#15329)
                await ev(`(() => { const R = window.fetch; window.__openedHex = ''; window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname; if (p === '/api/artifacts/${hex(5)}/versions') return Promise.resolve(new Response(JSON.stringify([{ version: 1, digest: '${hex(5)}', at: new Date().toISOString(), role: 'operator' }, { version: 2, digest: '${hex(99)}', at: new Date().toISOString(), uploader: 'Security Reviewer' }]), { status: 200, headers: { 'Content-Type': 'application/json' } })); if (p.includes('${hex(99)}')) window.__openedHex = '${hex(99)}'; return R(u, o); }; return import(${S} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${hex(5)}', { server: '', filename: 'notes.md', board: '${team}' }); return true; }); })()`);
                await waitFor(`/older version\. v2 is the newest\./.test((document.querySelector('.artifact-newer-banner:not([hidden])') || {}).textContent || '')`, at + 'an older file whose newest is not in Needs you still says so', 10000);
                check(await ev(`(document.querySelector('.artifact-review-newest:not([hidden])') || {}).textContent`) === 'Open v2', at + 'with an Open v2 button');
                await ev(`document.querySelector('.artifact-review-newest').click(); true`);
                await waitFor(`window.__openedHex === '${hex(99)}'`, at + 'Open v2 opens the newest', 8000);
                await ev(`window.__rv.calls = []; window.__rv.items[4].tags = ['for review', 'internal']; true`); // opening a file marks it read: not part of the approve below
                await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
            }
            // Approve the newest version of design.md: one review, for the newest; the three before it are settled by the tags route, with the other tags kept
            await openDesign(4); await ev(`window.__rv.calls = []; true`); /* opening a file marks it read: not part of the approve */ await ev(`document.querySelector('.artifact-review-approve').click(); ${YES}`);
            await waitFor(`window.__rv.calls.filter(c => c.route === 'tags').length >= 3`, at + 'the earlier versions are settled', 10000).catch(() => {});
            const calls = await ev(`window.__rv.calls`);
            const reviews = calls.filter(c => c.route === 'review'), tagsCalls = calls.filter(c => c.route === 'tags');
            check(reviews.length === 1 && reviews[0].id === hex(4) && reviews[0].body.decision === 'approve', at + 'one review, of the newest version: ' + JSON.stringify(reviews));
            check(tagsCalls.length === 3 && [hex(1), hex(2), hex(3)].every(id => tagsCalls.some(c => c.id === id && !c.body.tags.includes('for review') && c.body.tags.includes('internal'))), at + 'each earlier version loses only its "for review" tag: ' + JSON.stringify(tagsCalls));
            check(calls.every(c => c.team === team && c.id !== hex(9)), at + "approving one team's design.md writes nothing to the other team's copy: " + JSON.stringify(calls.filter(c => c.id === hex(9))));
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 5`, at + 'the design row is gone', 10000).catch(() => {});
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`); await ev(`new Promise(r => setTimeout(r, 600))`); // sleep-ok: the list is read again; none of the earlier versions comes back
            rows = await rowsOf();
            check(rows.length === 5 && !rows.some(r => /design\.md\s*version [1234]/.test(r.text)), at + 'after a fresh read no version of design.md is back: ' + JSON.stringify(rows.map(r => r.text.slice(0, 50))));

            // one of the writes fails: the newest is approved with the usual words (nothing said of the earlier version, task #25886), and that version stays (it is the newest left)
            await ev(`(() => { const st = window.__rv; for (const a of st.items) if (a.name === 'design.md' && a.session_id === 's1') a.tags = ['for review', 'internal']; st.calls = []; st.failTags = '${hex(2)}'; return import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true); })()`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 6`, at + 'the versions are back for the second case', 10000);
            await openDesign(4); await ev(`window.__rv.calls = []; true`); /* opening a file marks it read: not part of the approve */ await ev(`document.querySelector('.artifact-review-approve').click(); ${YES}`);
            await waitFor(`[...document.querySelectorAll('.toast')].some(t => /^Approved/.test(t.textContent.trim()))`, at + 'the approve toast', 10000);
            check(!(await ev(`[...document.querySelectorAll('.toast')].some(t => t.classList.contains('error') || /could not be cleared|remain in Needs you/.test(t.textContent))`)), at + 'an earlier version that could not be cleared is not said (task #25886)');
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`); await ev(`new Promise(r => setTimeout(r, 600))`); // sleep-ok: the list is read again
            rows = await rowsOf();
            check(rows.some(r => /design\.md\s*version 2/.test(r.text)) && !rows.some(newest), at + 'the version that could not be cleared stays as a row and the approved one is gone: ' + JSON.stringify(rows.map(r => r.text.slice(0, 40))));
            check(!(await ev(`document.documentElement.scrollWidth > innerWidth + 1`)), at + 'no sideways scroll');
        }
    } catch (e) { failures.push('stopped: ' + e.message); } finally { await removeBoards(ev, [team, team2]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_review_versions_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
