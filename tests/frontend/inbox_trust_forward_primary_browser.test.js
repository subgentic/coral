// Task #27949 (Inbox-only beta walk, 2026-12-19): on the folder-trust row the big blue button was "No, exit". A permission row colours its first choice (Allow), and Claude's trust menu lists No first,
// so the way back was primary and the way forward ("Review and trust", or Yes when the server offers it) a small outlined button. Now the forward choice is the primary button and No the secondary one,
// with Yes offered (#14110) and without (only No and Review and trust on the row, #15090). Both rows a trust prompt makes: a hooked permission (the walk's blue No) and a startup wait (the screen read, where .needs-ledger .nl-actions .btn made every choice outlined). 1280 and 390 (QA Reviewer 2's SHOULD, task #27971), dark and light. The agent, its chat reply and the answer route are stubbed as inbox_trust_row does; the Inbox is real.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const FOLDER = '/Users/qa/Coral/packing-list';
const MENU = extra => ({ question: 'Quick safety check: Is this a project you created or one you trust?', ask_id: 'trust-ask', unnumbered: true, options: [{ n: 1, label: 'No, exit', action: 'select' }, { n: 2, label: 'Yes, I trust this folder', action: 'select' }], trust_folder: FOLDER, ...extra });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) for (const theme of ['dark', 'light']) for (const wait of ['permission', 'startup']) for (const [kind, po] of [['held', MENU({ trust_offer: false })], ['offered', MENU({ trust_offer: true })]]) {
            const at = `${width} ${theme}, ${wait} row, Yes ${kind}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`document.documentElement.dataset.theme = '${theme}'; localStorage.removeItem('coral.inbox.tab'); window.__po = ${JSON.stringify(po)};
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: window.__po }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), waiting_for_input: true, ...(${JSON.stringify(wait)} === 'permission' ? { waiting_kind: 'permission', waiting_summary: 'Claude needs your permission' } : { waiting_kind: 'startup', waiting_reason: 'startup_prompt', waiting_summary: 'Trust this folder?' }), waiting_since: 'w1' });
                window.__m.add('lead', 'L', 4, { sleeping: false, board_project: 'packing-team', session_id: 'lead-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${at}the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '1'`, `${at}the waiting badge`, 8000);
            await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            const forward = kind === 'held' ? 'Review and trust' : 'Yes, I trust this folder';
            await waitFor(`[...document.querySelectorAll('#group-table-view .nl-actions button')].some(b => b.textContent === ${JSON.stringify(forward)})`, `${at}the row's choices`, 8000);
            const row = await ev(`(() => { const L = document.querySelector('#group-table-view .nl-row'); L.scrollIntoView({ block: 'center' }); const probe = document.createElement('i'); probe.style.color = 'var(--accent-dim)'; document.body.append(probe); const accent = getComputedStyle(probe).color; probe.remove();
                const look = t => { const b = [...L.querySelectorAll('.nl-actions button')].find(x => x.textContent === t); if (!b) return null; const s = getComputedStyle(b); return { bg: s.backgroundColor, fg: s.color}; };
                return { accent, no: look('No, exit'), forward: look(${JSON.stringify(forward)}) }; })()`);
            const say = ' ' + JSON.stringify(row);
            assert.ok(row.no && row.forward, at + 'No, exit and ' + forward + ' are on the row' + say);
            assert.equal(row.forward.bg, row.accent, at + forward + ' is the primary (accent) button' + say);
            assert.notEqual(row.no.bg, row.accent, at + 'No, exit is not the primary button' + say);
            await waitFor(`!document.querySelector('#group-table-view .nl-actions .inbox-arming')`, `${at}Yes armed (#14302) before the picture`, 8000);
            await shot(`inbox-trust-forward-primary-${width}-${theme}-${wait}-${kind}`);
        }
    } finally { await client.close(); }
    console.log('PASS the folder-trust row: its way forward is the primary button and No, exit the secondary one, with Yes offered or not, 1280 and 390, dark and light');
})().catch(e => { console.error(e); process.exit(1); });
