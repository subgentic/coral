// #22192: v19 question and permission anatomy at 1280 and 390.
// Preserve command text and clipping, quick-answer order, binary choices, reply composer, glyphs, metadata, New and phone bounds. Task #27128 (the Operator 2026-12-16: question rows as tall
// as any other): a board question's quick answers and Approve/Deny are in the question its row's Answer opens, in the same order; the row carries Answer.
const { expandGoals } = require('./helpers/needs_ledger');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const CMD = ['cd /Users/qa/work/app && npm run build -- --mode=production --out-dir=dist/releases/2026-11-07/with/a/very/long/path/that/keeps/going/and/going/and/going/and/going/and/going/and/going', 'npm test -- --reporter=dot', 'git status --short'].join('\n');
const MENU = (extra = {}) => ({ question: 'Bash command Do you want to proceed?', title: 'Bash command', ask_id: 'cmd-ask', target: CMD, options: [{ n: 1, label: 'Yes', action: 'select', selected: true }, { n: 2, label: 'No', action: 'select' }], ...extra });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 600)); /* sleep-ok: the theme colour transition has ended, so the shot is the settled page (#19941) */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__status = 200; window.__po = ${JSON.stringify(MENU())}; window.__poQ = { question: 'Pick a color', ask_id: 'q1', options: [{ n: 1, label: 'Red', action: 'select', selected: true }, { n: 2, label: 'Blue', action: 'select' }] }; window.__ws = 1; window.__waiting = true;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify(window.__status === 200 ? { ok: true } : { code: 'trust_changed', error: 'The folder to trust changed.' }), { status: window.__status, headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return new Promise(r => setTimeout(() => r(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: /dev-id/.test(url) ? window.__poQ : window.__po }), { headers: { 'content-type': 'application/json' } })), window.__chatDelay || 0));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: a.name === 'dev' || (a.session_id === 'dev-id') ? 'question' : 'permission', agent_type: 'claude', working_directory: '/work/app', waiting_summary: (a.session_id === 'dev-id' ? 'Wants to know: Pick a color' : 'Notification: Claude needs your permission'), waiting_since: 'w' + window.__ws });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); window.__m.add('dev', 'B', 5, { sleeping: false, board_project: 'team-a', session_id: 'dev-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 2`, `${at}the agent`, 8000);
            const refresh = () => ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await refresh();
            await waitFor(`+document.getElementById('nav-tab-hub-inbox-badge').textContent.replace('+','') >= 2`, `${at}the waiting badge`, 8000);
            if (mobile) { // the phone's real path: the view menu, then the Inbox's list
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, `${at}Inbox in the view menu`, 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, `${at}the phone list of the Inbox`, 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);


            // the board's own asks: a plain one, a yes/no, one with buttons (#20016, walk #20009)
            await ev(`(() => { const at = n => new Date(Date.now() - n * 60000).toISOString(); window.__asks = [
                { board: 'logo', board_label: 'Logo', kind: 'ask', id: 71, asker: 'Designer', text: '@Operator Which colour for the logo?', at: at(3), buttons: [{ id: 1, label: 'Blue', action: 'reply', state: 'pending' }, { id: 2, label: 'Green', action: 'reply', state: 'pending' }, { id: 3, label: 'Red', action: 'reply', state: 'pending' }] },
                { board: 'logo', board_label: 'Logo', kind: 'ask', id: 72, asker: 'Dev', text: '@Operator May I delete the old build folder?', at: at(4), buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }] },
                { board: 'logo', board_label: 'Logo', kind: 'ask', id: 73, asker: 'QA', text: '@Operator Is the plan fine?', at: at(5) }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            try { await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 5`, `${at}the rows`, 10000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].map(tr => tr.className + ':' + tr.textContent.slice(0, 50))`))); }
            await new Promise(r => setTimeout(r, 600)); // sleep-ok: the folded table settles after the first paint
            await expandGoals(ev, waitFor);
            // Approved v19 keeps commands and quick answers, with glyphs instead of kind pills.
            const rows = await ev(`(()=>{const all=[...document.querySelectorAll('#group-table-view .nl-row')];return all.map(r=>({text:r.textContent, permission:r.classList.contains('nl-permission'), question:r.classList.contains('nl-question'), icon:(k=>k&&k.querySelector('svg')?k.getAttribute('aria-label'):'')(r.querySelector(':scope>.ir-kind')), meta:!!r.querySelector('.nl-meta'), command:r.querySelector('.inbox-cmd-block')?.textContent, commandClip:r.querySelector('.inbox-cmd-block')?getComputedStyle(r.querySelector('.inbox-cmd-block')).overflow:'', actions:[...r.querySelectorAll('.nl-actions button')].filter(b=>!b.hidden).map(b=>b.textContent.trim()), fresh:!!r.querySelector('.nl-new'), left:r.getBoundingClientRect().left,right:r.getBoundingClientRect().right}));})()`);
            const find = words=>rows.find(r=>r.text.includes(words));
            check(rows.length>=5, at+'all waiting records remain present');
            check(rows.filter(r=>r.question).every(r=>r.icon==='Question'&&r.meta), at+'questions have the hand glyph (the Question icon of the shared row) and linked metadata');
            const permission=rows.find(r=>r.permission);
            check(permission&&permission.icon==='Permission'&&permission.command?.includes(CMD.split('\n')[0])&&permission.commandClip==='hidden', at+'permission retains its command, lock glyph (the Permission icon) and safe clipping: '+JSON.stringify(permission));
            const offersOf = async words => { await ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(words)})); [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); return true; })()`);
                await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, `${at}the question "${words}" opens`, 8000);
                const got = await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog[open] .inbox-ask-offers-list button')].map(b => b.textContent.trim())`); await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close(); true`); return got; };
            const answerOn = words => ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(words)})); return [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].filter(b => b.textContent.trim() === 'Answer').length; })()`);
            check(await answerOn('Which colour') === 1 && await answerOn('delete the old build') === 1, at+'a question with choices has one Answer on its row');
            const colours = await offersOf('Which colour'), yn = await offersOf('delete the old build');
            check(colours.slice(0,3).join()==='Blue,Green,Red', at+'the explicit quick answers remain in order, in the opened question: '+JSON.stringify(colours));
            check(yn.some(x=>/Yes|Approve/.test(x))&&yn.some(x=>/No|Deny/.test(x)), at+'binary answers remain available, in the opened question: '+JSON.stringify(yn));
            check(await answerOn('plan fine') === 1, at+'a plain question offers the reply composer (its Answer)');
            check(rows.every(r=>r.left>=0&&r.right<=w+1), at+'rows remain within the viewport');
            check(rows.filter(r=>r.question||r.permission).every(r=>r.fresh), at+'unread records show New');
            await ev(`document.querySelector('#group-table-view .nl-permission')?.scrollIntoView({block:'center'});true`);
            for (const th of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}'); true`); await new Promise(r => setTimeout(r, 600)); await shot(`anatomy-${w}-${th}`); } await ev(`document.documentElement.removeAttribute('data-theme'); true`); // sleep-ok: the theme transition ends
        }
    } finally { await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS v19 row anatomy: glyphs, metadata, command, quick answers, New marks and phone bounds');
})().catch(e => { console.error(e); process.exit(1); });
