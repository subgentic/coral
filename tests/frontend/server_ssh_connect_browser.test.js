// Connect to a running Coral over SSH (task #25318; the hub reads the API key itself, task #25919), in a real page at 1280 and 390 px, as the Operator's approved mock draws it: Add computer's three ways, the Connect form, the host key, the
// checks (a different version warns, never stops), the six failure cards with their next steps, and the connected row in Computers (How says Connected over SSH; no Upgrade, Start or Stop on its page).
// The page's own modules run; only the hub's /api/servers routes are answered by a script in the page (a fake hub, as the other Servers suites do). Checks: what is sent (the key only to the check, the
// fingerprint shown is the one accepted; no key field unless the hub could not read the key), nothing from the far side is markup, nothing wider than the page. Screenshots with CORAL_SCREENSHOT_DIR. Drives Chrome over CDP through agent_view_harness.js
// against the isolated dev server.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const KEY = 'PASTED-KEY-0123456789abcdef';

const HUB = `(() => {
  const steps = (s = {}) => ['connect', 'check', 'register'].map(n => ({ name: n, title: 'Step ' + n, state: s[n] || 'pending' }));
  const setUp = { id: 'mini', label: 'mini', url: 'ssh://chris@mini:22', status: 'online', transport: 'ssh', ssh_target: 'chris@mini:22', allow_private: false, created_at: '2026-10-30T10:00:00Z', last_seen: null, last_error: null, ssh_connected: false };
  const byAddress = { id: 'studio', label: 'studio', url: 'http://10.0.0.5:8420', status: 'online', transport: 'http', allow_private: true, created_at: '2026-10-30T10:00:00Z', last_seen: null, last_error: null };
  const world = { servers: [setUp, byAddress], plans: [], checks: [], saves: 0, deletes: 0, failure: '', keyWhy: '', connectFails: '', keysKnown: false, version: '2.1.31<b>x</b>' };
  window.__hub = world;
  const real = window.fetch.bind(window);
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
  const plan = (extra) => ({ plan: 'c1', target: ((world.plans.at(-1) || {}).alias) || 'chris@build-box:22', /* an SSH config host is stored as named (the hub does not read its user) */ server_id: 'ssh-build-box', label: (world.plans.at(-1) || {}).label || 'ssh-build-box', kind: 'connect', port: (world.plans.at(-1) || {}).port || 8420, hub_version: '2.1.34', checked: false, ...extra });
  window.fetch = async (url, init = {}) => {
    const u = String(url), method = (init && init.method) || 'GET', body = init && init.body ? JSON.parse(init.body) : null;
    if (u === '/api/servers' && method === 'GET') return json(world.servers);
    if (!u.startsWith('/api/servers/provision') && !u.startsWith('/api/servers/connect-ssh')) return real(url, init);
    if (u.endsWith('/options')) return json({ hosts: ['build-box', 'second'], acceptance_label: 'hub-owner@my-mac', records_acceptance: true });
    if (u === '/api/servers/provision' && method === 'GET') return json({ plans: [] });
    if (method === 'DELETE') { world.deletes++; return json({ status: 'cancelled' }); }
    if (u.endsWith('/plan')) { world.plans.push(body); return json(plan({ phase: 'planned', steps: steps() }), 201); }
    if (u.endsWith('/connect')) {
      if (world.connectFails === 'ssh') return json(plan({ phase: 'failed', error: 'The computer refused the sign-in: this computer\\'s SSH key or agent is not accepted there.', steps: steps({ connect: 'failed' }) }));
      if (world.connectFails === 'changed') return json(plan({ phase: 'failed', key_changed: true, error: 'The host key has changed since you confirmed it.', steps: steps({ connect: 'failed' }) }));
      if (world.keysKnown) return json(plan({ phase: 'connected', steps: steps({ connect: 'ok' }) }));
      return json(plan({ phase: 'needs_keys', forgotten_keys: world.forgotten ? [{ host: 'build-box', type: 'ssh-ed25519', fingerprint: 'SHA256:old' }] : undefined, host_keys: [{ host: 'build-box', type: 'ssh-ed25519', fingerprint: 'SHA256:9q3tAbCdEfGhIjKlMnOpQrStUvWxYz0123456789Lk2w<img src=x onerror=window.__pwned=1>' }], steps: steps() }));
    }
    if (u.endsWith('/forget-key')) { world.connectFails = ''; world.keysKnown = false; world.forgotten = true; return json(plan({ phase: 'planned', steps: steps(), forgotten_keys: [{ host: 'build-box', type: 'ssh-ed25519', fingerprint: 'SHA256:old' }] })); }
    if (u.endsWith('/check')) {
      world.checks.push(body); world.keysKnown = true;
      const f = world.failure;
      if (f) return json(plan({ phase: 'connected', check_failure: f, remote_version: f === 'too_old' ? '1.9.4' : '', key_read_reason: f === 'key_unreadable' ? world.keyWhy : undefined, existing_label: f === 'already' ? 'studio' : undefined, existing_how: f === 'already' ? 'address' : undefined, steps: steps({ connect: 'ok', check: 'failed' }) }));
      return json(plan({ phase: 'checked', checked: true, remote_version: world.version, version_differs: world.version !== '2.1.34', steps: steps({ connect: 'ok', check: 'ok' }) }));
    }
    if (u.endsWith('/save')) {
      world.saves++;
      const label = (world.plans.at(-1) || {}).label || 'ssh-build-box';
      world.servers = [...world.servers, { id: 'ssh-build-box', label, url: 'ssh://chris@build-box:22', status: 'online', transport: 'ssh', ssh_target: 'chris@build-box:22', allow_private: false, created_at: '2026-12-09T10:00:00Z', last_seen: null, last_error: null, ssh_connected: true }];
      return json(plan({ phase: 'done', checked: true, steps: steps({ connect: 'ok', check: 'ok', register: 'ok' }) }));
    }
    return json({}, 404);
  };
  return true;
})()`;

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const shot = require('./helpers/browser_shot')(Page);
    const body = `document.getElementById('servers-tab-body')`;
    const btn = label => `[...${body}.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    const click = async (sel, what) => { await waitFor(`!!(${sel})`, what, 8000); await ev(`(${sel}).click(); true`); await settle(150); };
    const text = () => ev(`${body}.textContent.replace(/\\s+/g, ' ')`);
    const noOverflow = `document.documentElement.scrollWidth <= window.innerWidth + 1 && ${body}.scrollWidth <= ${body}.clientWidth + 1`;
    const setValue = (id, v) => ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(HUB);
            await ev(`(async () => { const S = (n) => import((window.__coralStatic || '/static/') + n); const st = (await S('state.js')).state; st.hub = true; st.servers = [{ id: 'mini', label: 'mini', status: 'online' }];
                (await S('servers_tab.js')).updateServersTabVisibility(); window.switchNavTab('servers'); return true; })()`);
            await waitFor(`!!${body}.querySelector('[data-action="add"]')`, 'the Add computer button', 10000); await settle(300);

            // The list: one Add computer, no separate Set up over SSH (it is one of Add computer's ways now).
            check(`${label}: the list has one Add computer and no separate Set up over SSH`, await ev(`${body}.querySelectorAll('[data-action="add"]').length === 1 && !${body}.querySelector('[data-action="ssh-setup"]')`));
            check(`${label}: How says how each computer is reached`, mobile || /Set up over SSH/.test(await text()) && /By address/.test(await text()));

            // 1. Add computer's choice
            await click(`${body}.querySelector('[data-action="add"]')`, 'Add computer');
            await waitFor(`${body}.querySelectorAll('.ssh-choice').length === 3`, 'the three ways', 8000); await settle(200);
            const ways = await ev(`[...${body}.querySelectorAll('.ssh-choice')].map(c => c.dataset.way + ':' + c.querySelector('.ssh-choice-title').textContent)`);
            check(`${label}: Add computer offers the three ways in the mock's order`, JSON.stringify(ways) === JSON.stringify(['connect:Connect to a running Coral over SSH', 'setup:Set up Coral over SSH', 'address:Connect by address and key']), JSON.stringify(ways));
            check(`${label}: the back link says Computers, the title Add a computer`, /Computers/.test(await ev(`${body}.querySelector('.back-link').textContent`)) && await ev(`${body}.querySelector('.ssh-choose h4').textContent === 'Add a computer'`));
            check(`${label}: the cards are ${mobile ? 'one column, with the short words' : 'in a row, each with its button'}`, await ev(`(() => { const c = [...${body}.querySelectorAll('.ssh-choice')].map(e => e.getBoundingClientRect()); const go = getComputedStyle(${body}.querySelector('.ssh-choice-go')).display !== 'none'; return ${mobile} ? c[1].top > c[0].bottom - 1 && !go : Math.abs(c[0].top - c[2].top) < 2 && go; })()`));
            check(`${label}: the choice fits the page`, await ev(noOverflow));
            await shot(`connect-1-choice-${label}`);

            // 2. The form
            await click(`${body}.querySelector('.ssh-choice[data-way="connect"]')`, 'Connect');
            await waitFor(`!!document.getElementById('ssh-connect-read-note')`, 'the Connect form', 8000); await settle(200);
            check(`${label}: the back link goes to Add a computer`, /Add a computer/.test(await ev(`${body}.querySelector('.back-link').textContent`)));
            check(`${label}: the form asks for the host (SSH config or typed), the port (8420) and a name, and has NO key field (the hub reads the key itself)`, await ev(`JSON.stringify([...document.querySelectorAll('#ssh-connect-picked option')].map(o => o.value)) === JSON.stringify(['', 'build-box', 'second']) && !!document.getElementById('ssh-connect-host') && document.getElementById('ssh-connect-port').value === '8420' && !document.getElementById('ssh-connect-key') && !!document.getElementById('ssh-connect-label')`));
            check(`${label}: before Connect is pressed the form says Coral reads the API key over SSH, with full control and kept encrypted`, await ev(`(() => { const t = document.getElementById('ssh-connect-read-note').textContent; return /read that computer's API key over SSH|[Rr]eads its API key over SSH/.test(t) && /[Ff]ull control/.test(t) && /encrypted/.test(t); })()`));
            check(`${label}: the form fits the page`, await ev(noOverflow));
            const clear = await ev(`(() => { const b = ${btn('Check and connect')}; b.closest('.ssh-connect-actions').scrollIntoView({ block: 'end' }); const nav = document.querySelector('.phone-nav'); const navTop = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().top : window.innerHeight; const r = b.getBoundingClientRect(); const sc = (() => { let e = b.parentElement; while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e ? (e.id || e.className) : 'page'; })(); return { ok: r.bottom <= navTop - 4 && r.top >= 0, bottom: Math.round(r.bottom), navTop: Math.round(navTop), scroller: String(sc), phoneItem: document.getElementById('servers-view')?.getAttribute('data-phone-item') }; })()`);
            check(`${label}: scrolled to the end, Check and connect is fully above the ${mobile ? 'bottom bar' : 'window edge'} (task #25318 UI round 1)`, clear.ok, JSON.stringify(clear));
            const atEnd = await ev(`(() => { const v = document.getElementById('servers-view'); v.scrollTop = v.scrollHeight; window.scrollTo(0, document.body.scrollHeight); const nav = document.querySelector('.phone-nav'); const navTop = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().top : window.innerHeight; const r = ${btn('Check and connect')}.getBoundingClientRect(); return { ok: r.bottom <= navTop - 4, bottom: Math.round(r.bottom), navTop: Math.round(navTop) }; })()`);
            check(`${label}: at the end of the page, Check and connect is above the ${mobile ? 'bottom bar' : 'window edge'}`, atEnd.ok, JSON.stringify(atEnd));
            await settle(100);
            await shot(`connect-2-form-${label}`);
            await click(btn('Check and connect'), 'Check and connect');
            check(`${label}: an empty form says what is missing and sends nothing`, /Choose a host/.test(await text()) && (await ev(`window.__hub.plans.length`)) === 0);
            await setValue('ssh-connect-picked', 'build-box'); await settle(100);
            await setValue('ssh-connect-port', '80');
            await click(btn('Check and connect'), 'Check and connect');
            check(`${label}: a port below 1024 is refused before anything is sent`, /1024 to 65535/.test(await text()) && (await ev(`window.__hub.plans.length`)) === 0);
            await setValue('ssh-connect-port', '8420');
            await click(btn('Check and connect'), 'Check and connect');

            // 3. The host key, then the check
            await waitFor(`!!document.getElementById('ssh-connect-keys-ok')`, 'the host key step', 8000); await settle(200);
            const sentPlan = await ev(`JSON.stringify(window.__hub.plans.at(-1))`);
            check(`${label}: the plan is a connect to the SSH config host on port 8420, named for it, with no key`, sentPlan === JSON.stringify({ kind: 'connect', port: 8420, alias: 'build-box', label: 'build-box' }), sentPlan);
            check(`${label}: the fingerprint is text, never markup`, await ev(`!document.querySelector('.ssh-connect img') && !window.__pwned && /SHA256:9q3t/.test(document.querySelector('.ssh-connect .ssh-key-fp').textContent)`));
            check(`${label}: Trust and continue waits for the box`, await ev(`${btn('Trust and continue')}.disabled === true`));
            await shot(`connect-3a-hostkey-${label}`);
            await click(`document.getElementById('ssh-connect-keys-ok')`, 'the box');
            await click(btn('Trust and continue'), 'Trust and continue');
            await waitFor(`!!${btn('Connect')}`, 'the checks passed', 8000); await settle(200);
            const sentCheck = await ev(`window.__hub.checks.at(-1)`);
            check(`${label}: the check sends no key (the hub reads it) and accepts exactly the fingerprint shown`, !('key' in sentCheck) && sentCheck.accept_keys === true && sentCheck.key_fingerprints.length === 1 && sentCheck.key_fingerprints[0].startsWith('SHA256:9q3t'), JSON.stringify(Object.keys(sentCheck)));
            const checked = await text();
            check(`${label}: the three checks: SSH reached, Coral answers on the port with the key, its version`, /SSH reached chris@build-box/.test(checked.replace('build-box:22', 'build-box')) || /SSH reached build-box/.test(checked), checked.slice(0, 200));
            check(`${label}: a different version warns and does not stop`, /This hub runs 2\.1\.34/.test(checked) && /Different versions\./.test(checked) && await ev(`!${btn('Connect')}.disabled`));
            check(`${label}: the far Coral's version is text, never markup`, await ev(`!document.querySelector('.ssh-connect-checks b') && document.querySelector('.ssh-connect-checks').textContent.includes('2.1.31<b>x</b>')`));
            check(`${label}: the page never shows the key`, !(await ev(`document.body.innerHTML.includes(${JSON.stringify(KEY)})`)));
            check(`${label}: the checks fit the page`, await ev(noOverflow));
            await shot(`connect-3b-checked-${label}`);

            // 5. Connect: the row in Computers
            await click(btn('Connect'), 'Connect');
            await waitFor(`!document.querySelector('.ssh-connect') && window.__hub.saves === 1`, 'back to the list', 8000);
            await waitFor(`${body}.textContent.includes('build-box')`, 'the new row', 8000); await settle(300);
            check(`${label}: the connected row is in the list${mobile ? '' : ', How says Connected over SSH'}`, mobile || /Connected over SSH/.test(await text()));
            check(`${label}: the list fits the page`, await ev(noOverflow));
            await shot(`connect-5-row-${label}`);
            await click(`[...${body}.querySelectorAll('[data-action="open"]')].find(b => /build-box/.test(b.closest('.dt-row')?.textContent || ''))`, 'build-box');
            await waitFor(`!!document.getElementById('servers-page-name')`, 'its page', 8000); await settle(200);
            const page = await text();
            check(`${label}: its page offers Test, Reconnect, Edit and Remove from this list, and no Upgrade, Start, Stop or Uninstall`, /Remove from this list/.test(page) && !!(await ev(`${btn('Test')}`)) && !!(await ev(`${btn('Reconnect')}`)) && !(await ev(`!!${body}.querySelector('[data-action="ssh-upgrade"], [data-action="ssh-stop"], [data-action="ssh-start"], [data-action="ssh-remove"], [data-action="ssh-approvals"]')`)));
            check(`${label}: it says why, and that removing leaves Coral running`, /did not install Coral there/.test(page) && /leaves Coral running on build-box/.test(page) && /Connected over SSH/.test(page));
            await shot(`connect-5-page-${label}`);
            await ev(`window.__hub.servers = window.__hub.servers.filter(s => s.id !== 'ssh-build-box'); true`);
            await click(`document.getElementById('servers-back')`, 'back');

            // 4. Failures: each names what happened and offers its next step; the form keeps what was typed.
            const fails = [
                ['no_coral', 'No Coral on that port', /nothing answers on port 8420/, ['Try again', 'Set up over SSH instead', 'Change the port']],
                ['key_rejected', 'Key rejected', /did not accept that key/, ['Paste the key']],
                ['too_old', 'Too old to connect', /runs Coral 1\.9\.4, too old/, ['Try again', 'Set up over SSH instead']],
                ['already', 'Already in your list', /already in your list as studio \(by address\)/, ['Open studio']],
                ['ssh', 'SSH refused', /could not sign in to build-box over SSH/, ['Try again', 'Edit the host']],
                ['changed', 'The host key changed', /shows a different host key/, ['Forget the saved key', 'Stop']],
            ];
            for (const [kind, title, words, next] of fails) {
                await ev(`window.__hub.failure = ${JSON.stringify(['ssh', 'changed'].includes(kind) ? '' : kind)}; window.__hub.connectFails = ${JSON.stringify(['ssh', 'changed'].includes(kind) ? kind : '')}; window.__hub.keysKnown = true; true`);
                await click(`${body}.querySelector('[data-action="add"]')`, 'Add computer');
                await click(`${body}.querySelector('.ssh-choice[data-way="connect"]')`, 'Connect');
                await waitFor(`!!document.getElementById('ssh-connect-read-note')`, 'the form', 8000);
                await setValue('ssh-connect-picked', 'build-box'); await settle(80);
                await setValue('ssh-connect-label', 'build-box');
                await click(btn('Check and connect'), 'Check and connect');
                await waitFor(`!!document.querySelector('.ssh-connect-fail')`, `the ${kind} card`, 8000); await settle(150);
                const card = await ev(`document.querySelector('.ssh-connect-fail').textContent.replace(/\\s+/g, ' ')`);
                const buttons = await ev(`[...document.querySelectorAll('.ssh-connect-fail button')].map(b => b.textContent.trim())`);
                check(`${label}: ${kind}: "${title}", in plain words, with its next steps`, card.includes(title) && words.test(card) && JSON.stringify(buttons) === JSON.stringify(next) && await ev(`document.querySelector('.ssh-connect-fail').getAttribute('role') === 'alert'`), `${card.slice(0, 160)} | ${buttons.join(', ')}`);
                check(`${label}: ${kind}: nothing was saved`, (await ev(`window.__hub.saves`)) === 1);
                if (!mobile || kind === 'no_coral') { check(`${label}: ${kind}: the card fits the page`, await ev(noOverflow)); await shot(`connect-4-fail-${kind}-${label}`); }
                if (kind === 'key_rejected') {
                    await click(btn('Paste the key'), 'Paste the key');
                    check(`${label}: Paste the key opens the paste step with the key empty and focused`, await ev(`document.activeElement && document.activeElement.id === 'ssh-connect-key' && document.getElementById('ssh-connect-key').value === '' && document.getElementById('ssh-connect-key').type === 'password'`));
                }
                if (kind === 'no_coral') {
                    await click(btn('Change the port'), 'Change the port');
                    check(`${label}: Change the port goes back to the form at the port`, await ev(`document.activeElement && document.activeElement.id === 'ssh-connect-port'`));
                }
                if (kind === 'changed') {
                    await ev(`window.__hub.keysKnown = false; true`);
                    await click(btn('Forget the saved key'), 'Forget the saved key');
                    await waitFor(`!!document.getElementById('ssh-connect-keys-ok')`, 'the new host key to confirm', 8000);
                    check(`${label}: after forgetting, the key it has now is shown to confirm, beside the old one`, /Before \(forgotten\)/.test(await text()));
                }
                await click(`${body}.querySelector('.back-link')`, 'back to the choice');
                await click(`${body}.querySelector('.back-link')`, 'back to Computers');
                await waitFor(`!!${body}.querySelector('[data-action="add"]')`, 'the list', 8000);
            }
            await ev(`window.__hub.failure = ''; window.__hub.connectFails = ''; window.__hub.forgotten = false; true`);

            // 4b. The hub could not read the key (task #25919): the reason, then the paste field as the fallback; each reason in its own words
            const whys = [
                ['no_coral_found', /it found no Coral program there/],
                ['not_running_there', /Coral is not running on port 8420 there/],
                ['no_key_yet', /Coral there has not made an API key yet/],
                ['bad_output', /what it printed there was not an API key/],
                ['unsupported_os', /cannot read it on a Windows computer/],
                ['ssh_failed', /the command did not run over SSH/],
            ];
            for (const [why, words] of whys) {
                await ev(`window.__hub.failure = 'key_unreadable'; window.__hub.keyWhy = ${JSON.stringify(why)}; window.__hub.keysKnown = true; true`);
                await click(`${body}.querySelector('[data-action="add"]')`, 'Add computer');
                await click(`${body}.querySelector('.ssh-choice[data-way="connect"]')`, 'Connect');
                await waitFor(`!!document.getElementById('ssh-connect-read-note')`, 'the form', 8000);
                await setValue('ssh-connect-picked', 'build-box'); await settle(80);
                await click(btn('Check and connect'), 'Check and connect');
                await waitFor(`!!document.getElementById('ssh-connect-key')`, `the paste step (${why})`, 8000); await settle(150);
                const said = await ev(`document.getElementById('ssh-connect-paste-why').textContent.replace(/\\s+/g, ' ')`);
                check(`${label}: ${why}: says "Coral couldn't read the API key on that computer: <why>. Paste it from Settings > Remote access there."`, /^Coral couldn't read the API key on that computer: /.test(said) && words.test(said) && /Paste it from Settings > Remote access there\.$/.test(said), said);
                check(`${label}: ${why}: the paste field is a password field and is focused`, await ev(`document.activeElement && document.activeElement.id === 'ssh-connect-key' && document.getElementById('ssh-connect-key').type === 'password'`));
                if (why === 'no_coral_found') {
                    check(`${label}: the paste step fits the page`, await ev(noOverflow));
                    await shot(`connect-2b-paste-${label}`);
                    const before = await ev(`window.__hub.checks.length`);
                    await click(btn('Check with this key'), 'Check with this key');
                    check(`${label}: an empty paste says what is missing and sends nothing more`, /Paste that computer's API key/.test(await text()) && (await ev(`window.__hub.checks.length`)) === before);
                    await ev(`window.__hub.failure = ''; true`);
                    await setValue('ssh-connect-key', KEY);
                    await click(btn('Check with this key'), 'Check with this key');
                    await waitFor(`!!${btn('Connect')}`, 'the checks passed with the pasted key', 8000);
                    const sent = await ev(`window.__hub.checks.at(-1)`);
                    check(`${label}: the pasted key is sent to the check, once`, sent.key === KEY && (await ev(`window.__hub.checks.length`)) === before + 1, JSON.stringify(Object.keys(sent)));
                    check(`${label}: the page never shows the pasted key afterwards`, !(await ev(`document.body.innerHTML.includes(${JSON.stringify(KEY)})`)));
                    await click(btn('Cancel'), 'Cancel');
                } else {
                    await click(`${body}.querySelector('.back-link')`, 'back to the choice');
                    await click(`${body}.querySelector('.back-link')`, 'back to Computers');
                }
                await waitFor(`!!${body}.querySelector('[data-action="add"]')`, 'the list', 8000);
            }
            await ev(`window.__hub.failure = ''; window.__hub.keyWhy = ''; true`);

            // The other two ways still lead where they did.
            await click(`${body}.querySelector('[data-action="add"]')`, 'Add computer');
            await click(`${body}.querySelector('.ssh-choice[data-way="setup"]')`, 'Set up');
            await waitFor(`!!document.getElementById('ssh-host')`, 'the set-up form', 8000);
            check(`${label}: Set up Coral over SSH opens the set-up flow`, await ev(`!!document.querySelector('.ssh-setup:not(.ssh-connect)')`));
            await click(`${body}.querySelector('.back-link')`, 'back');
            await click(`${body}.querySelector('[data-action="add"]')`, 'Add computer');
            await click(`${body}.querySelector('.ssh-choice[data-way="address"]')`, 'Enter address');
            await waitFor(`!!document.querySelector('.shj-dialog') && document.querySelector('.shj-dialog').open`, 'the join dialog', 8000);
            check(`${label}: Enter address opens the join dialog alone, no page form behind it (task #25982)`, !(await ev(`!!document.getElementById('servers-url')`)));
            await ev(`document.querySelector('.shj-advanced').click(); true`);
            await waitFor(`!!document.getElementById('servers-url') && !document.querySelector('.shj-dialog')`, 'the address form', 8000);
            check(`${label}: Connect by address and key opens the address form (the join's Advanced)`, true);
            check(`${label}: every plan the page left was cancelled on the hub`, (await ev(`window.__hub.deletes`)) >= 1);
        }
    } catch (e) {
        check('the suite ran to its end', false, e && e.stack || String(e));
    }
    const failed = results.filter(r => !r).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
})();
