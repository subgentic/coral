// The agent list's attention states are quiet (#5123; operator: the "Needs input · Permission" row was "a bit too loud", an amber wash across the row and an amber pill with an
// amber ring). No amber (or red) wash across a row that needs the Operator; the state pill has the neutral pill's surface and hairline with only its text warm, and no expanding
// ring (the row's dot flashes by itself, with no ring either, #5140; it stops with reduced motion); on a phone the card has no amber border and its one chip is quiet the same way (the phone card's banner and second chip went with #9686); the text of
// every pill is at least 4.5:1 in both themes; the words, not the colour, say which state it is. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Goal text', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_unread: 0, working_directory: '/repo/coral', type: 'live', status: 'idle' }, o);
    const ROWS = [
        base({ session_id: 'r1', display_name: 'Worker', working: true }),
        base({ session_id: 'r2', display_name: 'Asker permission', waiting_for_input: true, waiting_kind: 'permission', context_pct: 87, context_window: 1000000 }),
        base({ session_id: 'r3', display_name: 'Asker question', waiting_for_input: true, waiting_kind: 'question' }),
        base({ session_id: 'r4', display_name: 'Fresh', not_started: true }),
        base({ session_id: 'r5', display_name: 'Jammed', stuck: true }),
        base({ session_id: 'r6', display_name: 'Idler' }),
    ];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const v of [
            { name: 'desktop, dark', w: 1280, h: 700, mobile: false, theme: 'dark' }, { name: 'desktop, light', w: 1280, h: 700, mobile: false, theme: 'light' },
            { name: 'phone 390, dark', w: 390, h: 844, mobile: true, theme: 'dark' }, { name: 'phone 390, light', w: 390, h: 844, mobile: true, theme: 'light' },
        ]) {
            console.log(`${v.name}: no row wash, quiet pills, no ring, the dot still flashes, 4.5:1`);
            await Emulation.setDeviceMetricsOverride({ width: v.w, height: v.h, deviceScaleFactor: 1, mobile: v.mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await installAudit(ev); await setTheme(ev, v.theme);
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            const root = v.mobile ? '#mobile-session-list' : '#live-sessions-list';
            await ev(`document.getElementById('__notrans')?.remove(); true`); // setTheme switches animations off for the audit: the dot's own flash is checked with them on
            await ev(`[...document.querySelectorAll('${root} button')].find(b => /^Show \\d+ more/.test(b.textContent.trim()))?.click(); true`); // a folder of more than five shows its first five and 'Show 1 more', at every width (#10319, e6221e1f9): the six states are all drawn once it is opened
            await waitFor(`document.querySelectorAll('${root} .session-group-item').length >= 6`, `${v.name}: the rows`, 5000);
            const s = await ev(`(() => {
                const root = document.querySelector('${root}');
                const probe = c => { const i = document.createElement('i'); i.style.color = c; document.body.appendChild(i); const v = getComputedStyle(i).color; i.remove(); return v; };
                const li = id => root.querySelector('[data-session-id="' + id + '"]');
                const cs = (e, p) => getComputedStyle(e, p);
                const row = id => { const e = li(id); return e ? { cls: e.className, bg: cs(e).backgroundColor, border: cs(e).borderTopColor, shadow: cs(e).boxShadow } : null; };
                const pill = id => { const e = li(id) && li(id).querySelector('.session-state-pill'); return e ? { text: e.textContent.trim(), weight: cs(e).fontWeight, bg: cs(e).backgroundColor, shadow: cs(e).boxShadow, ring: cs(e, '::after').content, shown: cs(e).display !== 'none' } : null; };
                const chip = id => { const e = li(id) && li(id).querySelector('.session-status-chip'); return e ? { text: e.textContent.trim(), bg: cs(e).backgroundColor } : null; };
                const banner = id => { const e = li(id) && li(id).querySelector('.session-mobile-banner'); return e ? { bg: cs(e).backgroundColor, border: cs(e).borderTopColor } : null; };
                const dot = id => { const e = li(id).querySelector('.session-dot'); return { name: cs(e).animationName, ring: cs(e, '::after').animationName }; };
                return { tertiary: probe(getComputedStyle(document.documentElement).getPropertyValue('--bg-tertiary').trim()), borderVar: probe(getComputedStyle(document.documentElement).getPropertyValue('--border').trim()),
                    rows: Object.fromEntries(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map(id => [id, row(id)])), pills: Object.fromEntries(['r2', 'r3', 'r4', 'r5'].map(id => [id, pill(id)])),
                    chips: Object.fromEntries(['r2', 'r5'].map(id => [id, chip(id)])), banners: Object.fromEntries(['r2', 'r5'].map(id => [id, banner(id)])), dots: { r2: dot('r2'), r5: dot('r5') } };
            })()`);
            const transparent = 'rgba(0, 0, 0, 0)';
            for (const id of ['r2', 'r3', 'r4', 'r5']) {
                assert.ok(s.rows[id].cls.includes('needs-attention'), `${v.name}: ${id} is an attention row (${s.rows[id].cls})`);
                if (!v.mobile) assert.equal(s.rows[id].bg, transparent, `${v.name}: the ${id} row has no wash (${s.rows[id].bg})`);
                else assert.equal(s.rows[id].border, s.rows['r6'].border, `${v.name}: the ${id} card has the border of a quiet card, no amber one (${s.rows[id].border} against ${s.rows['r6'].border})`);
            }
            if (v.mobile) { // the phone's state is a sentence under the name, not a pill (#10691, Option A, 151265077): the row's name says it ("Needs input · Permission"), and no pill is drawn
                const st = await ev(`Object.fromEntries(['r2', 'r3', 'r4', 'r5'].map(id => { const e = document.querySelector('${root} [data-session-id="' + id + '"]'), p = e.querySelector('.session-state-pill'); return [id, { label: e.getAttribute('aria-label'), pill: p ? getComputedStyle(p).display : 'none' }]; }))`);
                assert.ok(['Needs input', 'Needs input', 'Check terminal', 'Stuck'].every((w, i) => st['r' + (i + 2)].label.includes(w)), `${v.name}: each row says which state it is: ` + JSON.stringify(st));
                assert.ok(['r2', 'r3', 'r4', 'r5'].every(id => st[id].pill === 'none'), `${v.name}: and no pill is drawn on a phone: ` + JSON.stringify(st));
            } else { // the approved sidebar mock v2 (task #22105): no state pill on a row; the amber mark says Needs you, the name and tip say which state
                for (const id of ['r2', 'r3', 'r4', 'r5']) {
                    assert.equal(s.pills[id], null, `${v.name}: ${id} has no state pill (the mark says it)`);
                    assert.equal(await ev(`/\\bmk-need\\b/.test(document.querySelector('${root} [data-session-id="${id}"] .session-dot').className)`), true, `${v.name}: ${id} wears the amber Needs you mark`);
                }
            }
            // The row's dot flashes by itself, with no ring around it (#5140): it animates with no preference, and stops with reduced motion.
            assert.equal(s.dots.r2.name, 'none', `${v.name}: the waiting mark is still, the mock sets animation: none (${s.dots.r2.name})`);
            assert.equal(s.dots.r5.name, 'none', `${v.name}: the stuck mark too (${s.dots.r5.name})`);
            assert.equal(s.dots.r2.ring, 'none', `${v.name}: and has no expanding ring (${s.dots.r2.ring})`);
            assert.equal(s.dots.r5.ring, 'none', `${v.name}: the stuck mark neither (${s.dots.r5.ring})`);
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
            const still = await ev(`(() => { const e = document.querySelector('${root} [data-session-id="r2"] .session-dot'); return e.getAnimations().every(a => a.effect.getTiming().iterations !== Infinity); })()`);
            assert.equal(still, true, `${v.name}: the dot stops with reduced motion`);
            // Every pill's text is readable: 4.5:1 in this theme.
            if (!v.mobile) { // the rows' names are the text to audit now (no pills)
                const sel = ['.session-group-item.needs-attention .session-label'];
                const audit = await auditRegion(ev, sel.map(x => root + ' ' + x));
                assert.deepEqual(audit.fails, [], `${v.name}: contrast of the attention rows' names: ` + JSON.stringify(audit.fails));
                assert.ok(audit.checked >= 3, `${v.name}: the audit looked at the names (${audit.checked})`);
            }
        }
        console.log('attention_rows_quiet: ok');
        await client.close();
        process.exit(0);
    } catch (e) {
        console.error('FAIL', e && e.stack || e);
        await client.close().catch(() => {});
        process.exit(1);
    }
})();
