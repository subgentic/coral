// #27119. The oldest of thirteen files is the only unread one.
const fs = require('node:fs');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTeam, seed } = require('./helpers/team_page');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'team-needs-' + Date.now().toString(36);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev);
            // the files are served before the team exists: the sidebar's team list reads its count (kept 30 s) as soon as the team appears, and must read these files, not the server's none
            await ev(`(() => {
                const old = window.fetch;
                const files = Array.from({length:13}, (_, i) => ({
                    id: (i+1).toString(16).repeat(64), name: i === 12 ? 'Harbor launch plan.md' : 'Harbor notes ' + (i+1) + '.md',
                    media_type:'text/markdown', size:80, created_at:new Date(Date.now()-(i+1)*60000).toISOString(),
                    source:'upload', available:true, session_id:i % 2 ? 'writer-a' : 'writer-b', produced_by:i % 2 ? 'Editor' : 'Writer', tags:i === 12 ? ['for review'] : ['for review','read']
                }));
                window.__files = files;
                window.fetch = (u,o) => {
                    const p = new URL(String(u),location.href);
                    if (p.pathname.endsWith('/artifacts/'+files[12].id+'/tags') && o?.method === 'PUT') {
                        files[12].tags = JSON.parse(o.body).tags;
                        return Promise.resolve(Response.json({}));
                    }
                    if (p.pathname === '/api/artifacts/'+files[12].id || p.pathname === '/api/artifacts/'+files[12].id+'/content')
                        return Promise.resolve(new Response('Harbor preview text', {headers:{'Content-Type':'text/markdown'}}));
                    if (p.pathname === '/api/team-artifacts') return Promise.resolve(Response.json(window.__reviewFixturePage(p,location.href,{[${JSON.stringify(team)}]:files})));
                    return old(u,o);
                };
                return true;
            })()`);
            await seed(ev, team);
            await ev(`window.openTeamPage(${JSON.stringify(team)})`);
            await waitFor(`document.querySelector('#team-tabs [role=tab]')?.getClientRects().length > 0`, 'team tabs visible');
            await waitFor(`document.querySelector('#team-tab-needs .team-tab-count')?.textContent==='1'`,'one unread before the team tab opens');
            await ev(`window.__tp.allTabs().find(t => window.__tp.tabLabel(t) === 'Needs you').click(); true`);
            await waitFor(`document.querySelector('#team-panel-needs:not([hidden])')`, 'needs panel');
            await waitFor(`document.querySelectorAll('#team-panel-needs .nl-file').length === 13`, 'all thirteen files', 15000, `document.querySelector('#team-panel-needs')?.textContent.slice(0,350)`);
            const dir = process.env.CORAL_SCREENSHOT_DIR; if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${process.env.CORAL_SHOT_TAG || 'after'}-team-needs-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            const check = async selector => {
                const state = await ev(`(() => {
                    const host = document.querySelector('${selector}');
                    const rows = [...host.querySelectorAll('.nl-file')];
                    const marks = rows.flatMap(row => [...row.querySelectorAll('.chip.ir-new')].filter(e => e.getClientRects().length && getComputedStyle(e).clipPath !== 'inset(50%)'));
                    return { status: host.querySelector('.group-table-status')?.textContent, count:marks.length, label:marks[0]?.closest('.nl-row')?.getAttribute('aria-label')?.slice(0,6), highlighted:marks[0] && getComputedStyle(marks[0]).backgroundColor !== 'rgba(0, 0, 0, 0)', first:rows[0]?.textContent.slice(0,120),
                        summary:host.querySelector('.nl-summary-new')?.textContent,
                        header:[...host.querySelectorAll('.nl-summary, .nl-phone-summary'), ...document.querySelectorAll('#top-phone-bar .nl-phone-count')].map(e=>e.textContent).join(' | '),
                        unread:host.querySelector('[data-needs-tab=you] .inbox-needs-tab-count')?.textContent, overflow:host.scrollWidth-host.clientWidth };
                })()`);
                if ((selector === '#team-panel-needs' && !state.status?.includes('1 unread, 13 in the list')) || state.count !== 1 || !state.highlighted || state.label !== 'Unread' || !state.first?.includes('Harbor launch plan') ||
                    state.unread !== '1' || (selector === '#group-table-view' && !/13(?: items)?\s*·\s*1 unread/.test(state.header)) || state.overflow > 1 || (width === 1280 && !state.summary?.includes('1 unread')))
                    failures.push({ width, selector, state });
                const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/needs-tab-${selector.replace(/\W+/g, '')}-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } // the Waiting on you tab, for the before/after shots (#27641)
            };
            await check('#team-panel-needs');
            await ev(`(async()=>{window.switchNavTab('hub-inbox'); await (await import((window.__coralStatic||'/static/')+'inbox_tab.js')).selectInboxTab('needs'); return true;})()`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-file').length === 13 && !document.querySelector('#group-table-view .inbox-needs-tab')?.textContent.includes('Loading')`, 'same files in Inbox');
            await check('#group-table-view');
            await ev(`(async () => {
                window.__files.forEach((f,i) => Object.assign(f, {goal_id:i>=10?99:98,goal_title:i>=10?'Harbor launch':'Notes'}));
                await (await import((window.__coralStatic||'/static/')+'inbox_reviews.js')).refreshReviews(true);
                return true;
            })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-goal').length === 2`, 'two goal groups');
            const staysFirst = `(() => {
                const row = document.querySelector('#group-table-view .nl-file');
                return !!row?.getClientRects().length && row.textContent.includes('Harbor launch plan');
            })()`;
            assert.ok(await ev(staysFirst));
            await ev(`(async () => {
                const m = await import((window.__coralStatic||'/static/')+'inbox_reviews.js');
                await m.setReviewRead(m.reviewItems().find(a=>a.id===window.__files[12].id),true,{fresh:true,click:true});
                return true;
            })()`);
            await waitFor(`!document.querySelector('#group-table-view .nl-file .chip.ir-new')`, 'unread marker cleared');
            if (!await ev(staysFirst)) failures.push({ width, afterRead: 'file folded or moved' });
            // One producer now owns all thirteen. Only ten fit above the overflow link.
            await ev(`(async () => {
                window.__files.forEach(f => Object.assign(f,{session_id:'writer-b',produced_by:'Writer'}));
                window.__files[12].tags = ['for review'];
                await (await import((window.__coralStatic||'/static/')+'inbox_reviews.js')).refreshReviews(true);
                return true;
            })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-file').length === 10 && document.querySelector('#group-table-view .nl-file .chip.ir-new')`, 'unread file above overflow');
            assert.ok(await ev(staysFirst));
            await ev(`document.querySelector('#group-table-view .nl-file .nl-file-open').click(); true`);
            await waitFor(`document.querySelector('#artifact-viewer')?.textContent.includes('Harbor preview text') && window.__files[12].tags.includes('read')`, 'opened the oldest file and marked it read');
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
            await waitFor(`document.querySelector('#artifact-viewer').hidden && !document.querySelector('#group-table-view .nl-file .chip.ir-new')`, 'returned from the read file');
            if (!await ev(staysFirst)) failures.push({ width, afterReturn: 'file moved into overflow' });
        }
        assert.deepEqual(failures, []);
    } finally {
        await removeBoards(ev,[team]).catch(()=>{});
        await client.close();
    }
})().catch(e=>{console.error(e);process.exit(1);});
