// An open table menu follows its dots each frame (task #23619). When the dots go away it must not read their zero box and pin itself in the top-left corner (task #23663, QA Reviewer 2):
// dots a redraw hides (display: none, still in the page) leave the menu where it was; dots a redraw takes out of the page close it, even when the page's watcher has not closed it first. 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const box = `(() => { const m = document.getElementById('mm'), r = m.getBoundingClientRect(); return { open: !m.hidden && !!m.getClientRects().length, expanded: document.getElementById('mt')?.getAttribute('aria-expanded') ?? null, at: [Math.round(r.left), Math.round(r.top)] }; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const draw = `document.getElementById('lt')?.remove(); document.body.insertAdjacentHTML('beforeend', '<div id="lt" style="position:fixed;left:0;top:0;width:300px;height:400px;z-index:50;background:#fff"><div class="dt-box"><button id="mt" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="mm" style="margin:160px 0 0 220px">dots</button><div id="mm" class="dt-mail-menu" role="menu" hidden><button type="button" role="menuitem" class="menu-item">One</button></div></div></div>');`;
            // hidden dots: the menu stays where it hung
            await ev(`${draw} import(${S} + 'menu_button.js').then(m => { m.openMenu(document.getElementById('mt')); return true; })`);
            await ev(framesJs(3));
            const hung = await ev(box);
            assert.ok(hung.open && hung.at[1] > 100, at + 'the menu opens under its dots: ' + JSON.stringify(hung));
            await ev(`document.getElementById('mt').style.display = 'none'; true`);
            await ev(framesJs(4));
            const hidden = await ev(box);
            assert.deepEqual(hidden.at, hung.at, at + 'hidden dots measure zero: the menu stays where it hung, not in the corner: ' + JSON.stringify({ hung, hidden }));
            await ev(`document.getElementById('mt').style.display = ''; import(${S} + 'menu_button.js').then(m => { m.closeMenus(); return true; })`);
            // dots taken out of the page with the page's watcher not seeing it (it closes the menu first when it does): the menu's own frame loop closes it
            await ev(`${draw} const observe = MutationObserver.prototype.observe; MutationObserver.prototype.observe = function () {}; import(${S} + 'menu_button.js').then(m => { m.openMenu(document.getElementById('mt')); MutationObserver.prototype.observe = observe; return true; })`);
            await ev(framesJs(3));
            assert.equal((await ev(box)).open, true, at + 'opened again');
            await ev(`window.__dots = document.getElementById('mt'); window.__dots.remove(); true`);
            await ev(framesJs(4));
            const gone = await ev(`(() => { const m = document.getElementById('mm'), r = m.getBoundingClientRect(); return { open: !m.hidden && !!m.getClientRects().length, expanded: window.__dots.getAttribute('aria-expanded'), at: [Math.round(r.left), Math.round(r.top)] }; })()`);
            assert.ok(!gone.open && gone.expanded === 'false', at + 'dots taken out of the page close their menu: ' + JSON.stringify(gone));
            await ev(`document.getElementById('lt').remove(); true`);
            console.log(`   ✓ ${w} px`);
        }
        console.log('PASS a table menu whose dots go away stays put or closes, never pinned in the corner');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
