// Task #25680: the Knowledge tab's "Distil team knowledge" switch. Off by default and says so; turning it on opens the cron field (the reminder editors' field, task #25612) with its plain-words preview, and a line the
// server would refuse leaves the button off; "Turn on" sends PUT daily-knowledge {enabled, cron_expr, timezone}; once on the row says when it runs next and links to the automation; the switch turns it off with one PUT.
// The daily-knowledge route is stubbed in the page (the server side is task #25602's tests). A Hub view draws no row. Isolated dev server; drives Chrome over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-daily-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    const stub = () => ev(`(() => { window.__puts = []; window.__daily = { team: '${TEAM}', enabled: false, job: false, auto_apply: false }; const R = window.fetch.bind(window);
        const j = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = String((o && o.method) || 'GET').toUpperCase();
            if (/\\/api\\/teams\\/detail\\/[^/]+\\/daily-knowledge$/.test(url.pathname)) {
                if (m === 'GET') return j(window.__daily);
                if (m === 'PUT') { const b = JSON.parse(o.body); window.__puts.push(b);
                    window.__daily = b.enabled ? Object.assign({}, window.__daily, { enabled: true, job: true, job_id: 'job-7', cron_expr: b.cron_expr, timezone: b.timezone, next_run_at: '2030-01-02T03:30:00Z' }) : Object.assign({}, window.__daily, { enabled: false });
                    return j(window.__daily); } }
            if (/\\/api\\/teams\\/detail\\/[^/]+\\/knowledge$/.test(url.pathname) && m === 'GET') return j({ exists: true, team_name: '${TEAM}', created_at: '2026-11-14T05:00:00Z', index: '# Index', agents: [{ name: 'Backend Dev', content: 'Notes.' }] });
            return R(u, o); };
        return true; })()`);
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await settle(350); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const open = async (width) => {
        await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM); await stub();
        await openTeam(ev, waitFor, TEAM).catch(() => {});
        await goTab(ev, settle, 'Knowledge');
        await waitFor(`!!document.querySelector('.kn-daily-open')`, 'the toolbar button of the daily switch', 10000);
        assert.deepEqual(await ev(`(() => { const r = document.querySelector('.kn-daily'), b = document.querySelector('.kn-daily-open'); return { shut: r.hidden, expanded: b.getAttribute('aria-expanded'), inBar: !!b.closest('.team-toolbar-row') }; })()`), { shut: true, expanded: 'false', inBar: width >= 600 }, 'the row is shut (its button is in the toolbar line, a phone has it under the line) until the toolbar button opens it (task #25818)');
        await ev(`document.querySelector('.kn-daily-open').click(); true`);
        await waitFor(`!!document.querySelector('.kn-daily:not([hidden])')`, 'the daily switch row', 10000);
    };
    const type = v => ev(`(() => { const e = document.querySelector('.kn-daily .remind-cron-input'); e.focus(); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const row = () => ev(`(() => { const r = document.querySelector('.kn-daily'); const sw = r.querySelector('.kn-daily-switch'); const save = r.querySelector('.kn-daily-save'); const link = r.querySelector('.kn-daily-link');
        return { change: !r.querySelector('.kn-daily-change').hidden, on: sw.checked, line: r.querySelector('.kn-daily-line').textContent, editShown: !r.querySelector('.kn-daily-edit').hidden, save: save.textContent, saveDisabled: save.disabled, link: link.hidden ? '' : link.getAttribute('href'),
            words: r.querySelector('.remind-cron-words')?.textContent || '', error: r.querySelector('.remind-cron-error')?.hidden === false ? r.querySelector('.remind-cron-error').textContent : '', role: sw.getAttribute('role'), label: r.querySelector('label.kn-daily-label').textContent }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await open(1280);
        await S.run('off by default, says so, no field and no link yet', async () => {
            const d = await row();
            assert.equal(d.role, 'switch'); assert.equal(d.label, 'Distil team knowledge'); assert.equal(d.on, false); assert.ok(/^Off\./.test(d.line), d.line); assert.equal(d.editShown, false); assert.equal(d.link, '');
            await shot('daily-1280-off');
        });
        await S.run('turning it on opens the cron field with its words; a bad line keeps Turn on off; nothing is sent yet', async () => {
            await ev(`document.querySelector('.kn-daily-switch').click(); true`); await settle(150);
            let d = await row(); assert.ok(d.editShown && d.on && d.save === 'Turn on' && !d.saveDisabled, JSON.stringify(d)); assert.ok(/every day at/i.test(d.words), d.words);
            await type('nonsense'); d = await row(); assert.ok(d.saveDisabled && d.error, JSON.stringify(d));
            await type('0 4 * * *'); d = await row(); assert.ok(!d.saveDisabled && /4:00|04:00/.test(d.words), JSON.stringify(d));
            assert.equal(await ev(`window.__puts.length`), 0);
            await shot('daily-1280-field');
        });
        await S.run('Turn on sends the line and the zone; the row then says when it runs next and links to the automation', async () => {
            await ev(`document.querySelector('.kn-daily-save').click(); true`);
            await waitFor(`window.__puts.length === 1 && !!document.querySelector('.kn-daily-link:not([hidden])')`, 'the saved row', 8000);
            const put = await ev(`window.__puts[0]`); assert.equal(put.enabled, true); assert.equal(put.cron_expr, '0 4 * * *'); assert.ok(put.timezone, 'a time zone goes with it');
            const d = await row(); assert.ok(d.on && /^On · next/.test(d.line) && !d.editShown && d.change, 'enabled: the editor is closed, the switch stays, Change time is offered ' + JSON.stringify(d)); assert.equal(d.link, '/automations/jobs/job-7');
            await shot('daily-1280-on');
        });
        await S.run('Change time reopens the field with the saved line; Save sends it and closes the field again', async () => {
            await ev(`document.querySelector('.kn-daily-change').click(); true`); await settle(150);
            let d = await row(); assert.ok(d.editShown && d.on && d.save === 'Save' && !d.change, JSON.stringify(d));
            assert.equal(await ev(`document.querySelector('.kn-daily .remind-cron-input').value`), '0 4 * * *');
            await type('15 5 * * *'); await ev(`document.querySelector('.kn-daily-save').click(); true`);
            await waitFor(`window.__puts.length === 2 && document.querySelector('.kn-daily-edit').hidden`, 'the second save', 8000);
            assert.equal((await ev(`window.__puts[1]`)).cron_expr, '15 5 * * *'); d = await row(); assert.ok(d.on && !d.editShown && d.change, JSON.stringify(d));
        });
        await S.run('the switch turns it off with one PUT and the row says Off again', async () => {
            await ev(`document.querySelector('.kn-daily-switch').click(); true`);
            await waitFor(`window.__puts.length === 3`, 'the off PUT', 8000);
            assert.deepEqual(await ev(`window.__puts[2]`), { enabled: false });
            await waitFor(`/^Off\\./.test(document.querySelector('.kn-daily-line').textContent)`, 'Off again', 8000);
            assert.equal((await row()).on, false);
        });
        await open(390);
        await S.run('at 390 the row fits the width', async () => {
            await ev(`document.querySelector('.kn-daily-switch').click(); true`); await settle(150);
            const w = await ev(`(() => { const r = document.querySelector('.kn-daily').getBoundingClientRect(); return { right: Math.round(r.right), vw: innerWidth, sw: document.documentElement.scrollWidth }; })()`);
            assert.ok(w.right <= w.vw && w.sw <= w.vw, JSON.stringify(w));
            await shot('daily-390-field');
        });
        await removeBoards(ev, [TEAM]); S.finish();
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
