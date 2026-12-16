// The page of a computer set up over SSH says, in one short fact, whether Coral comes back by itself after a crash there (task #26611): "After a crash: Restarts by itself" or "Won't restart by itself", with the
// whole sentence (what does it, and what to do when nothing does) folded under a closed "Details" (the Operator: the least text that works, every detail behind an expander). The hub's list carries the kind
// (supervisor: systemd, launchd, task-restart, nohup, task) that it read after the computer's last good Start, setup or upgrade; a row from before (no kind), a kind the page does not know and a computer
// reached by its address show no such fact. It stays while the computer is down (when it matters most). In a real page at 1280 and 390 px, both themes; only the hub's /api/servers routes are answered by a
// script in the page (server_ssh_offline_browser's fake hub): no SSH is made. The Details summary is 44 px tall at 390; nothing is wider than the page. Screenshots with CORAL_SCREENSHOT_DIR (restart-<kind>-<width>-<theme>).
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const ROW = { id: 'ssh-box', label: 'Coder-worker-2', url: 'ssh://kail@coder-worker-2:22', status: 'online', transport: 'ssh', ssh_target: 'kail@coder-worker-2:22', allow_private: false, created_at: '2026-10-30T10:00:00Z', last_seen: null, last_error: null };
const WANT = {
    systemd: ['Restarts by itself', /restarts after a crash and starts when the computer boots/],
    launchd: ['Restarts by itself', /restarts after a crash and starts when you log in to this Mac/],
    'task-restart': ['Restarts by itself', /restarts after a crash, up to 3 times/],
    nohup: ["Won't restart by itself", /start Coral again from here after a crash or a reboot/i],
    task: ["Won't restart by itself", /After a crash, start it again from here/],
    'nohup-linger': ["Won't restart by itself", /user linger is on/],
    'nohup-noboot': ["Won't restart by itself", /chose not to start Coral when this computer starts/],
    'launchd-boot': ['Restarts by itself', /starts when this Mac starts.*FileVault.*logs in once after a restart.*keychain wait for that login/],
    'launchd-sudo': ['Restarts by itself', /sudo sh -c .*dev\.coral\.server\.boot\.plist.*FileVault/],
    'task-boot': ['Restarts by itself', /starts when this PC starts/],
    'task-admin': ['Restarts by itself', /needs an administrator account/],
};

