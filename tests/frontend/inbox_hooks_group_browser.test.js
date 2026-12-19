// Task #27971 (Codex beta walk, 2026-12-19): at launch every Codex agent of a team stopped on Codex's "Hooks need review" for a plugin in the tester's own Codex setup, once per agent,
// and Needs you said only "Codex hooks need review; check plugin posthog". Now two or more agents of one team on it are one card: it says what this is and that Continue without trusting
// is the safe choice, offers only that choice for all of them (Trust all and Always trust are lasting: Coral never picks one), and re-reads each agent's screen before it presses anything.
// Task #28021: that lone row never offers Review hooks (always refused from a row) and says where it is done; the card keeps the keyboard on its result, then on the row beside it.
// An agent alone on it in its team keeps its own row. The agents, their chat replies and the answer route are stubbed as inbox_trust_group does; the Inbox is real. 1280 and 390, light and dark.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const SUMMARY = "A plugin in your Codex setup (posthog) wants to run its own hooks. The safe choice: Continue without trusting (hooks won't run)";
const SKIP = "Continue without trusting (hooks won't run)";
const HOOKS = ask => ({ ask_id: ask, title: 'Hooks need review', question: '1 hook is new or changed. Hooks can run outside the sandbox after you trust them.', hook_note: "These are not Coral's hooks.", options: [{ n: 1, label: 'Review hooks', action: 'select' }, { n: 2, label: 'Trust all and continue', action: 'select' }, { n: 3, label: SKIP, action: 'select' }] });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['light', 'dark']) for (const width of [1280, 390]) {
            const at = `${theme} ${width}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)}; localStorage.removeItem('coral.inbox.tab');
                window.__menus = { a: ${JSON.stringify(HOOKS('hooks-a'))}, b: ${JSON.stringify(HOOKS('hooks-b'))}, c: ${JSON.stringify(HOOKS('hooks-c'))} }; window.__posts = [];
                const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; const json = b => Promise.resolve(Response.json(b));
                    if (p.endsWith('/chat')) return json({ messages: [], prompt_options: window.__menus[decodeURIComponent(p.split('/').at(-2))] });
                    if (p.endsWith('/answer-prompt') && o.method === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ ok: true }); }
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), waiting_for_input: true, waiting_kind: 'startup', waiting_reason: 'startup_prompt', waiting_summary: ${JSON.stringify(SUMMARY)} });
                for (const [name, team] of [['a', 'packing-codex'], ['b', 'packing-codex'], ['c', 'solo-codex']]) window.__m.add(name, name, 4, { sleeping: false, agent_type: 'codex', board_project: team, session_id: name });
                window.switchNavTab('hub-inbox'); return true; })()`);
            await waitFor(`window.__qaState?.liveSessions?.length === 3`, `${at}three waiting agents`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .inbox-hooks-group').length === 1`, `${at}one hooks card for the team's two agents`, 8000, `[...document.querySelectorAll('#group-table-view .nl-row')].map(r => r.textContent.slice(0, 160))`);
            const card = await ev(`(() => { const c = document.querySelector('#group-table-view .inbox-hooks-group'), row = c.closest('.nl-row'); const go = c.querySelector('.inbox-hooks-go'); go.scrollIntoView({ block: 'center' }); const r = go.getBoundingClientRect();
                const probe = document.createElement('i'); probe.style.color = 'var(--accent-dim)'; document.body.append(probe); const accent = getComputedStyle(probe).color; probe.remove();
                return { accent, bg: getComputedStyle(go).backgroundColor, links: row.querySelectorAll('a').length ? [...row.querySelectorAll('a')].map(a => a.textContent) : [], text: c.textContent, row: row.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent), go: { primary: go.classList.contains('btn-primary'), height: r.height, left: r.left, right: r.right },
                    rows: document.querySelectorAll('#group-table-view .nl-row').length, solo: [...document.querySelectorAll('#group-table-view .nl-row')].some(x => !x.querySelector('.inbox-hooks-group') && x.textContent.startsWith('c')) }; })()`);
            const say = ' ' + JSON.stringify(card);
            assert.ok(card.row.includes('A plugin in your Codex setup (posthog) wants to run its own hooks'), at + 'the row says what this is' + say);
            assert.ok(card.row.includes('safe choice: Continue without trusting'), at + 'the row says which choice is safe' + say);
            assert.equal(card.row.split('A plugin in your Codex setup').length, 2, at + 'said once' + say);
            assert.ok(card.text.includes('2 agents of packing-codex') && card.text.includes('a, b'), at + 'names the team and its agents' + say);
            assert.ok(card.text.includes('lasting'), at + 'says Trust all and Always trust last' + say);
            assert.deepEqual(card.buttons, ['Continue without trusting (2 agents)'], at + 'the one choice that grants nothing, and no trust grant' + say);
            assert.equal(card.bg, card.accent, at + 'Continue without trusting is the primary (accent) button' + say);
            assert.equal(card.row.split('Codex hooks · 2 agents').length, 2, at + 'the card is named once, with no one agent\'s link' + say);
            assert.ok(card.go.primary && card.go.height >= (width < 768 ? 44 : 28) && card.go.left >= 0 && card.go.right <= width, at + 'a primary target that fits' + say);
            assert.equal(card.rows, 2, at + 'the card and the other team\'s agent: two rows' + say);
            assert.ok(card.solo, at + 'an agent alone on it in its team keeps its own row' + say);
            // Task #28021: the lone agent's row never offers Review hooks (Codex's hooks browser is driven only at the terminal: the server always refused it from a row, 409 hooks_review_in_terminal);
            // it says where that is done. Continue without trusting is still a button; Trust all is lasting, left to the agent as before.
            await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row')].some(x => !x.querySelector('.inbox-hooks-group') && x.textContent.startsWith('c') && x.querySelector('.inbox-answer'))`, `${at}the lone agent's choices drawn`, 8000);
            const solo = await ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(x => !x.querySelector('.inbox-hooks-group') && x.textContent.startsWith('c')); return { buttons: [...r.querySelectorAll('.inbox-answer')].map(b => b.textContent), note: r.querySelector('.inbox-only-reject')?.textContent || '' }; })()`);
            assert.ok(!solo.buttons.some(b => /^review hooks/i.test(b)), at + 'no Review hooks button on a row: it is always refused there ' + JSON.stringify(solo));
            assert.ok(solo.buttons.includes(SKIP), at + 'Continue without trusting is still a button ' + JSON.stringify(solo));
            assert.equal(solo.note, 'To review or trust the hooks, open the agent.', at + 'the row says where Review hooks is done');
            await shot(`inbox-hooks-group-${width}-${theme}`);
            // b moved on to another question before the click: only a is answered, with its own ask and Continue without trusting; b is named as not answered.
            // Pressed from the keyboard (focus, then a click with no pointer: detail 0, as Enter or Space gives).
            await ev(`window.__menus.b = { ask_id: 'other', question: 'Allow this?', options: [{ n: 1, label: 'Yes', action: 'select' }, { n: 2, label: 'No', action: 'select' }] }; const go = document.querySelector('#group-table-view .inbox-hooks-go'); go.focus(); go.click(); true`);
            await waitFor(`document.querySelector('#group-table-view .inbox-trust-results')?.textContent.includes('Not answered: b')`, `${at}b reported as not answered`, 8000);
            // Task #28021 (UI Accessibility's SHOULD on task #27971): the keyboard stays with the card, on its result, also after the list is drawn again; once the card's row has left, on the row beside it.
            await waitFor(`document.activeElement?.matches('#group-table-view .inbox-hooks-group .inbox-trust-results')`, `${at}the focus on the result`, 3000, `document.activeElement?.outerHTML.slice(0, 160)`);
            await ev(`window.__result = document.activeElement; document.dispatchEvent(new CustomEvent('coral:grant-notices')); true`);
            await waitFor(`document.activeElement !== window.__result && document.activeElement?.matches('#group-table-view .inbox-hooks-group .inbox-trust-results') || document.activeElement === window.__result && window.__result.isConnected`, `${at}the focus on the result after a redraw`, 3000, `document.activeElement?.outerHTML.slice(0, 160)`);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.filter(x => x.session_id === 'c'); document.dispatchEvent(new CustomEvent('coral:grant-notices')); true`);
            await waitFor(`!document.querySelector('#group-table-view .inbox-hooks-group') && !!document.activeElement?.closest('#group-table-view .nl-row') && document.activeElement.closest('.nl-row').textContent.startsWith('c')`, `${at}the card gone: the focus on the row beside it`, 5000, `[document.activeElement?.outerHTML.slice(0, 160), document.querySelectorAll('#group-table-view .nl-row').length]`);
            const posts = await ev(`window.__posts`);
            assert.equal(posts.length, 1, at + 'one answer ' + JSON.stringify(posts));
            assert.deepEqual({ s: posts[0].session_id, ask: posts[0].ask_id, n: posts[0].n, label: posts[0].label }, { s: 'a', ask: 'hooks-a', n: 3, label: SKIP }, at + 'a gets Continue without trusting on its own ask');
        }
    } finally { await client.close(); }
    console.log('PASS Codex hooks review once per team: what it is, the safe choice for all, no trust grant, a fresh read per agent, 1280 and 390, light and dark');
})().catch(e => { console.error(e); process.exit(1); });
