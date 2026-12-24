// Task #27128 (Operator 2026-12-16: 'Keep them the same size as any other row'): a question to the Operator in Needs you is one row of the list, as tall as a file for review:
// one title line and one meta line. A short question, an approval (Yes / No), one with three buttons and a long one each measure as the review row does, in the Inbox's Needs you and a team's
// Needs you tab, at 1280 with a mouse and 390 with touch. The words past the first line are in the opened question: a click on the row opens it, and the keyboard reaches its buttons.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { expandGoals } = require('./helpers/needs_ledger');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(), { Input } = client;
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const shot = require('./helpers/browser_shot')(Page);
    const team = 'askh-' + Date.now().toString(36);
    const S = `(window.__coralStatic || '/static/')`;
    const LONG = '@Operator ' + 'The export job writes every report twice when two agents start it in the same minute, and the second copy replaces the first one after the upload. '.repeat(5) + 'Should I keep the lock file?';
    const asks = [
        { id: 51, asker: 'Short Asker', text: '@Operator May I delete the old table?' },
        { id: 52, asker: 'Yes No Asker', text: '@Operator May I merge the export fix now? It changes how the nightly job names its files, and every report from tonight on gets the new name, so the old links in the team notes stop working until someone updates them.', buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }] },
        { id: 53, asker: 'Button Asker', text: '@Operator Which database should the notes app use? Each choice changes the setup the other agents follow.', buttons: [{ id: 1, label: 'Postgres', action: 'reply', state: 'pending' }, { id: 2, label: 'SQLite', action: 'reply', state: 'pending' }, { id: 3, label: 'Something else', action: 'reply', state: 'pending' }] },
        { id: 54, asker: 'Long Asker', text: LONG },
        // task #28842: an approval of a check, an automation or a Deploys address is one compact line too, and its card or script shows once the row is opened
        { id: 55, asker: 'Automation Asker', text: '@Operator [Coral] An automation waits for your approval: nightly-deps (team ' + team + '). It starts off.\nDescription: a daily run.\nStep 1: make test', buttons: [{ id: 1, label: 'Approve', action: 'approve-automation', arg: 'nightly-deps:' + 'a'.repeat(64), state: 'pending' }, { id: 2, label: 'Deny', action: 'deny-automation', arg: 'nightly-deps:' + 'a'.repeat(64), state: 'pending' }] },
        { id: 56, asker: 'Check Asker', text: '@Operator [Coral] A custom check waits for your approval: disk-free.\nIt runs as Dev with the arguments "--days" in /Users/me/repo. SHA-256 ' + 'ab12'.repeat(16) + '.', buttons: [{ id: 1, label: 'Approve', action: 'approve-check', arg: 'disk-free:' + 'b'.repeat(64), state: 'pending' }, { id: 2, label: 'Deny', action: 'deny-check', arg: 'disk-free:' + 'b'.repeat(64), state: 'pending' }] },
        { id: 57, asker: 'Address Asker', text: '@Operator [Coral] A Deploys stage reads an address: https://example.com/health\nApprove it to let Coral call it.', buttons: [{ id: 1, label: 'Approve', action: 'approve-queue-address', arg: 'stage:' + 'c'.repeat(64), state: 'pending' }, { id: 2, label: 'Deny', action: 'deny-queue-address', arg: 'stage:' + 'c'.repeat(64), state: 'pending' }] },
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px, ${mobile ? 'touch' : 'a mouse'}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const asks = ${JSON.stringify(asks)}.map((a, i) => ({ board: '${team}', board_label: '${team}', kind: 'ask', at: new Date(Date.now() - (i + 2) * 60000).toISOString(), ...a }));
                const items = [{ id: '1'.padStart(64, '0'), name: 'plan-1.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - 60000).toISOString(), source: 'upload', available: true, tags: ['for review'], produced_by: 'Plan Writer', review_question: 'Ship plan 1?' }];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                    if (u.pathname === '/api/operator-asks') return json(asks);
                    if (u.pathname === '/api/waiting-on-agent') return json({ items: [
                        { kind: 'answered_ask', id: 61, board: '${team}', agent: { name: 'Answered Asker', role: 'Dev', session_id: 'sess-x' }, since: new Date(Date.now() - 9 * 60000).toISOString(), title: ${JSON.stringify(LONG)}, operator_words: 'Keep the lock file, and name the second copy after its agent so neither one is lost when both run in the same minute.', goal: null, task: null, artifact: null, thread_id: null },
                        { kind: 'comment_sent', id: 'cmt-62', board: '${team}', agent: { name: 'Plan Writer', role: 'Writer', session_id: 'sess-y' }, since: new Date(Date.now() - 8 * 60000).toISOString(), title: 'Comment on notes.md', operator_words: 'Say which job writes the second copy.', goal: null, task: null, artifact: { hex: '${'9'.repeat(64)}', name: 'notes.md', version: 1 }, thread_id: 3 }] });
                    if (u.pathname.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    const page = window.__reviewFixturePage(url, location.origin, { '${team}': items }); if (page) return json(page);
                    return original(url, opts); };
                return true; })()`);
            await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true, () => true)`);
            const measure = host => ev(`(() => { const rows = [...document.querySelectorAll('${host} .nl-row')].filter(r => r.offsetParent);
                const of = r => { const t = r.textContent; return /plan-1\\.md/.test(t) ? 'review' : (${JSON.stringify(asks.map(a => a.asker))}).find(n => t.includes(n)) || ''; };
                return rows.map(r => [of(r), Math.round(r.getBoundingClientRect().height * 10) / 10]).filter(([k]) => k); })()`);
            const compare = async (where, host) => {
                await waitFor(`(() => { const t = [...document.querySelectorAll('${host} .nl-row')].map(r => r.textContent).join(' '); return /plan-1\\.md/.test(t) && ${JSON.stringify(asks.map(a => a.asker))}.every(n => t.includes(n)); })()`, at + where + ': the review row and the four questions', 12000);
                await ev(framesJs(2));
                const got = await measure(host), review = (got.find(([k]) => k === 'review') || [])[1];
                for (const nm of ['Automation Asker', 'Check Asker']) console.log('DIAG ' + nm + ' ' + JSON.stringify(await ev(`(() => { const r = [...document.querySelectorAll('${host} .nl-row')].find(x => x.textContent.includes('${nm}')); if (!r) return null; const d = n => n.tagName + '.' + String(n.className).slice(0, 30) + ' ' + getComputedStyle(n).display + ' ' + Math.round(n.getBoundingClientRect().height); return { row: r.className.slice(0, 80), main: [...r.querySelector('.ir-main').children].map(d), side: [...r.querySelector('.ir-side').children].map(d), choices: [...(r.querySelector('.ir-choices')?.children || [])].map(d) }; })()`)));
                console.log(at + where + ': row heights ' + JSON.stringify(got));
                for (const a of asks) { const hh = (got.find(([k]) => k === a.asker) || [])[1]; check(review > 0 && Math.abs(hh - review) <= 1, `${at}${where}: the question of ${a.asker} is as tall as the review row (${hh} px, the review row ${review} px)`); }
                await shot(`ask-row-height-${where.replace(/\W+/g, '-')}-${w}`);
            };
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await expandGoals(ev, waitFor);
            await compare('Inbox Needs you', '#group-table-view');
            // task #28842: each approval row opens with its Show details button: its buttons and words are drawn then, and not before
            for (const [who, action, word] of [['Automation Asker', 'approve-automation', 'Approve'], ['Check Asker', 'approve-check', 'Approve'], ['Address Asker', 'approve-queue-address', 'Approve']]) {
                const st = () => ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(x => x.textContent.includes(${JSON.stringify(who)})); if (!r) return null; const vis = n => !!n && n.getClientRects().length > 0, b = r.querySelector('[data-automation-action=approve], [data-check-action=approve]'); return { toggle: (r.querySelector('[data-automation-toggle]') || {}).textContent, approve: vis(b), words: vis(r.querySelector('.nl-question-box, .nl-other-text')) }; })()`);
                await waitFor(`!!([...document.querySelectorAll('#group-table-view .nl-row')].find(x => x.textContent.includes(${JSON.stringify(who)}))?.querySelector('[data-automation-toggle]'))`, at + who + ': a Show details button', 8000);
                const closed = await st();
                check(closed && closed.toggle === 'Show details' && !closed.approve && !closed.words, `${at}${who}: closed it draws no Approve and no words: ` + JSON.stringify(closed));
                await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].find(x => x.textContent.includes(${JSON.stringify(who)})).querySelector('[data-automation-toggle]').click(); true`);
                await waitFor(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(x => x.textContent.includes(${JSON.stringify(who)})); const b = r && r.querySelector('[data-automation-action=approve], [data-check-action=approve]'); return !!b && b.getClientRects().length > 0; })()`, `${at}${who}: Approve once the row is opened`, 8000);
                await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].find(x => x.textContent.includes(${JSON.stringify(who)})).querySelector('[data-automation-toggle]').click(); true`); // shut again: the later steps count the closed heights
            }
            // one click (or tap) on the row's Answer opens the question: its whole words and its choices
            const dlg = `document.querySelector('dialog.inbox-ask-dialog[open]')`, offers = `[...(${dlg}?.querySelectorAll('.inbox-ask-offers-list button') || [])].map(b => b.textContent.trim())`;
            await ev(`document.querySelector('#group-table-view button[aria-label="Answer the question of Yes No Asker"]').click(); true`);
            await waitFor(`!!${dlg}`, at + 'Answer opens the approval question', 6000);
            check(JSON.stringify(await ev(offers)) === '["Approve","Deny"]' && await ev(`${dlg}.textContent.includes('until someone updates them')`), at + 'the opened question has Approve, Deny and every word: ' + JSON.stringify(await ev(offers)));
            await ev(`${dlg}.querySelector('.inbox-ask-buttons .btn:not(.inbox-ask-send)') ? [...${dlg}.querySelectorAll('.inbox-ask-buttons .btn')].find(b => b.textContent.trim() === 'Close').click() : ${dlg}.close(); true`);
            await waitFor(`!${dlg}`, at + 'the question closes', 4000);
            // the keyboard: Enter on the row opens it, and Tab reaches its choices
            await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes('Button Asker')).focus(); true`);
            const key = async (k, code, vk) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
            await key('Enter', 'Enter', 13);
            await waitFor(`!!${dlg}`, at + 'Enter on the row opens its question', 6000);
            let reached = false; for (let i = 0; i < 12 && !reached; i++) { await key('Tab', 'Tab', 9); reached = await ev(`document.activeElement?.closest('.inbox-ask-offers-list') && document.activeElement.textContent.trim() === 'Postgres'`); }
            check(reached, at + 'Tab reaches the question\u2019s first choice, Postgres');
            await key('Escape', 'Escape', 27);
            await waitFor(`!${dlg}`, at + 'Escape closes the question', 4000);
            // Waiting on an agent: an answered question is as tall as a comment sent on a file
            await ev(`document.querySelector('#group-table-view [data-needs-tab="agent"]').click(); true`);
            await waitFor(`(() => { const t = [...document.querySelectorAll('#group-table-view .nl-row')].map(r => r.textContent).join(' '); return t.includes('Answered Asker') && t.includes('Comment on notes.md'); })()`, at + 'Waiting on an agent: the answered question and the comment', 12000);
            await ev(framesJs(2));
            const waits = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].filter(r => r.offsetParent).map(r => [/Comment on notes/.test(r.textContent) ? 'comment' : /Answered Asker/.test(r.textContent) ? 'answered' : '', Math.round(r.getBoundingClientRect().height * 10) / 10]).filter(([k]) => k)`);
            console.log(at + 'Waiting on an agent: row heights ' + JSON.stringify(waits));
            const hOf = k => (waits.find(([x]) => x === k) || [])[1];
            check(hOf('comment') > 0 && Math.abs(hOf('answered') - hOf('comment')) <= 1, `${at}Waiting on an agent: the answered question is as tall as the comment row (${hOf('answered')} px, the comment ${hOf('comment')} px)`);
            await shot(`ask-row-height-waiting-on-agent-${w}`);
            await ev(`document.querySelector('#group-table-view [data-needs-tab="you"]')?.click(); true`);
            await ev(`window.openTeamPage('${team}', { tab: 'needs' }); true`);
            await compare('team Needs you', '#team-panel-needs');
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('\nPASS a question row is as tall as a review row in both Needs you lists, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
