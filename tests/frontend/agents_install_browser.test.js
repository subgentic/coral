// The Agents page with no provider (task #24070, walk #24049 item M3, the Operator's approved mock v4): with none of Claude Code, Codex or Antigravity installed, the New agent / New team / New goal cards give way
// to one panel, "Install a Supported Provider": a closed row per provider that opens its own steps (the command with Copy, the sign-in line and the provider's own install page), Check again and More providers.
// It comes by itself with the cards' teams read, the cards come back once one is installed (Check again, or the window getting the focus back), a provider that is installed keeps the cards, and the phone's
// list puts the panel back after a redraw. The provider answers are this page's stubs. At 1280 and 390 px. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // this computer's providers, as the server would answer: none installed unless window.__cli names one
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { window.__cli = JSON.parse(sessionStorage.getItem('qa-cli') || '{}'); window.__checks = 0; const real = window.fetch; window.fetch = (u, o) => { const m = String(u).match(/\\/api\\/system\\/cli-check\\?type=(\\w+)/); if (!m) return real(u, o); window.__checks++;
            const found = !!window.__cli[m[1]], cmd = { claude: 'npm install -g @anthropic-ai/claude-code', codex: 'npm install -g @openai/codex', agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' }[m[1]] || '';
            const url = { claude: 'https://code.claude.com/docs/en/overview', codex: 'https://github.com/openai/codex', agy: 'https://antigravity.google' }[m[1]] || '';
            return Promise.resolve(new Response(JSON.stringify({ found, supported: true, install_command: cmd, install_url: url, signed_in: true }), { headers: { 'Content-Type': 'application/json' } })); }; })();` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const load = async cli => {
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
                await ev(`sessionStorage.setItem('qa-cli', ${JSON.stringify(JSON.stringify(cli))}); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`window.switchNavTab('agents'); T.state.liveSessions = []; T.render.renderLiveSessions([]); true`);
            };
            const panel = `document.querySelector('${mobile ? '.session-list .agents-install' : '#welcome-screen .agents-install'}')`; // one panel: the list on screen holds it
            const cards = mobile ? '.session-list li.empty-welcome .empty-launch' : '#welcome-screen .welcome-launch';
            const shownCards = () => ev(`[...document.querySelectorAll(${JSON.stringify(cards)})].filter(c => c.getClientRects().length).length`);

            // 1. nothing installed: the panel comes by itself, in the cards' place
            await load({});
            await waitFor(`!!${panel} && ${panel}.getClientRects().length > 0`, `${tag}: the install panel, by itself`, 15000);
            const p = await ev(`(() => { const b = ${panel}; return { title: b.querySelector('h2').textContent, line: b.querySelector('.agents-install-line').textContent, rows: [...b.querySelectorAll('.agents-install-toggle')].map(t => t.querySelector('.agents-install-name').textContent + '|' + t.getAttribute('aria-expanded') + '|' + t.querySelector('.agents-install-hint').textContent), open: [...b.querySelectorAll('.agents-install-steps')].filter(s => s.getClientRects().length).length, buttons: [...b.querySelectorAll('.agents-install-actions button')].map(x => x.textContent), inside: b.getBoundingClientRect().right <= innerWidth && b.getBoundingClientRect().left >= 0 }; })()`);
            check(p.title === 'Install a Supported Provider' && p.line === 'Choose from Claude, Codex, Antigravity, or more.', `${tag}: the panel's words: ${JSON.stringify(p)}`);
            check(p.rows.join() === 'Claude|false|Install steps,Codex|false|Install steps,Antigravity|false|Install steps' && p.open === 0, `${tag}: three closed rows, nothing open: ${JSON.stringify(p.rows)} open ${p.open}`);
            check(p.buttons.join() === 'Check again,More providers' && p.inside, `${tag}: Check again and More providers, inside the window: ${JSON.stringify(p)}`);
            check(await shownCards() === 0, `${tag}: the New agent / New team / New goal cards give way to it`);
            const touch = await ev(`[...${panel}.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => Math.round(b.getBoundingClientRect().height))`);
            if (mobile) check(touch.every(v => v >= 44), `${tag}: its controls are 44 px tall: ${touch}`);

            // 2. a row opens its own steps: the command with Copy, the sign-in line, the provider's own page; the others stay closed
            await ev(`${panel}.querySelector('.agents-install-toggle').click(); true`);
            const o = await ev(`(() => { const b = ${panel}, t = b.querySelector('.agents-install-toggle'), s = document.getElementById(t.getAttribute('aria-controls')), a = s.querySelector('a.agents-install-source'); return { exp: t.getAttribute('aria-expanded'), hint: t.querySelector('.agents-install-hint').textContent, shown: s.getClientRects().length > 0, text: s.innerText, href: a && a.href, target: a && a.target, rel: a && a.rel, others: [...b.querySelectorAll('.agents-install-steps')].filter(x => x !== s && x.getClientRects().length).length, fits: s.scrollWidth <= s.clientWidth + 1 }; })()`);
            check(o.exp === 'true' && o.hint === 'Hide steps' && o.shown && o.others === 0, `${tag}: Claude opens alone: ${JSON.stringify(o)}`);
            check(/^1\. Install it from the official Claude install page\s*(open_in_new)?\s+Or run this in a terminal:\s+npm install -g @anthropic-ai\/claude-code\s+Copy\s+npm needs Node\.js installed\.\s+2\. Run claude once and sign in\./.test(o.text), `${tag}: Claude's steps, its official install page first and the command second (task #25804): ${JSON.stringify(o.text)}`);
            check(o.href === 'https://code.claude.com/docs/en/overview' && o.target === '_blank' && /noopener/.test(o.rel), `${tag}: the link goes to Claude's own install page, in a new tab: ${JSON.stringify(o)}`);
            if(process.env.CORAL_SCREENSHOT_DIR){const fs=require('node:fs');fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/agents-install-${w}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
            check(o.fits, `${tag}: the open steps fit the panel (the command scrolls in its own box)`);
            await ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } }); ${panel}.querySelector('.agents-install-command .btn').click(); true`);
            await waitFor(`window.__copied === 'npm install -g @anthropic-ai/claude-code'`, `${tag}: Copy copies the command`, 3000);
            await ev(`${panel}.querySelectorAll('.agents-install-toggle')[2].click(); true`);
            const agy = await ev(`(() => { const s = document.getElementById('agents-install-agy'); return { text: s.innerText, href: s.querySelector('a').href }; })()`);
            check(/^1\. Install it from the official Antigravity install page\s*(open_in_new)?\s+Or run this in a terminal:\s+curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash[\s\S]*2\. Run agy once and sign in\./.test(agy.text) && agy.href === 'https://antigravity.google/', `${tag}: Antigravity's steps and page: ${JSON.stringify(agy)}`);
            await ev(`${panel}.querySelector('.agents-install-toggle').click(); true`);
            check(await ev(`${panel}.querySelector('.agents-install-toggle').getAttribute('aria-expanded') === 'false' && !document.getElementById('agents-install-claude').getClientRects().length`), `${tag}: Hide steps closes it`);

            // 3. the phone's list is drawn again: the panel is put back in its place
            if (mobile) {
                await ev(`T.render.renderLiveSessions([]); true`);
                await waitFor(`!!${panel} && ${panel}.getClientRects().length > 0`, `${tag}: the panel after the list is drawn again`, 5000);
                check(await shownCards() === 0, `${tag}: and the cards stay hidden after the redraw`);
            }

            // 3b. (task #25988, Windows walk #25956) New team with the panel already on the page: a plain line names what to install and the keyboard is on the first install choice; no wizard
            const launcher = mobile ? ['New', `document.getElementById('phone-fab')`, 'To start an agent or a team, install a provider first: Claude, Codex or Antigravity. Open its install steps, then Check again.']
                : ['New team', `document.querySelector('.sidebar-footer [data-arg="team"]')`, 'To start a team, install a provider first: Claude, Codex or Antigravity. Open its install steps, then Check again.'];
            await ev(`document.activeElement?.blur(); (${launcher[1]})?.click(); true`);
            await waitFor(`!!${panel}?.querySelector('.agents-install-need')?.textContent`, `${tag}: ${launcher[0]} says what to install`, 5000).catch(e => problems.push(e.message.slice(0, 200)));
            const said = await ev(`(() => { const n = ${panel}?.querySelector('.agents-install-need'), a = document.activeElement; return { text: n?.textContent, role: n?.getAttribute('role'), shown: !!n?.getClientRects().length, focus: a?.className || a?.tagName, focusName: a?.querySelector?.('.agents-install-name')?.textContent || '', wizard: (() => { const m = document.getElementById('launch-modal'); return !!m && getComputedStyle(m).display !== 'none'; })() }; })()`);
            check(said.text === launcher[2] && said.role === 'status' && said.shown, `${tag}: ${launcher[0]} shows the plain line: ${JSON.stringify(said)}`);
            check(said.focus === 'agents-install-toggle' && said.focusName === 'Claude', `${tag}: ${launcher[0]} puts the keyboard on the first install choice: ${JSON.stringify(said)}`);
            check(!said.wizard, `${tag}: ${launcher[0]} opens no wizard`);
            if (mobile) await ev(`document.getElementById('phone-fab-menu')?.setAttribute('hidden', ''); true`);

            // 4. installed in a terminal, then back to the window: the cards come back
            await ev(`window.__cli = { codex: true }; window.dispatchEvent(new Event('focus')); true`);
            await waitFor(`!${panel} && !document.body.classList.contains('no-provider')`, `${tag}: the panel goes on coming back to the window`, 5000);
            check(await shownCards() === 3, `${tag}: the three cards are back`);

            // 5. Check again: from none to one
            await load({});
            await waitFor(`!!${panel}`, `${tag}: the panel again`, 15000);
            await ev(`window.__cli = { agy: true }; [...${panel}.querySelectorAll('button')].find(b => b.textContent === 'Check again').click(); true`);
            await waitFor(`!${panel}`, `${tag}: Check again finds Antigravity and the panel goes`, 5000);

            // 6. one installed from the start: the cards, no panel, and the check asks only whether each is installed
            await load({ claude: true });
            await waitFor(`window.__checks >= 3`, `${tag}: the providers are asked`, 15000);
            await ev(`new Promise(r => setTimeout(() => r(true), 300))`); // sleep-ok: an answer that would draw the panel has time to arrive
            check(!(await ev(`!!${panel}`)) && (await shownCards()) === 3, `${tag}: Claude installed: the cards and no panel`);
            check(await ev(`window.__checks`) === 4, `${tag}: three questions and one sign-in question, of the one installed (task #24408): ${await ev('window.__checks')}`);
        }
    } finally {
        await client.close();
    }
    assert.deepEqual(problems, [], 'the Agents page with no provider:\n  ' + problems.join('\n  '));
    console.log('PASS agents_install: the panel replaces the cards with no provider, each row opens its own steps and page, and the cards come back once one is installed');
})().catch(e => { console.error(e); process.exit(1); });
