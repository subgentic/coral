// Needs you rows drawn once are skipped while out of view (data-laid, task #27563). What a phone does all the time (the keyboard opens, the URL bar moves: --visual-viewport-height,
// --vv-dy and the keyboard classes on html and body) does not change how a row looks, so it keeps the marks: clearing them drew every row in full again (UI Accessibility's SHOULD,
// task #27612). A new theme, Row size or text size does change the rows, so it clears them, and the rows are marked again once drawn.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const busy = require('./helpers/needs_busy_fixture');
const BASE = require('./test_base').BASE;
const ROWS = `document.querySelectorAll('.needs-ledger .ir-row')`;
const UNMARKED = `document.querySelectorAll('.needs-ledger .ir-row:not([data-laid])').length`;
// the change, then the marks the page has once its observers ran (a task later: they run as a microtask after the change)
const after = change => `(async () => { ${change}; await new Promise(r => setTimeout(r, 0)); return ${UNMARKED}; })()`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const teams = busy.teamNames();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');` });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await busy.setup(ev, waitFor, teams, { questions: 40, files: 0 });
        const marked = () => waitFor(`${ROWS}.length >= 40 && ${UNMARKED} === 0`, 'every row marked once drawn', 15000);
        await marked();
        const rows = await ev(`${ROWS}.length`);

        const root = `document.documentElement`;
        assert.equal(await ev(after(`${root}.style.setProperty('--visual-viewport-height', '420px')`)), 0, 'the keyboard opening (--visual-viewport-height) keeps every row marked');
        assert.equal(await ev(after(`${root}.style.setProperty('--vv-dy', '-120px'); ${root}.style.setProperty('--vv-dx', '0px')`)), 0, 'the URL bar moving (--vv-dy) keeps every row marked');
        assert.equal(await ev(after(`${root}.classList.add('kb-open'); document.body.classList.add('keyboard-open')`)), 0, 'the keyboard classes on html and body keep every row marked');
        assert.equal(await ev(after(`${root}.style.removeProperty('--visual-viewport-height'); ${root}.classList.remove('kb-open'); document.body.classList.remove('keyboard-open')`)), 0, 'the keyboard closing keeps every row marked');
        await ev(framesJs(4));
        assert.equal(await ev(UNMARKED), 0, 'no row is drawn in full again after the viewport changes');

        const theme = await ev(`${root}.dataset.theme || 'dark'`), other = theme === 'light' ? 'dark' : 'light';
        assert.equal(await ev(after(`${root}.setAttribute('data-theme', '${other}')`)), rows, 'a new theme clears every mark: the rows are drawn in its colours');
        await marked();
        assert.equal(await ev(after(`${root}.style.setProperty('--text-secondary', '#5a6470')`)), rows, 'a theme colour set on html clears every mark');
        await marked();
        assert.equal(await ev(after(`document.body.classList.add('large-text')`)), rows, 'large text clears every mark');
        await marked();
        await ev(`${root}.setAttribute('data-theme', '${theme}'); ${root}.style.removeProperty('--text-secondary'); document.body.classList.remove('large-text'); true`);
    } finally { await busy.removeTeams(ev, teams); await client.close(); }
    console.log('PASS Needs you rows keep their marks through viewport changes and drop them for a new theme or text size');
})().catch(e => { console.error(e); process.exit(1); });
