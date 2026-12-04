// The phone's agent chat (task #24105, walk 2 M3): the bottom bar is hidden there, so the way out is the back arrow in the agent's header. A role and name lookup finds it ("Back to agents"), it is a 44 px target, and one tap on it shows the agent list with the bottom bar (and its Inbox tab) again.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`window.__m.add('rep', 'R', 20, { sleeping: false }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); true`);
        await select('rep');
        await waitFor(`window.__rendered && window.__rendered().length >= 3`, 'the chat', 15000);
        // every visible control that goes back to the agent list is named for it, and is a 44 px target
        const backs = await ev(`[...document.querySelectorAll('[data-on-click="mobile-back"]')].filter(e => e.checkVisibility()).map(e => { const r = e.getBoundingClientRect(); return { name: (e.getAttribute('aria-label') || e.textContent).trim(), w: Math.round(r.width), h: Math.round(r.height) }; })`);
        assert.equal(backs.length, 1, 'one back arrow is on show in the chat: ' + JSON.stringify(backs));
        assert.equal(backs[0].name, 'Back to agents', 'the arrow is named for where it goes: ' + JSON.stringify(backs));
        assert.ok(backs[0].w >= 44 && backs[0].h >= 44, 'the arrow is a 44 px target: ' + JSON.stringify(backs));
        // the hidden copy in the session header has the same name (a lookup never finds an unnamed arrow)
        assert.equal(await ev(`[...document.querySelectorAll('[data-on-click="mobile-back"]')].every(e => /^Back to agents$/.test(e.getAttribute('aria-label') || ''))`), true, 'every back arrow in the chat has the accessible name "Back to agents"');
        // the bottom bar's Inbox tab, on screen and tappable (task #24115, QA2 on #24105): hidden in the chat, so the arrow is the way to it
        const INBOX = `(() => { const b = document.querySelector('#phone-nav .phone-nav-slot[data-phone-nav="nav-inbox"]'); if (!b || !b.checkVisibility()) return null; const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), on: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth }; })()`;
        assert.equal(await ev(INBOX), null, 'in the chat the bottom bar (and its Inbox tab) is hidden');
        // one tap on it: the agent list, with the bottom bar and its Inbox tab
        await ev(`document.querySelector('[data-on-click="mobile-back"]:not(.mobile-back-btn)').click(); true`);
        await waitFor(`(() => { const l = document.getElementById('mobile-agent-list'); return !!l && l.checkVisibility(); })()`, 'the agent list after the arrow', 8000);
        const inbox = await ev(INBOX);
        assert.ok(inbox && inbox.on && inbox.w >= 44 && inbox.h >= 44, 'after the arrow the bottom bar\'s Inbox tab shows, on screen, a 44 px target: ' + JSON.stringify(inbox));
        console.log('PASS the phone chat: the back arrow is named "Back to agents", is a 44 px target and returns to the agent list, with the bottom bar\'s Inbox tab on show');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
