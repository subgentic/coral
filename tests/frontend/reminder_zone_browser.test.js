// A reminder's Time zone can be picked, as the CLI's --tz can (task #30182, the Operator). Checked at 1280 px:
// the agent's New reminder (agent_reminders.js): Custom (cron) in America/New_York sends timezone America/New_York with the line, the hint names that zone and the next run (worked out in this computer's zone) is left out;
// a name the browser does not know is said under the box and Save reminder is off; Repeat hides the box; the new row says the zone;
// Edit on a weekly reminder keeps its saved zone (Europe/Berlin) and sends it back; New agent's Reminders tab saves the zone in the draft and says it on the card; the team's Remind dialog (team_remind_dialog.js) sends it with a Custom (cron) line.
// Reminders are stubbed at the page's fetch.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const settle = (ms, quietMs = 120) => require('./helpers/wait').settle(ev, ms, quietMs);
    const fails = [];
    const check = (label, cond, detail) => { console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !cond ? ' — ' + detail : ''}`); if (!cond) fails.push(label); };
    const SID = 'aaaaaaaa-1111-4222-8333-444444444444';
    const layer = () => ev(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; const R = window.__realFetch;
        window.__rem = { posts: [], patches: [], next: 10, rows: [{ id: 5, name: 'Weekly sync', schedule_kind: 'weekly', at: 'Tue 10:30', timezone: 'Europe/Berlin', target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false, state: 'waiting' }] };
        const json = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin); const m = (o.method || 'GET').toUpperCase();
            if (url.pathname === '/api/reminders' && m === 'GET') return json({ reminders: window.__rem.rows });
            if (url.pathname === '/api/reminders' && m === 'POST') { const b = JSON.parse(o.body); window.__rem.posts.push(b);
                window.__rem.rows.push({ id: window.__rem.next++, name: b.text, schedule_kind: b.kind === 'every' ? 'interval' : b.kind, at: b.at, every_minutes: b.every_minutes, timezone: b.timezone, target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false, state: 'waiting' });
                return json({ id: window.__rem.next }, 201); }
            if (/^\\/api\\/reminders\\/\\d+$/.test(url.pathname) && m === 'PATCH') { const b = JSON.parse(o.body); window.__rem.patches.push(b); return json({ ok: true }); }
            return R(u, o); }; return true; })()`);
    const E = 'dialog.chief-check-editor';
    const set = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const shown = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`);
    const Z = `${E} input.remind-zone-input`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').coralReady(ev);
        await layer();
        const local = await ev(`Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'`);
        await ev(`(async () => { const m = await import(${S} + 'agent_reminders.js'); const h = Object.assign(document.createElement('main'), { id: 'ar-host' }); h.style.cssText = 'position:fixed;inset:0;z-index:1000;background:var(--bg-primary);padding:16px;overflow:auto'; document.body.append(h);
            window.__sec = await m.mountAgentReminders(h, 'agent-rem', { session_id: '${SID}', subscriber_id: 'Dev', name: 'Dev' }); })(); true`);
        await settle(300);

        // New reminder, Custom (cron), America/New_York
        await ev(`document.querySelector('#ar-host .agent-rem-new').click(); true`); await settle(250);
        check('the zone box starts on this computer\'s zone', (await ev(`document.querySelector('${Z}')?.value`)) === local, local);
        check('it offers the zones the browser knows', (await ev(`document.querySelectorAll('${E} datalist option').length`)) > 20);
        await set(`${E} textarea`, 'Check the build in New York hours');
        await set(`${E} select`, 'cron'); await settle(150);
        await set(`${E} input.remind-cron-input`, '0 9-17 * * 1-5'); await settle(100);
        check('the cron line says it is read in this computer\'s zone and gives its next run', /this computer's time zone/.test(await ev(`document.querySelector('${E} .remind-cron .reminder-hint').textContent`)) && /next/.test(await ev(`document.querySelector('${E} .remind-cron-words').textContent`)));
        await set(Z, 'America/New_York'); await settle(150);
        const hint = await ev(`({ hint: document.querySelector('${E} .remind-cron .reminder-hint').textContent, words: document.querySelector('${E} .remind-cron-words').textContent })`);
        check('with America/New_York picked the hint names it and no next run is guessed in the wrong zone', /America\/New_York/.test(hint.hint) && !/this computer/.test(hint.hint) && !/next/.test(hint.words), JSON.stringify(hint));
        await set(Z, 'Mars/Olympus'); await settle(150);
        const bad = await ev(`({ err: document.querySelector('${E} .remind-zone-error').hidden ? '' : document.querySelector('${E} .remind-zone-error').textContent, invalid: document.querySelector('${Z}').getAttribute('aria-invalid'), off: document.querySelector('${E} button[type=submit]').disabled })`);
        check('a name the browser does not know is said under the box and Save reminder is off', /not a time zone name/.test(bad.err) && bad.invalid === 'true' && bad.off, JSON.stringify(bad));
        await set(Z, 'America/New_York'); await settle(150);
        check('a good zone turns Save reminder back on', !(await ev(`document.querySelector('${E} button[type=submit]').disabled`)));
        await ev(`document.querySelector('${E} button[type=submit]').click(); true`); await settle(400);
        const p = await ev(`window.__rem.posts`);
        check('Save sends kind cron, the line and timezone America/New_York', p.length === 1 && p[0].kind === 'cron' && p[0].at === '0 9-17 * * 1-5' && p[0].timezone === 'America/New_York', JSON.stringify(p));
        const row = await ev(`(() => { const c = [...document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')].find(x => /New York hours/.test(x.textContent)); return c ? c.querySelector('.chief-check-hint').textContent : ''; })()`);
        check('the new row says the zone', /America\/New_York/.test(row), row);

        // Repeat has no zone
        await ev(`document.querySelector('#ar-host .agent-rem-new').click(); true`); await settle(250);
        check('Daily shows the zone box', await shown(Z));
        await set(`${E} select`, 'every'); await settle(150);
        check('Repeat (every few minutes) hides it', !(await shown(Z)));
        await ev(`document.querySelector('${E} button.btn:not(.btn-primary)').click(); true`); await settle(100); await ev(`[...document.querySelectorAll('${E} button')].find(b => b.textContent === 'Discard changes').click(); true`); await settle(250); // Cancel asks first, then Discard changes

        // Edit keeps the saved zone
        await ev(`[...document.querySelectorAll('#ar-host .chief-check-card')].find(c => /Weekly sync/.test(c.textContent)).querySelector('button').click(); true`); await settle(250);
        check('Edit opens on the reminder\'s saved zone', (await ev(`document.querySelector('${Z}')?.value`)) === 'Europe/Berlin');
        await set(`${E} textarea`, 'Weekly sync, edited'); await settle(100);
        await ev(`document.querySelector('${E} button[type=submit]').click(); true`); await settle(400);
        const pa = await ev(`window.__rem.patches`);
        check('saving the edit sends Europe/Berlin back', pa.length === 1 && pa[0].timezone === 'Europe/Berlin' && pa[0].kind === 'weekly', JSON.stringify(pa));
        await ev(`document.getElementById('ar-host')?.remove(); true`);

        // New agent's Reminders tab
        await ev(`(async () => { const m = await import(${S} + 'launch_reminders.js'); const h = Object.assign(document.createElement('div'), { id: 'lr-host', className: 'modal-content' }); h.style.cssText = 'position:fixed;inset:0;z-index:1000;padding:16px;overflow:auto'; document.body.append(h);
            window.__lr = m.mountLaunchReminders(h, { who: () => 'Dev' }); window.__lr.setSource('Tokyo', [{ text: 'Morning check', kind: 'daily', at: '09:00', timezone: 'Asia/Tokyo' }]); })(); true`);
        await settle(300);
        const card = await ev(`document.querySelector('#lr-host .launch-rem-top strong').textContent`);
        check('a template\'s reminder in another zone says it on the card', /Asia\/Tokyo/.test(card), card);
        await ev(`[...document.querySelectorAll('#lr-host button')].find(b => b.textContent === 'Edit').click(); true`); await settle(250);
        const L = '#lr-host form.launch-rem-form';
        check('Edit opens on that zone, and the hint names it', (await ev(`document.querySelector('${L} input.remind-zone-input')?.value`)) === 'Asia/Tokyo' && /Asia\/Tokyo/.test(await ev(`[...document.querySelectorAll('${L} p.chief-check-hint')].map(x => x.textContent).find(t => /wakes/.test(t)) || ''`)));
        await set(`${L} input.remind-zone-input`, 'Europe/London'); await settle(100);
        await ev(`document.querySelector('${L} button[type=submit]').click(); true`); await settle(250);
        const d = await ev(`window.__lr.drafts()`);
        check('the draft keeps the zone picked', d.length === 1 && d[0].timezone === 'Europe/London', JSON.stringify(d));
        await ev(`document.getElementById('lr-host')?.remove(); true`);

        // the team's Remind dialog
        await ev(`(async () => { const m = await import(${S} + 'team_remind_dialog.js'); window.__sent = []; m.openRemindDialog('Dev', { custom: true, onSend: async v => { window.__sent.push(v); return { ok: true }; } }); })(); true`); await settle(300);
        const T = '#remind-dialog';
        await set(`${T} #remind-repeat`, 'cron'); await settle(150);
        await set(`${T} #remind-cron`, '0 9-17 * * 1-5'); await set(`${T} input.remind-zone-input`, 'America/New_York'); await settle(150);
        check('the Remind dialog says the zone in its hint', /America\/New_York/.test(await ev(`document.querySelector('${T} .remind-cron .reminder-hint:not(.remind-cron-words)').textContent`)));
        await ev(`document.querySelector('${T} .remind-go').click(); true`); await settle(300);
        const sent = await ev(`window.__sent`);
        check('Remind sends the line with timezone America/New_York', sent.length === 1 && sent[0].cron === '0 9-17 * * 1-5' && sent[0].timezone === 'America/New_York', JSON.stringify(sent));
    } finally { await client.close(); }
    if (fails.length) { console.error(`FAIL reminder_zone: ${fails.length} check(s) failed`); process.exit(1); }
    console.log('PASS reminder_zone: reminders take a time zone in the agent\'s editor, New agent\'s tab and the team\'s Remind dialog');
})().catch(e => { console.error(e); process.exit(1); });
