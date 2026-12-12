// #669 (the v2.1.40 beta walk): Claude asks two start-up questions in a row, its folder trust and then "Claude in Chrome extension detected". A start-up wait has no start time
// (waiting_since is null), so Needs you kept each agent's trust choices ("No, exit", "Yes, I trust this folder") on its row under the Chrome menu's words, and "Answered 2 of 2 agents"
// was all the toast said while both agents waited on the second question. Here: the trust card is answered, both agents move on to the Chrome menu, and each row then shows that
// question with none of the trust menu's choices (and no "Yes, use my browser": a lasting choice is never a row's button), and a toast says they ask another question.
// #671 (coral-go-team's review of #347): that toast names only agents on a real start-up wait, not one that moved to an ordinary question ("mixed"), and an agent whose trust card
// is drawn again (a new trust question) leaves the toast's watch ("redraw"). In both, only b may be named.
// The agents, their chat replies and the answer route are stubbed as inbox_trust_group_browser does; Needs you, its rows and the trust card are real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const FOLDER = '/home/qa/work/tiny-team';
const TRUST_Q = 'Quick safety check: Is this a project you created or one you trust?';
const TRUST_Q2 = 'Quick safety check: Is this a project you created or one you trust? (asked again)';
const CHROME_Q = 'Claude in Chrome extension detected. Claude will use your Chrome browser by default';
const BASH_Q = 'Allow Bash: npm test?';
const TRUST = { ask_id: 'trust', unnumbered: true, question: TRUST_Q, trust_offer: true, trust_folder: FOLDER, options: [{ n: 1, label: 'No, exit', action: 'select' }, { n: 2, label: 'Yes, I trust this folder', action: 'select' }] };
const CHROME = { ask_id: 'chrome', question: CHROME_Q, options: [{ n: 1, label: 'No, keep browser tools off', action: 'select' }, { n: 2, label: 'Yes, use my browser', action: 'select' }] };
const BASH = { ask_id: 'bash', question: BASH_Q, options: [{ n: 1, label: 'Yes', action: 'select' }, { n: 2, label: 'No', action: 'select' }] };
const startup = (summary, menu) => ({ menu, wait: { waiting_kind: 'startup', waiting_reason: 'startup_trust', waiting_summary: summary, waiting_since: null } });
const toasts = `[...document.querySelectorAll('.toast, [role="status"], [role="alert"]')].map(t => t.textContent)`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, plan] of [[1280, 'both'], [390, 'both'], [1280, 'mixed'], [1280, 'redraw']]) {
            const at = `${width} ${plan}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { localStorage.removeItem('coral.inbox.tab'); window.__per = { a: ${JSON.stringify(startup(TRUST_Q, TRUST))}, b: ${JSON.stringify(startup(TRUST_Q, TRUST))} }; window.__posts = [];
                const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; const json = b => Promise.resolve(Response.json(b));
                    if (p.endsWith('/chat')) return json({ messages: [], prompt_options: window.__per[decodeURIComponent(p.split('/').slice(-2)[0])]?.menu || null });
                    if (p.endsWith('/answer-prompt') && o.method === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ ok: true }); }
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m);
                window.__m.entry = a => ({ ...entry(a), working_directory: ${JSON.stringify(FOLDER)}, waiting_for_input: true, ...window.__per[a.session_id].wait });
                for (const name of ['a', 'b']) window.__m.add(name, name, 4, { sleeping: false, agent_type: 'claude', board_project: 'tiny-team', session_id: name });
                window.switchNavTab('hub-inbox'); return true; })()`);
            await waitFor(`window.__qaState?.liveSessions?.length === 2`, `${at}two agents on their start-up screen`);
            const refresh = () => ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            const move = (id, next) => ev(`window.__per.${id} = ${JSON.stringify(next)}; true`);
            await refresh();
            await waitFor(`document.querySelectorAll('#group-table-view .inbox-trust-group').length === 1`, `${at}one trust card for both agents`, 8000);

            // the trust answer, from the card, as the walk gave it
            await ev(`document.querySelector('.inbox-trust-group .inbox-trust-go').click(); true`);
            await waitFor(`window.__posts.length === 2`, `${at}both agents answered`, 8000);
            assert.ok((await ev(`window.__posts`)).every(p => p.label === 'Yes, I trust this folder' && p.trust_folder === FOLDER), `${at}the trust Yes went to both`);

            if (plan === 'both') {
                // Claude draws its second start-up question: the server now names it, and the screen offers its choices
                await move('a', startup(CHROME_Q, CHROME)); await move('b', startup(CHROME_Q, CHROME));
                await refresh();
                const buttons = `[...document.querySelectorAll('#group-table-view .inbox-answers button')].map(b => b.textContent)`;
                await waitFor(`!document.querySelector('#group-table-view .inbox-trust-group') && [...document.querySelectorAll('#group-table-view .nl-row, #group-table-view tr')].filter(r => r.textContent.includes('Claude in Chrome')).length >= 2`, `${at}each agent's row asks the Chrome question`, 8000, `({ rows: [...document.querySelectorAll('#group-table-view .nl-row, #group-table-view tr')].map(r => r.textContent.slice(0, 160)), buttons: ${buttons} })`);
                const noStaleChoices = async when => { const drawn = await ev(buttons); assert.ok(!drawn.some(t => /trust this folder|No, exit/.test(t)), `${at}no trust choice is left under the Chrome question ${when}: ${JSON.stringify(drawn)}`); assert.ok(!drawn.includes('Yes, use my browser'), `${at}the browser's lasting Yes is never a row's button: ${JSON.stringify(drawn)}`); };
                await noStaleChoices('when it is drawn');
                // The follow-up toast comes 2 s or more after the click, time for a late reading of the trust question to draw its choices again.
                await waitFor(`${toasts}.some(t => /a, b now ask another start-up question/.test(t))`, `${at}a toast says both agents now ask another question`, 12000, toasts);
                await noStaleChoices('after the toast');
                if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/startup-second-prompt-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                continue;
            }
            if (plan === 'mixed') {
                // a moves on to an ordinary question (it has a start time and is not a start-up wait); b to the Chrome menu
                await move('a', { menu: BASH, wait: { waiting_kind: 'permission', waiting_reason: 'permission', waiting_summary: BASH_Q, waiting_since: new Date().toISOString() } });
                await move('b', startup(CHROME_Q, CHROME));
                await refresh();
            } else {
                // a is asked to trust again: its new trust card is drawn first, and only then does b move on to the Chrome menu
                await move('a', startup(TRUST_Q2, TRUST));
                await refresh();
                await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-trust-group .inbox-trust-members')].some(n => n.textContent.includes("a")) && document.querySelector("#group-table-view .inbox-trust-group .inbox-trust-go")`, `${at}a new trust card that asks a again`, 8000, `[...document.querySelectorAll('#group-table-view .inbox-trust-group')].map(c => c.textContent)`);
                await move('b', startup(CHROME_Q, CHROME));
                await refresh();
            }
            await waitFor(`${toasts}.some(t => /(^|\\W)b now asks another start-up question/.test(t))`, `${at}a toast names b alone`, 12000, toasts);
            const said = await ev(toasts);
            assert.ok(!said.some(t => /a now asks|a, b now ask/.test(t)), `${at}a is not named: ${JSON.stringify(said)}`);
        }
        console.log('PASS a second start-up question replaces the trust choices on each row, and the toast says so (start-up waits only, not after a new trust card), at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
