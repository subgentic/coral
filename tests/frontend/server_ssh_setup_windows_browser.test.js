// The set-up-over-SSH dialog for a Windows PC (task #24047) in a real page at 1280 and 390 px, dark and light: the page says before the start what runs on that PC (a scheduled task of that user, started at each
// logon, agents may use that user's saved sign-ins, Stop and Remove turn it off, no administrator), names the system, has no tmux and no data folder field, offers no package download by the PC itself, and sends
// no data folder. The fake hub is the one of server_ssh_setup_browser (read from that file), with the connect answer made a Windows PC's. Screenshots with CORAL_SCREENSHOT_DIR.
const fs = require('node:fs');
const { setTheme } = require('./helpers/contrast');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const src = fs.readFileSync(`${__dirname}/server_ssh_setup_browser.test.js`, 'utf8');
const m = src.match(/const HUB = (`[\s\S]*?`);\n/);
if (!m) { console.error('FAIL the fake hub of server_ssh_setup_browser was not found'); process.exit(1); }
const HUB = eval(m[1]);
const WINDOWS = `(() => {
  const prev = window.fetch;
  window.fetch = async (url, init) => {
    const r = await prev(url, init);
    if (!String(url).endsWith('/connect')) return r;
    const d = await r.clone().json();
    return new Response(JSON.stringify({ ...d, system: 'Windows_NT AMD64', tmux: false, host_keys: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return true;
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const shot = require('./helpers/browser_shot')(Page);
    const btn = label => `[...document.querySelectorAll('#servers-tab-body button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    const noOverflow = `document.documentElement.scrollWidth <= window.innerWidth + 1 && document.getElementById('servers-tab-body').scrollWidth <= document.getElementById('servers-tab-body').clientWidth + 1`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(HUB); await ev(WINDOWS);
            await ev(`(async () => { const S = (n) => import((window.__coralStatic || '/static/') + n); const st = (await S('state.js')).state; st.hub = true; st.servers = [{ id: 'ssh-box', label: 'Build box', status: 'online' }];
                (await S('servers_tab.js')).updateServersTabVisibility(); window.switchNavTab('servers'); return true; })()`);
            await waitFor(`!!document.querySelector('#servers-tab-body [data-action="add"]')`, 'the Add computer button', 10000);
            await ev(`document.querySelector('#servers-tab-body [data-action="add"]').click(); true`); await waitFor(`!!document.querySelector('.ssh-choice[data-way="setup"]')`, 'Add computer\'s ways', 8000); await ev(`document.querySelector('.ssh-choice[data-way="setup"]').click(); true`);
            await waitFor(`!!document.getElementById('ssh-host')`, 'the host form', 8000);
            await ev(`(() => { const i = document.getElementById('ssh-host'); i.value = 'Chris@pc.example.com'; i.dispatchEvent(new Event('input')); document.querySelector('.ssh-form').requestSubmit(); return true; })()`);
            await waitFor(`!!${btn('Connect')}`, 'the plan', 8000);
            await ev(`${btn('Connect')}.click(); true`);
            await waitFor(`!!document.querySelector('.ssh-windows-more')`, 'the Windows more', 8000); await settle(200);
            const text = await ev(`document.querySelector('.ssh-setup').textContent`);
            check(`${label}: the system is named, not the raw answer`, /Windows \(x64\)\./.test(text) && !/Windows_NT/.test(text));
            check(`${label}: before the start it says a scheduled task, each logon, saved sign-ins, no administrator, and that Stop and Remove turn it off`,
                /scheduled task named Coral Server/.test(text) && /each logon/.test(text) && /saved sign-ins/.test(text) && /No administrator is needed/.test(text) && /Stop and Remove turn this off/.test(text));
            check(`${label}: no terminal choice is shown; the port is under a closed Advanced`, await ev(`(() => { const a = document.querySelector('details.ssh-advanced'); return !document.querySelector('.ssh-backend') && !document.getElementById('ssh-backend-tmux') && !!a && !a.open && a.querySelector('summary').textContent === 'Advanced' && !a.querySelector('#ssh-port-input').checkVisibility(); })()`));
            check(`${label}: no data folder field, the fixed folder is named`, await ev(`!document.getElementById('ssh-datadir-input') && /Coral-server folder/.test(document.querySelector('.ssh-windows-data').textContent)`));
            check(`${label}: the PC does not download the package itself`, await ev(`!document.getElementById('ssh-source-far') && !!document.getElementById('ssh-source-hub') && !!document.getElementById('ssh-source-upload')`));
            check(`${label}: "Get Coral from" comes first, then Advanced, then More about how it runs; the choices are short with a closed More info`, await ev(`(() => { const q = x => document.querySelector(x), pos = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); const src = q('.ssh-source'), adv = q('.ssh-advanced'), more = q('.ssh-windows-more'); const t = src.textContent; return /Get Coral from/.test(src.querySelector('legend').textContent) && /The hub downloads it and sends it/.test(t) && /Install a file I already downloaded/.test(t) && pos(src, adv) && pos(adv, more) && [...src.querySelectorAll('.ssh-source-info')].length === 2 && [...src.querySelectorAll('.ssh-source-info')].every(d => !d.open && !d.querySelector('.ssh-help').checkVisibility()); })()`));
            check(`${label}: the page fits`, await ev(noOverflow));
            check(`${label}: no short line shows above the page`, await ev(`!document.querySelector('.ssh-windows-note')`));
            check(`${label}: the page is one sentence and Set up; the choices are behind a closed Options (task #26586)`, await ev(`(() => { const o = document.querySelector('details.ssh-options'); return !!o && !o.open && o.querySelector('summary').textContent === 'Options' && /Coral will be set up there/.test(document.querySelector('.ssh-defaults').textContent) && !document.querySelector('.ssh-source').checkVisibility() && o.contains(document.querySelector('.ssh-windows-more')); })()`));
            await ev(`document.querySelector('.ssh-options summary').click(); true`); await settle(150);
            check(`${label}: the text is behind "More about how it runs"`, await ev(`(() => { const d = document.querySelector('.ssh-windows-more'); return !!d && !d.open && d.querySelector('summary').textContent === 'More about how it runs' && !d.querySelector('.ssh-windows-data').checkVisibility(); })()`));
            await ev(`document.querySelector('.ssh-windows-more summary').click(); true`); await settle(150);
            check(`${label}: opening it shows the full text and the data folder`, await ev(`(() => { const d = document.querySelector('.ssh-windows-more'); return d.open && /scheduled task named Coral Server/.test(d.textContent) && d.querySelector('.ssh-windows-data').checkVisibility(); })()`));
            await shot(`ssh-windows-more-open-${label}-dark`);
            await ev(`document.querySelector('.ssh-windows-more summary').click(); document.querySelector('.ssh-advanced summary').click(); true`); await settle(150);
            check(`${label}: opening Advanced shows the port`, await ev(`document.getElementById('ssh-port-input').checkVisibility()`));
            await shot(`ssh-windows-advanced-open-${label}-dark`);
            await ev(`document.querySelector('.ssh-advanced summary').click(); true`); await settle(100);
            await shot(`ssh-windows-ready-${label}-dark`);
            await ev(`document.querySelector('.ssh-windows-more').scrollIntoView({ block: 'start' }); true`); await settle(150);
            await shot(`ssh-windows-note-${label}-dark`);
            await setTheme(ev, 'light'); await settle(200);
            check(`${label} light: the page fits`, await ev(noOverflow));
            await shot(`ssh-windows-note-${label}-light`);
            await ev(`document.documentElement.style.fontSize = '200%'; true`); await settle(300);
            check(`${label} 200% text: the page fits`, await ev(noOverflow));
            await shot(`ssh-windows-note-${label}-light-200`);
            await ev(`document.documentElement.style.fontSize = ''; true`); await setTheme(ev, 'dark'); await settle(150);
            await ev(`${btn('Set up')}.click(); true`);
            await waitFor(`document.querySelector('.ssh-setup').textContent.includes('Done. The computer is in your list.')`, 'done', 12000); await settle(200);
            const sent = JSON.parse(await ev(`JSON.stringify(window.__hub.runBody)`));
            check(`${label}: Set up sends pty, no data folder, and the hub's package source`, sent.backend === 'pty' && !('data_dir' in sent) && (sent.package_source === undefined || sent.package_source === 'hub'), JSON.stringify(sent));
        }
        const failed = results.filter(r => !r).length;
        console.log(`${results.length - failed} of ${results.length} checks passed`);
        await client.close(); process.exit(failed ? 1 : 0);
    } catch (e) { console.error('FAIL', e && e.stack || e); await client.close().catch(() => {}); process.exit(1); }
})().catch(e => { console.error(e); process.exitCode = 1; });
