// Back and Forward step through the pages the person opened (task #25903, the Operator 2026-12-11: "Cmd+[ and Cmd+] should go back and forth through the history of actions. So if I switch
// pages, it should go back to the previous page etc."). The Mac app's History menu sends the web view's own Back and Forward; a browser's Back is the same history. Checked here at 1280 and
// 390: an Inbox folder and three top tabs, then Back three times and Forward twice land on the right pages; typing a filter adds no entry; Settings takes one entry and one per section
// picked, so Back returns to the section before and then closes Settings (it used to stay open while the page under it changed), and closing Settings gives its entries back.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const at = () => ev(`({ url: location.pathname, tab: (document.querySelector('.top-nav-tab.active') || {}).id || null, settings: document.getElementById('settings-modal')?.style.display === 'flex', section: document.querySelector('#settings-tabs [aria-selected="true"]')?.id || null, len: history.length })`);
    const lands = (url, tab, what) => waitFor(`location.pathname === ${JSON.stringify(url)} && (document.querySelector('.top-nav-tab.active') || {}).id === ${JSON.stringify(tab)}`, what, 6000).catch(async () => check(false, `${what}: ${JSON.stringify(await at())}`));
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/inbox/needs' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await lands('/inbox/needs', 'nav-tab-hub-inbox', `${tag}: the start`);

            // 1. four page switches: the Saved folder, then the Agents, Automations and Analytics tabs
            const folder = await ev(`(() => { const e = [...document.querySelectorAll('[data-key="saved"]')].find(x => x.getClientRects().length); if (e) { e.click(); return true; } return false; })()`);
            if (!folder) await ev(`import((window.__coralStatic||'/static/')+'nav.js').then(m => m.go({ view: 'inbox-folder', folder: 'saved' })).then(() => true)`); // a phone's folders are a list page of their own
            await lands('/inbox/saved', 'nav-tab-hub-inbox', `${tag}: the Saved folder`);
            let automations = null; // the Automations tab opens on its first sub-page (/automations/jobs): the page it shows is the one Back must return to
            for (const [id, url] of [['nav-tab-agents', '/agents'], ['nav-tab-automations', '/automations/'], ['nav-tab-tokens', '/analytics']]) {
                await ev(`window.switchNavTab ? window.switchNavTab(${JSON.stringify(id.replace('nav-tab-', ''))}) : document.getElementById(${JSON.stringify(id)}).click(); true`);
                await waitFor(`(document.querySelector('.top-nav-tab.active') || {}).id === ${JSON.stringify(id)} && location.pathname.startsWith(${JSON.stringify(url)})`, `${tag}: ${id}`, 6000).catch(async () => check(false, `${tag}: ${id} did not open: ${JSON.stringify(await at())}`));
                if (id === 'nav-tab-automations') automations = await ev('location.pathname');
            }
            const top = await at();
            // 2. Back x3: Analytics -> Automations -> Agents -> Saved
            await ev('history.back(); true'); await waitFor(`(document.querySelector('.top-nav-tab.active') || {}).id === 'nav-tab-automations'`, `${tag}: Back 1`, 6000).catch(async () => check(false, `${tag}: Back 1 is not Automations: ${JSON.stringify(await at())}`));
            check((await ev('location.pathname')) === automations, `${tag}: Back 1 lands on the Automations page it left: ${await ev('location.pathname')} vs ${automations}`);
            await ev('history.back(); true'); await lands('/agents', 'nav-tab-agents', `${tag}: Back 2 is the Agents page`);
            await ev('history.back(); true'); await lands('/inbox/saved', 'nav-tab-hub-inbox', `${tag}: Back 3 is the Saved folder`);
            // 3. Forward x2: Agents, Automations
            await ev('history.forward(); true'); await lands('/agents', 'nav-tab-agents', `${tag}: Forward 1 is the Agents page`);
            await ev('history.forward(); true'); await waitFor(`location.pathname === ${JSON.stringify(automations)} && (document.querySelector('.top-nav-tab.active') || {}).id === 'nav-tab-automations'`, `${tag}: Forward 2`, 6000).catch(async () => check(false, `${tag}: Forward 2 is not Automations: ${JSON.stringify(await at())}`));
            check((await ev('history.length')) === top.len, `${tag}: Back and Forward wrote no entry: ${top.len} -> ${await ev('history.length')}`);

            // 4. typing a filter, letter by letter, adds no entry
            await ev(`window.switchNavTab ? window.switchNavTab('agents') : document.getElementById('nav-tab-agents').click(); true`); await lands('/agents', 'nav-tab-agents', `${tag}: Agents again`);
            const before = await ev('history.length');
            const typed = await ev(`(async () => { const i = [...document.querySelectorAll('#agent-search-input, .sidebar-search input, input[type=search]')].find(x => x.getClientRects().length); if (!i) return false; i.focus(); for (const c of 'bot') { i.value += c; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(r => setTimeout(r, 60)); } return true; })()`);
            await ev(`new Promise(r => setTimeout(() => r(true), 400))`); // the list's filter runs after a short pause: an entry it wrote would be there by now
            check(!typed || (await ev('history.length')) === before, `${tag}: typing a filter wrote ${(await ev('history.length')) - before} entries`);
            await ev(`(() => { const i = [...document.querySelectorAll('#agent-search-input, .sidebar-search input, input[type=search]')].find(x => x.getClientRects().length); if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); } return true; })()`);

            // 5. Settings: an entry for the dialog and one per section picked; Back steps through them, then closes it, on the same page
            const page = await ev('location.pathname');
            await ev(`window.showSettingsModal(); true`);
            await waitFor(`document.getElementById('settings-modal')?.style.display === 'flex' && document.querySelectorAll('#settings-tabs [role=tab]').length > 2`, `${tag}: Settings opens`, 8000);
            const tabs = await ev(`[...document.querySelectorAll('#settings-tabs [role=tab]')].filter(t => !t.hidden).map(t => t.id)`);
            const first = await ev(`document.querySelector('#settings-tabs [aria-selected="true"]').id`);
            const [a, b] = tabs.filter(t => t !== first);
            for (const t of [a, b]) { await ev(`document.getElementById(${JSON.stringify(t)}).click(); true`); await waitFor(`document.getElementById(${JSON.stringify(t)}).getAttribute('aria-selected') === 'true'`, `${tag}: section ${t}`, 4000); }
            await ev('history.back(); true'); await waitFor(`document.getElementById(${JSON.stringify(a)}).getAttribute('aria-selected') === 'true'`, `${tag}: Back to ${a}`, 4000).catch(async () => check(false, `${tag}: Back from ${b} is not ${a}: ${JSON.stringify(await at())}`));
            await ev('history.back(); true'); await waitFor(`document.getElementById(${JSON.stringify(first)}).getAttribute('aria-selected') === 'true'`, `${tag}: Back to ${first}`, 4000).catch(async () => check(false, `${tag}: Back from ${a} is not ${first}: ${JSON.stringify(await at())}`));
            await ev('history.back(); true'); await waitFor(`document.getElementById('settings-modal').style.display !== 'flex'`, `${tag}: Back closes Settings`, 4000).catch(async () => check(false, `${tag}: Back from the first section did not close Settings: ${JSON.stringify(await at())}`));
            check((await ev('location.pathname')) === page, `${tag}: Settings closed on the page it was opened over: ${await ev('location.pathname')} vs ${page}`);

            // 6. Settings closed by its own button gives its entries back: the next Back is the page before, not a dead step
            await ev(`window.showSettingsModal(); true`);
            await waitFor(`document.getElementById('settings-modal')?.style.display === 'flex'`, `${tag}: Settings opens again`, 8000);
            await ev(`document.getElementById(${JSON.stringify(b)}).click(); true`);
            await ev(`window.hideSettingsModal(); true`);
            await waitFor(`!(history.state && history.state.coralOverlay)`, `${tag}: Settings' entries are given back`, 4000).catch(async () => check(false, `${tag}: after Settings closed, history.state is still an overlay's: ${JSON.stringify(await ev('history.state'))}`));
            check((await ev('location.pathname')) === page, `${tag}: still on ${page} after closing Settings: ${await ev('location.pathname')}`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Back and Forward:\n  ' + problems.join('\n  '));
    console.log('PASS Back x3 and Forward x2 land on the pages opened; a typed filter adds no entry; Settings steps back through its sections, then closes, and gives its entries back');
})().catch(e => { console.error(e); process.exit(1); });
