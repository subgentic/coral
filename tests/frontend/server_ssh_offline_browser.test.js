// The page of a computer reached over SSH that does not answer (task #26560, the Operator's photo of "Coder-worker-2"), in a real page at 1280 and 390 px. The page's own modules run; only the hub's /api/servers
// routes are answered by a script in the page (a fake hub, as server_start_coral_browser does): no SSH is made. Checks, for each way it can be down:
//   Coral not running on a computer this hub set up: the page leads with that sentence and one primary button, Start Coral on this computer;
//   SSH itself failing: it says SSH, and the button is Retry connection (which asks the hub to reconnect);
//   a computer this hub only connected to: Retry connection, never Start;
// and for all: never "Check the URL" (the person typed no URL), what to check and the raw error folded under "Details", New agent, New team and New terminal off, none of them wearing the primary blue, with the reason under
// them; the fields only an answering computer can tell (version not read, agents, trusted devices) are one line, "Shown when the computer is back"; Upgrade, Set up approvals and Stop Coral under a closed "Options" while Coral is down (the Operator, 21:17Z: the least text, every option behind an expander); every
// control there is 44 px tall at 390; nothing is wider than the page. A computer reached by its address keeps its own hint. Screenshots with CORAL_SCREENSHOT_DIR (offline-ssh-<cause>-<width>).
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const ROW = { id: 'ssh-box', label: 'Coder-worker-2', url: 'ssh://kail@coder-worker-2:22', status: 'unreachable', transport: 'ssh', ssh_target: 'kail@coder-worker-2:22', allow_private: false, created_at: '2026-10-30T10:00:00Z', last_seen: '2026-12-12T20:00:00Z' };
const CASES = {
    coral: { ...ROW, offline_cause: 'coral', last_error: 'Get "http://remote.invalid/api/sessions/live": EOF' },
    ssh: { ...ROW, offline_cause: 'ssh', last_error: 'Get "http://remote.invalid/api/health": sshprov: could not connect to this computer' },
    connected: { ...ROW, ssh_connected: true, offline_cause: 'coral', last_error: 'Get "http://remote.invalid/api/sessions/live": EOF' },
    online: { ...ROW, status: 'online', last_seen: null, last_error: null },
    address: { ...ROW, url: 'https://box.example.com:8420', transport: 'http', ssh_target: undefined, last_error: 'Get "https://box.example.com:8420/api/health": dial tcp: i/o timeout' },
};

