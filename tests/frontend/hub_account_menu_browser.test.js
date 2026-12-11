// Coral Hub's account menu (#4596, coral-go#1): email, Settings, Account (the hub's /account), Docs, Computers, GitHub, Saved for later (the hub's /saved, an older Hub), Sign out (#14764). Plain same-tab links on the hub's own origin;
// the button says whether the menu is open (aria-expanded); a local Coral has no account menu and so neither entry. Served as the hub would serve it (boot flag mode "cloud", as in
// hub_nav_browser).
//
// Expects CORAL_TEST_URL + CDP_PORT from the runner. CORAL_SCREENSHOT_DIR=<dir> saves a screenshot.
const assert = require('node:assert/strict');
const { safePaused } = require('./helpers/paused');
const fs = require('node:fs');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Network, Fetch, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
    const { waitFor } = require('./helpers/wait').bind(ev);
    let cloud = true;
    let pinned; // the Hub's coral_pinned in the mocked /api/account (undefined: not sent)
    try {
        await Promise.all([Page.enable(), Runtime.enable(), Network.enable()]);
        await Network.setCacheDisabled({ cacheDisabled: true });
        await Fetch.enable({ patterns: [{ urlPattern: `${BASE}/`, resourceType: 'Document', requestStage: 'Response' }, { urlPattern: `${BASE}/auth/session`, requestStage: 'Request' },
            { urlPattern: `${BASE}/api/account`, requestStage: 'Request' }, { urlPattern: `${BASE}/api/servers*`, requestStage: 'Request' }, { urlPattern: `${BASE}/api/sessions/live*`, requestStage: 'Request' }] });
        const json = (id, status, body) => Fetch.fulfillRequest({ requestId: id, responseCode: status, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
        safePaused(client, async e => {
            const u = e.request.url;
            if (u.endsWith('/api/account')) return json(e.requestId,200,pinned === undefined ? {nav:[{key:'account'}]} : {nav:[{key:'account'}], coral_pinned: pinned});
            if (u.endsWith('/auth/session')) return json(e.requestId, 200, { authenticated: true, email: 'tester@example.com', csrf: 'x' });
            if (/\/api\/servers(\?|$)/.test(u)) return json(e.requestId, 200, { servers: [] });
            if (/\/api\/sessions\/live(\?|$)/.test(u)) return json(e.requestId, 200, cloud ? { sessions: [], servers: [] } : []);
            if (e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
            const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
            let html = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
            if (cloud) html = html.replace('"mode":"local"', '"mode":"cloud"');
            const headers = (e.responseHeaders || []).filter(h => !/^content-length$/i.test(h.name));
            await Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(html).toString('base64') });
        });
        const open = async (width=1280) => {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width===390 });
            await Emulation.setTouchEmulationEnabled({enabled:width===390});
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await waitFor(`document.body.classList.contains('cloud-mode') === ${cloud} && !!document.querySelector('.top-bar-actions')`, 'the dashboard', { timeout: 15000 });
        };

        console.log('1. The hub: the menu lists email, Servers, Account, Saved for later, Sign out, with the two links on this origin');
        await open();
        await waitFor(`!!document.querySelector('.cloud-account-btn')`, 'the account button', { timeout: 8000 });
        assert.equal(await ev(`document.querySelector('.cloud-account-btn').getAttribute('aria-expanded')`), 'false');
        await ev(`document.querySelector('.cloud-account-btn').click(); true`);
        assert.equal(await ev(`document.querySelector('.cloud-account-btn').getAttribute('aria-expanded')`), 'true');
        await waitFor(`!document.querySelector('#cloud-account-menu a[href="/saved"]')`,'account-only Hub nav loaded');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#cloud-account-menu > *')].map(e => e.textContent)`), ['tester@example.com', 'Settings', 'Account', 'Docs', 'Computers', 'GitHub', 'Join our Discord', 'Sign out'], 'the seven in the Operator\'s order (#14764), for an account-only Hub');
        const links = await ev(`[...document.querySelectorAll('#cloud-account-menu a')].map(a => ({ text: a.textContent, href: a.getAttribute('href'), role: a.getAttribute('role'), cls: a.className, target: a.getAttribute('target'), resolved: new URL(a.href).origin === location.origin }))`);
        assert.deepEqual(links, [{ text: 'Account', href: '/account', role: 'menuitem', cls: 'menu-item overflow-menu-item', target: null, resolved: true }, { text: 'GitHub', href: 'https://github.com/subgentic/coral', role: 'menuitem', cls: 'menu-item overflow-menu-item', target: null, resolved: false }, { text: 'Join our Discord', href: 'https://discord.gg/qhfgY57AZn', role: 'menuitem', cls: 'menu-item overflow-menu-item', target: null, resolved: false }]);
        if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/hub-account-menu.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
        assert.equal(await ev(`document.querySelector('.cloud-account-btn').getAttribute('aria-expanded')`), 'false');
        assert.equal(await ev(`document.getElementById('cloud-account-menu').hidden`), true);
        await ev(`document.querySelector('.cloud-account-btn').click(); true`);
        await ev(`document.body.click(); true`);
        assert.equal(await ev(`document.querySelector('.cloud-account-btn').getAttribute('aria-expanded')`), 'false', 'a click outside closes it');

        const accountSections=[];
        for(const width of [390,1280]) {
            await open(width);
            await waitFor(`!!document.querySelector('#cloud-account-menu a[href="/account"]')&&!document.querySelector('#cloud-account-menu a[href="/saved"]')`,'account-only navigation');
            const button=width===390?'#top-phone-bar [data-account]':'#test-hub-account-menu';
            if(width===1280) await ev(`(()=>{const b=document.createElement('button');b.id='test-hub-account-menu';b.setAttribute('data-on-click','m-top-menu');b.setAttribute('data-hamburger','');b.setAttribute('aria-controls','nav-more-menu');b.textContent='Hub account menu';document.body.append(b);return true})()`);
            const visibleButton=`[...document.querySelectorAll(${JSON.stringify(width===390?'[data-account]':'#test-hub-account-menu')})].find(b=>b.getClientRects().length>0)`; // on a phone the agent home hides the top bar (and its #top-phone-bar): the visible [data-account] is the home's own account button
            await waitFor(`!!(${visibleButton})`,'visible shared account/menu button');
            // The section is read in the same task as the tap (the desktop's stand-in button is a hamburger, which the nav's layout pass closes on a wide window: a pass that lands between the tap and a later read, as on a loaded machine, shut the menu first, #14987). The phone's first tap imports the drawer's code, so it waits for the menu.
            const SECTION=`(()=>{const start=document.querySelector('#nav-more-menu [data-account-start]'),entries=[];for(let e=start;e;e=e.nextElementSibling)if(e.matches('[role=menuitem]'))entries.push({label:e.lastElementChild.textContent.trim(),icon:e.firstElementChild.textContent,href:e.getAttribute('href'),target:e.getAttribute('target')});return entries})()`;
            let section;
            if(width===1280){
                section=await ev(`(()=>{(${visibleButton}).click();if(document.getElementById('nav-more-menu').hidden)return null;return ${SECTION}})()`);
                assert.ok(section,'shared account menu open at once on a wide window');
            }else{
                await ev(`(${visibleButton}).click();true`);
                await waitFor(`!document.getElementById('nav-more-menu').hidden`,'shared account menu open');
                section=await ev(SECTION);
            }
            accountSections.push({width,section});
            if(process.env.CORAL_SCREENSHOT_DIR){if(width===1280)await ev(`(()=>{if(document.getElementById('nav-more-menu').hidden)(${visibleButton}).click();return true})()`); /* open it again for the picture: the nav's layout pass may have closed it */ fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/hub-account-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
        }
        for(const {width,section} of accountSections){
            assert.deepEqual(section.map(e=>e.label),['Settings','Account','Docs','Computers','GitHub','Join our Discord','Sign out'],width+': exact Hub account section');
            assert.ok(section.every(e=>e.icon!=='open_in_new'),width+': Hub entries use their own icons');
            assert.equal(section.find(e=>e.label==='GitHub').href,'https://github.com/subgentic/coral');
            assert.equal(section.find(e=>e.label==='Join our Discord').href,'https://discord.gg/qhfgY57AZn');
            assert.ok(section.every(e=>!e.target),width+': same-tab destinations');
        }
        console.log('1b. The Hub\'s pinned Coral version: one quiet line under the email, only for a plain version');
        const pinnedRow = `(()=>{const r=document.querySelector('#cloud-account-menu .cloud-account-version');return r?{text:r.textContent,role:r.getAttribute('role'),next:r.previousElementSibling.className,items:[...document.querySelectorAll('#cloud-account-menu [role=menuitem]')].map(e => e.textContent.trim())}:null})()`;
        for (const [value, want] of [['2.1.36', 'Coral v2.1.36 (Hub)'], ['2.1.40-rc2', 'Coral v2.1.40-rc2 (Hub)'], [undefined, null], ['2.1.36<script>', null], ['99999.1.1', null], [2.1, null], ['', null]]) {
            pinned = value;
            await open();
            await waitFor(`!!document.querySelector('#cloud-account-menu a[href="/account"]') && !document.querySelector('#cloud-account-menu a[href="/saved"]')`, 'the account answered');
            // the line is drawn by a lazy module after the account answers: wait for it (drawn), or for the module to have been asked for (a value that is there but not a version: nothing is drawn)
            if (want !== null) await waitFor(`!!document.querySelector('#cloud-account-menu .cloud-account-version')`, 'the pinned version line');
            else if (value) await waitFor(`performance.getEntriesByType('resource').some(e => /account_pinned\\.js/.test(e.name))`, 'the pinned module asked for');
            const row = await ev(pinnedRow);
            if (want === null) assert.equal(row, null, JSON.stringify(value) + ': no row');
            else {
                assert.equal(row.text, want); assert.equal(row.role, null, 'not a menu item'); assert.equal(row.next, 'cloud-account-email', 'right under the email'); assert.deepEqual(row.items, ['Settings', 'Account', 'Docs', 'Computers', 'GitHub', 'Join our Discord', 'Sign out'], 'the menu items are the seven, in order (Join our Discord is the one added in task #25631)');
                if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`document.querySelector('.cloud-account-btn').click(); true`); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/hub-account-pinned.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            }
        }
        pinned = undefined;
        console.log('2. A local Coral has no account menu');
        cloud = false;
        await open();
        assert.equal(await ev(`!document.getElementById('cloud-account-menu') && ![...document.querySelectorAll('a')].some(a => /^\\/(account|saved)$/.test(a.getAttribute('href') || ''))`), true);
        console.log('   ✓');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
