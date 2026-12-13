// Task #23237 (the Operator-approved mock v5, task #23236): New team step 2 opens on one row of starting-team cards (Default team, Research and write-up, then More); the chosen card shows (accent border, ring, check,
// aria-pressed); Describe your team sits beside the heading (under it on a phone) and keeps the choice; the Orchestrator's run settings sit above the Workers'; the footer names the team and its starting team without
// the folder path and its Next is whole on screen (44 px high on a phone). 1280 and 390, light and dark. The dialog is the real one (helpers/new_team.js). Shots with CORAL_SCREENSHOT_DIR (CORAL_SHOT_TAG names them).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

const MORE = ['Coding team', 'Consumer research', 'Dungeon master', 'Overnight run', 'Builder and reviewer', 'Bug sweep', 'Docs and tests catch-up'];
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor), problems = [], tag = process.env.CORAL_SHOT_TAG || 'after';
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${tag}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 900, false, 'dark'], [1280, 900, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']]) {
            const at = `${w} px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await openNewTeam(ev, waitFor); await settle(400);
            await t.type('input', N.teamName, 'atlas'); await t.type('input', N.folder, '/work/payments-app');
            await t.click('button', N.next); await t.step(2); await settle(600);
            const read = () => ev(`(() => { const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, shown: e.getClientRects().length > 0 }; };
                const q = s => document.querySelector('#team-panel-members ' + s), cards = [...document.querySelectorAll('#team-template-tiles .team-card')], more = [...document.querySelectorAll('#team-more-grid .team-card')], pressed = [...document.querySelectorAll('.team-card[aria-pressed="true"]')];
                const cs = e => e ? getComputedStyle(e) : null, p = pressed[0], plain = cards.find(c => c.getAttribute('aria-pressed') === 'false'), accent = (() => { const x = document.createElement('i'); x.style.color = 'var(--accent)'; document.body.append(x); const c = getComputedStyle(x).color; x.remove(); return c; })();
                const recap = document.getElementById('team-recap'), next = document.getElementById('launch-team-next'), dlg = document.querySelector('#launch-modal .modal-content') || document.body, chain = []; for (let e = document.getElementById('team-template-tiles').parentElement; e && e !== dlg && chain.length < 14; e = e.parentElement) { const c = getComputedStyle(e); chain.push((e.id || e.className || e.tagName).toString().split(' ')[0] + ' L' + Math.round(e.getBoundingClientRect().left) + ' pl' + c.paddingLeft + ' ml' + c.marginLeft + ' R' + Math.round(e.getBoundingClientRect().right) + ' pr' + c.paddingRight); }
                return { cards: cards.map(c => ({ name: c.querySelector('strong')?.textContent, pressed: c.getAttribute('aria-pressed'), check: c.querySelector('.team-card-check')?.textContent, ...R(c), roles: c.querySelector('.team-card-roles')?.textContent })),
                    moreBtn: R(document.getElementById('team-more-toggle')), moreOpen: document.getElementById('team-more-toggle')?.getAttribute('aria-expanded'), moreCards: more.map(c => ({ name: c.querySelector('strong')?.textContent, ...R(c) })),
                    sel: p ? { border: cs(p).borderTopColor, shadow: cs(p).boxShadow, bg: cs(p).backgroundColor, accent, plainBg: plain ? cs(plain).backgroundColor : null, plainBorder: plain ? cs(plain).borderTopColor : null } : null,
                    head: R(q('.team-pick-sub')), sub: R(q('.team-pick-sub')), describe: R(document.getElementById('team-describe')), picks: R(document.getElementById('team-template-tiles')),
                    orch: R(document.getElementById('team-runs-orch')), workers: R(document.getElementById('team-runs-workers')),
                    recap: recap ? { text: recap.textContent, ...R(recap) } : null, next: R(next), back: R(document.getElementById('launch-team-back')), dlg: R(dlg), chain, vw: innerWidth, members: document.querySelectorAll('#team-agents-list .team-agent-row').length }; })()`);
            await shot(`team-step2-${w}-${theme}`);
            const a = await read();
            // one row to start: Default team and Research and write-up, then More
            if (a.cards.map(c => c.name).join() !== 'Default team,Research and write-up') { problems.push(at + 'the first row holds Default team and Research and write-up: ' + JSON.stringify(a.cards.map(c => c.name))); continue; }
            if (!a.moreBtn?.shown || a.moreOpen !== 'false' || a.moreCards.some(c => c.shown)) problems.push(at + 'More is a button and the other templates are hidden until it opens');
            if (Math.abs(a.cards[0].t - a.cards[1].t) > 2 || a.moreBtn.l < a.cards[1].r - 1) problems.push(at + 'the two cards and More are one row');
            if (a.cards[0].pressed !== 'true' || a.cards[1].pressed !== 'false') problems.push(at + 'Default team is the chosen card on open: ' + JSON.stringify(a.cards.map(c => c.pressed)));
            if (a.cards[0].check !== '✓' || a.cards[1].check) problems.push(at + 'only the chosen card has the check: ' + JSON.stringify(a.cards.map(c => c.check)));
            if (!a.sel || a.sel.border !== a.sel.accent || a.sel.shadow === 'none' || a.sel.bg === a.sel.plainBg || a.sel.plainBorder === a.sel.accent) problems.push(at + 'the chosen card has the accent border, an inset ring and a tinted background: ' + JSON.stringify(a.sel));
            if (!/^3 members/.test(a.cards[0].roles || '') || !/Orchestrator/.test(a.cards[0].roles)) problems.push(at + 'the card says its member count and roles: ' + a.cards[0].roles);
            // the approved geometry (mock v5): a 1120 px step at 1280 with 24 px gutters; at 390 the picker spans x 12-378; the two cards end on one line
            if (!mobile && (Math.abs(a.dlg.w - 1120) > 2 || Math.abs(a.picks.l - a.dlg.l - 24) > 2 || a.dlg.r - a.picks.r < 22 || a.dlg.r - a.picks.r > 40)) problems.push(at + 'the step is 1120 wide with 24 px gutters: ' + JSON.stringify({ dlg: a.dlg, picks: a.picks }));
            if (mobile && (Math.abs(a.picks.l - 12) > 1 || Math.abs(a.picks.r - 378) > 1)) problems.push(at + 'the picker spans x 12 to 378: ' + JSON.stringify(a.picks) + ' dlg ' + JSON.stringify(a.dlg) + ' ' + a.chain.join(' | '));
            if (Math.abs(a.cards[0].b - a.cards[1].b) > 1) problems.push(at + 'the two cards end on one line: ' + JSON.stringify(a.cards.map(c => [c.t, c.b])));
            // Describe your team: beside the heading (under it on a phone)
            if (mobile ? !(a.describe.t >= a.sub.b - 1 && a.describe.h >= 43) : !(a.describe.l > a.head.r && a.describe.t < a.head.b && a.describe.r <= a.dlg.r)) problems.push(at + 'Describe your team is ' + (mobile ? 'under the heading, 44 px high' : 'beside the heading, at the right') + ': ' + JSON.stringify({ describe: a.describe, head: a.head }));
            // the Orchestrator's run settings are above the Workers'
            if (!(a.orch.t < a.workers.t)) problems.push(at + 'the Orchestrator row is above the Workers row: ' + JSON.stringify([a.orch.t, a.workers.t]));
            // the footer: the team and its starting team, no folder path; Next whole on screen
            if (!/atlas · 3 members/.test(a.recap?.text || '') || !/Default team/.test(a.recap?.text || '') || /\/work\/payments-app/.test(a.recap?.text || '')) problems.push(at + 'the footer says "atlas · 3 members" and "Default team", not the folder path: ' + JSON.stringify(a.recap?.text));
            if (a.next.r > a.vw + 0.5 || a.next.l < 0 || a.next.r > a.dlg.r + 0.5 || a.next.b > a.dlg.b + 0.5) problems.push(at + 'Next is whole on screen: ' + JSON.stringify({ next: a.next, dlg: a.dlg, vw: a.vw }));
            if (mobile && (a.next.h < 43.5 || a.back.shown || a.recap.shown || a.next.w < 300)) problems.push(at + 'on a phone the footer is one 44 px Next across the bar, with no Back and no summary line (the header arrow goes back, task #26287): ' + JSON.stringify({ next: a.next, back: a.back, recap: a.recap }));
            // More opens the other seven (three across at 1280, one under the other at 390); choosing one moves the choice, the roster and the footer together
            await ev(`document.getElementById('team-more-toggle').click(); true`); await settle(300);
            const b = await read();
            if (b.moreCards.map(c => c.name).join() !== MORE.join()) { problems.push(at + 'More lists the other templates in sentence case: ' + JSON.stringify(b.moreCards.map(c => c.name))); continue; }
            if (b.moreOpen !== 'true' || b.moreCards.some(c => !c.shown)) problems.push(at + 'More opens the other templates');
            const x = b.moreCards; if (mobile ? !x.every((c, i) => i === 0 || c.t >= x[i - 1].b - 1) : !(Math.abs(x[0].t - x[2].t) < 2 && x[3].t > x[0].b - 1)) problems.push(at + 'the other templates are ' + (mobile ? 'one under the other' : 'three across'));
            await shot(`team-step2-more-${w}-${theme}`);
            await ev(`document.querySelectorAll('#team-more-grid .team-card')[0].click(); true`); await settle(600);
            const c = await read();
            if (c.cards.some(k => k.pressed !== 'false') || c.moreCards.length !== 7) problems.push(at + 'choosing Coding team leaves the first row unpressed');
            const pressed = await ev(`[...document.querySelectorAll('.team-card[aria-pressed="true"]')].map(e => e.querySelector('strong').textContent)`);
            if (pressed.join() !== 'Coding team') problems.push(at + 'only Coding team is chosen: ' + pressed);
            if (c.members < 5 || !new RegExp(`atlas · ${c.members} members`).test(c.recap.text) || !/Coding team/.test(c.recap.text)) problems.push(at + 'the roster and the footer follow the choice: ' + c.members + ' ' + c.recap.text);
            // Describe your team opens its box, focuses the field and keeps the choice
            await ev(`document.getElementById('team-describe').click(); true`); await settle(400);
            const d = await ev(`({ focus: document.activeElement?.id, open: document.getElementById('team-wizard-panel').hidden === false, kept: [...document.querySelectorAll('.team-card[aria-pressed="true"]')].map(e => e.querySelector('strong').textContent).join() })`);
            if (d.focus !== 'team-wizard-directive' || !d.open || d.kept !== 'Coding team') problems.push(at + 'Describe your team opens its box, focuses the field and keeps the chosen template: ' + JSON.stringify(d));
            await shot(`team-step2-describe-${w}-${theme}`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'New team template picker:\n  ' + problems.join('\n  '));
    console.log('PASS New team step 2: one row of starting-team cards with More, a visible choice, Describe beside the heading, the Orchestrator above the Workers, a footer with no path');
})().catch(e => { console.error(e); process.exit(1); });
