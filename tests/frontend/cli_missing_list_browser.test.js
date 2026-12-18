// The one message for a CLI found and not used (#12364; the dialog's list of missing CLIs moved to Settings in #15887, so only the banner and the server's wordings are drawn here).
// Was: the list of agents this computer cannot use yet in New agent (#12364, the operator's screenshot: names, statuses and actions in ragged columns, "Found but not used" one word a line, a technical paragraph).
// One row per CLI, three aligned columns (name, a status chip, one action); a CLI found and not used says why in one short line with the agent's name as a link, the steps behind Why?; nothing is clipped or
// broken word by word at 1280 and 390 px.
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const TMP = require('node:os').tmpdir(); // a folder that is there on every OS: /tmp is none on Windows (task #27603)
const { install: installNA, stubModels, stubCliChecks } = require('./helpers/new_agent');
const FIXTURE = require('./fixtures/cli_refusal_sentences.json').cases; // the server's sentences, one copy shared with the Go test (#12364)

const NOTE = (bin, type) => `Found but not used: ~/.local/bin/${bin} is in an agent's working folder: the agent "Security Reviewer" works in ~. Archive that agent (an asleep one counts too) or restart it in a project folder, then check again, so a launch refuses it. Install it somewhere else, or set its path in Settings > Providers (the setting cli_path_${type}).`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const settle = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the list settles over a frame or two
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNA(ev);
            await stubModels(ev); await stubCliChecks(ev, ['codex', 'opencode', 'hermes'], [], []);
            await ev(`(() => { const R = window.fetch; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/system/cli-check') { const t = url.searchParams.get('type'), note = { agy: ${JSON.stringify(NOTE('agy', 'agy'))}, pi: ${JSON.stringify(NOTE('pi', 'pi'))} }[t];
                    if (note) return Promise.resolve(new Response(JSON.stringify({ agent_type: t, found: false, status: 'missing', refused: "in an agent's working folder", install_note: note }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
            await ev(`window.__coralLive = null; (async () => { const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state; st.liveSessions = [{ session_id: 'sr1', name: 'coral-sr1', display_name: 'Security Reviewer', board_subscriber_id: 'Security Reviewer', agent_type: 'claude', server: 'local' }]; return true; })()`);
            await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="agent"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
            await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, at + 'the folder step', 8000);
            await ev(`(() => { const i = document.getElementById('launch-dir'); if (!i.value) { i.value = ${JSON.stringify(TMP)}; i.dispatchEvent(new Event('input', { bubbles: true })); } document.getElementById('launch-agent-next').click(); document.getElementById('launch-agent-next').click(); return true; })()`);
            await waitFor(`document.getElementById('launch-agent-pick') && document.getElementById('launch-agent-pick').dataset.probed === '1'`, at + 'the agent list', 10000);
            await settle(300);
            // every wording the server has (an agent's folder, a temporary folder, Coral's data folder, through the Hub, one never met) is drawn as one short line with a Why? fold
            const lines = await ev(`import((window.__coralStatic || '/static/') + 'cli_missing_list.js').then(m => ${JSON.stringify(FIXTURE.map(c => c.note))}.map(n => { const [line, det] = m.refusedBlock(n); return { line: line.textContent, fold: det.querySelector('summary').textContent, steps: det.querySelectorAll('li').length }; }))`);
            check(lines.length === FIXTURE.length && lines.every((l, i) => l.line === FIXTURE[i].line && l.fold === 'Why?' && l.steps >= 2), at + 'each of the server\'s wordings is one short line and a fold: ' + JSON.stringify(lines));
            // the single-CLI banner of the launch dialog says the same, in the same words (#12364: one message wherever a person meets it)
            await ev(`(() => { const sel = document.querySelector('#launch-agent-acf .acf-agent-type, #launch-step-agent select.acf-agent-type'); if (!sel) return false; if (![...sel.options].some(o => o.value === 'agy')) sel.append(new Option('Antigravity', 'agy')); sel.value = 'agy'; sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            // the CLI's own banner, in its slot under the provider: the setup check above it blocks too (Agy is not installed there) and is drawn when its own fetch answers, so the first [data-blocks-launch] in the step is either one (task #25518, as launch_dialog.js _cliBlock picks it, task #24819)
            const BANNER = `document.querySelector('#launch-step-agent #launch-cli-slot [data-blocks-launch]')`;
            await waitFor(`!!${BANNER}?.querySelector('.cli-refused-why .provider-why-line')`, at + 'the banner for a CLI found and not used', 10000).catch(e => check(false, at + e.message));
            const bn = await ev(`(() => { const b = ${BANNER}; if (!b) return null; return { line: (b.querySelector('.provider-why-line') || {}).textContent || '', agentLink: !!b.querySelector('.provider-why-line .agent-link'), fold: (b.querySelector('summary') || {}).textContent || '', paragraph: !!b.querySelector('.cli-install-note'), over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
            check(bn && /^Not used: ~\/\.local\/bin\/agy is inside Security Reviewer's working folder \(~\)\.$/.test(bn.line) && bn.agentLink && bn.fold === 'Why?' && !bn.paragraph && bn.over <= 0, at + 'the banner has the one short line, the agent link and Why?, not the paragraph: ' + JSON.stringify(bn));
            // a re-check from the cache (a late settings or server sync does one) keeps the banner whole: it was drawn as a status with no line, and the line a tick later (task #25518)
            await ev(`(async () => { const b = ${BANNER}, old = b.querySelector('.provider-why-line'), rc = window.__recheck = { old, gaps: 0, now: null }; new MutationObserver(() => { if (!b.querySelector('.provider-why-line')) rc.gaps++; }).observe(b, { childList: true, subtree: true });
                const m = await import((window.__coralStatic || '/static/') + 'cli_check.js'); m._checkAgentCLI('agy', b); rc.now = (b.querySelector('.provider-why-line') || {}).textContent || ''; return true; })()`);
            await waitFor(`(() => { const l = ${BANNER}?.querySelector('.provider-why-line'); return !!l && l !== window.__recheck.old; })()`, at + 'the banner drawn again after a re-check from the cache', 10000).catch(e => check(false, at + e.message));
            const again = await ev(`(() => { const b = ${BANNER}; if (!b || !window.__recheck) return null; return { now: window.__recheck.now, gaps: window.__recheck.gaps, line: (b.querySelector('.provider-why-line') || {}).textContent || '', fold: (b.querySelector('summary') || {}).textContent || '', blocks: b.dataset.blocksLaunch || '' }; })()`);
            check(!!again && again.now === bn?.line && again.gaps === 0 && again.line === bn?.line && again.fold === 'Why?' && again.blocks === '1', at + 'a re-check from the cache keeps the line and Why? at every moment (no draw without the line): ' + JSON.stringify(again));
            // the Setup check above the banner says the same: found and not used, never "not installed", which installing again would not fix (task #25524)
            await ev(`(() => { const i = document.getElementById('launch-dir'); i.value = ${JSON.stringify(TMP)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); // a folder that is there: the Setup check says nothing of the CLI for a folder it would create
            await waitFor(`[...document.querySelectorAll('#launch-step-agent .launch-where-item-fail .launch-where-item-title')].some(t => /found but not used/.test(t.textContent))`, at + 'the Setup check line for a CLI found and not used', 10000).catch(e => check(false, at + e.message));
            const sc = await ev(`(() => { const items = [...document.querySelectorAll('#launch-step-agent .launch-where-item')], it = items.find(i => /found but not used/.test(i.textContent)), step = document.getElementById('launch-step-agent');
                return { titles: items.map(i => (i.querySelector('.launch-where-item-title') || {}).textContent || ''), detail: it ? (it.querySelector('.launch-where-item-detail') || {}).textContent || '' : '', fixes: it ? [...it.querySelectorAll('.launch-where-fixes button')].map(b => b.textContent) : [],
                    why: (step.querySelector('.launch-where-why') || {}).textContent || '', notInstalled: /not installed/i.test(step.textContent), over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
            check(sc.titles.some(t => /^Agy is found but not used on /.test(t)) && sc.detail === "~/.local/bin/agy is inside Security Reviewer's working folder (~). Archive Security Reviewer or restart it in a project folder, or set the CLI's path in Settings > Providers, then check again."
                && sc.fixes.includes('Settings > Providers') && /archive Security Reviewer or restart it in a project folder, or set the path of Agy in Settings > Providers\.$/.test(sc.why) && !sc.notInstalled && sc.over <= 0, at + 'the Setup check says found but not used, in the banner\'s words, never not installed: ' + JSON.stringify(sc));
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`);
        }
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exitCode = 1; } else console.log('PASS the CLI refusal message: each wording is one short line and a Why? fold, in the banner too');
})().catch(e => { console.error(e); process.exitCode = 1; });
