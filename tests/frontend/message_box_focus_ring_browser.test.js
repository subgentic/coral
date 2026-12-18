// Task #27167 (UI Accessibility on #27135): the Message box's field fills its pill (44 px on a phone), so the field's own focus ring (2 px at offset 2) spilled about 5 px past the pill
// while typing. The ring is now on the pill: the field draws none, and the pill (the card at 1280; on a phone's Chat its two halves, not Send) turns the accent colour with a 2 px edge.
// On the team board's Table and Chat views, at 1280 and on a 390 px phone. CORAL_SCREENSHOT_DIR=<dir> saves each focused box. A real board over the API on the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, nextFrame } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'focus-ring-' + Date.now().toString(36);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    const shot = require('./helpers/browser_shot')(Page);
    // The focused field's own ring, the pill's box and edges, and Send's: the pill is the card, or on a phone's Chat the field's half and the picker's half (the card draws no edge there).
    const measure = () => ev(`(() => { const form = document.querySelector('.mb-post-form'), card = form.querySelector('.mb-post-card'), ta = document.getElementById('mb-post-input'), send = form.querySelector('.mb-post-send-btn');
        const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; document.body.append(probe); const accent = getComputedStyle(probe).color; probe.remove();
        const box = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
        const cs = getComputedStyle(card), halves = parseFloat(cs.borderTopWidth) === 0 ? [form.querySelector('.field-pictures'), form.querySelector('.ac-picker')] : [card];
        const pill = halves.map(box).reduce((a, b) => ({ l: Math.min(a.l, b.l), r: Math.max(a.r, b.r), t: Math.min(a.t, b.t), b: Math.max(a.b, b.b) }));
        const edge = e => { const s = getComputedStyle(e); return { color: s.borderTopColor, shadow: s.boxShadow }; };
        const t = getComputedStyle(ta), own = /* the field has no edge or fill of its own: only its ring can show past the pill */ t.outlineStyle === 'none' ? 0 : parseFloat(t.outlineWidth) + parseFloat(t.outlineOffset), tb = box(ta);
        return { focused: document.activeElement === ta, visible: ta.matches(':focus-visible'), accent, own, halves: halves.length, edges: halves.map(edge), sendShadow: getComputedStyle(send).boxShadow,
            spill: own === 0 ? 0 : Math.round(Math.max(pill.t - (tb.t - own), (tb.b + own) - pill.b, pill.l - (tb.l - own), (tb.r + own) - pill.r, 0)) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (w === 1280) {
                assert.equal(await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-s' }), 200);
                assert.equal(await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Boss', content: 'Hello.' }), 200);
            }
            await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await Page.loadEventFired(); await install(); await coralReady(ev);
            for (const view of ['Table', 'Chat']) {
                const btn = `[...document.querySelectorAll('.mb-view-btn')].find(b => b.textContent.trim() === ${JSON.stringify(view)})`;
                await waitFor(`!!${btn}`, `${w} ${view}: the view switch`, 15000);
                await ev(`${btn}.click(); true`);
                await waitFor(`${btn}.getAttribute('aria-pressed') === 'true'`, `${w} ${view}: the view switch takes`, 15000);
                await waitFor(`${view === 'Table' ? '' : '!'}document.querySelector('.mb-board:has(.mb-table)') && !!document.getElementById('mb-post-input') && document.querySelector('.mb-post-send-btn').getAnimations().length === 0`, `${w} ${view}: the composer`, 15000);
                await ev(`document.getElementById('mb-post-input').focus(); true`); await nextFrame(ev); await nextFrame(ev);
                await shot(`message-box-focus-${w}-${view.toLowerCase()}`);
                const m = await measure(), at = `${w} ${view}`;
                check(m.focused && m.visible, `${at}: the field has the keyboard: ${JSON.stringify({ focused: m.focused, visible: m.visible })}`);
                check(m.own === 0, `${at}: the field draws no ring of its own (it fills the pill): ${m.own} px outside it`);
                check(m.spill === 0, `${at}: nothing the field draws goes past the pill: ${m.spill} px`);
                check(m.edges.every(e => e.color === m.accent && e.shadow.includes(m.accent)), `${at}: the pill (${m.halves === 2 ? 'both halves' : 'the card'}) is ringed in the accent colour: ${JSON.stringify({ accent: m.accent, edges: m.edges })}`);
                check(!m.sendShadow.includes(m.accent), `${at}: Send is not inside the ring: ${m.sendShadow}`);
                await ev(`document.activeElement?.blur(); true`);
            }
        }
        assert.deepEqual(problems, [], 'the Message box focus ring:\n  ' + problems.join('\n  '));
        console.log('PASS the Message box ring is on the pill, not on the field, in Table and Chat at 1280 and 390');
    } finally { try { await removeBoards(ev, [B]); } catch (e) {} try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
