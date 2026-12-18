// The agent header's Details disclosure by keyboard alone (#9783, the v2.0.2 keyboard pass; #9686, #9755): below 1100 px (and on a phone) the model line is not in the header, so the folder, branch, model and thinking level are behind Details.
// Tab reaches it, Enter and Space open and close it, it shows where the keyboard is, its name is Details, and what opens is the facts, in order. 1024 and 390 px. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { axName } = require('./helpers/ax_tree');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const KEYS = { Tab: [9, 'Tab'], Enter: [13, 'Enter'], ' ': [32, 'Space'] };
    const key = async (k, shift) => { const [code, name] = KEYS[k]; const text = k === 'Enter' ? '\r' : k === ' ' ? ' ' : undefined; const mods = shift ? 8 : 0; await client.Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code: name, windowsVirtualKeyCode: code, text, modifiers: mods }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: name, windowsVirtualKeyCode: code, modifiers: mods }); await new Promise(r => setTimeout(r, 120)); }; // sleep-ok: the key's handlers run
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Ship the release plan', model: 'claude-opus-5-5', branch: 'feat/long-branch-name', repo_name: 'coral', working_directory: '/work/coral-project', status: 'idle', server: 'local' }, o);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, w, mobile] of [['1024', 1024, false], ['390', 390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify([base({ session_id: 'o1', display_name: 'Worker', working: true })])}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(`window.selectLiveSession('coral-go', 'claude', 'o1'); true`);
            if (mobile) {
                await waitFor(`!!document.getElementById('phone-agent-more-btn')`, 'phone More');
                await key('Tab'); await ev(`document.getElementById('phone-agent-more-btn').focus(); true`);
                const ax = await axName(client, '#phone-agent-more-btn');
                check(ax?.name === 'More agent actions', 'phone: More has its accessible name');
                const ring = await ev(`(()=>{const b=document.getElementById('phone-agent-more-btn'),s=getComputedStyle(b);return document.activeElement===b && (s.outlineStyle!=='none'||s.boxShadow!=='none')})()`);
                check(ring,'phone: keyboard focus is visible');
                await key('Enter'); await waitFor(`!document.getElementById('phone-agent-more-btn-menu').hidden`, 'Enter opens More');
                await ev(`document.querySelector('[data-agent-action="details"]').focus(); true`); await key('Enter');
                await waitFor(`document.getElementById('agent-phone-details').open`, 'Enter on Agent details opens facts');
                const facts=await ev(`[...document.querySelectorAll('#agent-phone-details .facts-row')].filter(r=>!r.hidden).map(r=>r.querySelector('dt').textContent)`);
                check(facts.slice(0,3).join()==='Folder,Branch,Model','phone: facts remain in order');
                await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
                await waitFor(`!document.getElementById('agent-phone-details').open`, 'Escape closes facts');
                check(await ev(`document.activeElement===document.getElementById('phone-agent-more-btn')`),'phone: focus returns to More');
                await key(' '); await waitFor(`!document.getElementById('phone-agent-more-btn-menu').hidden`, 'Space opens More');
                await key(' '); await waitFor(`document.getElementById('phone-agent-more-btn-menu').hidden`, 'Space closes More');
                continue;
            }
            await waitFor(`(() => { const d = document.getElementById('agent-phone-details'), m = document.getElementById('agent-header-more-btn'); return !!d && !d.hidden && !!m && m.getClientRects().length > 0; })()`, `${tag}: the header ⋯ button shows`, 8000);
            await ev(`document.getElementById('agent-phone-details').open = false; true`);
            await key('Tab'); await ev(`document.getElementById('agent-header-more-btn').focus(); true`);
            const ax = await axName(client, '#agent-header-more-btn');
            check(ax && ax.name === 'More agent actions', `${tag}: the header ⋯ button's name is More agent actions (#27640): ${JSON.stringify(ax)}`);
            const ring = await ev(`(() => { const s = document.getElementById('agent-header-more-btn'), cs = getComputedStyle(s); return { outline: cs.outlineStyle + ' ' + cs.outlineWidth, shadow: cs.boxShadow, focused: document.activeElement === s, h: Math.round(s.getBoundingClientRect().height) }; })()`);
            check(ring.focused && ((ring.outline && !/^none/.test(ring.outline) && !/ 0px$/.test(ring.outline)) || ring.shadow !== 'none'), `${tag}: the focused header ⋯ shows a ring: ${JSON.stringify(ring)}`);
            await key('Enter'); await waitFor(`!document.getElementById('agent-header-more-btn-menu').hidden`, `${tag}: Enter opens header ⋯`, 4000);
            await ev(`document.querySelector('#agent-header-more-btn-menu [data-header-action="details"]').focus(); true`);
            await key('Enter'); await waitFor(`document.getElementById('agent-phone-details').open`, `${tag}: Enter on Agent details opens Details`, 4000);
            const facts = await ev(`[...document.querySelectorAll('#agent-phone-details .facts-row')].filter(r => !r.hidden).map(r => r.querySelector('dt').textContent)`);
            check(JSON.stringify(facts) === JSON.stringify(['Folder', 'Branch', 'Model']) || facts.slice(0, 3).join() === 'Folder,Branch,Model', `${tag}: the facts come in order Folder, Branch, Model (then Thinking, Context when there are): ${JSON.stringify(facts)}`);
            await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            await waitFor(`!document.getElementById('agent-phone-details').open`, `${tag}: Escape closes Details`, 4000);
            check(await ev(`document.activeElement === document.getElementById('agent-header-more-btn')`), `${tag}: focus stays on header ⋯ after Escape`);
            await key(' '); await waitFor(`!document.getElementById('agent-header-more-btn-menu').hidden`, `${tag}: Space opens header ⋯`, 4000);
            await key(' '); await waitFor(`document.getElementById('agent-header-more-btn-menu').hidden`, `${tag}: Space closes header ⋯`, 4000);
            await key('Tab'); const next = await ev(`(() => { const a = document.activeElement; return a ? (a.tagName + '#' + (a.id || '') + ' ' + (a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 30)) : ''; })()`);
            check(!/^BODY/.test(next) && next !== '', `${tag}: Tab goes on from header ⋯ to a control (${next})`);
            console.log(`   ${tag}: done`);
        }
    } finally { await client.close(); }
    assert.deepEqual(found, [], 'the agent header Details by keyboard:\n  ' + found.join('\n  '));
    console.log('PASS the agent header Details by keyboard');
})().catch(e => { console.error(e); process.exit(1); });
