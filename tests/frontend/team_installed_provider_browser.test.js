// #23897: fresh team templates use installed Codex rather than absent Claude.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam, T, N } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev);
            await ev(`(() => { const real = window.fetch; window.fetch = (u,o) => { const p = new URL(String(u), location.href); if(p.pathname === '/api/system/cli-check') { const type=p.searchParams.get('type'); return Promise.resolve(Response.json({agent_type:type, found:['codex','gemini'].includes(type), supported:true})); } return real(u,o); }; return true; })()`);
            await openNewTeam(ev, waitFor);
            await waitFor(`document.querySelectorAll('.team-agent-row').length === 3`, 'default team members');
            assert.equal(await ev(`document.getElementById('team-agent-type').value`), 'codex', `${width}: installed Codex is the default`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'team_dialogs.js'); m._pickTeamTemplate('Coding Team'); return true; })()`);
            await waitFor(`document.querySelectorAll('.team-agent-row').length === 7`, 'Coding Team members');
            const types = await ev(`[...document.querySelectorAll('.team-agent-row .acf-agent-type')].map(e=>e.value)`);
            assert.equal(types.length, 7); assert.ok(types.every(type => type === 'codex'), `${width}: every Coding Team member uses Codex: ${types}`);
            await T(ev, waitFor).to(2, { template: /Coding/, name: 'provider-test' });
            await ev(`document.querySelector('.team-agent-row')?.scrollIntoView({block:'center'}); true`);
            if (process.env.CORAL_SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true });
                fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, `coding-codex-${width}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            }
            await ev(`(() => { const real = window.fetch; window.__providerLaunch = null; window.fetch = (u,o) => { if (new URL(String(u),location.href).pathname === '/api/sessions/launch-team') { window.__providerLaunch = JSON.parse(o.body); return Promise.resolve(Response.json({error:'Fixture: launch captured'}, {status:400})); } return real(u,o); }; return true; })()`);
            const t = T(ev, waitFor);
            await t.click('button', N.next); await t.step(3); await fillFirstTask(ev); await t.click('button', N.launch);
            await waitFor(`!!window.__providerLaunch`, 'Coding Team launch request');
            const payload = await ev(`window.__providerLaunch`);
            assert.equal(payload.agent_type, 'codex');
            assert.equal(payload.agents.length, 7);
            for (const member of payload.agents) {
                assert.equal(member.agent_type, 'codex');
                assert.notEqual(member.permission_mode, 'default');
                assert.notEqual(member.permission_mode, 'acceptEdits', 'the endpoint takes native flags for named CLI modes');
                assert.match((member.flags || []).join(' '), /--sandbox workspace-write -a on-request/);
            }
            await ev(`window.hideLaunchModal(); true`);
        }
        console.log('PASS templates choose installed Codex at 1280 and 390 without Claude');
    } finally { await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
