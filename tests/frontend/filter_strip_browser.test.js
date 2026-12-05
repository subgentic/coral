// The filter strip (design guidelines 4.7, #15815): the Goals, Tasks, Jobs and Workflows filters are one bordered strip with 6 px corners (not separate pills at 999 px); the chosen part is the accent fill and
// readable (4.5:1) in dark and light; a part with 0 is dimmed and kept; at 390 px the strip scrolls sideways instead of wrapping; at 200% text nothing wraps. Measured on the team page's Goals tab (a team made through the API on the isolated dev server).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BOARD = 'filter-strip-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, theme, zoom, mobile] of [['1440 dark', 1440, 'dark', ''], ['1440 light', 1440, 'light', ''], ['1440 200% text', 2600, 'dark', '200%'], ['390 touch dark', 390, 'dark', '', true], ['390 touch light', 390, 'light', '', true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile: !!mobile }); await Emulation.setTouchEmulationEnabled({ enabled: !!mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`fetch('/api/board/${BOARD}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Boss', job_title: 'Orchestrator' }) }).then(r => r.status)`);
            await ev(`fetch('/api/board/${BOARD}/goals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Operator', title: 'Ship the strip', outcome: 'One strip', done_when: 'it is true' }) }).then(r => r.status)`);
            await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); document.documentElement.style.fontSize = ${JSON.stringify(zoom)}; T.state.liveSessions = []; T.render.renderLiveSessions([]); window.openTeamPage(${JSON.stringify(BOARD)}).then(() => true)`);
            // Since task #24554 the strip is one outline "State: Active" menu button on every list page (the Operator's style walk: one filter look): it keeps the strip's 6 px corners, readable words in dark and light,
            // every choice with its count (a 0 kept), the chosen one ticked, one line at 200% text, inside a phone's screen.
            await waitFor(`[...document.querySelectorAll('.team-tb-filter > .filter-menu-btn')].some(e => e.getClientRects().length)`, `${label}: the Goals filter is drawn`, 15000);
            await ev(`new Promise(r => setTimeout(r, 300))`); // sleep-ok: one pass for the fonts and the colour transition
            const r = await ev(`(() => { const w = [...document.querySelectorAll('.team-tb-filter')].find(e => e.getClientRects().length), btn = w.querySelector('.filter-menu-btn'), cs = getComputedStyle(btn), rgb = c => (c.match(/[\\d.]+/g) || []).map(Number);
                const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
                const bgOf = e => { for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; } return 'rgb(255, 255, 255)'; };
                const ratio = (a, b) => { const x = lum(rgb(a)), y = lum(rgb(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
                const items = [...w.querySelectorAll('[role=menuitemcheckbox]')], br = btn.getBoundingClientRect();
                const radii = [...document.querySelectorAll('.filter-menu-btn, .goals-chip, .list-bar-chip, .team-tb-chip')].filter(e => e.getClientRects().length).map(e => getComputedStyle(e).borderTopLeftRadius);
                return { box: cs.borderTopWidth + ' ' + cs.borderTopLeftRadius, radii999: radii.filter(x => parseFloat(x) > 10), lines: Math.round(br.height / parseFloat(cs.lineHeight || 20)), h: Math.round(br.height), fits: br.right <= innerWidth + 1 && br.left >= 0, textRatio: ratio(cs.color, bgOf(btn)),
                    on: items.filter(i => i.getAttribute('aria-checked') === 'true').map(i => i.dataset.filter), counts: items.every(i => i.querySelector('.menu-item-count')), zero: items.filter(i => i.querySelector('.menu-item-count')?.textContent.trim() === '0').map(i => i.dataset.filter), words: btn.textContent.replace('expand_more', '').trim(), wraps: btn.scrollHeight > btn.clientHeight + 2 }; })()`);
            const at = label + ': ';
            check(r.box === '1px 6px', `${at}the filter is one outline button with 6 px corners (${r.box})`);
            check(!r.radii999.length, `${at}no 999 px corner left on a filter (${r.radii999})`);
            check(!r.wraps && /^State: \S/.test(r.words), `${at}it says State and its value on one line (${r.words}, ${r.h} px)`);
            check(r.textRatio >= 4.5, `${at}its words are readable (${r.textRatio.toFixed(2)}:1)`);
            check(r.on.length === 1 && r.counts, `${at}one choice is ticked and every choice has its count (${JSON.stringify(r)})`);
            check(r.zero.length > 0, `${at}a choice with 0 is kept (${r.zero})`);
            check(r.fits, `${at}the button stays inside the screen`);
            if (label === '1440 dark' || label === '390 touch light') await shot('strip-' + label.replace(/ /g, '-'));
        }
    } finally { try { await removeBoards(ev, [BOARD]); } catch (e) {} try { await client.close(); } catch (e) {} }
    assert.deepEqual(problems, [], 'The filter strip:\n  ' + problems.join('\n  '));
    console.log('PASS the filter is one outline menu');
})().catch(e => { console.error(e); process.exit(1); });
