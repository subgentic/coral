// The Servers tab of a self-hosted hub as a table and a server's page (#7638, UI/UX's 170 item 6): the registry is a table (Server, Status,
// Agents) with the name as the button that opens the server's page; the page has its facts and Test, Edit and Remove in a bar pinned at its
// foot (Remove the danger button, its confirmation in the bar), a text link back, and no buttons in the table rows. 1280 and 390 px.
// SHOT_DIR=<dir> saves screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { SIZING } = require('./helpers/table_sizing');
const { connect } = require('./agent_view_harness');
const { rowLines } = require('./helpers/row_lines');
const { setTheme } = require('./helpers/contrast');
const { coralReady } = require('./helpers/wait');

const SERVERS = [
    { id: 'local', label: 'studio-mac', local: true, status: 'online' },
    { id: 'epoch', label: 'epoch', url: 'https://epoch.example.net:8420', status: 'online' },
    { id: 'lan', label: 'LAN box', url: 'http://192.168.1.50:8420', status: 'unreachable', last_error: 'dial tcp: i/o timeout', allow_private: true, warning: 'the key crosses the network unencrypted; use https or a tunnel', last_seen: '2026-10-13T00:00:00Z' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const ok = name => console.log(`   ✓ ${name}`);
    const sceneShot = require('./helpers/scene_shots')(Page, 'automations-servers');
    const shot = async n => { if (process.env.SHOT_DIR) fs.writeFileSync(`${process.env.SHOT_DIR}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const R = window.fetch; window.__calls = []; window.__list = ${JSON.stringify(SERVERS)};
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname; const m = (o.method || 'GET').toUpperCase();
                const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
                if (p === '/api/health') return json(200, { status: 'ok', hub: true, version: '1.4.75' });
                if (p === '/api/servers' && m === 'GET') return json(200, window.__list);
                const t = p.match(/^\\/api\\/servers\\/([^/]+)(\\/test|\\/reconnect)?$/);
                if (t && t[2] && m === 'POST') { const verb = t[2].slice(1); window.__calls.push(verb + ' ' + t[1]); if (window.__slow) return new Promise(r => { window.__release = () => r(json(200, { id: t[1], label: t[1], status: 'unreachable', last_error: 'remote refused the connection: nothing is listening at that address and port' })); }); return json(200, verb === 'reconnect' ? { id: t[1], label: t[1], status: 'unreachable', last_error: 'remote refused the connection: nothing is listening at that address and port' } : { id: t[1], label: t[1], status: 'online' }); }
                if (t && m === 'DELETE') { window.__calls.push('delete ' + t[1]); window.__list = window.__list.filter(s => s.id !== t[1]); return json(200, {}); }
                return R(u, o); }; })();` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `at ${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`(async () => { const s = await import((window.__coralStatic || '/static/') + 'state.js'); s.state.hub = true; s.state.servers = ${JSON.stringify(SERVERS)}; s.state.liveSessions = [{ session_id: 'w1', name: 'waiter', agent_type: 'claude', server: 'lan', waiting_for_input: true }, { session_id: 'w2', name: 'busy', agent_type: 'claude', server: 'lan', waiting_for_input: false }, { session_id: 'w3', name: 'hinted', agent_type: 'codex', server: 'lan', waiting_for_input: true, waiting_kind: 'permission', waiting_since: new Date(Date.now() - 20000).toISOString(), display_activity_hint: 'working', display_activity_hint_at: new Date().toISOString() }]; window.switchNavTab('servers'); return true; })()`); // switched in the same breath: a screen's working hint is good for 10 s, and the page must render inside that // w3 is waiting by its hook but its screen says working: the Inbox does not count it, so neither does this page // one agent of LAN box waits for its person (the Needs you column)
            await ev(`window.switchNavTab('servers'); true`);
            await waitFor(`!!document.querySelector('#server-row-lan')`, 'the servers table');

            // 1. a table: Server, Status, Agents; the name opens the page; no Test, Edit or Remove in the rows
            const t = await ev(`(() => { const tb = document.querySelector('table.dt-table'); return { heads: [...tb.querySelectorAll('thead th')].map(h => (h.querySelector('.dt-sort span') || h.querySelector('.dt-head-text')).textContent.trim()), scopes: [...tb.querySelectorAll('thead th')].map(h => h.getAttribute('scope')), rows: tb.querySelectorAll('tbody tr').length,
                links: [...tb.querySelectorAll('tbody [data-action=open]')].map(b => (b.querySelector('.dt-name-text') || b).textContent.trim()), rowButtons: [...tb.querySelectorAll('tbody button')].filter(b => b.dataset.action !== 'open').length, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
            assert.deepEqual(t.heads, ['Computer', 'Tags', 'How', 'Status', 'Agents', 'Waiting', 'Last seen', 'Trusted device required', 'Version'], at + 'the columns, UI/UX\'s order (Goal #79, #9679): Tags stays by the name, its warning on the row; How after it, as the approved mock of task #25318; the trusted-device switch before Version (task #25487)');
            if (!mobile) { // the table's default sizes (#9856): the server's name is at least 24 characters, nothing scrolls sideways, at 1280 and at 1024
                for (const bw of [1280, 1024]) {
                    await Emulation.setDeviceMetricsOverride({ width: bw, height: h, deviceScaleFactor: 1, mobile: false }); await new Promise(r => setTimeout(r, 400)); // sleep-ok: the table follows its box
                    const z = await ev(SIZING('table.dt-table', 'server').replace("document.querySelector('table.dt-table')", "document.querySelector('table.dt-table').closest('.dt-box')"));
                    assert.ok(z && !z.scroll && z.name >= z.ch24 - 1, `${bw}: the server name is at least 24 characters and the table does not scroll sideways: ` + JSON.stringify(z));
                }
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: false }); await new Promise(r => setTimeout(r, 300)); // sleep-ok: back to the suite's width
            }
            assert.equal(await ev(`document.getElementById('servers-tab-title').checkVisibility()`), true, at + 'the table keeps the Servers title');
            assert.deepEqual(t.scopes, ['col', 'col', 'col', 'col', 'col', 'col', 'col', 'col', 'col']);
            const cols = await ev(`(() => { const cell = (id, k) => { const td = document.querySelector('#server-row-' + id + ' td[data-key="' + k + '"]'); return td ? td.textContent.trim() : null; }; return { needs: ['local', 'epoch', 'lan'].map(id => cell(id, 'needs')), seen: ['local', 'epoch', 'lan'].map(id => cell(id, 'seen')), sortable: [...document.querySelectorAll('table.dt-table thead th')].map(th => !!th.querySelector('.dt-sort')) }; })()`);
            assert.deepEqual(cols.needs, ['', '', '1'], at + 'Waiting (agents waiting for you on that computer, not the Inbox\'s count of files, questions and goals): nothing at zero, the count where an agent waits: ' + JSON.stringify(cols));
            assert.deepEqual(cols.seen.slice(0, 2), ['now', 'now'], at + 'Last seen is "now" while a server is online: ' + JSON.stringify(cols));
            assert.ok(cols.seen[2] && cols.seen[2] !== 'now' && cols.seen[2] !== '\u2014', at + 'and the time of contact for one that is not: ' + JSON.stringify(cols));
            assert.equal(await ev(`(() => { const t = document.querySelector('#server-row-lan .dt-name-text'); const w = t && t.closest('.servers-name').querySelector('.servers-warn'); return !!w && /warning$/.test(w.textContent.trim()) && w.getClientRects().length > 0; })()`), true, at + 'the unencrypted-key warning is on the row, by the name, at every width');
            if (mobile) { // a phone at 200% text (under 16 rem): Status leaves, its dot is before the name, Needs you stays, nothing overflows (UI/UX, #9683)
                await ev(`document.documentElement.style.fontSize = '32px'; true`); await new Promise(r => setTimeout(r, 500)); // sleep-ok: the page reflows at the new size
                const big = await ev(`(() => ({ statusHead: !!document.querySelector('table.dt-table thead th[data-key="status"]') && document.querySelector('table.dt-table thead th[data-key="status"]').getClientRects().length > 0, dots: ['local', 'epoch', 'lan'].map(id => { const d = document.querySelector('#server-row-' + id + ' .servers-name-dot'); return d && d.getClientRects().length > 0 ? d.getAttribute('aria-label') + '|' + d.title.split(':')[0] : null; }), needsLan: (document.querySelector('#server-row-lan td[data-key="needs"]') || {}).textContent, needsShown: !!document.querySelector('#server-row-lan td[data-key="needs"]') && document.querySelector('#server-row-lan td[data-key="needs"]').getClientRects().length > 0, over: document.documentElement.scrollWidth - innerWidth }))()`);
                assert.match(await ev(`document.querySelector('#server-row-lan [data-action=open]').getAttribute('aria-label')`), /Unreachable/, at + '200% text: the Status column has left, so the state word is in the lan button\'s name for a screen reader');
                assert.deepEqual({ ...big, over: 0 }, { statusHead: false, dots: ['Online|Online', 'Online|Online', 'Unreachable|Unreachable'], needsLan: '1', needsShown: true, over: 0 }, at + '200% text: the Status column has left, the dot is before the name with its word, Needs you stays: ' + JSON.stringify(big));
                assert.ok(big.over <= 0, at + '200% text: nothing runs sideways: ' + JSON.stringify(big));
                await ev(`document.documentElement.style.fontSize = ''; true`); await new Promise(r => setTimeout(r, 400)); // sleep-ok: back to the base size
            }
            const WARNING = 'the key crosses the network unencrypted; use https or a tunnel'; // the record's own words (SERVERS)
            const warn = await ev(`(() => { const t = document.querySelector('#server-row-lan .servers-warn'), btn = document.querySelector('#server-row-lan [data-action=open]'), word = t.querySelector('.servers-warn-word'), glyph = t.querySelector('.servers-warn-icon'); return { wordDisplay: getComputedStyle(word).display, title: t.title, aria: btn.getAttribute('aria-label'), tagW: Math.round(t.getBoundingClientRect().width), glyph: glyph.getClientRects().length > 0 }; })()`);
            assert.equal(warn.wordDisplay === 'none', mobile, at + 'the word "warning" drops on a narrow list and shows on a wide one: ' + JSON.stringify(warn));
            assert.equal(warn.title, WARNING, at + 'the tag\'s title is the record\'s words: ' + JSON.stringify(warn));
            assert.equal(warn.aria, 'Open LAN box, Unreachable, warning: ' + WARNING, at + 'the row\'s button names the warning in full, so a screen reader keeps the sentence when the word drops: ' + JSON.stringify(warn));
            assert.ok(warn.tagW > 0 && warn.glyph, at + 'the glyph stays visible when the word is dropped: ' + JSON.stringify(warn));
            assert.deepEqual(await ev(`(() => { const w = document.querySelector('#server-row-lan .servers-warn'), plain = document.querySelector('#server-row-epoch .dt-tag'); return { glyph: !!w.querySelector('.material-icons'), hidden: w.querySelector('.material-icons').getAttribute('aria-hidden'), colour: getComputedStyle(w).color !== getComputedStyle(plain).color }; })()`), { glyph: true, hidden: 'true', colour: true }, at + 'the warning has a glyph and the warning colour, not the plain tag grey');
            const look = await ev(`(() => { const cell = (id, k) => { const td = document.querySelector('#server-row-' + id + ' td[data-key="' + k + '"]'); return td; }; const title = document.getElementById('servers-tab-title'), tcs = getComputedStyle(title), intro = document.querySelector('.servers-intro-line'), ics = getComputedStyle(intro);
                return { status: ['local', 'epoch', 'lan'].map(id => { const td = cell(id, 'status'); return td.textContent.trim() + (td.querySelector('.servers-status-dot') ? '*' : '') + (td.querySelector('.dt-chip') ? ' PILL' : ''); }), agents: ['local', 'epoch', 'lan'].map(id => cell(id, 'agents').textContent.trim()),
                    title: [tcs.fontSize, tcs.fontWeight], intro: [ics.fontSize, ics.fontWeight, ics.color !== tcs.color, Math.round(intro.getBoundingClientRect().height) <= 24], more: (document.querySelector('.servers-intro-more > summary') || {}).textContent, bar: (document.getElementById('top-menu-label') || {}).textContent }; })()`);
            assert.deepEqual(look.status, ['Online*', 'Online*', 'Unreachable*'], at + 'the status is a dot and one word, not a pill: ' + JSON.stringify(look));
            assert.deepEqual(look.agents, ['', '', '3'], at + 'the Agents count alone under its header, nothing at zero: ' + JSON.stringify(look));
            assert.deepEqual(look.title, ['20px', '700'], at + 'the page title is 20/700: ' + JSON.stringify(look));
            assert.deepEqual(look.intro, ['13px', '400', true, true], at + 'the intro is secondary 13/400 on one line: ' + JSON.stringify(look));
            assert.equal(look.more, 'About API keys', at + 'the encryption sentence is behind a disclosure');
            assert.equal(await ev(`(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.servers-intro-more > summary')); return r.getClientRects().length; })()`), 1, at + 'the About API keys link stays on one line');
            if (mobile) assert.equal(look.bar, 'Computers', at + 'the phone app bar names the view: ' + JSON.stringify(look));
            const clipped = await ev(`[...document.querySelectorAll('table.dt-table tbody td.dt-td')].filter(td => td.getClientRects().length).filter(td => { const r = td.getBoundingClientRect(), edge = r.right - parseFloat(getComputedStyle(td).paddingRight); return [...td.querySelectorAll('*')].some(x => x.getClientRects().length && x.getBoundingClientRect().right > edge + 1); }).map(td => td.dataset.key + ': ' + td.textContent.trim().slice(0, 20))`); // an element wider than its cell runs into the next column
            assert.deepEqual(clipped, [], at + 'no cell content runs past its column (the longest status word, Unreachable, fits its column): ' + JSON.stringify(clipped));
            const seenOrder = async () => { await ev(`document.querySelector('table.dt-table thead th[data-key="seen"] .dt-sort').click(); true`); await new Promise(r => setTimeout(r, 150)); return ev(`[...document.querySelectorAll('table.dt-table tbody tr[data-key]')].map(r => r.dataset.key)`); }; // sleep-ok: the table redraws in a frame
            const first = await seenOrder(), second = await seenOrder();
            assert.equal(first.at(-1), 'lan', at + 'Last seen sorts: the most recent first, so the server heard from 14 days ago is last: ' + JSON.stringify(first));
            assert.equal(second[0], 'lan', at + 'and a second press reverses it: ' + JSON.stringify(second));
            assert.deepEqual(cols.sortable, [true, false, true, true, true, true, true, true, true], at + 'every header sorts but Tags: ' + JSON.stringify(cols));
            { // a computer that cannot start things says why in one sentence under its buttons (mock #20111), so that row has two lines; every other row is one
                const rows = await rowLines(ev, 'table.dt-table tbody tr[data-key]');
                const sayingWhy = await ev(`[...document.querySelectorAll('table.dt-table tbody tr[data-key]')].filter(tr => tr.querySelector('.computer-start-note')).map(tr => (tr.querySelector('.dt-primary, .dt-name-text') || tr).textContent.trim().slice(0, 40))`);
                assert.ok(rows.length >= 2, `${at}the servers: ${rows.length} rows measured`);
                assert.deepEqual(sayingWhy, [], `${at}the servers: no row carries a Start sentence (#20747: the starts are on the computer's page)`);
                assert.deepEqual(rows.filter(r => !r.normal && r.lines > 1), [], `${at}the servers: every row is one line (${JSON.stringify(rows)})`);
            } // Goal #79: a server is one line at both widths; a narrow list drops Tags, Version
            if (!mobile) assert.deepEqual(await ev(`[...document.querySelectorAll('table.dt-table tbody tr[data-key]')].filter(r => r.getClientRects().length).map(r => Math.round(r.getBoundingClientRect().height))`), [38, 38, 38], at + 'every Compact server row is 38 px at a mouse (the shared table density, #9734); none is taller for a Start sentence, the list has no Start column (#20747)');
            for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await sceneShot(`servers-list-${theme}-${w}`); } await setTheme(ev, 'dark'); // the scenes UI/UX looks at (written when the gate asks for shots)
            assert.equal(t.rows, 3, at + 'this hub and two servers');
            assert.deepEqual(t.links, ['epoch', 'LAN box'], at + 'each remote server\'s name opens its page; this hub has none');
            assert.equal(t.rowButtons, 0, at + 'no Test, Edit or Remove buttons in the table');
            assert.ok(t.overflow <= 0, at + 'no sideways scroll');
            await shot(`servers-table-${w}`);
            ok(at + 'the table: Server, Status, Agents, the name as the button');

            // 2. a server's page
            await ev(`document.querySelector('#server-row-lan [data-action=open]').click(); true`);
            await waitFor(`!!document.getElementById('servers-page-name')`, 'the page');
            const p = await ev(`(() => { const bar = document.querySelector('.servers-page .item-bar'), view = document.getElementById('servers-view'); const b = [...bar.querySelectorAll('button')]; const r = bar.getBoundingClientRect(), v = view.getBoundingClientRect();
                return { name: document.getElementById('servers-page-name').textContent.replace(/\\s+/g, ' ').trim(), back: document.getElementById('servers-back').textContent.trim(), focus: document.activeElement.id, buttons: b.map(x => x.textContent.trim()), remove: b.find(x => x.dataset.action === 'delete').classList.contains('btn-danger'), small: b.some(x => x.classList.contains('btn-small')), barBottomGap: Math.round(v.bottom - r.bottom),
                    facts: Object.fromEntries([...document.querySelectorAll('.servers-fact')].map(f => [f.querySelector('dt').textContent, f.querySelector('dd').textContent.replace(/\\s+/g, ' ').trim()])), error: (document.querySelector('.servers-row-error') || {}).textContent, table: !!document.querySelector('.servers-table'), overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
            assert.match(p.name, /^LAN box lan/, at + 'the name and id');
            assert.equal(p.back, '← Computers');
            assert.equal(p.focus, 'servers-back', at + 'the focus goes to the way back');
            if (w <= 600) { // slice D (#11239): a computer's page is a drill-down on a phone: one bar (a 44 px arrow, the name beside it), no bottom nav
                const dd = await ev(`(() => { const row = document.querySelector('#servers-view .phone-title-row'), back = document.getElementById('servers-back').getBoundingClientRect(), name = document.getElementById('servers-page-name').getBoundingClientRect(), nav = getComputedStyle(document.getElementById('phone-nav')).display; return { item: document.getElementById('servers-view').hasAttribute('data-phone-item'), rowH: row ? Math.round(row.getBoundingClientRect().height) : 0, w: Math.round(back.width), h: Math.round(back.height), beside: name.left >= back.right - 2 && name.top < back.bottom, nav }; })()`);
                assert.ok(dd.item && dd.rowH >= 56 && dd.w >= 44 && dd.h >= 44 && dd.beside && dd.nav === 'none', at + "a computer's page is a drill-down (one 56 px bar, a 44 px arrow beside the name, no nav): " + JSON.stringify(dd));
            }
            assert.deepEqual(p.buttons, ['Test', 'Reconnect', 'Edit', 'Approve through this hub', 'Remove'], at + 'the bar: a computer added by URL that the hub holds no owner secret for offers to set it up (#11378)');
            assert.equal(p.remove, true, at + 'Remove is the danger button');
            assert.equal(p.small, false, at + 'the normal button size');
            assert.ok(p.barBottomGap <= 1, at + 'the bar is at the foot of the page: ' + p.barBottomGap);
            assert.equal(p.facts.URL, 'http://192.168.1.50:8420'); assert.match(p.facts['Last seen'] || '', /\S/, at + 'last seen, as it is not online (#9798: was Last contact)'); assert.equal(p.facts['Last contact'], undefined, at + 'one word for the one fact'); assert.equal(p.facts.Agents, '3 agents'); // the three live sessions seeded for LAN box (one waits for the person, one only by its hook: the Needs you column counts the first)
            assert.match(p.error || '', /dial tcp: i\/o timeout/, at + 'the hub\'s own reason for the failure, not a guess');
            assert.match(await ev(`(document.querySelector('.servers-row-warn') || {}).textContent || ''`), /key crosses the network unencrypted/, at + 'the server\'s own page keeps the warning in words (the sentence a narrow row only has as its name and title)');
            assert.equal(p.table, false, at + 'the table is not on the page');
            assert.equal(await ev(`document.getElementById('servers-tab-title').checkVisibility()`), false, at + 'the page has no "Computers" title: its back link says it');
            assert.ok(p.overflow <= 0, at + 'no sideways scroll');
            await shot(`servers-page-${w}`);
            ok(at + 'the page: facts, a way back, Test, Edit, Approve through this hub and Remove pinned at the foot, Remove the danger button');

            // 2b. the owner-stamp button follows what the hub holds and how the computer was added (#11378): none for a computer set up over SSH once it has its secret ('Set up approvals' until then, #13251),
            // 'Change the Approve secret' for one the hub already holds a secret for, so the one label 'Approve through this hub' is only where there is none
            const barFor = async (mutate) => {
                await ev(`(async () => { window.__list = ${JSON.stringify(SERVERS)}.map(${mutate}); (await import((window.__coralStatic || '/static/') + 'state.js')).state.servers = window.__list.map(s => ({ ...s })); window.switchNavTab('agents'); window.switchNavTab('servers'); return true; })()`); // the live status too (liveServer reads state.servers): a status in the list alone is not what the page shows
                await waitFor(`!!document.querySelector('#server-row-lan [data-action=open]')`, 'the table again');
                await ev(`document.querySelector('#server-row-lan [data-action=open]').click(); true`);
                await waitFor(`!!document.getElementById('servers-page-name')`, 'the page again');
                return ev(`[...document.querySelectorAll('.servers-page .item-bar button')].map(b => b.textContent.trim())`);
            };
            assert.deepEqual(await barFor(`s => s.id === 'lan' ? { ...s, owner_stamp: true } : s`), ['Test', 'Reconnect', 'Edit', 'Change the Approve secret', 'Remove'], at + 'a computer the hub holds a secret for');
            const viaSsh = await barFor(`s => s.id === 'lan' ? { ...s, transport: 'ssh', ssh_target: 'rich@192.168.1.50:22', url: 'ssh://rich@192.168.1.50:22' } : s`);
            // it does not answer: Start Coral leads the page above the bar (task #26560), and what needs a running Coral (Upgrade, Set up approvals, Stop Coral) waits under Options
            assert.deepEqual(viaSsh, ['Test', 'Reconnect', 'Edit', 'Upgrade', 'Set up approvals', 'Stop Coral', 'Uninstall', 'Remove'], at + 'a computer set up over SSH that does not answer keeps every action (task #26560)');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.servers-page .item-bar details.servers-bar-more:not([open]) button')].map(b => b.textContent.trim())`), ['Upgrade', 'Set up approvals', 'Stop Coral'], at + 'what needs a running Coral waits under a closed Options while it does not answer (task #26560)');
            assert.equal(await ev(`(document.querySelector('.servers-down [data-action="ssh-start"]') || {}).textContent`), 'Start Coral on this computer', at + 'Start Coral leads the page while it does not answer (#15998, task #26560)');
            const sshOnline = await barFor(`s => s.id === 'lan' ? { ...s, status: 'online', transport: 'ssh', ssh_target: 'rich@192.168.1.50:22', url: 'ssh://rich@192.168.1.50:22' } : s`);
            assert.deepEqual(sshOnline.filter(b => !/^Upgrade|^Up to date/.test(b)), ['Test', 'Reconnect', 'Edit', 'Set up approvals', 'Stop Coral', 'Uninstall', 'Remove'], at + 'a computer set up over SSH that answers and that the hub holds no secret for has the button that sets it up (#13251: its setup could not install it)');
            assert.deepEqual((await barFor(`s => s.id === 'lan' ? { ...s, status: 'online', transport: 'ssh', ssh_target: 'rich@192.168.1.50:22', url: 'ssh://rich@192.168.1.50:22', owner_stamp: true } : s`)).filter(b => !/^Upgrade|^Up to date/.test(b)), ['Test', 'Reconnect', 'Edit', 'Stop Coral', 'Uninstall', 'Remove'], at + 'one that has its secret has no such button');
            assert.deepEqual(await barFor(`s => s`), ['Test', 'Reconnect', 'Edit', 'Approve through this hub', 'Remove'], at + 'back to the plain computer');
            await waitFor(`document.activeElement && document.activeElement.id === 'servers-back'`, 'the focus on the way back').catch(() => {});
            ok(at + 'the Approve through this hub button: only where the hub holds no secret, not for an SSH computer');

            // 3. Test stays on the page and sends the test; Edit opens the form in the page, Cancel returns to it
            await ev(`document.querySelector('.servers-page [data-action=test]').click(); true`);
            await waitFor(`window.__calls.includes('test lan')`, 'the test request');
            await waitFor(`!!document.getElementById('servers-page-name') && !document.querySelector('[data-action=test][disabled]')`, 'back on the page after the test');
            await ev(`document.querySelector('.servers-page [data-action=edit]').click(); true`);
            await waitFor(`!!document.getElementById('servers-form') && !!document.getElementById('servers-back')`, 'the edit form on the page');
            await ev(`[...document.querySelectorAll('#servers-form .sv-bar .btn')].find(b => b.textContent.trim() === 'Cancel').click(); true`);
            await waitFor(`!!document.getElementById('servers-page-name') && !document.getElementById('servers-form')`, 'the page again');
            ok(at + 'Test stays on the page; Edit is the form in the page, Cancel returns to the page');

            // 3b. Reconnect posts to /reconnect (never /test), stays on the page and says why the server is still unreachable
            // while it runs only Reconnect says so (Reconnecting..., aria-busy), Test keeps its name, and its explanation is a description, not only a tooltip
            await ev(`window.__slow = true; document.querySelector('.servers-page [data-action=reconnect]').click(); true`);
            await waitFor(`!!document.querySelector('.servers-page [data-action=reconnect][aria-busy=true]')`, 'Reconnect busy');
            const busy = await ev(`(() => { const r = document.querySelector('.servers-page [data-action=reconnect]'), te = document.querySelector('.servers-page [data-action=test]'); const d = document.getElementById(r.getAttribute('aria-describedby')); return { r: r.textContent.trim(), t: te.textContent.trim(), tBusy: te.getAttribute('aria-busy'), desc: d ? d.textContent.trim() : '', disabled: r.disabled && te.disabled }; })()`);
            assert.equal(busy.r, 'Reconnecting...', at + 'Reconnect says what it is doing'); assert.equal(busy.t, 'Test', at + 'Test keeps its name while Reconnect runs'); assert.equal(busy.tBusy, null, at + 'Test is not marked busy'); assert.equal(busy.disabled, true);
            assert.match(busy.desc, /restarts the hub's connection/, at + 'the explanation is the button\'s description');
            await ev(`window.__slow = false; window.__release(); true`);
            await waitFor(`window.__calls.includes('reconnect lan')`, 'the reconnect request');
            await waitFor(`!!document.getElementById('servers-page-name') && !document.querySelector('[data-action=reconnect][disabled]')`, 'back on the page after the reconnect');
            assert.match(await ev(`document.body.textContent`), /remote refused the connection: nothing is listening/, at + 'the toast names the cause');
            ok(at + 'Reconnect restarts the connection and the toast says why it is still unreachable');

            // 4. Remove asks in the bar; Cancel keeps it; Confirm removes it and goes back to the table
            await ev(`document.querySelector('.servers-page [data-action=delete]').click(); true`);
            await waitFor(`!!document.querySelector('.servers-page [data-action=delete-confirm]')`, 'the confirmation');
            assert.match(await ev(`document.querySelector('.servers-page').textContent`), /does not stop Coral/, at + 'Remove explains that Coral stays running');
            const c = await ev(`[...document.querySelectorAll('.servers-page .item-bar button')].map(b => [b.textContent.trim(), b.classList.contains('btn-danger')])`);
            assert.deepEqual(c, [['Cancel', false], ['Confirm remove', true]], at + 'the confirmation is in the bar, the danger button last');
            await ev(`document.querySelector('.servers-page [data-action=delete-cancel]').click(); true`);
            await waitFor(`!!document.querySelector('.servers-page [data-action=delete]')`, 'Cancel');
            assert.equal(await ev(`window.__calls.some(c => c.startsWith('delete'))`), false, at + 'Cancel removes nothing');
            await ev(`document.querySelector('.servers-page [data-action=delete]').click(); true`);
            await waitFor(`!!document.querySelector('.servers-page [data-action=delete-confirm]')`, 'the confirmation again');
            await ev(`document.querySelector('.servers-page [data-action=delete-confirm]').click(); true`);
            await waitFor(`window.__calls.includes('delete lan') && !!document.querySelector('table.dt-table') && !document.querySelector('#server-row-lan')`, 'the table without the server');
            ok(at + 'Remove asks in the bar; Confirm removes the server and returns to the table');

            // 5. the way back: the text link returns to the table with the focus on that server
            await ev(`document.querySelector('#server-row-epoch [data-action=open]').click(); true`);
            await waitFor(`!!document.getElementById('servers-back')`, 'the page');
            await ev(`document.getElementById('servers-back').click(); true`);
            await waitFor(`!!document.querySelector('table.dt-table')`, 'the table');
            assert.equal(await ev(`document.activeElement.closest('tr') && document.activeElement.closest('tr').id`), 'server-row-epoch', at + 'the focus is on the server it came from');
            ok(at + 'the way back returns to the table with the focus on that server');
            await ev(`window.__list = ${JSON.stringify(SERVERS)}; true`);
        }
        console.log('PASS servers page');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