const HUB = rows => `(() => {
  const world = { servers: ${JSON.stringify(rows)}, reconnects: 0, plans: [] };
  window.__hub = world;
  const real = window.__realFetch || window.fetch.bind(window); window.__realFetch = real;
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init = {}) => {
    const u = String(url), method = (init && init.method) || 'GET';
    if (u === '/api/servers' && method === 'GET') return json(world.servers);
    if (u === '/api/servers/ssh-box/reconnect' && method === 'POST') { world.reconnects++; return json({ ...world.servers[0] }); }
    if (u.startsWith('/api/servers/provision')) { if (u.endsWith('/plan')) world.plans.push(JSON.parse(init.body)); return json({ error: 'not in this test' }, 404); }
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
        await waitFor(`!!document.querySelector('.servers-page [data-action="test"]') && !!document.querySelector('.servers-page .computer-start-btn')`, 'the computer page', 8000);
        await settle(200);
    };
    const back = () => ev(`document.querySelector('#servers-back') && document.querySelector('#servers-back').click(); true`);
    const page = `(() => { const p = document.querySelector('.servers-page'); const lead = p.querySelector('.servers-down'); const go = lead && lead.querySelector('.servers-down-go'); const sum = lead && lead.querySelector('details summary');
        const starts = [...p.querySelectorAll('.computer-start-btn')];
        return { text: p.innerText, lead: lead ? lead.querySelector('.servers-down-say').textContent : '', go: go ? { text: go.textContent.trim(), primary: go.classList.contains('btn-primary'), action: go.dataset.action, h: Math.round(go.getBoundingClientRect().height) } : null,
            detail: lead && lead.querySelector('details') ? { open: lead.querySelector('details').open, summary: sum.textContent.trim(), help: lead.querySelector('.servers-down-help')?.textContent || '', raw: lead.querySelector('details code')?.textContent || '', h: Math.round(sum.getBoundingClientRect().height) } : null,
            starts: starts.map(b => ({ text: b.textContent, off: b.disabled, primary: b.classList.contains('btn-primary'), bg: getComputedStyle(b).backgroundColor, h: Math.round(b.getBoundingClientRect().height) })),
            note: p.querySelector('.computer-start-note')?.textContent || '',
            leadFirst: !!lead && !!(lead.compareDocumentPosition(p.querySelector('.servers-page-start')) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(lead.compareDocumentPosition(p.querySelector('.servers-facts')) & Node.DOCUMENT_POSITION_FOLLOWING),
            later: [...p.querySelectorAll('.servers-fact dd')].filter(d => d.textContent.trim() === 'Shown when the computer is back').length,
            facts: [...p.querySelectorAll('.servers-fact dt')].map(d => d.textContent.trim()),
            more: (() => { const d = p.querySelector('.item-bar details.servers-bar-more'); return d ? { open: d.open, summary: d.querySelector('summary').textContent.trim(), items: [...d.querySelectorAll('[data-action]')].map(e => e.dataset.action), shown: [...d.querySelectorAll('[data-action]')].filter(e => e.checkVisibility()).length } : null; })(),
            outside: [...p.querySelectorAll('[data-action="ssh-stop"], [data-action="ssh-upgrade"], [data-action="ssh-approvals"]')].filter(e => !e.closest('details.servers-bar-more')).length,
            starters: p.querySelectorAll('[data-action="ssh-start"]').length }; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = String(w);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            for (const cause of ['coral', 'ssh', 'connected']) {
                await openPage(CASES[cause]);
                await shot(`offline-ssh-${cause}-${tag}`);
                const p = await ev(page);
                const t = `${tag}/${cause}`;
                const wantLead = { coral: "Coral isn't running on Coder-worker-2.", ssh: "Can't reach Coder-worker-2 over SSH.", connected: "Coral isn't running on Coder-worker-2." }[cause];
                check(`${t}: the page leads with which part failed, in one short line`, p.lead === wantLead && p.leadFirst, JSON.stringify({ lead: p.lead, leadFirst: p.leadFirst }));
                const wantGo = cause === 'coral' ? { text: 'Start Coral on this computer', action: 'ssh-start' } : { text: 'Retry connection', action: 'reconnect' };
                check(`${t}: one primary button, "${wantGo.text}", 44 px tall`, !!p.go && p.go.text === wantGo.text && p.go.action === wantGo.action && p.go.primary && p.go.h >= 44, JSON.stringify(p.go));
                check(`${t}: ${cause === 'coral' ? 'Start Coral is offered once' : 'no Start Coral (SSH must work first, or this hub did not install it)'}`, p.starters === (cause === 'coral' ? 1 : 0), String(p.starters));
                check(`${t}: never "Check the URL" (the person typed no URL)`, !/Check the URL/i.test(p.text));
                const wantHelp = { coral: 'SSH works. Start Coral there to use this computer again.', ssh: 'Check that the computer is switched on and on the network, then retry.', connected: 'SSH works. This hub did not install Coral there, so start it on that computer, then retry.' }[cause];
                check(`${t}: what to check and the raw error are folded under a closed "Details", 44 px tall`, !!p.detail && !p.detail.open && p.detail.summary === 'Details' && p.detail.help === wantHelp && p.detail.raw === CASES[cause].last_error && p.detail.h >= 44 && !p.text.includes('remote.invalid') && !p.text.includes(wantHelp), JSON.stringify(p.detail));
                const wantNote = { coral: 'Start Coral on this computer first.', ssh: 'Available once Coral can reach this computer again.', connected: 'Available once Coral runs there again.' }[cause];
                check(`${t}: New agent, New team and New terminal are off, none in the primary blue, with the reason under them`, p.starts.length === 3 && p.starts.every(b => b.off && !b.primary) && new Set(p.starts.map(b => b.bg)).size === 1 && p.note === wantNote, JSON.stringify({ starts: p.starts, note: p.note }));
                check(`${t}: what only an answering computer can tell is one line, "Shown when the computer is back"`, p.later === 1 && !/Not known yet|Unavailable|0 agents/.test(p.text) && p.facts.includes('Version, agents and trusted devices') && p.facts.includes('Last seen'), JSON.stringify(p.facts));
                if (cause === 'connected') check(`${t}: a computer this hub did not install offers no Upgrade, Set up approvals or Stop`, !p.more && p.outside === 0, JSON.stringify(p.more));
                else {
                    check(`${t}: Upgrade, Set up approvals and Stop Coral wait under a closed "Options", never removed`, !!p.more && !p.more.open && p.more.summary === 'Options' && ['ssh-upgrade', 'ssh-approvals', 'ssh-stop'].every(a => p.more.items.includes(a)) && p.more.shown === 0 && p.outside === 0, JSON.stringify(p.more));
                    await ev(`document.querySelector('details.servers-bar-more > summary').click(); true`);
                    await settle(150);
                    const open = await ev(`(() => { const d = document.querySelector('details.servers-bar-more'); const b = [...d.querySelectorAll('[data-action]')]; return { open: d.open, shown: b.filter(e => e.checkVisibility()).map(e => e.textContent.trim()), h: [d.querySelector('summary'), ...b].map(e => Math.round(e.getBoundingClientRect().height)) }; })()`);
                    check(`${t}: Options opens to them${mobile ? ', each 44 px tall' : ''}`, open.open && open.shown.length === 3 && (!mobile || open.h.every(x => x >= 44)), JSON.stringify(open));
                    check(`${t}: the page fits with Options open`, await ev(noOverflow));
                    if (cause === 'coral') await shot(`offline-ssh-options-${tag}`);
                }
                if (mobile) check(`${t}: the starts are 44 px tall at 390`, p.starts.every(b => b.h >= 44), JSON.stringify(p.starts.map(b => b.h)));
                check(`${t}: the page fits`, await ev(noOverflow));
                if (cause !== 'coral') {
                    await ev(`document.querySelector('.servers-down-go').click(); true`);
                    await waitFor(`window.__hub.reconnects === 1`, 'the reconnect', 5000);
                    check(`${t}: Retry connection asks the hub to reconnect`, await ev(`window.__hub.reconnects === 1`));
                    await waitFor(`!!document.querySelector('.servers-down-go') && !document.querySelector('.servers-down-go').disabled`, 'the page again', 5000);
                }
                await back();
            }
            // a computer that answers: no lead, its facts in full
            await openPage(CASES.online);
            const on = await ev(page);
            check(`${tag}/online: no lead, and its agents and trusted devices are shown`, !on.lead && on.later === 0 && on.facts.includes('Agents') && on.starts.every(b => !b.off) && on.starts[0].primary, JSON.stringify({ facts: on.facts, starts: on.starts }));
            await back();
            // a computer reached by its address keeps its own hint: there the person did type a URL
            await openPage(CASES.address);
            const ad = await ev(page);
            check(`${tag}/address: no SSH lead; its own hint stays`, !ad.lead && /Check the URL/.test(ad.text), ad.text.slice(0, 300));
            await back();
        }
        const failed = results.filter(r => !r).length;
        console.log(`${results.length - failed} of ${results.length} checks passed`);
        await client.close(); process.exit(failed ? 1 : 0);
    } catch (e) { console.error('FAIL', e && e.stack || e); await client.close().catch(() => {}); process.exit(1); }
})().catch(e => { console.error(e); process.exitCode = 1; });
