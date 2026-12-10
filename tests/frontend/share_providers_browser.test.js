// The share dialog lists the share providers the server reports (task #25474, internal/share), at 1280 and 390. Dropbox is the first provider; a MOCK second provider
// ("Google Drive") proves the dialog is generic: its label, its own Connect, its own connection, and nothing of Dropbox's words on its side.
//   - Dropbox able to share by email and connected: the dialog is as it always was (Specific people by default, no picker).
//   - Dropbox able to share by email but its sharing sign-in not connected: the people box says one more step is needed and offers Connect; Share by email waits.
//     Connect starts POST /api/share/providers/dropbox/connect, opens only the page the server returned, reads the list until it says connected, and the same dialog goes on.
//   - No share key built in (email off, links on): no Specific people choice; links still work.
//   - A sign-in that ended says so, and a refusal from the server stays said (provider_not_connected puts the Connect box back).
//   - Two providers: a "Share through" choice; each provider's own label, its own Connect, and the share request names the provider.
// Every server answer is the page's own fetch (no Dropbox call, no live sign-in). Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');
const { providersStub, DROPBOX_CONNECTED } = require('./helpers/share_providers_stub');
const S = `(window.__coralStatic || '/static/')`;
const AUTH = 'https://www.dropbox.com/oauth2/authorize?client_id=sharekey&state=s1';
const GAUTH = 'https://accounts.example.test/oauth?client=mock&state=g1';
const NOT_CONNECTED = { ...DROPBOX_CONNECTED, connected: false };
const NO_KEY = { ...DROPBOX_CONNECTED, connected: false, capabilities: { email: false, link: true, link_audiences: ['public', 'team'] } };
const GDRIVE = { id: 'gdrive', label: 'Google Drive', available: true, connected: false, reconnect: false, pending: false, capabilities: { email: true, link: false } };

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await sleep(300); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${name}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const text = () => ev(`document.getElementById('dropbox-share-dialog')?.textContent || ''`);
    const hasButton = re => ev(`[...document.querySelectorAll('#dropbox-share-dialog button')].some(b => ${re}.test(b.textContent) && !b.hidden)`);
    const press = re => ev(`(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog button')].find(b => ${re}.test(b.textContent) && !b.hidden); if (b) b.click(); return !!b; })()`);
    const visible = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && !!(e.offsetWidth || e.offsetHeight); })()`);
    const goText = () => ev(`document.querySelector('#dropbox-share-dialog .modal-footer .btn-primary')?.textContent || ''`);
    const goDisabled = () => ev(`!!document.querySelector('#dropbox-share-dialog .modal-footer .btn-primary')?.disabled`);
    const choiceWords = () => ev(`[...document.querySelectorAll('#dropbox-share-dialog .dropbox-share-choice')].filter(l => !l.hidden).map(l => l.querySelector('b').textContent)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(STUB);
            await ev(providersStub([DROPBOX_CONNECTED]));
            await ev(`(() => { const inner = window.fetch; window.__calls = []; window.__opened = []; window.__posts = [];
                window.open = (...a) => { window.__opened.push(a); return null; };
                Object.assign(window, { __connectErr: null, __refuse: null });
                const json = (o, s) => Promise.resolve(new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, m = (o && o.method) || 'GET';
                    if (p === '/api/dropbox/share/${H3}' && m === 'GET') return json({ connected: true, name: 'release-plan.md', size: 2048, version: 3, can_expire: true, team: '', secret: false, folder: '/Shared from Coral/t', shares: [] });
                    if (p === '/api/dropbox/share/${H3}' && m === 'POST') { const body = JSON.parse(o.body); window.__posts.push(body);
                        if (window.__refuse) return json(window.__refuse, 409);
                        return json({ id: 5, name: 'release-plan.md', folder: '/Shared from Coral/t', audience: body.audience, people: (body.emails || []).length, link: body.audience === 'public' ? 'https://www.dropbox.com/scl/fi/abc/release-plan.md?rlkey=k' : undefined, version: 3 }); }
                    if (p.startsWith('/api/dropbox/share-contacts')) return json({ emails: [] });
                    const c = /^\\/api\\/share\\/providers\\/([a-z0-9_-]+)\\/connect$/.exec(p);
                    if (c && m === 'POST') { window.__calls.push(m + ' ' + p);
                        if (window.__connectErr) return json(window.__connectErr, 409);
                        const prov = window.__providers.find(x => x.id === c[1]); if (prov) prov.pending = true;
                        return json({ authorize_url: c[1] === 'gdrive' ? '${GAUTH}' : '${AUTH}' }); }
                    if (p === '/api/share/providers') window.__calls.push(m + ' ' + p);
                    return inner(u, o); };
                return true; })()`);
            const open = async (list, extra) => {
                await ev(`document.getElementById('dropbox-share-dialog')?.close?.(); window.__providers = ${JSON.stringify(list)}; Object.assign(window, { __connectErr: null, __refuse: null }, ${JSON.stringify(extra || {})}); window.__calls = []; window.__opened = []; window.__posts = []; (async () => { const m = await import(${S} + 'dropbox_share.js'); m.openShareDialog({ hex: '${H3}', filename: 'release-plan.md', opener: document.body }); })(); true`);
                await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] #dropbox-share-name')`, 'the share form', 8000);
            };

            console.log(`${tag}: Dropbox connected for email: the dialog as it always was`);
            await open([DROPBOX_CONNECTED]);
            check(`${tag}: Specific people is first and chosen`, (await choiceWords())[0] === 'Specific people' && await ev(`document.querySelector('#dropbox-share-dialog input[type=radio]:checked')?.value === 'people'`));
            check(`${tag}: no "Share through" picker with one provider`, !(await visible('#dropbox-share-provider')));
            check(`${tag}: no Connect box, the address box is there`, !(await visible('.dropbox-share-connect')) && await visible('#dropbox-share-emails'));
            check(`${tag}: the title and the hint name Dropbox`, /Share release-plan\.md via Dropbox/.test(await ev(`document.getElementById('dropbox-share-title').textContent`)) && /Dropbox emails each one an invitation/.test(await text()));
            await shot(`share-providers-${w}-1-connected`);
            await ev(`(() => { const t = document.getElementById('dropbox-share-emails'); t.value = 'ana@example.com'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            check(`${tag}: Share with 1 person is enabled`, /Share with 1 person/.test(await goText()) && !(await goDisabled()));
            await press('/^Share with 1 person/');
            await waitFor(`/Shared with 1 person/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the shared step', 6000);
            check(`${tag}: the request is the same as before (no provider named for the only one)`, (await ev(`JSON.stringify(window.__posts.map(p => p.provider))`)) === '[null]', await ev(`JSON.stringify(window.__posts)`));

            console.log(`${tag}: sharing sign-in not connected: says so and offers Connect`);
            await open([NOT_CONNECTED]);
            check(`${tag}: the Connect box says one more step is needed`, await visible('.dropbox-share-connect') && /one more step/.test(await ev(`document.querySelector('.dropbox-share-connect').textContent`)));
            check(`${tag}: the address box is hidden and Share waits`, !(await visible('#dropbox-share-emails')) && await goDisabled());
            check(`${tag}: the button names the provider`, await hasButton('/Connect Dropbox sharing/'));
            await shot(`share-providers-${w}-2-not-connected`);
            await press('/Connect Dropbox sharing/');
            await waitFor(`/Waiting for you to click Allow in Dropbox/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            check(`${tag}: Connect is the provider's own call`, (await ev(`JSON.stringify(window.__calls.filter(c => c.startsWith('POST')))`)) === JSON.stringify(['POST /api/share/providers/dropbox/connect']));
            check(`${tag}: only the page the server returned opens, in a new tab`, (await ev(`JSON.stringify(window.__opened)`)) === JSON.stringify([[AUTH, '_blank', 'noopener']]), await ev(`JSON.stringify(window.__opened)`));
            check(`${tag}: the same page is offered as a link`, await ev(`[...document.querySelectorAll('#dropbox-share-dialog a')].some(a => a.href === '${AUTH}' && a.target === '_blank' && /noopener/.test(a.rel))`));
            await shot(`share-providers-${w}-3-waiting`);
            await ev(`window.__providers[0].pending = false; window.__providers[0].connected = true; true`);
            await waitFor(`!document.querySelector('.dropbox-share-connect') || document.querySelector('.dropbox-share-connect').hidden`, 'the box to go away once connected', 8000);
            check(`${tag}: connected: the address box is back, in the same dialog`, await visible('#dropbox-share-emails') && await ev(`document.getElementById('dropbox-share-dialog').open`));
            check(`${tag}: the file and the name are still there`, (await ev(`document.getElementById('dropbox-share-name').value`)) === 'release-plan.md');

            console.log(`${tag}: a sign-in that did not finish`);
            await open([NOT_CONNECTED]);
            await press('/Connect Dropbox sharing/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            await ev(`window.__providers[0].pending = false; true`);
            await waitFor(`/cancelled or didn't finish/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the cancelled message', 8000);
            check(`${tag}: said, the dialog stays open, Connect is offered again`, await ev(`document.getElementById('dropbox-share-dialog').open`) && await hasButton('/Connect Dropbox sharing/'));

            console.log(`${tag}: closed while waiting`);
            await open([NOT_CONNECTED]);
            await press('/Connect Dropbox sharing/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            await ev(`document.getElementById('dropbox-share-dialog').close(); window.__n = window.__calls.length; true`);
            await sleep(2500); // sleep-ok: proves nothing more is read once the dialog is closed (the reading runs every second)
            check(`${tag}: closing stops the reads`, await ev(`window.__calls.length === window.__n`), await ev(`JSON.stringify(window.__calls.slice(window.__n))`));

            console.log(`${tag}: refused starts stay said`);
            await open([NOT_CONNECTED], { __connectErr: { code: 'open_on_127', error: 'Open Coral at http://127.0.0.1:8462 to connect Dropbox' } });
            await press('/Connect Dropbox sharing/');
            await waitFor(`/127\\.0\\.0\\.1:8462/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the 127.0.0.1 message', 6000);
            check(`${tag}: not on 127.0.0.1: says where to open Coral, opens nothing`, (await ev(`window.__opened.length`)) === 0);
            await open([NOT_CONNECTED], { __connectErr: { code: 'signin_busy', error: 'busy' } });
            await press('/Connect Dropbox sharing/');
            await waitFor(`/already waiting/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the busy message', 6000);
            check(`${tag}: a sign-in already waiting is said`, true);

            console.log(`${tag}: no share key built in: no Specific people, links still work`);
            await open([NO_KEY]);
            const words = await choiceWords();
            check(`${tag}: Specific people is not offered`, !words.includes('Specific people') && words.includes('Anyone with the link'), JSON.stringify(words));
            check(`${tag}: the link choice is the one chosen, no Connect box`, await ev(`document.querySelector('#dropbox-share-dialog input[type=radio]:checked')?.value === 'public'`) && !(await visible('.dropbox-share-connect')));
            await shot(`share-providers-${w}-4-no-key`);
            await ev(`(() => { const t = document.getElementById('dropbox-share-link-ok'); t.click(); return true; })()`);
            await press('/Create public link/');
            await waitFor(`/Shared release-plan\\.md via Dropbox/.test(document.getElementById('dropbox-share-title').textContent)`, 'the link made', 6000);
            check(`${tag}: a link was made as a public link`, (await ev(`window.__posts[0].audience`)) === 'public');

            console.log(`${tag}: the server refuses: the refusal stays said and Connect comes back`);
            await open([DROPBOX_CONNECTED], { __refuse: { code: 'provider_not_connected', error: 'Connect Dropbox for sharing with people again; nothing was shared', provider: 'dropbox', reconnect: true } });
            await ev(`(() => { const t = document.getElementById('dropbox-share-emails'); t.value = 'ana@example.com'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await press('/^Share with 1 person/');
            await waitFor(`/nothing was shared/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the refusal', 6000);
            check(`${tag}: the refusal is shown, with the Connect box and "ended" words`, await visible('.dropbox-share-connect') && /ended/.test(await ev(`document.querySelector('.dropbox-share-connect').textContent`)));
            await shot(`share-providers-${w}-5-refused`);

            console.log(`${tag}: a second (mock) provider: the dialog is generic`);
            await open([DROPBOX_CONNECTED, GDRIVE]);
            check(`${tag}: a "Share through" choice lists both providers by label`, await visible('#dropbox-share-provider') && (await ev(`[...document.querySelectorAll('#dropbox-share-provider option')].map(o => o.textContent + ':' + o.value).join()`)) === 'Dropbox:dropbox,Google Drive:gdrive');
            check(`${tag}: the title does not name one provider`, (await ev(`document.getElementById('dropbox-share-title').textContent`)) === 'Share release-plan.md');
            await shot(`share-providers-${w}-6-two-providers`);
            await ev(`(() => { const s = document.getElementById('dropbox-share-provider'); s.value = 'gdrive'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            const gw = await choiceWords();
            check(`${tag}: Google Drive offers people only (it makes no links)`, gw.length === 1 && gw[0] === 'Specific people', JSON.stringify(gw));
            const body = await ev(`document.querySelector('#dropbox-share-dialog .modal-body').textContent`);
            const gsec = await ev(`document.querySelector('.dropbox-share-choices').textContent + ' ' + document.querySelector('.dropbox-share-connect').textContent + ' ' + [...document.querySelectorAll('#dropbox-share-dialog .modal-body > p')].map(p => p.textContent).join(' ')`);
            check(`${tag}: its words name Google Drive and not Dropbox`, /Google Drive emails each one an invitation/.test(gsec) && /Connect Google Drive sharing/.test(await ev(`document.querySelector('.dropbox-share-connect button').textContent`)) && !/Dropbox/.test(gsec), gsec.slice(0, 200));
            await shot(`share-providers-${w}-7-second-selected`);
            await press('/Connect Google Drive sharing/');
            await waitFor(`/Waiting for you to click Allow in Google Drive/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'its waiting step', 6000);
            check(`${tag}: it connects through its own id and opens only its own page`, (await ev(`JSON.stringify(window.__calls.filter(c => c.startsWith('POST')))`)) === JSON.stringify(['POST /api/share/providers/gdrive/connect']) && (await ev(`JSON.stringify(window.__opened)`)) === JSON.stringify([[GAUTH, '_blank', 'noopener']]));
            await ev(`window.__providers[1].pending = false; window.__providers[1].connected = true; true`);
            await waitFor(`!document.querySelector('.dropbox-share-connect') || document.querySelector('.dropbox-share-connect').hidden`, 'its box to go away', 8000);
            check(`${tag}: Dropbox's own state was not changed by connecting the other`, await ev(`window.__providers[0].connected === true`));
            await ev(`(() => { const t = document.getElementById('dropbox-share-emails'); t.value = 'sam@example.com'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await press('/^Share with 1 person/');
            await waitFor(`window.__posts.length === 1`, 'the request', 6000);
            check(`${tag}: the share request names the provider`, (await ev(`window.__posts[0].provider`)) === 'gdrive' && (await ev(`window.__posts[0].audience`)) === 'people', await ev(`JSON.stringify(window.__posts)`));
            check(`${tag}: no sideways scroll`, await ev(`document.documentElement.scrollWidth <= innerWidth + 1`));
            await ev(`document.getElementById('dropbox-share-dialog')?.close?.(); true`);
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} share-provider dialog checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
