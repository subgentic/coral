// The phone Inbox's rows read like mail (#9545, UI/UX's spec #9529): a 44 px leading target around a 32 px avatar, the title and the first words of what it says on one line, the time at the right, 56 px a row
// (Needs you, a list of agents: the agent and what it asks on one line, 56 px, the title bold, an amber dot; one line since #9986, it was a second line at 64 px). Tasks: a state glyph in a square, the title, the state. No unread marker anywhere else (a read state exists only for Needs you).
// Needs you is the ledger on every screen (v19): its phone rows are checked as ledger rows; Tasks keeps the mail rows. 390 and 412 px with touch, isolated dev server, the Inbox's census world and two waiting agents.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const fs = require('node:fs');
const { axName } = require('./helpers/ax_tree');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const iso = ms => new Date(Date.now() - ms).toISOString();
const AGENTS = [
    { name: 'ag-one', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent One', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: go test ./pkg/... -run TestMailRows with a command long enough to be cut', waiting_since: iso(300000), board_project: 'team-a', sleeping: false },
    { name: 'ag-two', session_id: '00000002-0000-4000-8000-000000000002', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Two', working_directory: '/repo/b', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(120000), board_project: 'team-b', sleeping: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 400)); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const T = '#group-table-view';
    // A row is read only once it is drawn whole, in the same evaluate that waits for it: a row the redraw has not finished (its title, time or snippet not there yet) made the read throw "Cannot read properties of null (reading 'textContent')" (cdp-gate on 2f97abee8, part 1/6, a retry-pass).
    const PARTS = ['.dt-mail-lead', '.dt-mail-avatar', '.dt-mail-title', '.dt-mail-snippet', '.dt-mail-time'];
    const WHOLE = `(trs => trs.every(tr => ${JSON.stringify(PARTS)}.every(s => tr.querySelector(s))))`;
    const rows = () => ev(`(async () => { for (let k = 0; k < 250 && !${WHOLE}([...document.querySelectorAll('${T} tr.dt-mailed')]); k++) await new Promise(r => setTimeout(r, 20)); return [...document.querySelectorAll('${T} tr.dt-mailed')].map(tr => { const r = e => e && e.getBoundingClientRect(), q = s => tr.querySelector(s), box = r(tr);
        return { expectedHeight: Math.max(73, Math.round(r(q('.dt-mail-text')).height) + 20), h: Math.round(box.height), lead: Math.round(r(q('.dt-mail-lead')).height), leadW: Math.round(r(q('.dt-mail-lead')).width), avatar: Math.round(r(q('.dt-mail-avatar')).width), title: q('.dt-mail-title').textContent, snippet: q('.dt-mail-snippet').textContent, ask: q('.dt-mail-ask') && q('.dt-mail-ask').textContent,
            dismiss:!!q('.inbox-single-action .inbox-dismiss'),footerBelow:!!q('.inbox-mail-footer')&&r(q('.inbox-mail-footer')).top>=r(q('.dt-mail-title')).bottom,more: !!q('.dt-mail-more'), time: q('.dt-mail-time').textContent, bold: getComputedStyle(q('.dt-mail-title')).fontWeight, dot: !!q('.dt-mail-dot'), stacked: r(q('.dt-mail-snippet')).top >= r(q('.dt-mail-title')).bottom, sameLine: Math.abs(r(q('.dt-mail-title')).top - r(q('.dt-mail-snippet')).top) < 4, timeRight: Math.round(box.right - r(q('.dt-mail-time')).right), open: !!q('button.dt-mail-open') }; }); })()`);
    try {
        await Page.enable(); await showTasksTab(Page); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true], [412, 915, true], [360, 780, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(INBOX_WORLD);
            await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = ${JSON.stringify(AGENTS)}; m.updateInboxTab(); return true; })()`);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 2 && document.querySelector('${T}').getClientRects().length > 0 && [...document.querySelectorAll('${T} .nl-row')].every(r => r.querySelector('.nl-title') && r.querySelector('.nl-when'))`, at + 'the two waiting agents, as Needs you ledger rows (v19)', 10000);
            if (!mobile) {
                assert.equal(await ev(`document.querySelectorAll('${T} tr.dt-mailed').length`), 0, at + 'a desktop draws no mail rows (Needs you is the ledger)');
                // #9986 (coral-hub's comparison): at a mouse every control of the Inbox is 24 px at least (the row's name button was 18 px in its 36 px row); a native checkbox is the browser's own control
                const small = await ev(`[...document.querySelectorAll('#inbox-view button, #inbox-view select, #inbox-view input:not([type=checkbox]):not([type=hidden]), #inbox-view a[href]')].filter(e => e.getClientRects().length && !e.closest('[hidden]') && getComputedStyle(e).visibility !== 'hidden').map(e => { const r = e.getBoundingClientRect(); return [e.tagName, (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]; }).filter(x => x[2] < 24 || x[3] < 24)`);
                const smallIn = () => ev(`[...document.querySelectorAll('#inbox-view button, #inbox-view select, #inbox-view input:not([type=checkbox]):not([type=hidden]), #inbox-view a[href]')].filter(e => e.getClientRects().length && !e.closest('[hidden]') && getComputedStyle(e).visibility !== 'hidden').map(e => { const r = e.getBoundingClientRect(); return [e.tagName, (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]; }).filter(x => x[2] < 24 || x[3] < 24)`);
                assert.deepEqual(small, [], at + 'every Inbox control is 24 px at least at a mouse: ' + JSON.stringify(small));
                for (const folder of ['tasks', 'saved']) { await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('${folder}')).then(() => true)`); await new Promise(r => setTimeout(r, 600)); /* sleep-ok: the folder's table is drawn */ const sm = await smallIn(); assert.deepEqual(sm, [], at + folder + ': every control is 24 px at least at a mouse: ' + JSON.stringify(sm)); }
                console.log('PASS ' + at + 'no mail rows on a desktop');
                continue;
            }
            // Needs you on a phone is the ledger (v19) on the row library (task #22474): each wait an article.nl-row named "Permission: <title>. …", its title bold while new, the New mark and the time at the right, Dismiss in the row's ⋯ menu, every row inside the width
            const LROWS = `(() => { document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); return [...document.querySelectorAll('${T} .nl-row')].map(r => { const q = s => r.querySelector(s), R = e => e.getBoundingClientRect(), b = R(r), when = q('.nl-when'), more = q('.nl-more-toggle'), title = q('.nl-title');
                return { h: Math.round(b.height), title: title ? title.textContent : '', label: r.getAttribute('aria-label') || '', bold: title ? +getComputedStyle(title).fontWeight : 0, isNew: !!q('.nl-new'), when: when ? when.textContent : '', whenRight: when ? Math.round(innerWidth - R(when).right) : -1,
                    fits: Math.round(b.left) >= 0 && Math.round(b.right) <= innerWidth && r.scrollWidth <= r.clientWidth + 1, command: (q('.nl-command') || {}).textContent || '', more: more ? Math.round(Math.min(R(more).width, R(more).height)) : 0,
                    moreLabel: more ? more.getAttribute('aria-label') || '' : '' }; }); })()`; // a group without a question is folded (v19): it is opened, so every row is measured as drawn
            // on a phone a row's actions are in its ⋯ (the row library's menu, task #22474): each row's menu is opened, its items read, and closed again
            const menus = async () => { const out = [];
                for (let k = 0; k < await ev(`document.querySelectorAll('${T} .nl-row').length`); k++) {
                    const more = `document.querySelectorAll('${T} .nl-row')[${k}].querySelector('.ir-more')`;
                    if (!(await ev(`!!(${more})`))) { out.push([]); continue; }
                    await ev(`${more}.click(); true`);
                    await waitFor(`(m => m && m.getAttribute('aria-expanded') === 'true' && document.getElementById(m.getAttribute('aria-controls'))?.hidden === false)(${more})`, at + 'a row\'s ⋯ opens its menu', 4000);
                    out.push(await ev(`[...document.getElementById((${more}).getAttribute('aria-controls')).querySelectorAll('[role^=menuitem]')].map(b => b.textContent.trim())`));
                    await ev(`${more}.click(); true`);
                    await waitFor(`(${more}).getAttribute('aria-expanded') === 'false'`, at + 'and closes it', 4000);
                }
                return out; };
            const withMenus = async () => { const list = await ev(LROWS), items = await menus(); return list.map((x, k) => ({ ...x, menu: items[k], dismiss: (items[k] || []).includes('Dismiss') })); };
            let r = await withMenus();
            await shot(`inbox-mail-needs-${w}`);
            assert.equal(r.length, 2, at + 'two Needs you rows ' + JSON.stringify(r));
            for (const x of r) {
                assert.ok(x.title && x.label.startsWith(`Unread. Permission: ${x.title}. `) && x.bold >= 600 && x.isNew, at + 'a named row (its label is Unread while it is new, then its kind and title, the row library\'s name: task #22510), the title bold and the New mark while unread ' + JSON.stringify(x));
                assert.ok(x.dismiss && x.more >= 44 && x.moreLabel === `More actions: ${x.title}`, at + 'Dismiss stays one tap away in the row\'s 44 px menu (#20203; v19 has no inline row buttons on a phone) ' + JSON.stringify(x));
                assert.ok(x.when && x.whenRight >= 0 && x.whenRight <= 60 && x.fits, at + 'the time is at the right and the row is inside the width ' + JSON.stringify(x));
            }
            assert.ok(r.some(x => /go test \.\/pkg\/\.\.\. -run TestMailRows/.test(x.command) && /^Agent One /.test(x.title)) && r.some(x => /^Agent Two /.test(x.title)), at + 'each row names its agent and what it asks (the command whole) ' + JSON.stringify(r));
            // #9999 (the beta tester: the Inbox picker looked like a heading, not a switcher), now the ONE tab strip (#11236, #11239 slice A): 44 px text tabs, the open one underlined 3 px in the accent, the others plain secondary text
            const trig = await ev(`(() => { const nav = document.querySelector('${T.split(' ')[0]} .view-list-nav, .view-list-nav'); if (!nav) return null; const t = [...nav.querySelectorAll('.view-list-item')].filter(b => b.getClientRects().length), cur = t.find(b => b.getAttribute('aria-current') === 'true'), rest = t.find(b => b !== cur);
                return { n: t.length, h: Math.min(...t.map(b => Math.round(b.getBoundingClientRect().height))), line: cur ? getComputedStyle(cur).borderBottomWidth : null, restLine: rest ? getComputedStyle(rest).borderBottomColor : null, curColor: cur ? getComputedStyle(cur).color : null, restColor: rest ? getComputedStyle(rest).color : null }; })()`);
            assert.ok(!trig || trig.n === 0, at + 'the phone draws no folder tab strip (the ☰ drawer lists the folders, #13596): ' + JSON.stringify(trig));
            assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, at + 'no sideways scroll');
            // every waiting row keeps Dismiss, a sign-in row too, and the times line up (#137104, #20203)
            const reseed = list => ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = ${JSON.stringify(list)}; m.updateInboxTab(); return true; })()`);
            const signIn = { ...AGENTS[1], name: 'ag-three', session_id: '00000003-0000-4000-8000-000000000003', display_name: 'Agent Three', waiting_kind: 'login', waiting_summary: 'Sign in', board_project: 'team-c' };
            await reseed([AGENTS[0], signIn]);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 2 && [...document.querySelectorAll('${T} .nl-row')].some(r => /Agent Three/.test(r.textContent))`, at + 'a permission row and a sign-in row', 8000);
            let al = await withMenus();
            assert.ok(al.length === 2 && al.every(x => x.dismiss && x.fits) && new Set(al.map(x => x.whenRight)).size === 1, at + 'every waiting row has Dismiss, with aligned times (#20203): ' + JSON.stringify(al));
            await reseed([signIn]);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 1`, at + 'a list of one sign-in row', 8000);
            al = await withMenus();
            assert.ok(al.length === 1 && al[0].dismiss && al[0].fits, at + 'a lone sign-in row has Dismiss and stays inside the width: ' + JSON.stringify(al));
            await reseed(AGENTS);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 2`, at + 'the two waiting agents again', 8000);
            // the marker's `since` is in the future: every seeded task counts as read, so the plain row is measured
            const readAs = since => ev(`localStorage.setItem('coral.inbox.read.v1', JSON.stringify({ since: ${since}, items: {} })); true`);
            const showTasks = async n => { await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('tasks')).then(() => true)`); await waitFor(`document.querySelectorAll('${T} tr.dt-mailed').length === 3`, at + n, 10000); };
            await readAs('Date.now() + 1e10');
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('tasks')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} tr.dt-mailed').length === 3`, at + 'the three tasks as mail rows', 10000);
            r = await rows();
            for (const x of r) {
                assert.ok(x.h === x.expectedHeight && !x.ask && !x.dot && x.stacked && x.leadW >= 44 && x.open, at + 'a task uses the Normal stack at least 72px plus its 1px divider, growing only for wrapped content, no unread dot ' + JSON.stringify(x));
                assert.ok(x.bold <= 500, at + 'no unread bold where nothing is unread ' + JSON.stringify(x));
            }
            assert.deepEqual(r.map(x => x.snippet), ['Queued', 'In progress', 'In review'], at + 'the state is the first words');
            // a task nobody has opened is as tall as a read one: the dot adds no height (so the list does not jump as rows are opened)
            const readHeights = r.map(x => x.h);
            await readAs('0');
            await showTasks('the three tasks again, unread');
            r = await rows();
            for (const x of r) assert.ok(x.h === x.expectedHeight && x.dot && x.bold >= 600 && x.stacked, at + 'an unread task keeps the Normal stack at least 72px plus its 1px divider, growing only for wrapped content, with the dot and the title at 600 ' + JSON.stringify(x));
            assert.deepEqual(r.map(x => x.h), readHeights, at + 'an unread row is exactly as tall as a read one');
            await readAs('Date.now() + 1e10');
            await showTasks('the three tasks read again');
            // forced colors draws no shadow: the divider between the rows is a border there
            await Emulation.setEmulatedMedia({ features: [{ name: 'forced-colors', value: 'active' }] });
            await waitFor(`getComputedStyle(document.querySelector('${T} tr.dt-mailed')).borderBottomWidth === '1px'`, at + 'a mail row keeps a divider in forced colors', 4000);
            await Emulation.setEmulatedMedia({ features: [{ name: 'forced-colors', value: 'none' }] });
            await waitFor(`getComputedStyle(document.querySelector('${T} tr.dt-mailed')).borderBottomWidth === '0px'`, at + 'and the divider is the shadow again', 4000);
            // at 200% text the title and the first words stack (a line each), neither cut to a few letters, and the time keeps its space (#9646)
            await ev(`document.documentElement.style.fontSize = '200%'; true`);
            await waitFor(`document.querySelector('${T} .dt-mail-line') && getComputedStyle(document.querySelector('${T} .dt-mail-line')).flexDirection === 'column'`, at + 'the line stacks at 200% text', 4000);
            const big = await ev(`(() => [...document.querySelectorAll('${T} tr.dt-mailed')].map(tr => { const t = tr.querySelector('.dt-mail-title').getBoundingClientRect(), n = tr.querySelector('.dt-mail-snippet').getBoundingClientRect(), tm = tr.querySelector('.dt-mail-time').getBoundingClientRect(); return { stacked: n.top >= t.bottom - 1, titleW: Math.round(t.width), snippetW: Math.round(n.width), timeIn: tm.right <= innerWidth - 11 && tm.left >= 0, over: document.documentElement.scrollWidth - innerWidth }; }))()`);
            assert.ok(big.every(x => x.stacked && x.titleW >= 120 && x.snippetW >= 120 && x.timeIn && x.over <= 1), at + 'title and snippet stack and keep room, the time keeps its space ' + JSON.stringify(big));
            await shot(`inbox-mail-tasks-${w}-200`);
            await ev(`document.documentElement.style.fontSize = ''; true`);
            await waitFor(`getComputedStyle(document.querySelector('${T} .dt-mail-line')).flexDirection === 'row'`, at + 'and back to one line at 100%', 4000);
            const edge = await ev(`(() => { const b = document.querySelector('${T} .dt-box').getBoundingClientRect(), tr = document.querySelector('${T} tr.dt-mailed').getBoundingClientRect(), sb = document.querySelector('${T} .dt-sortbar'); return { left: Math.round(b.left), right: Math.round(innerWidth - b.right), tr: [Math.round(tr.left), Math.round(tr.right)], sort: !!sb && getComputedStyle(sb).display !== 'none', border: getComputedStyle(document.querySelector('${T} .dt-box')).borderLeftWidth }; })()`);
            const CLIP = `(() => [...document.querySelectorAll('${T} tr.dt-mailed')].map(tr => { const t = tr.querySelector('.dt-mail-time').getBoundingClientRect(), r = tr.getBoundingClientRect(), w = tr.querySelector('.dt-mail-time').scrollWidth; return { gap: Math.round(innerWidth - t.right), rowRight: Math.round(r.right), clipped: w > Math.ceil(t.width) }; }))()`;
            const clip = await ev(CLIP);
            assert.ok(clip.every(x => x.gap >= 12 && x.rowRight <= w && !x.clipped), at + 'the time keeps the 12 px right padding and is never cut, under the selection tint too ' + JSON.stringify(clip));
            assert.ok(edge.left === 0 && edge.right === 0 && edge.border === '0px' && edge.sort, at + 'the Normal rows run edge to edge, with their Sort bar and no card ' + JSON.stringify(edge));
            assert.ok(r.every(x => /^(now|\d+m|\d+:\d\d\s?[AP]M|Yesterday|[A-Z][a-z]{2}( \d+(, \d{4})?)?)$/.test(x.time)), at + 'short times ' + JSON.stringify(r.map(x => x.time)));
            assert.deepEqual(r.map(x => x.title), ['Pick the release date', 'Check <img src=x onerror="window.__pwn=1"> the logo', 'Approve the budget'], at + 'the titles, as text');
            assert.equal(await ev(`window.__pwn`), undefined, at + 'a title is text, never markup');
            // the team after a title two rows share (a Goals or Tasks row has no room for it otherwise); Needs you always names it (#9654)
            const dup = await ev(`(async () => { const DT = await import((window.__coralStatic || '/static/') + 'data_table.js'); const host = document.createElement('div'); host.id = 'zz-dup'; host.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg-primary);overflow:auto'; document.body.append(host);
                const rows = [{ t: 'Ship it', team: 'alpha' }, { t: 'Ship it', team: 'beta' }, { t: 'Only one', team: 'alpha' }];
                host.append(DT.dataTable({ label: 'dup', rows, rowKey: r => r.team + r.t, open: () => {}, columns: [{ key: 'title', label: 'Title', primary: true, cell: r => r.t }], mail: r => ({ lead: { text: r.t }, title: r.t, team: r.team, snippet: 'Queued', time: '1m' }) }).el);
                const out = [...host.querySelectorAll('tr.dt-mailed')].map(tr => [tr.querySelector('.dt-mail-title').textContent, (tr.querySelector('.dt-mail-team') || {}).textContent || '']); host.remove(); return out; })()`);
            assert.deepEqual(dup, [['Ship it', ' - alpha'], ['Ship it', ' - beta'], ['Only one', '']], at + 'two rows with one title say their team after it, a unique one does not ' + JSON.stringify(dup));
            // a narrow Needs you row cuts the agent's name before the team: the computer ends the team, and it is what tells two same-named teams apart; measured on what is drawn, at 100% and 200% text (#9664)
            const FIT = `(async () => { const DT = await import((window.__coralStatic || '/static/') + 'data_table.js'); document.getElementById('zz-fit')?.remove(); const host = document.createElement('div'); host.id = 'zz-fit'; host.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg-primary);overflow:auto'; document.body.append(host);
                const rows = [{ n: 'Orchestrator of the whole release team', team: 'alpha (Berlin office laptop A)' }, { n: 'Orchestrator of the whole release team', team: 'alpha (Berlin office laptop B)' }];
                host.append(DT.dataTable({ label: 'fit', rows, rowKey: r => r.team, open: () => {}, columns: [{ key: 'n', label: 'Agent', primary: true, cell: r => r.n }], mail: r => ({ lead: { text: r.n }, title: r.n, team: r.team, teamAlways: true, ask: 'Wants to run a command', time: '12m', unread: true, mark: 'attention' }) }).el); await Promise.resolve(); // the row flags (task #25461) are set in a microtask, before any paint
                return [...host.querySelectorAll('tr.dt-mailed')].map(tr => { const t = tr.querySelector('.dt-mail-team'), n = tr.querySelector('.dt-mail-title'); const ln = getComputedStyle(tr.querySelector('.dt-mail-line')); return { team: t.textContent, teamCut: t.scrollWidth > t.clientWidth + 1, teamW: Math.round(t.clientWidth), agentW: Math.round(n.clientWidth), dir: ln.flexDirection, wrap: ln.flexWrap }; }); })()`;
            const fit100 = await ev(FIT);
            await shot(`inbox-mail-fit-${w}-100`);
            assert.ok(fit100.every(x => !x.teamCut) && new Set(fit100.map(x => x.team)).size === 2, at + 'the team is whole on a narrow Needs you row, the two teams read differently ' + JSON.stringify(fit100));
            await ev(`document.documentElement.style.fontSize = '200%'; true`);
            const fit200 = await ev(FIT);
            await shot(`inbox-mail-fit-${w}-200`);
            await ev(`document.documentElement.style.fontSize = ''; document.getElementById('zz-fit')?.remove(); true`);
            assert.ok(fit200.every(x => !x.teamCut), at + 'and at 200% text ' + JSON.stringify(fit200));
            assert.ok(fit200.every(x => x.dir === 'row' && x.wrap === 'wrap'), at + 'a line with a team wraps at 200% text (a row with its team on its own line), it does not stack as a column: ' + JSON.stringify(fit200));
            await shot(`inbox-mail-tasks-${w}`);
            // a tap on the avatar selects (no gesture): the row takes the tint, the avatar is a check, the bar says how many; a tap on a row while selecting toggles it; the last one off ends selecting
            const sel = () => ev(`(() => { const trs = [...document.querySelectorAll('${T} tr.dt-mailed')]; const tick = e => e && getComputedStyle(e).display !== 'none'; return { on: trs.map(t => t.classList.contains('dt-selected')), pressed: trs.map(t => t.querySelector('button.dt-mail-lead').getAttribute('aria-checked')), tick: trs.map(t => tick(t.querySelector('.dt-mail-tick'))), bar: (document.querySelector('.team-tb-selection .dt-bar-count') || {}).textContent || '', lead: Math.round(trs[0].querySelector('button.dt-mail-lead').getBoundingClientRect().height), page: getComputedStyle(document.getElementById('inbox-page')).display }; })()`);
            await ev(`document.querySelectorAll('${T} tr.dt-mailed button.dt-mail-lead')[0].click(); true`);
            await waitFor(`document.querySelectorAll('${T} tr.dt-mailed.dt-selected').length === 1`, at + 'the avatar selects a task', 4000);
            await waitFor(`!!document.querySelector('.dt-bar-count')`, at + 'the selection bar (its code loads on the first selection)', 8000);
            let q = await sel();
            const clip2 = await ev(CLIP);
            assert.ok(clip2.every(x => x.gap >= 12 && !x.clipped), at + 'and still, with a row selected ' + JSON.stringify(clip2));
            assert.deepEqual([q.on, q.pressed, q.tick, q.bar], [[true, false, false], ['true', 'false', 'false'], [true, false, false], '1 selected'], at + 'one selected: tint, pressed, a check, the bar ' + JSON.stringify(q));
            assert.ok(q.lead >= 44 && q.page === 'none', at + 'a 44 px select button, and the list is still on screen ' + JSON.stringify(q));
            assert.ok(await ev(`[...document.querySelectorAll('.team-tb-selection .dt-bar .btn, .team-tb-selection .dt-bar-action, .team-tb-selection .dt-bar-clear')].every(b => b.getBoundingClientRect().height >= 44)`), at + 'the selection bar\'s Mark done and Clear are 44 px targets');
            await shot(`inbox-mail-selected-${w}`);
            await ev(`document.querySelectorAll('${T} tr.dt-mailed button.dt-mail-open')[1].click(); true`);
            await waitFor(`document.querySelectorAll('${T} tr.dt-mailed.dt-selected').length === 2`, at + 'a tap on a row while selecting toggles it', 4000);
            await ev(`for (const b of document.querySelectorAll('${T} tr.dt-mailed button.dt-mail-lead')) if (b.getAttribute('aria-checked') === 'true') b.click(); true`);
            await waitFor(`document.querySelectorAll('${T} tr.dt-mailed.dt-selected').length === 0 && !document.querySelector('.team-tb-selection')`, at + 'unselecting the last ends selecting', 4000);
            await ev(`document.querySelector('${T} tr.dt-mailed button.dt-mail-open').click(); true`);
            await waitFor(`document.getElementById('inbox-page').getClientRects().length > 0 && !!document.querySelector('#inbox-page .ibx-reply-input')`, at + 'a tap opens the task', 10000);
            console.log('PASS ' + at + 'mail rows: Needs you and Tasks');
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
