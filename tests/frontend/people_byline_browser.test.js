// Who sent what on a shared Coral (task #25340, the approved mock "who-sent-what" v2, part 1 and part 5): on a board with people from Hubs, each person's post shows one byline (a square mark with their
// initials, the name, then where they come from in small grey) in the row's sender slot and in the opened message's header; an agent's post keeps its round mark and name; the person at this computer is
// "(you) · this computer"; a person with no name yet is "Operator" with a dashed mark; a Coral Hub person is "Operator · Coral Hub" until Coral receives their email; the byline opens the person's card
// ("Comes from" set by Coral), which Escape closes back to the byline. Agents never get a name (the Go tests prove the routes); here the names are read by the page only.
// The Hub people are made the way the connector makes them: the posts are stamped with a link and a Hub person in the isolated server's database (no Hub is reached), and the links are paused rows
// that dial nothing. Everything it adds is removed at the end, whatever happens. With CORAL_SCREENSHOT_DIR set it saves the board at 1280 (dark) and 390 (light) and the card.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { sqliteExec, sqliteText } = require('./helpers/sqlite');
const { removeBoards } = require('./helpers/board_cleanup');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

const DATA = process.env.CORAL_TEST_DATA_DIR || '';
const B = 'people-25340-' + (Date.now() % 100000);
const LINKS = [['lnk-25340a01', 'https://maya-hub.example.invalid', 'maya-hub'], ['lnk-25340a02', 'https://team-hub.example.invalid', 'team-hub'], ['lnk-25340a03', 'https://app.coralhub.dev', 'Coral Hub']];
// Posts in order: who (a link and Hub person, 'local' for this computer, or an agent's id) and the words.
const POSTS = [
    ['lnk-25340a01', 'hub-user-0000a001', '@Lead Developer: the export page times out for invoices over 500 lines. Can you look today?'],
    ['agent', 'Lead Developer', '@Operator: yes. I can reproduce it with 800 lines.'],
    ['lnk-25340a03', 'hub-user-0000a003', '@Orchestrator: please hold the release until the export fix is in.'],
    ['local', '', '@Frontend Dev 3: use the wider table on the invoices page, as in the mock.'],
    ['lnk-25340a02', 'hub-user-0000a002', 'Which database should the staging server use?'],
    ['lnk-25340a02', 'hub-user-0000a004', '@QA Engineer: the login page is blank in Safari for me.'],
];
const NAMES = [['lnk-25340a01', 'hub-user-0000a001', 'Maya Chen'], ['lnk-25340a02', 'hub-user-0000a002', 'Jonas Weber']];

