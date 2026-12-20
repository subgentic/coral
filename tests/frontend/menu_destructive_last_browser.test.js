// What cannot be undone is a last group of its own in the agent row's menu and the team's menu (#10282, Mobile pass 20: Kill session sat under Move Down, Reset team and Stop agents at the foot, one slip from a thumb reaching
// for something else): a divider with at least 12 px above it, and only the last group's items after it (what cannot be undone, and Archive team just above Remove team, task #22387), ending with a danger item; at 1280 and 390. Their confirms already name what is lost (Kill session, Reset team, Stop agents, Delete team): asked of the
// real dialogs elsewhere (actions_sidebar). The agents are mocked (agent_view_harness), the menus are the real ones.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `window.__qaSeed = [{ name: 'dm-a', prefix: 'A', n: 2, sleeping: false, board_project: 'dm-team', session_id: 'dm-a-id' }, { name: 'dm-b', prefix: 'B', n: 2, sleeping: false, board_project: 'dm-team', session_id: 'dm-b-id' }];` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            let l = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await l;
            await install(); await coralReady(ev);
            await ev(`Promise.resolve(window._coralLoadLiveSessions()).then(() => true)`);
            if (!mobile) {
                await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-fold')`, `${w}: the team row`, 15000);
                await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            }
            if (mobile) await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await waitFor(`!!document.querySelector('.session-group-item [data-on-click="kebab-toggle"]')`, `${w}: a row menu button`, 15000);
            // every open menu: the danger group is last, separated, with room above it
            const check = async (what, open) => {
                await ev(open);
                const m = await ev(`(() => { const menu = [...document.querySelectorAll('.sidebar-kebab-menu, .overflow-menu, .menu')].filter(e => e.getClientRects().length && e.querySelector('.menu-item-danger')).pop(); if (!menu) return null;
                    const kids = [...menu.children].filter(k => !k.classList.contains('menu-help-text') && !k.classList.contains('menu-help-foot')); /* the help lines and footer (#15466) are not items */ const hr = kids.findIndex(k => k.classList.contains('overflow-menu-divider-danger')); const after = hr < 0 ? [] : kids.slice(hr + 1);
                    return { hr, gap: hr < 0 ? 0 : parseFloat(getComputedStyle(kids[hr]).marginTop), onlyDanger: after.length > 0 && after.every(k => k.classList.contains('menu-item-danger') || k.classList.contains('overflow-menu-danger')) /* the last group: what cannot be undone, and Archive team just above Remove team (task #22387, the Operator: an archived team comes back, so it is in the group, not red) */, n: kids.length, lastIsDanger: kids[kids.length - 1].classList.contains('menu-item-danger'), danger: kids.filter(k => k.classList.contains('menu-item-danger')).map(k => k.textContent.replace(/\\s+/g, ' ').trim()), tail: after.map(k => [k.textContent.replace(/\\s+/g, ' ').trim(), k.classList.contains('menu-item-danger')]) }; })()`);
                assert.ok(m, `${w}: ${what}: the menu is open`);
                assert.ok(m.hr >= 0, `${w}: ${what}: a separated danger group: ${JSON.stringify(m)}`);
                assert.ok(m.gap >= 12, `${w}: ${what}: at least 12 px above its divider (${m.gap})`);
                assert.ok(m.onlyDanger && m.lastIsDanger, `${w}: ${what}: only the last group comes after it, and it ends with a danger item: ${JSON.stringify(m)}`);
                return m;
            };
            const agent = await check('the agent row menu', `document.querySelector('.session-group-item [data-on-click="kebab-toggle"]').click(); true`);
            assert.ok(agent.danger.some(x => /Stop agent/.test(x)), `${w}: Stop agent is in it: ${JSON.stringify(agent.danger)}`);
            await shot(`menu-agent-${w}`);
            await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); true`);
            const team = await check('the team menu', `document.querySelector('.desktop-team-row [data-on-click="kebab-toggle"], .session-team-group [data-on-click="kebab-toggle"], .board-card-header [data-on-click="kebab-toggle"]').click(); true`);
            assert.ok(team.danger.some(x => /Stop agents/.test(x)), `${w}: Stop agents is in it: ${JSON.stringify(team.danger)}`);
            assert.deepEqual(team.tail.slice(-2), [['Archive team', false], ['Remove team', true]], `${w}: the team menu ends Archive team (in the last group, not a danger item), then Remove team (task #22387): ${JSON.stringify(team.tail)}`);
            await shot(`menu-team-${w}`);
        }
        console.log('\nPASS the destructive items are a separated last group with room above, in the agent and team menus');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
