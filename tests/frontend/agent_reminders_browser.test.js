// The Operator's reminders for one agent, on its page (#19350). The module is mounted on a host; the reminders routes are a thin layer over fetch.
// Checked: only this agent's reminders are listed, each with Cancel; adding a one-time reminder sends {text, board, to, kind:"once", at, timezone}; a repeating one sends kind and every_minutes;
// a server refusal is said and the form keeps its text; cancel removes the row; a name with markup stays text; a refused read (the Hub) draws no section; readable in both themes.
// Task #24241: the card shows the whole text (the name is its first 60 characters), a one-time reminder in the viewer's own time, and Edit opens the same editor prefilled and sends PATCH /api/reminders/{id}
// with the text, and the time only when it was changed; a reminder that is off has no Edit.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const settle = (ms, quietMs = 120) => require('./helpers/wait').settle(ev, ms, quietMs);
    const SID = 'aaaaaaaa-1111-4222-8333-444444444444';
    const layer = () => ev(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; const R = window.__realFetch;
        window.__rem = { status: 200, addStatus: 201, posts: [], deletes: [], patches: [], next: 10, rows: [
            { id: 1, name: 'Check CI', schedule_kind: 'interval', every_minutes: 15, target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false },
            { id: 2, name: '<img src=x onerror=window.__pwn=1>', schedule_kind: 'once', at: '2026-11-18T09:00', timezone: 'UTC', target_session: '${SID}', target_board: 'agent-rem', origin: 'task', paused: true },
            { id: 3, name: 'Someone else', schedule_kind: 'daily', at: '08:00', timezone: 'UTC', target_session: 'bbbbbbbb-1111-4222-8333-444444444444', target_board: 'agent-rem', origin: 'operator', paused: false }] };
        const json = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin); const m = (o.method || 'GET').toUpperCase();
            if (url.pathname === '/api/reminders' && m === 'GET') return window.__rem.status === 200 ? json({ reminders: window.__rem.rows }) : json({ error: 'not_available_through_hub' }, window.__rem.status);
            if (url.pathname === '/api/reminders' && m === 'POST') { const b = JSON.parse(o.body); window.__rem.posts.push(b); if (window.__rem.addStatus !== 201) return json({ error: 'that time has passed' }, window.__rem.addStatus);
                window.__rem.rows.push({ id: window.__rem.next++, name: b.text, schedule_kind: b.kind === 'every' ? 'interval' : b.kind, at: b.at, every_minutes: b.every_minutes, timezone: b.timezone, target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false }); return json({ ok: true }, 201); }
            const d = url.pathname.match(/^\\/api\\/reminders\\/(\\d+)$/);
            if (d && m === 'PATCH') { const b = JSON.parse(o.body); window.__rem.patches.push([d[1], b]); const x = window.__rem.rows.find(y => String(y.id) === d[1]); x.instruction = b.text; x.name = b.text.slice(0, 60); if (b.kind) Object.assign(x, { schedule_kind: b.kind === 'every' ? 'interval' : b.kind, at: b.at, every_minutes: b.every_minutes, timezone: b.timezone }); return json(x); }
            if (d && m === 'DELETE') { window.__rem.deletes.push(d[1]); window.__rem.rows = window.__rem.rows.filter(x => String(x.id) !== d[1]); return json({ ok: true }); }
            return R(u, o); }; return true; })()`);
    const mount = async () => {
        await ev(`document.getElementById('ar-host')?.remove(); (async () => { const m = await import(${S} + 'agent_reminders.js'); const h = Object.assign(document.createElement('main'), { id: 'ar-host' }); h.style.cssText = 'position:fixed;inset:0;z-index:1000;background:var(--bg-primary);padding:16px;overflow:auto'; document.body.append(h);
            window.__sec = await m.mountAgentReminders(h, 'agent-rem', { session_id: '${SID}', subscriber_id: 'Dev', name: 'Dev' }); })(); true`);
        await settle(250);
    };
    const rowTexts = () => ev(`Array.from(document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')).map(li => li.textContent)`);
    const say = () => ev(`document.querySelector('#ar-host .agent-rem-say')?.textContent || ''`);
    const formSay = () => ev(`document.querySelector('dialog.chief-check-editor .chief-check-error')?.textContent || ''`);
    const fill = (text, kind, when, every, day) => ev(`(() => { if (!document.querySelector('dialog.chief-check-editor')) document.querySelector('#ar-host .agent-rem-new').click(); const f = document.querySelector('dialog.chief-check-editor form'); const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
        set(f.querySelector('textarea'), ${JSON.stringify(text)}); const sel = f.querySelectorAll('select'); set(sel[0], ${JSON.stringify(kind)});
        if (${JSON.stringify(when)}) set(f.querySelector('input[type=datetime-local],input[type=time]'), ${JSON.stringify(when)}); if (${JSON.stringify(every)}) set(sel[1], ${JSON.stringify(every)}); if (${JSON.stringify(day)}) set(sel[2], ${JSON.stringify(day)}); return true; })()`);
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; const fs = require('fs'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const submit = async () => { await ev(`document.querySelector('dialog.chief-check-editor form button[type=submit]').click(); true`); await settle(300); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['dark', 'light']) {
            console.log(theme);
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await require('./helpers/wait').coralReady(ev); await installAudit(ev); await setTheme(ev, theme);
            await layer(); await mount();
            const rows = await rowTexts();
            check(`${theme}: only this agent's two reminders are listed, with their schedule and "off" for a paused one`, rows.length === 2 && /Check CI/.test(rows[0]) && /Every 15 minutes/.test(rows[0]) && /Once, Nov 18, 2026,? 9:00\sAM · Off/.test(rows[1]), JSON.stringify(rows));
            check(`${theme}: a reminder that is on has Edit; one that is off has only Delete`, (await ev(`[...document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')].map(c => [...c.querySelectorAll('button')].map(b => b.title).join('+')).join('|')`)) === 'Edit+Delete|Delete');
            { // the Operator (task #24241 round 2): Edit and Delete are icons at the card's top right, named for a screen reader, on the text's first line
                const g = await ev(`(() => { const c = document.querySelector('#ar-host .agent-rem-list .chief-check-card'), cr = c.getBoundingClientRect(), t = c.querySelector('.agent-rem-text').getBoundingClientRect(), bs = [...c.querySelectorAll('button')]; return { icons: bs.every(b => b.classList.contains('btn-icon') && !b.textContent.replace(/edit/, '').trim()), named: bs.map(b => b.getAttribute('aria-label')), right: cr.right - Math.max(...bs.map(b => b.getBoundingClientRect().right)) <= 24, top: bs.every(b => b.getBoundingClientRect().top - cr.top <= 24), beside: bs.every(b => b.getBoundingClientRect().left >= t.right), below: [...c.children].slice(1).every(x => x.getBoundingClientRect().top >= Math.max(...bs.map(b => b.getBoundingClientRect().bottom)) - 6) }; })()`);
                check(`${theme}: Edit and Delete are icons at the card's top right, beside the text: ` + JSON.stringify(g), g.icons && g.right && g.top && g.beside && g.below && /^Edit the reminder /.test(g.named[0]) && /^Delete the reminder /.test(g.named[1]));
            }
            check(`${theme}: a name with markup stays text and nothing ran`, !(await ev(`!!document.querySelector('#ar-host img') || !!window.__pwn`)));
            const au = await auditRegion(ev, ['#ar-host'], { focus: ['#ar-host .agent-rem-new'] });
            check(`${theme}: readable (4.5:1) with a focus ring (${au.checked} checked)`, au.fails.length === 0, JSON.stringify(au.fails.slice(0, 2)));

            await fill('Look at the soak', 'once', '2030-01-02T09:30');
            await submit();
            let p = await ev(`window.__rem.posts`);
            check(`${theme}: a one-time reminder sends text, board, to, kind once, at and the zone`, p.length === 1 && p[0].text === 'Look at the soak' && p[0].board === 'agent-rem' && p[0].to === 'Dev' && p[0].kind === 'once' && p[0].at === '2030-01-02T09:30' && !!p[0].timezone, JSON.stringify(p));
            check(`${theme}: it is listed and the editor closed`, (await rowTexts()).length === 3 && (await say()) === 'Reminder added.' && !(await ev(`!!document.querySelector('dialog.chief-check-editor')`)), JSON.stringify([await rowTexts(), await ev(`JSON.stringify(window.__rem.rows.map(x=>x.id))`), await say()]));

            await fill('Check mail', 'every', '', '30');
            await submit();
            p = await ev(`window.__rem.posts`);
            check(`${theme}: a repeating one sends kind every and every_minutes`, p.length === 2 && p[1].kind === 'every' && p[1].every_minutes === 30 && p[1].at === undefined, JSON.stringify(p[1]));
            await fill('Morning', 'weekdays', '08:15');
            await submit();
            p = await ev(`window.__rem.posts`);
            check(`${theme}: Monday to Friday sends the time only`, p[2].kind === 'weekdays' && p[2].at === '08:15', JSON.stringify(p[2]));

            await fill('Catch up', 'weekly', '07:30', '', 'Wed');
            check(`${theme}: Weekly shows a day next to the time, and no other kind does`, (await ev(`!document.querySelector('dialog.chief-check-editor select:nth-of-type(1)') ? false : [...document.querySelectorAll('dialog.chief-check-editor label')].find(l => l.firstChild.textContent === 'Day').hidden === false`)));
            await submit();
            p = await ev(`window.__rem.posts`);
            check(`${theme}: a weekly reminder sends the day and the time together`, p[3].kind === 'weekly' && p[3].at === 'Wed 07:30', JSON.stringify(p[3]));
            await fill('Tidy', 'daily', '07:00');
            check(`${theme}: the day is hidden again for Daily`, await ev(`[...document.querySelectorAll('dialog.chief-check-editor label')].find(l => l.firstChild.textContent === 'Day').hidden`));
            await ev(`[...document.querySelectorAll('dialog.chief-check-editor button')].find(b => b.textContent === 'Cancel').click(); true`); await settle(100);
            await ev(`[...document.querySelectorAll('dialog.chief-check-editor button')].find(b => b.textContent === 'Discard changes').click(); true`); await settle(200);

            await ev(`window.__rem.addStatus = 400; true`);
            await fill('Too late', 'daily', '07:00');
            await submit();
            check(`${theme}: a refusal is said in the editor and the text stays`, /Could not add it: that time has passed/.test(await formSay()) && (await ev(`document.querySelector('dialog.chief-check-editor textarea').value`)) === 'Too late');
            await ev(`window.__rem.addStatus = 201; document.querySelector('dialog.chief-check-editor button:not([type=submit])').click(); true`); await settle(200);
            check(`${theme}: Cancel with unsaved text asks first`, /unsaved changes/.test(await formSay()));
            await ev(`[...document.querySelectorAll('dialog.chief-check-editor button')].find(b => b.textContent === 'Discard changes').click(); true`); await settle(200);
            check(`${theme}: after Discard changes the editor is gone`, !(await ev(`!!document.querySelector('dialog.chief-check-editor')`)));

            const del = `document.querySelector('#ar-host .agent-rem-list .chief-check-card [data-rem-delete]')`;
            await ev(`${del}.click(); true`); await settle(150);
            check(`${theme}: the first Delete asks to confirm and removes nothing`, (await ev(`window.__rem.deletes`)).length === 0 && (await ev(`${del}.textContent`)) === 'Confirm delete');
            await ev(`${del}.click(); true`); await settle(300);
            check(`${theme}: Confirm delete removes that reminder only`, (await ev(`window.__rem.deletes`)).join() === '1' && (await say()) === 'Reminder deleted.' && !(await rowTexts()).some(t => /Check CI/.test(t)));

            // Task #24241: the whole text, the viewer's own time, and Edit.
            const long = 'If v2.1.29 is not published yet: build the Operator a test DMG from the release head and post where it is';
            await ev(`window.__rem.rows.push({ id: 50, name: ${JSON.stringify(long.slice(0, 60))}, instruction: ${JSON.stringify(long)}, schedule_kind: 'once', at: '2030-12-04T06:30', timezone: 'America/Los_Angeles', target_session: '${SID}', target_board: 'agent-rem', origin: 'operator', paused: false, state: 'none', next_at: '2030-12-04T14:30:00Z' }); true`);
            await mount();
            const card = `[...document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')].find(c => /build the Operator/.test(c.textContent))`;
            if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`${card}.scrollIntoView({ block: 'center' }); true`); await shot(`reminders-card-1280-${theme}`); }
            check(`${theme}: the card's title is the whole text, not its first 60 characters`, (await ev(`${card}.querySelector('h4').textContent`)) === long);
            check(`${theme}: a one-time reminder made in Los Angeles reads in the viewer's time (UTC here), like its Next line`, await ev(`/Once, Dec 4, 2030,? 2:30\\sPM/.test(${card}.textContent) && /Next: Dec 4, 2030,? 2:30\\sPM/.test(${card}.textContent) && !/America|· UTC/.test(${card}.textContent)`), await ev(`${card}.textContent`));
            await ev(`${card}.querySelector('[data-rem-edit]').click(); true`); await settle(200);
            const pre = await ev(`(() => { const d = document.querySelector('dialog.chief-check-editor'); return d && { h: d.querySelector('h2').textContent, text: d.querySelector('textarea').value, kind: d.querySelector('select').value, when: d.querySelector('input').value, save: d.querySelector('button[type=submit]').textContent }; })()`);
            await shot(`reminders-edit-1280-${theme}`);
            check(`${theme}: Edit opens the editor prefilled with the whole text and the time in the viewer's zone`, pre && pre.h === 'Edit reminder' && pre.text === long && pre.kind === 'once' && pre.when === '2030-12-04T14:30' && pre.save === 'Save changes', JSON.stringify(pre));
            await ev(`(() => { const t = document.querySelector('dialog.chief-check-editor textarea'); t.value = 'Build the test DMG'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await submit();
            let pa = await ev(`window.__rem.patches`);
            check(`${theme}: changing only the text sends PATCH with the text alone`, pa.length === 1 && pa[0][0] === '50' && JSON.stringify(pa[0][1]) === JSON.stringify({ text: 'Build the test DMG' }), JSON.stringify(pa));
            check(`${theme}: the card shows the new text, it is said, and the focus is back on its Edit`, (await say()) === 'Reminder saved.' && (await rowTexts()).some(t => /^Build the test DMG/.test(t)) && (await ev(`document.activeElement?.dataset.remEdit`)) === '50', JSON.stringify([await say(), await ev(`document.activeElement?.outerHTML`)]));
            await ev(`[...document.querySelectorAll('#ar-host .agent-rem-list .chief-check-card')].find(c => /Look at the soak/.test(c.textContent)).querySelector('[data-rem-edit]').click(); true`); await settle(200);
            await fill('Look at the soak', 'daily', '10:00');
            await submit();
            pa = await ev(`window.__rem.patches`);
            check(`${theme}: changing the schedule sends the new kind and time with the text`, pa.length === 2 && pa[1][1].text === 'Look at the soak' && pa[1][1].kind === 'daily' && pa[1][1].at === '10:00' && !!pa[1][1].timezone, JSON.stringify(pa[1]));

            await ev(`window.__rem.status = 404; true`);
            await mount();
            check(`${theme}: when the routes are not served there is no section`, (await ev(`window.__sec === null && !document.querySelector('#ar-host section')`)));
            await ev(`document.getElementById('ar-host')?.remove(); true`);
        }
        const failed = results.filter(r => !r).length;
        console.log(`${results.length - failed}/${results.length} checks passed`);
        if (failed) process.exitCode = 1;
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
