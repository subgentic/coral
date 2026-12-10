// An agent's New reminder has Custom (cron) (task #25612, the Operator: "we should have the custom which switches to cron"), as the team's Remind dialog has it (#21330). Checked on the agent's page
// (agent_reminders.js): Schedule ends with Custom (cron); picking it swaps the time and day fields for one cron line, read back in words with its next run; a line the server would refuse is said
// in one line under it and Save reminder is off; a good one sends kind cron with the line in at and this computer's time zone; the new row says the line in words, the line itself its tooltip.
// And in New agent's Reminders tab (launch_reminders.js, which shares the choices): a template's cron reminder opens for Edit on Custom (cron) with its line, and a changed line is what is saved.
// Reminders are stubbed at the page's fetch; 1280 px, both themes. CORAL_SCREENSHOT_DIR keeps the editor's picture.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const settle = (ms, quietMs = 120) => require('./helpers/wait').settle(ev, ms, quietMs);
    const fails = [];
    const check = (label, cond, detail) => { console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !cond ? ' — ' + detail : ''}`); if (!cond) fails.push(label); };
    const SID = 'aaaaaaaa-1111-4222-8333-444444444444';
    const layer = () => ev(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; const R = window.__realFetch;
        window.__rem = { posts: [], next: 10, rows: [] };
        const json = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin); const m = (o.method || 'GET').toUpperCase();
            if (url.pathname === '/api/reminders' && m === 'GET') return json({ reminders: window.__rem.rows });
            if (url.pathname === '/api/reminders' && m === 'POST') { const b = JSON.parse(o.body); window.__rem.posts.push(b);
                window.__rem.rows.push({ id: window.__rem.next++, name: b.text, schedule_kind: b.kind === 'every' ? 'interval' : b.kind, at: b.at, every_minutes: b.every_minutes, timezone: b.timezone, target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false, state: 'waiting' });
                return json({ id: window.__rem.next }, 201); }
            return R(u, o); }; return true; })()`);
    const E = 'dialog.chief-check-editor';
    const set = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const shown = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`);
    const labelShown = (scope, word) => ev(`(() => { const l = [...document.querySelectorAll(${JSON.stringify(scope + ' label.chief-check-field')})].find(x => x.firstChild.textContent === ${JSON.stringify(word)}); return !!l && !l.closest('[hidden]') && !l.hidden; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['light', 'dark']) {
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await require('./helpers/wait').coralReady(ev); await installAudit(ev); await setTheme(ev, theme);
            await layer();
            await ev(`(async () => { const m = await import(${S} + 'agent_reminders.js'); const h = Object.assign(document.createElement('main'), { id: 'ar-host' }); h.style.cssText = 'position:fixed;inset:0;z-index:1000;background:var(--bg-primary);padding:16px;overflow:auto'; document.body.append(h);
                window.__sec = await m.mountAgentReminders(h, 'agent-rem', { session_id: '${SID}', subscriber_id: 'Dev', name: 'Dev' }); })(); true`);
            await settle(300);
            await ev(`document.querySelector('#ar-host .agent-rem-new').click(); true`); await settle(250);
            const choices = await ev(`[...document.querySelectorAll('${E} select')][0] ? [...document.querySelectorAll('${E} select')[0].options].map(o => [o.value, o.textContent]) : []`);
            check(`${theme}: Schedule ends with Custom (cron)`, JSON.stringify(choices[choices.length - 1]) === JSON.stringify(['cron', 'Custom (cron)']), JSON.stringify(choices));
            await set(`${E} textarea`, 'Look at the nightly build');
            if (process.env.CORAL_SCREENSHOT_DIR) { // the Schedule choices, opened as a list (a native drop-down is not in a screenshot)
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); await ev(`(s => { s.size = s.options.length; })(document.querySelector('${E} select'))`); await settle(100);
                fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/reminder-schedule-choices-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                await ev(`document.querySelector('${E} select').size = 0`); }
            await set(`${E} select`, 'cron'); await settle(250);
            check(`${theme}: Custom (cron) shows the cron line and hides Time, Repeat every and Day`, (await shown(`${E} input.remind-cron-input`)) && !(await labelShown(E, 'Time')) && !(await labelShown(E, 'Repeat every')) && !(await labelShown(E, 'Day')));
            check(`${theme}: the cron line has the focus`, await ev(`document.activeElement?.matches('${E} input.remind-cron-input')`));
            check(`${theme}: with no line yet Save reminder is off`, await ev(`document.querySelector('${E} button[type=submit]').disabled`));
            await set(`${E} input.remind-cron-input`, '* * * * *'); await settle(150);
            const bad = await ev(`({ err: document.querySelector('${E} .remind-cron-error')?.hidden === false ? document.querySelector('${E} .remind-cron-error').textContent : '', invalid: document.querySelector('${E} input.remind-cron-input').getAttribute('aria-invalid'), off: document.querySelector('${E} button[type=submit]').disabled })`);
            check(`${theme}: a line that fires every minute is said under it and Save reminder is off`, /at most every 5 minutes/.test(bad.err) && bad.invalid === 'true' && bad.off, JSON.stringify(bad));
            await set(`${E} input.remind-cron-input`, '0 9 * * 1-5'); await settle(150);
            const good = await ev(`({ words: document.querySelector('${E} .remind-cron-words')?.textContent || '', err: document.querySelector('${E} .remind-cron-error')?.hidden, off: document.querySelector('${E} button[type=submit]').disabled })`);
            check(`${theme}: a good line is read back in words with its next run, and Save reminder is on`, /9:00/.test(good.words) && /next/.test(good.words) && good.err === true && !good.off, JSON.stringify(good));
            await ev(`document.activeElement && document.activeElement.blur()`); // Custom (cron) already focused the line; the audit focuses it again to read the ring
            const au = await auditRegion(ev, [E], { focus: [`${E} input.remind-cron-input`] });
            check(`${theme}: the editor is readable (4.5:1) with a focus ring (${au.checked} checked)`, au.fails.length === 0, JSON.stringify(au.fails.slice(0, 2)));
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/reminder-custom-cron-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            await ev(`document.querySelector('${E} button[type=submit]').click(); true`); await settle(400);
            const p = await ev(`window.__rem.posts`), zone = await ev(`Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'`);
            check(`${theme}: Save sends kind cron, the line in at and this computer's time zone`, p.length === 1 && p[0].kind === 'cron' && p[0].at === '0 9 * * 1-5' && p[0].timezone === zone && p[0].text === 'Look at the nightly build', JSON.stringify(p));
            const row = await ev(`(() => { const c = [...document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')].find(x => /nightly build/.test(x.textContent)); const w = c && c.querySelector('.chief-check-hint'); return c ? { words: w.textContent, title: w.title } : null; })()`);
            check(`${theme}: the new row says the line in words, the line itself its tooltip`, !!row && /9:00/.test(row.words) && !/cron/i.test(row.words) && row.title === 'Cron line: 0 9 * * 1-5', JSON.stringify(row));
            await ev(`document.getElementById('ar-host')?.remove(); true`);

            // New agent's Reminders tab: the same choice, and a template's cron reminder opens for Edit on it
            await ev(`(async () => { const m = await import(${S} + 'launch_reminders.js'); const h = Object.assign(document.createElement('div'), { id: 'lr-host', className: 'modal-content' }); h.style.cssText = 'position:fixed;inset:0;z-index:1000;padding:16px;overflow:auto'; document.body.append(h);
                window.__lr = m.mountLaunchReminders(h, { who: () => 'Dev' }); window.__lr.setSource('Nightly', [{ text: 'Check the nightly build', kind: 'cron', at: '30 6 * * *' }]); })(); true`);
            await settle(300);
            await ev(`[...document.querySelectorAll('#lr-host button')].find(b => b.textContent === 'Edit').click(); true`); await settle(250);
            const L = '#lr-host form.launch-rem-form';
            const open = await ev(`({ kind: document.querySelector('${L} select')?.value, line: document.querySelector('${L} input.remind-cron-input')?.value, choices: [...(document.querySelector('${L} select')?.options || [])].map(o => o.value) })`);
            check(`${theme}: New agent's Reminders has Custom (cron) too, and a template's cron reminder opens on it with its line`, open.kind === 'cron' && open.line === '30 6 * * *' && open.choices[open.choices.length - 1] === 'cron', JSON.stringify(open));
            check(`${theme}: there the time and day fields are hidden as well`, (await shown(`${L} input.remind-cron-input`)) && !(await labelShown(L, 'Time')) && !(await labelShown(L, 'Day')));
            await set(`${L} input.remind-cron-input`, '15 7 * * 1-5'); await settle(150);
            await ev(`document.querySelector('${L} button[type=submit]').click(); true`); await settle(250);
            const d = await ev(`window.__lr.drafts()`);
            check(`${theme}: the changed line is what the tab saves`, d.length === 1 && d[0].kind === 'cron' && d[0].at === '15 7 * * 1-5', JSON.stringify(d));
            await ev(`document.getElementById('lr-host')?.remove(); true`);
        }
    } finally { await client.close(); }
    if (fails.length) { console.error(`FAIL reminder_custom_cron: ${fails.length} check(s) failed`); process.exit(1); }
    console.log('PASS reminder_custom_cron: an agent\'s New reminder and New agent\'s Reminders tab take a Custom (cron) line');
})().catch(e => { console.error(e); process.exit(1); });