(async () => {
    assert.ok(DATA, 'CORAL_TEST_DATA_DIR names the isolated server\'s data folder (run_cdp_suites.mjs sets it)');
    const SESSIONS = path.join(DATA, 'sessions.db'), BOARD = path.join(DATA, 'messageboard.db');
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Input } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const shot = async (n, full = false) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', ...(full ? { captureBeyondViewport: true, clip: { x: 0, y: 0, width: (await Page.getLayoutMetrics()).cssContentSize.width, height: (await Page.getLayoutMetrics()).cssContentSize.height, scale: 1 } } : {}) })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    const theme = t => ev(`(async () => { const sc = await import(${S} + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(t)}); return true; })()`);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const q = s => s.replace(/'/g, "''");
    let launchAcked = false;
    const cleanUp = async () => {
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')}, 'local');`);
        if (launchAcked) await restoreLaunchNotice(ev).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {});
    };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/');
        if (launchAcked) await coralReady();

        console.log('1. A board with posts from three Hubs, this computer and an agent');
        for (const [l, origin, label] of LINKS) sqliteExec(SESSIONS, `INSERT OR REPLACE INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES ('${l}', '${origin}', 'srv-25340', '${q(label)}', '', 'paused', 'interact', '2026-12-09T00:00:00Z', 'added');`);
        const ids = [];
        for (const [who, user, content] of POSTS) {
            const r = await api('POST', `/api/board/${B}/messages`, { subscriber_id: who === 'agent' ? user : 'Operator', content });
            assert.ok(r.status === 200 || r.status === 201, `post: ${r.status} ${JSON.stringify(r.body)}`);
            ids.push(r.body.id);
            if (who.startsWith('lnk-')) sqliteExec(BOARD, `UPDATE board_messages SET origin = 'hub_operator', hub_user = '${user}', via_link = '${who}', via_hub_user = '${user}' WHERE id = ${Number(r.body.id)};`); // as the connector stamps a Hub person's post
        }
        for (const [l, u, n] of NAMES) sqliteExec(BOARD, `INSERT OR REPLACE INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES ('${l}', '${u}', '${q(n)}', '2026-12-09T08:55:00Z', 'self');`);
        const named = await api('PUT', '/api/people/local/name', { name: 'Alex Kim' });
        assert.equal(named.status, 200, JSON.stringify(named.body));
        const bad = await api('PUT', '/api/people/local/name', { name: '<b>Operator</b>' });
        assert.equal(bad.status, 400, 'a name with < > is refused');
        const people = await api('GET', '/api/people');
        assert.equal(people.status, 200);
        assert.equal(people.body.me, 'local');
        assert.ok(!JSON.stringify(people.body).includes('hub-user-') && !JSON.stringify(people.body).includes('lnk-'), 'the stamp never reaches the page');
        console.log('   \u2713');

        const open = async (w, h, mobile, t) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(); await theme(t);
            const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await loaded; await coralReady();
            await waitFor(`document.querySelectorAll('#mb-messages > .mb-message .mb-row-sender .by').length === 5`, 'five bylines in the rows', { timeout: 15000 });
            await settle(300);
        };
        const rowOf = i => `document.querySelector('#mb-messages > .mb-message[data-message-id="${ids[i]}"]')`;
        const sender = i => ev(`(() => { const s = ${rowOf(i)}.querySelector('.mb-row-sender'), by = s.querySelector('.by'), mark = s.querySelector('.pav'); return { name: by ? by.querySelector('b').textContent : s.textContent.trim(), you: !!by?.querySelector('i'), via: by ? by.querySelector('.via')?.textContent || '' : '', mark: mark ? mark.textContent : '', cls: mark ? mark.className : '', round: !!s.querySelector('.mb-row-avatar'), bg: mark ? getComputedStyle(mark).backgroundColor : '' }; })()`);

        console.log('2. Each person\'s row: mark, name, where from; the agent keeps its round mark (1280, dark)');
        await open(1280, 900, false, 'dark');
        const s = []; for (let i = 0; i < POSTS.length; i++) s.push(await sender(i));
        assert.deepEqual([s[0].name, s[0].via, s[0].mark, s[0].you], ['Maya Chen', 'maya-hub', 'MC', false]);
        assert.ok(s[1].round && !s[1].mark && /Lead Developer/.test(s[1].name), `the agent keeps its look: ${JSON.stringify(s[1])}`);
        assert.deepEqual([s[2].name, s[2].via, s[2].mark], ['Operator', 'Coral Hub', 'Op'], 'a Coral Hub person: Operator until Coral receives their email');
        assert.match(s[2].cls, /\banon\b/);
        assert.deepEqual([s[3].name, s[3].via, s[3].mark, s[3].you], ['Alex Kim', '', 'AK', true], 'the person looking, their own post from this computer: "(you)", no "this computer" (task #26756)');
        assert.deepEqual([s[4].name, s[4].via, s[4].mark], ['Jonas Weber', 'team-hub', 'JW']);
        assert.deepEqual([s[5].name, s[5].via, s[5].mark], ['Operator', 'team-hub', 'Op'], 'no name yet: Operator, with the Hub after it');
        const colours = new Set([s[0], s[3], s[4]].map(x => x.bg));
        assert.equal(colours.size, 3, `three named people, three colours: ${[...colours]}`);
        assert.equal(await ev(`getComputedStyle(${rowOf(0)}.querySelector('.via')).fontSize`), '12px');
        assert.equal(await ev(`${rowOf(0)}.querySelector('.mb-row-toggle .by[tabindex]')`), null, 'no focus stop inside the row\'s own button');
        await shot('people-board-1280-dark');
        console.log('   \u2713');

        console.log('3. The opened post: the byline opens the card; Escape closes it back to the byline');
        await ev(`${rowOf(4)}.querySelector('.mb-row-toggle').click(); true`);
        await waitFor(`!!${rowOf(4)}.querySelector(':scope > .mb-row-byline .by[role="button"]')`, 'the opened post\'s byline', { timeout: 5000 });
        assert.equal(await ev(`${rowOf(4)}.querySelector('.mb-row-actions [data-on-click="mb-msg-reply"]').dataset.sender`), 'Operator', 'Reply still names the sender as the agents know them');
        assert.equal(await ev(`${rowOf(4)}.querySelector('.mb-hub-user-badge')`), null, 'the byline says who: no "Operator via Coral Hub" chip');
        await ev(`${rowOf(4)}.querySelector(':scope > .mb-row-byline .by').focus(); true`);
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await waitFor(`!!document.querySelector('.person-card')`, 'the card', { timeout: 5000 });
        const card = await ev(`(() => { const c = document.querySelector('.person-card'); return { role: c.getAttribute('role'), name: c.querySelector('.hh b').textContent, about: c.querySelector('.hh span:not(.pav)').textContent, dl: [...c.querySelectorAll('dd')].map(d => d.textContent), foot: c.querySelector('.gfoot').textContent }; })()`);
        assert.equal(card.role, 'dialog');
        assert.equal(card.name, 'Jonas Weber');
        assert.equal(card.about, 'A name this person typed. Coral has not checked it.');
        assert.equal(card.dl[0], 'Hub team-hub, person 1');
        assert.match(card.dl[1], /^(today \d\d:\d\d|\d+ \w+ \d\d:\d\d)$/);
        assert.equal(card.dl[2], '1 post or action');
        assert.equal(card.foot, 'The line "Comes from" is set by Coral and cannot be typed.');
        await shot('people-card-1280-dark');
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await waitFor(`!document.querySelector('.person-card')`, 'the card closed', { timeout: 3000 });
        assert.equal(await ev(`document.activeElement === ${rowOf(4)}.querySelector(':scope > .mb-row-byline .by')`), true, 'the focus is back on the byline');
        console.log('   \u2713');

        console.log('3a. The Operator\'s own post from this computer, opened: "(you)", no "this computer"; another computer\'s post keeps where it comes from (task #26756)');
        await ev(`${rowOf(3)}.querySelector('.mb-row-toggle').click(); true`);
        await waitFor(`!!${rowOf(3)}.querySelector(':scope > .mb-row-byline .by[role="button"]')`, 'my opened post\'s byline', { timeout: 5000 });
        const mine = await ev(`(() => { const by = ${rowOf(3)}.querySelector(':scope > .mb-row-byline .by'); return { label: by.getAttribute('aria-label'), text: by.textContent, via: !!by.querySelector('.via') }; })()`);
        assert.deepEqual(mine, { label: 'Alex Kim (you)', text: 'Alex Kim(you)', via: false }, JSON.stringify(mine));
        assert.equal(await ev(`${rowOf(4)}.querySelector(':scope > .mb-row-byline .by').getAttribute('aria-label')`), 'Jonas Weber, team-hub');
        await shot('people-board-mine-open-1280-dark');
        console.log('   \u2713');

        console.log('3b. The Chat view: each person\'s post has the byline in its header (it opens the card); the agent\'s keeps its name');
        await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Chat' && b.closest('.mb-table-tools, .board-view-toggle, [role="group"]')).click(); true`);
        await waitFor(`!document.getElementById('mb-messages').classList.contains('mb-table')`, 'the Chat view', { timeout: 5000 });
        const heads = await ev(`[...document.querySelectorAll('#mb-messages > .mb-message .mb-message-header .mb-agent-name')].map(h => { const by = h.querySelector('.by[role="button"]'); return by ? by.querySelector('b').textContent + '|' + (by.querySelector('.via')?.textContent || '') : 'agent:' + h.textContent.trim(); })`);
        assert.ok(heads.includes('Jonas Weber|team-hub') && heads.includes('Alex Kim|') && heads.some(h => /^agent:.*Lead Developer/.test(h)), JSON.stringify(heads));
        assert.equal(await ev(`document.querySelectorAll('#mb-messages .mb-hub-user-badge').length`), 0, 'no "Operator via Coral Hub" chip beside a byline');
        assert.equal(await ev(`[...document.querySelectorAll('#mb-messages .by b')].filter(b => b.offsetParent && b.textContent === 'Jonas Weber').length`), 1, 'one byline a post, also for the post opened in the Table view');
        await shot('people-board-chat-1280-dark');
        await ev(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Table' && b.closest('.mb-table-tools, .board-view-toggle, [role="group"]')).click(); true`);
        await waitFor(`document.getElementById('mb-messages').classList.contains('mb-table')`, 'the Table view again', { timeout: 5000 });
        console.log('   \u2713');

        console.log('3c. Agent chat/composer/terminal: one writer hides attribution; two reveal both');
        const mayaKey = await ev(`(async()=>{const p=await import(${S}+'people.js'); return p.people('local').list.find(x=>x.name==='Maya Chen').key;})()`);
        await require('./helpers/agent_people_cases')({ ev, waitFor, boardFile: BOARD, mayaKey, mayaLink: LINKS[0][0], mayaUser: 'hub-user-0000a001' });
        console.log('   \u2713');

        if (process.platform !== 'win32') { // the ready mock's wrapper is POSIX, as needs_input_one_popup's live part (task #27603)
            console.log('3d. Production agent view: writer threshold, responsive bylines, HTTP terminal event');
            await require('./helpers/agent_people_live_cases')({ ev, waitFor, api, boardFile: BOARD, mayaKey, mayaLink: LINKS[0][0], mayaUser: 'hub-user-0000a001', Emulation, Input, shot, theme });
            console.log('   \u2713');
        }

        console.log('4. A phone (390, light): the same bylines, the grey part may wrap, nothing runs out of the row');
        await open(390, 844, true, 'light');
        const t = []; for (let i = 0; i < POSTS.length; i++) t.push(await sender(i));
        assert.deepEqual(t.map(x => x.name), s.map(x => x.name));
        const over = await ev(`[...document.querySelectorAll('#mb-messages > .mb-message .mb-row-sender')].filter(e => e.getBoundingClientRect().right > innerWidth + 0.5).length`);
        assert.equal(over, 0, 'no sender runs past the screen');
        await shot('people-board-390-light');
        console.log('   \u2713');

        console.log('5. Agents never get a name: the board as an agent reads it carries only the opaque key');
        const msgs = await api('GET', `/api/board/${B}/messages/all?limit=50`);
        const text = JSON.stringify(msgs.body);
        for (const n of ['Maya Chen', 'Jonas Weber', 'Alex Kim', 'lnk-25340a01']) assert.ok(!text.includes(n), `the board's messages never carry ${n}`); // (hub_user, the Hub's pseudonym, has been on a Hub post since #3404: not a name)
        assert.ok(/"person":"p-[0-9a-f]{16}"/.test(text) && /"person":"local"/.test(text), 'each person\'s post carries its key');
        assert.equal(sqliteText(BOARD, `SELECT COUNT(*) FROM hub_operator_actions WHERE path LIKE '%Maya%' OR path LIKE '%Alex Kim%'`).trim(), '0', 'no name in the audit rows');
        console.log('   \u2713');
        console.log('6. Settings: your name, everyone who has used this Coral, and renaming a person (1280, dark)');
        await open(1280, 900, false, 'dark');
        assert.equal((await sender(3)).name, 'Alex Kim', 'local byline already open before Settings');
        await ev(`(async () => { window.__errs = []; addEventListener('error', e => window.__errs.push(String(e.message))); addEventListener('unhandledrejection', e => window.__errs.push(String(e.reason))); await window.showSettingsModal('general'); return true; })()`);
        await waitFor(`document.querySelectorAll('#settings-people .people-row:not(.people-th)').length === 5`, 'the people list', { timeout: 10000, diag: `(async () => ({ errs: window.__errs, mod: await import(${S} + 'people_settings.js').then(m => m.drawPeopleSettings()).then(() => 'drew', e => 'ERR ' + e), st: await import(${S} + 'people.js').then(m => ({ me: m.people().me, shared: m.people().shared, n: m.people().list.length })), root: (document.getElementById('settings-people')?.outerHTML || 'no root').slice(0, 300) }))()` });
        assert.equal(await ev(`document.getElementById('people-own-name').value`), 'Alex Kim');
        const rows = await ev(`[...document.querySelectorAll('#settings-people .people-row:not(.people-th)')].map(r => [r.querySelector('.people-who b').textContent + (r.querySelector('.people-who i') ? ' (you)' : ''), r.querySelector('.people-from').textContent, r.querySelector('.people-set').textContent])`);
        assert.deepEqual(rows.map(r => r.join(' | ')).sort(), [
            'Alex Kim (you) | At this computer | set here',
            'Jonas Weber | Hub team-hub, person 1 | typed by them',
            'Maya Chen | Hub maya-hub, person 1 | typed by them',
            'Operator | Coral Hub account | email not received yet',
            'Operator | Hub team-hub, person 2 | not set',
        ]);
        await shot('people-settings-1280-dark');
        // #29635: keep the same page and board post throughout both local name changes.
        const ownInput = '#people-own-name[data-key="local"]';
        const ownRow = '#settings-people .people-row[data-person="local"] .people-who';
        const renameSelf = async (name, detachPane = false) => {
            await ev(`(() => {
                const field = document.querySelector('${ownInput}');
                window.__peopleChanged = false;
                document.addEventListener('coral:people', () => { window.__peopleChanged = true; }, { once:true });
                field.value = ${JSON.stringify(name)};
                field.dispatchEvent(new Event('change', { bubbles:true }));
                if (${detachPane}) {
                    const pane = document.getElementById('settings-pane-general');
                    const slot = document.createComment('settings pane');
                    pane.replaceWith(slot);
                    window.__restorePane = () => slot.replaceWith(pane);
                }
                return true;
            })()`);
            await waitFor(`window.__peopleChanged && ${rowOf(3)}?.querySelector('.mb-row-sender .by[data-person="local"] b')?.textContent === ${JSON.stringify(name)}`,
                'already-open local byline repaints to ' + name + ' on coral:people', { timeout: 5000 });
            assert.equal((await sender(3)).you, true);
        };
        await renameSelf('Alex Rivera');
        await waitFor(`document.querySelector('#settings-people .people-status')?.textContent === 'Saved.'`, 'local rename saved', { timeout: 5000 });
        assert.equal(await ev(`document.querySelector('${ownInput}').value`), 'Alex Rivera');
        assert.equal(await ev(`document.querySelector('${ownRow} b').textContent`), 'Alex Rivera');
        assert.equal(await ev(`document.querySelector('${ownRow} i').textContent`), '(you)');
        assert.equal((await sender(3)).mark, 'AR');

        // drawPeopleSettings also refreshes the directory. Detach the pane during the
        // restore to prove saveOwn itself repaints the open post without that second read.
        await renameSelf('Alex Kim', true);
        await ev(`window.__restorePane(); delete window.__restorePane; window.showSettingsModal('general')`);
        await waitFor(`document.querySelector('${ownRow} b')?.textContent === 'Alex Kim'`, 'local name restored', { timeout: 5000 });
        const unnamedRow = `[...document.querySelectorAll('#settings-people .people-row')].find(r => /team-hub, person 2/.test(r.textContent))`;
        await ev(`${unnamedRow}.querySelector('.people-rename').click(); true`);
        await waitFor(`!!document.querySelector('#settings-people .people-rename-input')`, 'the rename field', { timeout: 3000 });
        await ev(`(() => { const i = document.querySelector('#settings-people .people-rename-input'); i.value = 'Sofia Rossi'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
        await waitFor(`/Sofia Rossi/.test(${unnamedRow}?.textContent || '') && /set here/.test(${unnamedRow}?.textContent || '')`, 'the new name, set here', { timeout: 5000 });
        assert.equal(await ev(`document.activeElement?.classList.contains('people-rename')`), true, 'the focus is back on the row\'s Rename');
        const unnamedKey = (await api('GET', '/api/people')).body.people.find(p => p.from === 'team-hub' && p.n === 2);
        assert.deepEqual([unnamedKey.name, unnamedKey.set], ['Sofia Rossi', 'here']);
        const hubRow = `[...document.querySelectorAll('#settings-people .people-row')].find(r => /Coral Hub account/.test(r.textContent))`;
        await ev(`${hubRow}.querySelector('.people-rename').click(); true`);
        await waitFor(`!!document.querySelector('#settings-people .people-rename-input')`, 'the rename field for a Coral Hub person', { timeout: 3000 });
        await ev(`(() => { const i = document.querySelector('#settings-people .people-rename-input'); i.value = 'Dev Patel'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
        await waitFor(`/Dev Patel/.test(${hubRow}?.textContent || '') && /set here/.test(${hubRow}?.textContent || '')`, 'a name in place of the email, set here (mock part 6)', { timeout: 5000 });
        await ev(`(() => { const i = document.getElementById('people-own-name'); i.value = 'Operator'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await waitFor(`/Coral's own/.test(document.querySelector('#settings-people .people-status')?.textContent || '')`, 'a reserved name refused, in words', { timeout: 5000 });
        await ev(`window.hideSettingsModal(); true`);
        console.log('   \u2713');

        console.log('7. Settings on a phone (390, light): the rows stack, nothing runs off the screen');
        await open(390, 844, true, 'light');
        await ev(`(async () => { await window.showSettingsModal('general'); return true; })()`);
        await waitFor(`document.querySelectorAll('#settings-people .people-row:not(.people-th)').length === 5`, 'the people list', { timeout: 10000 });
        await ev(`document.getElementById('settings-people').scrollIntoView(); true`);
        assert.equal(await ev(`[...document.querySelectorAll('#settings-people .people-row *')].filter(e => e.getBoundingClientRect().right > innerWidth + 0.5).length`), 0);
        await shot('people-settings-390-light');
        await ev(`window.hideSettingsModal(); true`);
        console.log('   \u2713');

        await require('./helpers/people_remote_card')({ ev, waitFor, Page, Fetch: client.Fetch, client, baseURL: BASE });

        console.log('8. First connect through a self-hosted Hub: "What should this Coral call you?" (the Hub\'s answers stood in for)');
        await open(1280, 900, false, 'dark');
        await ev(`(() => { const real = window.fetch; window.__puts = []; window.fetch = (u, o) => { u = String(u);
            if (u.startsWith('/api/remote/billing/api/people/me/name')) { const n = JSON.parse(o.body).name; window.__puts.push(n); return Promise.resolve(new Response(JSON.stringify(n === 'Operator' ? { error: "That name is Coral's own. Pick another.", code: 'bad_name' } : { name: n }), { status: n === 'Operator' ? 400 : 200, headers: { 'Content-Type': 'application/json' } })); }
            if (u.startsWith('/api/people/me')) window.__bare = true; // the Hub's dashboard must never ask the Hub itself
            if (u.startsWith('/api/remote/billing/api/people/me')) return Promise.resolve(new Response(JSON.stringify({ name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'billing-coral' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            return real(u, o); }; sessionStorage.removeItem('coral-people-not-now:billing'); return true; })()`);
        assert.equal(await ev(`import(${S} + 'people_prompt.js').then(m => m.askName('billing'))`), true);
        await waitFor(`document.getElementById('people-name-dialog')?.open === true`, 'the dialog', { timeout: 5000 });
        const dlg = await ev(`(() => { const d = document.getElementById('people-name-dialog'); return { title: d.querySelector('h2').textContent, about: d.querySelector('#people-name-about').textContent, fine: d.querySelector('.people-name-fine').textContent, buttons: [...d.querySelectorAll('button')].map(b => b.textContent), focus: document.activeElement === d.querySelector('input'), max: d.querySelector('input').maxLength }; })()`);
        assert.equal(dlg.title, 'What should this Coral call you?');
        assert.equal(dlg.about, 'You are connected to billing-coral through team-hub. Other people use this Coral too. Your name is shown next to what you post, send and approve, to the other people. Agents do not see it.');
        assert.equal(dlg.fine, 'Until you type one, you are shown as "Operator \u00b7 team-hub". Coral asks again the next time you connect.');
        assert.deepEqual(dlg.buttons, ['Not now', 'Save']);
        assert.ok(dlg.focus && dlg.max === 40, JSON.stringify(dlg));
        await ev(`(() => { const d = document.getElementById('people-name-dialog'); d.querySelector('input').value = 'Jonas Weber'; return true; })()`);
        await shot('people-prompt-1280-dark');
        await ev(`(() => { const d = document.getElementById('people-name-dialog'); d.querySelector('input').value = 'Operator'; d.querySelector('.btn-primary').click(); return true; })()`);
        await waitFor(`/Coral's own/.test(document.querySelector('#people-name-dialog .people-name-error')?.textContent || '')`, 'the refusal in the dialog', { timeout: 3000 });
        await ev(`(() => { const d = document.getElementById('people-name-dialog'); d.querySelector('input').value = 'Jonas Weber'; d.querySelector('.btn-primary').click(); return true; })()`);
        await waitFor(`!document.getElementById('people-name-dialog')`, 'saved and closed', { timeout: 3000 });
        assert.deepEqual(await ev(`window.__puts`), ['Operator', 'Jonas Weber']);
        assert.equal(await ev(`import(${S} + 'people_prompt.js').then(m => m.askName('billing'))`), false, 'one read a computer a page');
        assert.equal(await ev(`import(${S} + 'people_prompt.js').then(m => m.askName('billing', { again: true }))`), true, 'still no name on the (stood-in) computer: asked again');
        await waitFor(`document.getElementById('people-name-dialog')?.open === true`, 'the dialog again', { timeout: 5000 });
        await ev(`[...document.querySelectorAll('#people-name-dialog button')].find(b => b.textContent === 'Not now').click(); true`);
        await waitFor(`!document.getElementById('people-name-dialog')`, 'Not now closes', { timeout: 3000 });
        assert.equal(await ev(`import(${S} + 'people_prompt.js').then(m => m.askName('billing', { again: true }))`), false, 'Not now: not asked again this visit');
        assert.equal(await ev(`window.__bare === true`), false, 'every request went to the computer through the Hub');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await ev(`sessionStorage.removeItem('coral-people-not-now:billing'); true`);
        await theme('light');
        await ev(`import(${S} + 'people_prompt.js').then(m => m.askName('billing', { again: true }))`);
        await waitFor(`document.getElementById('people-name-dialog')?.open === true`, 'the dialog on a phone', { timeout: 5000 });
        assert.equal(await ev(`(() => { const r = document.getElementById('people-name-dialog').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`), true);
        await shot('people-prompt-390-light');
        await ev(`[...document.querySelectorAll('#people-name-dialog button')].find(b => b.textContent === 'Not now').click(); true`);
        console.log('   \u2713');
        console.log('people_byline: all checks passed');
    } finally {
        await cleanUp().catch(e => console.error('cleanup:', e.message));
        if (process.env.CORAL_AGENT_MOCK_HTML && process.env.CORAL_SCREENSHOT_DIR) {
            const html = fs.readFileSync(process.env.CORAL_AGENT_MOCK_HTML, 'utf8');
            for (const [width, mobile, color, selector] of [[1280,false,'dark','.page.t-dark:not(.ph)'],[1280,false,'light','.page.t-light:not(.ph)'],[390,true,'dark','.page.ph.t-dark'],[390,true,'light','.page.ph.t-light']]) {
                await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile});
                const loaded = Page.loadEventFired();
                await Page.navigate({url:'data:text/html;base64,'+Buffer.from(html).toString('base64')}); await loaded;
                await ev(`(()=>{const page=document.querySelector(${JSON.stringify(selector)}).cloneNode(true);document.body.replaceChildren(page);document.body.style.margin='0';document.body.style.padding='0';page.style.margin='0';return true;})()`);
                await shot(`approved-mock-${width}-${color}`, true);
            }
        }
        await client.close().catch(() => {});
    }
})().catch(e => { console.error(e); process.exit(1); });
