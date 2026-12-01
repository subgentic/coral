// Edit member > Persona: a custom role and prompt, then Next, advances to the agent step (walk 8, task #23580: Next stayed on Persona with no error). New team > Members > Edit QA, 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
  for (const [W, H, mobile] of [[1280, 900, false], [390, 844, true]]) {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        
        await Emulation.setDeviceMetricsOverride({ width: W, height: H, deviceScaleFactor: 1, mobile }); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings');
        await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('team'); return true; })()`);
        await waitFor(`getComputedStyle(document.getElementById('launch-step-team')).display !== 'none'`, 'the team step', 8000);
        await ev(`{ const n = document.getElementById('team-board-name'); n.value = 'persona-x'; n.dispatchEvent(new Event('input', { bubbles: true })); const d = document.getElementById('launch-team-dir'); d.value = '/work/x'; d.dispatchEvent(new Event('input', { bubbles: true })); } document.getElementById('launch-team-next').click(); true`);
        await waitFor(`getComputedStyle(document.getElementById('team-agents-list')).display !== 'none' && document.querySelectorAll('#team-agents-list > *').length > 0`, 'the default members', 8000);
        const persona = () => ev(`(() => { const s = document.getElementById('launch-persona-select'); return s ? { text: s.options[s.selectedIndex].textContent.trim(), value: s.value } : null; })()`);
        // the tester's team: both Run settings rows switched from Claude to Codex, then Apply changes (walk 8)
        const pick = id => ev(`(() => { const m = document.getElementById(${JSON.stringify(id)}); if (!m || ![...m.options].some(o => o.value === 'codex')) return false; m.value = 'codex'; m.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await pick('team-set-orch-provider'); await pick('team-set-workers-provider'); await settle(300);
        await ev(`(() => { const b = document.getElementById('team-runs-apply-btn'); if (b && !b.closest('[hidden]')) b.click(); return true; })()`);
        await waitFor(`document.getElementById('team-runs-apply')?.hidden === true`, 'the picks applied', 8000).catch(() => {}); await settle(500);
        await ev(`(() => { const rows = [...document.querySelectorAll('#team-agents-list > *')]; const r = rows.find(x => /QA/i.test(x.textContent)) || rows[rows.length - 1]; window.showTeamAgentModal(r); return true; })()`);
        await waitFor(`document.getElementById('launch-modal').getAttribute('data-member') === 'edit'`, 'Edit member', 6000);
        await settle(300);
        assert.equal(await ev(`document.getElementById('launch-step-agent').dataset.stage`), 'agent', 'an existing member opens on its settings');
        const prov = await ev(`(() => { const r = document.querySelector('#launch-step-agent input[type=radio][value=codex]'); if (!r) return 'none'; r.click(); r.dispatchEvent(new Event('change', { bubbles: true })); return 'codex'; })()`); // the member's own provider, as the tester kept Codex
        await settle(400);
        await ev(`document.getElementById('launch-member-role').click(); true`); await settle(200); // Change role, in the header
        await ev(`window.__stages = []; new MutationObserver(() => window.__stages.push(document.getElementById('launch-step-agent').dataset.stage)).observe(document.getElementById('launch-step-agent'), { attributes: true, attributeFilter: ['data-stage'] }); const n = document.getElementById('launch-agent-name-input'); n.focus(); n.select(); true`);
        await client.Input.insertText({ text: 'Builder Two' }); // typed, as a person does (the name, then the prompt unchanged)
        await settle(200);
        const stage = () => ev(`document.getElementById('launch-step-agent').dataset.stage`);
        assert.equal(await stage(), 'persona');
        const hit = await ev(`(() => { const n = document.getElementById('launch-agent-next'); const r = n.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { x: r.x + r.width / 2, y: r.y + r.height / 2, ok: t === n || n.contains(t), over: t && (t.id || t.className || t.tagName), disabled: n.disabled }; })()`);
        assert.ok(hit.ok && !hit.disabled, `a person can press Next at ${W}px: ${JSON.stringify(hit)}`);
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1 }); await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
        await settle(300);
        const after = await stage();
        const hist = await ev(`JSON.stringify(window.__stages)`);
        const msg = await ev(`[...document.querySelectorAll('#launch-modal [role=alert], #launch-modal .field-error, #launch-modal .form-error')].map(e => e.textContent.trim()).filter(Boolean).join(' | ')`);
        assert.equal(after, 'agent', `Next advanced to the agent step at ${W}px (stage ${after}; messages: ${msg}; stages: ${hist})`);
        console.log(`PASS Change role then Next reaches the agent step at ${W}`);
    } finally { await client.close(); }
  }
})().catch(e => { console.error(e); process.exit(1); });
