// The Agents page with a provider that is installed but signed out (task #24408, beta re-walk #24155 M3 on v2.1.29): Claude Code installed and signed out could not run, yet the page offered New agent / New
// team / New goal and launches failed. When every installed provider says it is signed out, the cards give way to one panel, "Sign In to a Provider", with the Providers page's words for each ("Not signed in",
// Sign in to Claude Code, Check again) and Set up another provider; Check again that finds it signed in brings the cards back. One signed-in provider, or Antigravity (no sign-in status to ask), keeps the
// cards. The provider answers are this page's stubs (no real CLI, sign-in or browser). At 1280 and 390 px. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const shot = require('./helpers/scene_shots')(Page, 'agents-signin');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // window.__cli: installed providers; window.__in: whether each says it is signed in (the signin=1 question)
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const st = JSON.parse(sessionStorage.getItem('qa-cli') || '{}'); window.__cli = st.cli || {}; window.__in = st.in || {}; const real = window.fetch;
            window.fetch = (u, o) => { const m = String(u).match(/\\/api\\/system\\/cli-check\\?type=(\\w+)/); if (!m) return real(u, o);
                const found = !!window.__cli[m[1]], signin = /[?&]signin=1/.test(String(u));
                return Promise.resolve(new Response(JSON.stringify({ found, supported: true, install_command: 'npm i', install_url: 'https://example.invalid', ...(signin && found ? { signed_in: window.__in[m[1]] !== false } : {}) }), { headers: { 'Content-Type': 'application/json' } })); }; })();` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const load = async st => {
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
                await ev(`sessionStorage.setItem('qa-cli', ${JSON.stringify(JSON.stringify(st))}); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`window.switchNavTab('agents'); T.state.liveSessions = []; T.render.renderLiveSessions([]); true`);
            };
            const panel = `document.querySelector('${mobile ? '.session-list .agents-install' : '#welcome-screen .agents-install'}')`;
            const cards = mobile ? '.session-list li.empty-welcome .empty-launch' : '#welcome-screen .welcome-launch';
            const shownCards = () => ev(`[...document.querySelectorAll(${JSON.stringify(cards)})].filter(c => c.getClientRects().length).length`);

            // 1. Claude Code installed, signed out: the sign-in panel in the cards' place, no New cards
            await load({ cli: { claude: true }, in: { claude: false } });
            await waitFor(`!!${panel} && ${panel}.getClientRects().length > 0 && !!${panel}.querySelector('.provider-signout')`, `${tag}: the sign-in panel, by itself`, 15000).catch(e => problems.push(e.message.slice(0, 200)));
            await shot(`signed-out-${w}`);
            const p = await ev(`(() => { const b = ${panel}; if (!b) return null; return { title: b.querySelector('h2')?.textContent, rows: [...b.querySelectorAll('.agents-signin-head')].map(r => r.textContent), lead: b.querySelector('.provider-signout-lead')?.textContent || '',
                buttons: [...b.querySelectorAll('button')].filter(x => x.getClientRects().length).map(x => x.textContent), touch: [...b.querySelectorAll('button')].filter(x => x.getClientRects().length).map(x => Math.round(x.getBoundingClientRect().height)),
                inside: b.getBoundingClientRect().right <= innerWidth + 1 }; })()`);
            check(p && p.title === 'Sign In to a Provider', `${tag}: the panel says Sign In to a Provider: ${JSON.stringify(p)}`);
            check(p && p.rows.join() === 'Claude CodeNot signed in' && /Claude Code is installed but not signed in/.test(p.lead), `${tag}: one row, Claude Code, Not signed in, the Providers page's words: ${JSON.stringify(p)}`);
            check(p && p.buttons.join() === 'Sign in to Claude Code,Check again,Set up another provider' && p.inside, `${tag}: Sign in to Claude Code, Check again, Set up another provider: ${JSON.stringify(p)}`);
            if (mobile && p) check(p.touch.every(v => v >= 44), `${tag}: its controls are 44 px tall: ${p.touch}`);
            check(await shownCards() === 0, `${tag}: no New agent / New team / New goal while nothing can run`);

            // 2. signed in in the terminal, then Check again: the cards come back
            await ev(`window.__in = { claude: true }; [...(${panel}?.querySelectorAll('button') || [])].find(b => b.textContent === 'Check again')?.click(); true`);
            await waitFor(`!${panel} && !document.body.classList.contains('no-provider')`, `${tag}: Check again finds it signed in and the panel goes`, 5000).catch(e => problems.push(e.message.slice(0, 200)));
            check(await shownCards() === 3, `${tag}: the three cards are back`);

            // 3. one signed out, another signed in: the cards
            await load({ cli: { claude: true, codex: true }, in: { claude: false } });
            await waitFor(`!!document.querySelector(${JSON.stringify(cards)})`, `${tag}: the cards`, 15000);
            await ev(`new Promise(r => setTimeout(() => r(true), 400))`); // sleep-ok: an answer that would draw the panel has time to arrive
            check(!(await ev(`!!${panel}`)) && (await shownCards()) === 3, `${tag}: Codex signed in: the cards and no panel`);

            // 4. Antigravity installed (no sign-in status), Claude signed out: the cards
            await load({ cli: { claude: true, agy: true }, in: { claude: false } });
            await waitFor(`!!document.querySelector(${JSON.stringify(cards)})`, `${tag}: the cards`, 15000);
            await ev(`new Promise(r => setTimeout(() => r(true), 400))`); // sleep-ok: as above
            check(!(await ev(`!!${panel}`)) && (await shownCards()) === 3, `${tag}: Antigravity installed: the cards and no panel`);
        }
    } finally {
        await client.close();
    }
    assert.deepEqual(problems, [], 'the Agents page with a signed-out provider:\n  ' + problems.join('\n  '));
    console.log('PASS agents_signin: a signed-out provider gives the sign-in panel in place of New agent/team/goal at 1280 and 390, Check again brings the cards back, a signed-in or status-less provider keeps them');
})().catch(e => { console.error(e); process.exit(1); });
