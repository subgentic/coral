// Task #23864 (the Operator, 2026-12-02: "keep the icons how they are, but just make them all grey instead of colors"): on Needs you, three asks from three agents draw each agent's
// initial circle as before (its initial, its size, the name in its title) but in one grey for every agent, the white initial readable on it (4.5:1 or more), at 1280 and 390;
// in dark each circle has a 1 px ring inside its edge, in light none (task #23872, UI/UX's SHOULD on the #23864 review).
// Before, each agent's circle took one of eight colours from a hash of its name. The asks are the stubbed /api/operator-asks route (as in needs_ask_lines_browser). SHOT_DIR=<dir> saves a shot of each width.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const AGENTS = ['Orchestrator', 'Reviewer', 'Lead Developer'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); (() => { window.__asks = ${JSON.stringify(AGENTS)}.map((asker, i) => ({ board: 'reading', board_label: 'Reading List', kind: 'ask', id: 71 + i, asker, text: '@Operator Question ' + (i + 1) + ' from ' + asker + '?', at: new Date(Date.now() - (i + 1) * 240000).toISOString() }));
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, at + 'Inbox in the view dropdown', 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, at + 'the phone list', 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-question .ir-side > .ir-agent').length >= 3`, at + 'three ask rows with their agents', 10000);
            if (mobile) { // a phone's ask row with its one Answer names its agent in words on its strip, no circle (mock c504dec0, QA4's MUST #1 on task #26221); its grey is the strip's
                const words = await ev(`[...document.querySelectorAll('#group-table-view .nl-question.nl-inline-act .ir-side > .ir-agent')].filter(a => a.getClientRects().length).map(a => { const w = a.querySelector('.nl-agent-word'), d = a.querySelector('.ir-agent-dot'); return { title: a.title, word: w && w.getClientRects().length ? w.textContent : '', dot: !!(d && d.getClientRects().length), color: w ? getComputedStyle(w).color : '' }; })`);
                for (const n of AGENTS) { const x = words.find(d => d.title === n); if (!x || x.word !== n || x.dot) problems.push(at + `${n}'s ask row names its agent in words, no circle: ${JSON.stringify(words)}`); }
                if (new Set(words.map(d => d.color)).size !== 1) problems.push(at + 'every agent name is the same grey: ' + JSON.stringify(words));
                if (process.env.SHOT_DIR) { fs.mkdirSync(process.env.SHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.SHOT_DIR}/agent-grey-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                continue;
            }
            const dots = await ev(`(() => { const lum = c => { const [r, g, b] = (c.match(/[\\d.]+/g) || []).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
                return [...document.querySelectorAll('#group-table-view .nl-question .ir-side > .ir-agent')].filter(a => a.getClientRects().length).map(a => { const d = a.querySelector('.ir-agent-dot'), cs = getComputedStyle(d), r = d.getBoundingClientRect(), L1 = lum(cs.backgroundColor), L2 = lum(cs.color);
                    return { title: a.title, initial: d.textContent, bg: cs.backgroundColor, inline: d.style.background, round: cs.borderRadius, w: Math.round(r.width), h: Math.round(r.height), contrast: Math.round(100 * (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)) / 100 }; }); })()`);
            const shown = AGENTS.map(n => dots.find(d => d.title === n));
            if (shown.some(d => !d)) { problems.push(at + 'each asker has its circle: ' + JSON.stringify(dots)); continue; }
            for (const d of shown) {
                if (d.initial !== d.title[0].toUpperCase()) problems.push(at + `${d.title}'s circle keeps its initial: ${JSON.stringify(d)}`);
                if (d.w < 20 || d.w !== d.h || d.round !== '50%') problems.push(at + `${d.title}'s circle keeps its size and shape: ${JSON.stringify(d)}`);
                if (d.inline) problems.push(at + `${d.title}'s circle has no colour of its own: ${JSON.stringify(d)}`);
                if (d.contrast < 4.5) problems.push(at + `${d.title}'s initial is readable on the grey (4.5:1 or more): ${JSON.stringify(d)}`);
                const [r, g, b] = (d.bg.match(/[\d.]+/g) || []).map(Number); if (Math.max(r, g, b) - Math.min(r, g, b) > 24) problems.push(at + `${d.title}'s circle is a grey, not a colour: ${JSON.stringify(d)}`);
            }
            const ring = () => ev(`[...document.querySelectorAll('#group-table-view .nl-question .ir-side > .ir-agent .ir-agent-dot')].filter(d => d.getClientRects().length).map(d => { const cs = getComputedStyle(d), r = d.getBoundingClientRect(); return { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, w: Math.round(r.width) }; })`);
            const dark = await ring(); await ev(`document.documentElement.setAttribute('data-theme', 'light'); true`); const light = await ring(); await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`); // task #23872: a 1 px ring in dark only, the circle's size kept
            if (!dark.length || dark.some(r => r.style !== 'solid' || r.width !== '1px' || r.offset !== '-1px' || r.w !== shown[0].w)) problems.push(at + 'in dark each circle has a 1 px ring inside its edge, same size: ' + JSON.stringify(dark));
            if (!light.length || light.some(r => r.style !== 'none' && r.width !== '0px')) problems.push(at + 'in light no circle has a ring: ' + JSON.stringify(light));
            if (new Set(shown.map(d => d.bg)).size !== 1) problems.push(at + 'every agent\'s circle is the same grey: ' + JSON.stringify(shown.map(d => [d.title, d.bg])));
            if (process.env.SHOT_DIR) { fs.mkdirSync(process.env.SHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.SHOT_DIR}/agent-grey-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'the agent circles on Needs you:\n  ' + problems.join('\n  '));
    console.log('PASS every agent\'s circle on Needs you is one readable grey, its initial and size kept, at 1280; at 390 an ask row names its agent in grey words (task #26221)');
})().catch(e => { console.error(e); process.exit(1); });