const HUB = rows => `(() => {
  const world = { servers: ${JSON.stringify(rows)} };
  window.__hub = world;
  const real = window.__realFetch || window.fetch.bind(window); window.__realFetch = real;
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init = {}) => {
    const u = String(url), method = (init && init.method) || 'GET';
    if (u === '/api/servers' && method === 'GET') return json(world.servers);
    if (u.startsWith('/api/servers')) return json({}, 404);
    return real(url, init);
  };
  return true;
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const shot = require('./helpers/browser_shot')(Page);
    const noOverflow = `document.documentElement.scrollWidth <= window.innerWidth + 1 && document.getElementById('servers-tab-body').scrollWidth <= document.getElementById('servers-tab-body').clientWidth + 1`;
    const openPage = async row => {
        await ev(HUB([row]));
        await ev(`(async () => { const S = (n) => import((window.__coralStatic || '/static/') + n); const st = (await S('state.js')).state; st.hub = true; st.servers = [{ id: 'ssh-box', label: ${JSON.stringify(row.label)}, status: ${JSON.stringify(row.status)} }];
            (await S('servers_tab.js')).updateServersTabVisibility(); window.switchNavTab('servers'); return true; })()`);
        await waitFor(`!!document.getElementById('server-row-ssh-box') && !!document.getElementById('server-row-ssh-box').querySelector('[data-action="open"]')`, 'the computer row', 10000);
        await ev(`document.getElementById('server-row-ssh-box').querySelector('[data-action="open"]').click(); true`);
        await waitFor(`!!document.querySelector('.servers-page [data-action="test"]') && !!document.querySelector('.servers-page .servers-facts')`, 'the computer page', 8000);
        await settle(150);
    };
    const back = () => ev(`document.querySelector('#servers-back') && document.querySelector('#servers-back').click(); true`);
    const fact = `(() => { const p = document.querySelector('.servers-page'); const rows = [...p.querySelectorAll('.servers-fact')].filter(f => f.querySelector('dt').textContent.trim() === 'After a crash');
        const f = rows[0]; const d = f && f.querySelector('details'); const sum = d && d.querySelector('summary');
        return { n: rows.length, say: f ? (f.querySelector('.servers-restart-say')?.textContent || '').trim() : '', details: d ? { open: d.open, summary: sum.textContent.trim(), text: (d.querySelector('.servers-restart-more')?.textContent || '').trim(), shown: d.querySelector('.servers-restart-more')?.checkVisibility() || false, h: Math.round(sum.getBoundingClientRect().height) } : null,
            afterHow: !!f && (f.previousElementSibling?.querySelector('dt')?.textContent.trim() === 'How'), text: p.innerText }; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            for (const theme of ['dark', 'light']) {
                await ev(`(() => { const r = document.documentElement; for (const p of [...r.style]) if (p.startsWith('--')) r.style.removeProperty(p); r.setAttribute('data-theme', '${theme}'); return true; })()`);
                for (const kind of Object.keys(WANT)) {
                    const t = `${w}/${theme}/${kind}`;
                    await openPage({ ...ROW, supervisor: kind });
                    const f = await ev(fact);
                    const [say, more] = WANT[kind];
                    check(`${t}: one fact, "After a crash: ${say}", right after How`, f.n === 1 && f.say === say && f.afterHow, JSON.stringify({ n: f.n, say: f.say, afterHow: f.afterHow }));
                    check(`${t}: the whole sentence waits under a closed "Details"${mobile ? ', 44 px tall' : ''}`, !!f.details && !f.details.open && f.details.summary === 'Details' && !f.details.shown && more.test(f.details.text) && (!mobile || f.details.h >= 44), JSON.stringify(f.details));
                    if (kind === 'systemd' || kind === 'nohup') {
                        await shot(`restart-${kind}-${w}-${theme}`);
                        await ev(`document.querySelector('.servers-restart summary').click(); true`); await settle(100);
                        const open = await ev(fact);
                        check(`${t}: Details opens to the sentence`, open.details.open && open.details.shown, JSON.stringify(open.details));
                        await shot(`restart-${kind}-open-${w}-${theme}`);
                    }
                    check(`${t}: the page fits`, await ev(noOverflow));
                    await back();
                }
            }
            const t = String(w);
            for (const [name, row] of [['an old row (no kind)', { ...ROW }], ['a kind the page does not know', { ...ROW, supervisor: 'upstart' }], ['a computer reached by its address', { ...ROW, url: 'https://box.example.com:8420', transport: 'http', ssh_target: undefined, supervisor: 'systemd' }]]) {
                await openPage(row);
                const f = await ev(fact);
                check(`${t}: ${name} shows no "After a crash"`, f.n === 0 && !/restart by itself|Restarts by itself/.test(f.text), JSON.stringify({ n: f.n }));
                await back();
            }
            // while it is down the fact stays: that is when it matters
            await openPage({ ...ROW, status: 'unreachable', offline_cause: 'coral', last_seen: '2026-12-12T20:00:00Z', last_error: 'EOF', supervisor: 'nohup' });
            const down = await ev(fact);
            check(`${t}/down: a computer that is down still says "Won't restart by itself"`, down.n === 1 && down.say === "Won't restart by itself", JSON.stringify({ n: down.n, say: down.say }));
            await shot(`restart-down-nohup-${w}`);
            check(`${t}/down: the page fits`, await ev(noOverflow));
            await back();
        }
        const failed = results.filter(r => !r).length;
        console.log(`${results.length - failed} of ${results.length} checks passed`);
        await client.close(); process.exit(failed ? 1 : 0);
    } catch (e) { console.error('FAIL', e && e.stack || e); await client.close().catch(() => {}); process.exit(1); }
})().catch(e => { console.error(e); process.exitCode = 1; });
