// The skills list of New team and New agent on a phone (#12515, #12503 item 6): at 390 px, after 'Choose from N skills' opens, the search box fills the row and stays inside the dialog, each skill's name and
// its description are on separate lines (no 'creating-coral-skills v1How to write...' run together), nothing runs past the right edge, and the ticks are a comfortable size. New agent has the same disclosure,
// in its Advanced section. The skills route is stood in with the three starter skills' real names. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, waitStable } = require('./helpers/wait');

const SKILLS = [
    { id: '1'.repeat(32), name: 'creating-coral-skills', version: 1, description: 'How to write a skill for Coral agents: the file layout, the front matter and how to test it.', status: 'approved', has_scripts: false, not_reviewable: false },
    { id: '2'.repeat(32), name: 'working-in-a-coral-team', version: 1, description: 'The board, tasks, files for review, asking and waiting, from the agent docs.', status: 'approved', has_scripts: false, not_reviewable: false },
    { id: '3'.repeat(32), name: 'creating-a-coral-automation', version: 1, description: 'A workflow and a scheduled job, handed to the Operator, who creates them.', status: 'approved', has_scripts: true, not_reviewable: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const stable = (expression, what, accept) => waitStable(ev, expression, what, 400, { timeout: 8000, accept });
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const real = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href);
                if (p.pathname === '/api/skills' && p.searchParams.get('status') === 'approved') return json({ skills: ${JSON.stringify(SKILLS)} });
                return real(u, o); };
            await window.showLaunchModal(); window.hideLaunchModal(); return true; })()`);
        const measure = host => ev(`(() => { const h = document.getElementById('${host}'), d = h.querySelector('details'); if (!d) return { noDisclosure: true };
            if (!d.open) d.querySelector('summary').click();
            const vw = innerWidth, q = s => [...h.querySelectorAll(s)], r = e => e.getBoundingClientRect();
            const rows = q('.skills-pick-label').map(l => { const n = l.querySelector('.skills-pick-name'), ds = l.querySelector('.skills-pick-desc'), b = l.querySelector('input'); return { nameBottom: Math.round(r(n).bottom), descTop: Math.round(r(ds).top), descRight: Math.round(r(ds).right), tick: Math.round(r(b).width) }; });
            return { vw, searchRight: Math.round(r(h.querySelector('.skills-pick-search')).right), searchW: Math.round(r(h.querySelector('.skills-pick-search')).width), hostW: Math.round(r(h).width), rows, scrollW: document.documentElement.scrollWidth }; })()`);
        const check = (what, m) => {
            assert.ok(!m.noDisclosure, `${what}: the skills sit in a disclosure`);
            assert.ok(m.scrollW <= m.vw, `${what}: the page does not scroll sideways: ${m.scrollW} > ${m.vw}`);
            assert.ok(m.searchRight <= m.vw - 8, `${what}: the search box ends inside the screen: ${JSON.stringify(m)}`);
            assert.ok(m.searchW >= m.hostW - 2, `${what}: the search box fills the row: ${m.searchW} of ${m.hostW}`);
            for (const x of m.rows) {
                assert.ok(x.descTop >= x.nameBottom - 1, `${what}: the description is below the name, not beside it: ${JSON.stringify(x)}`);
                assert.ok(x.descRight <= m.vw - 8, `${what}: the description stays inside the screen: ${JSON.stringify(x)}`);
                assert.ok(x.tick >= 20, `${what}: the tick is at least 20 px: ${x.tick}`);
            }
        };

        await ev(`window.showLaunchModal(); window._selectLaunchType('team'); true`);
        await waitFor(`getComputedStyle(document.getElementById('launch-step-team')).display !== 'none' && !!document.getElementById('launch-team-dir')`, 'the team step', 8000);
        // the skills moved to Launch options > Advanced > Skills (task #24302): step 3, its Skills tab
        await ev(`(() => { const n = document.getElementById('team-board-name'); n.value = 'skills-phone'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        for (const stage of ['members', 'start']) {
            await ev(`import((window.__coralStatic || '/static/') + 'team_dialogs.js').then(m => m.teamStepMove(1)); true`);
            await waitFor(`document.getElementById('launch-step-team').dataset.stage === '${stage}'`, `team step ${stage}`, 8000);
        }
        await ev(`(() => { const b = [...document.querySelectorAll('#team-start-host [role=tab]')].find(x => x.getAttribute('aria-label') === 'Skills' || /^Skills/.test(x.textContent.trim())); b.click(); return true; })()`);
        await waitFor(`!document.getElementById('team-skills-row').hidden && !!document.querySelector('#team-skills-host details')`, 'the Skills tab shows the skills row', 8000);
        const team = await measure('team-skills-host');
        await new Promise(r => setTimeout(r, 300)); // sleep-ok: the opened list is laid out
        await shot('skills-team-390');
        check('New team', await measure('team-skills-host'));
        void team;
        await ev(`window.hideLaunchModal(); true`);

        await ev(`window.showLaunchModal(); window._selectLaunchType('agent'); true`);
        await waitFor(`getComputedStyle(document.getElementById('launch-step-agent')).display !== 'none' && !document.getElementById('launch-skills-row').hidden`, 'the agent step with its skills row', 8000);
        await ev(`(() => { const e = document.getElementById('launch-dir'); e.value = '/tmp/work'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        for (const stage of ['persona', 'agent']) {
            await ev(`(() => { const b = [...document.querySelectorAll('#launch-step-agent button')].find(x => /^(Next|Choose model)$/.test(x.textContent.trim()) && x.getClientRects().length); if (b) b.click(); return !!b; })()`);
            await waitFor(`document.getElementById('launch-step-agent').dataset.stage === '${stage}'`, `step ${stage}`, 5000);
        }
        // step 3 opens on its Agent section: the skills are in it, with no other section to find first (a phone's section list is a dropdown)
        // Step 3's first section is taller on a box with wider fonts (Linux CI put the summary 80+ px past the bottom of an 844 px screen on 9 runs in 10, #19275): the dialog scrolls, so the box is brought into view first and 'on screen' means reachable at 390 wide, not 'above the fold on this machine's fonts'
        // the box is read once it has stopped moving (a slow box was still laying step 3 out when it was read once: inView false in Windows CI, #19004); the accept keeps a half-drawn state from counting as settled
        const agent = await stable(`(() => { const h = document.getElementById('launch-skills-host'); const s = h.querySelector('details > summary'); if (s) s.scrollIntoView({ block: 'center' }); const r = s && s.getBoundingClientRect(); return { has: !!s, text: s && s.textContent, shown: !!s && s.getClientRects().length > 0, inView: !!r && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, section: (document.querySelector('#launch-agent-acf .settings-pane:not([hidden])') || {}).dataset?.section }; })()`, 'the disclosure in step 3 laid out', a => a.has && a.shown);
        assert.ok(agent.has && /Choose from 3 skills/.test(agent.text), 'New agent has the disclosure: ' + JSON.stringify(agent));
        assert.ok(agent.shown && agent.section === 'agent' && agent.inView, 'step 3 shows it in its first section, on screen at 390 once scrolled to: ' + JSON.stringify(agent));
        await ev(`document.querySelector('#launch-skills-host details > summary').click(); true`);
        check('New agent', await measure('launch-skills-host'));
        await shot('skills-agent-390');
    } finally { await client.close(); }
    console.log('PASS the skills list fits a phone in New team and New agent has the disclosure');
})().catch(e => { console.error(e); process.exit(1); });
