// Analytics has one Period for every tab, with a Custom range (task #24395, the Operator's ask: "a custom range for the visualizations ... that should persist across all the pages").
// At 1280 and at 390: Custom range is picked on the Overview (From ten days back, To today, as it starts), the range line says it in words, the Overview's reads carry from and to;
// then the Tasks tab opens with the same range (its read carries the same from and to, and it has no Period of its own), and after a reload the page bar still holds the range and the
// tab's read still carries it. Real reads against the isolated dev server; a script before the page records the URLs it asks for.
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const RECORD = `(() => { const R = window.fetch.bind(window); window.__urls = []; window.fetch = (u, o) => { try { window.__urls.push(String(u && u.url || u)); } catch {} return R(u, o); }; })();`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    const open = key => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView(${JSON.stringify(key)}); return true; })()`);
    const urls = re => ev(`window.__urls.filter(u => ${re}.test(u))`);
    const params = u => Object.fromEntries(new URL(u, BASE).searchParams);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: RECORD });
        for (const [tag, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await run(`${tag}: a Custom range picked on the Overview holds on another tab and after a reload, and every read carries it`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await ev(`localStorage.removeItem('coral-analytics-period'); localStorage.removeItem('coral-analytics-team'); true`);
                await ev(`window.switchNavTab('tokens'); true`);
                await waitFor(`document.getElementById('cost-time-range') && document.getElementById('cost-time-range').getClientRects().length > 0`, `${tag}: the page bar`, 15000);
                await open('overview');
                const options = await ev(`[...document.getElementById('cost-time-range').options].map(o => o.textContent.trim())`);
                assert.deepEqual(options, ['Last 24 hours', 'Last 7 days', 'Last 14 days', 'Last 30 days', 'Last 90 days', 'Custom range'], `${tag}: the Period's choices`);

                // Custom range: the two days appear, To is today; From ten days back makes the range
                await ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = 'custom'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!document.getElementById('cost-custom-range').hidden && document.getElementById('cost-from').getClientRects().length > 0`, `${tag}: From and To are shown`, 5000);
                const days = await ev(`(() => { const p = n => String(n).padStart(2, '0'), d = x => x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate()), t = new Date(), f = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 9); return { today: d(t), from: d(f) }; })()`);
                assert.equal(await ev(`document.getElementById('cost-to').value`), days.today, `${tag}: To starts at today`);
                assert.equal(await ev(`document.getElementById('cost-to').max`), days.today, `${tag}: no day after today`);
                await ev(`window.__urls.length = 0; (() => { const f = document.getElementById('cost-from'); f.value = ${JSON.stringify(days.from)}; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                const word = s => `${MONTHS[+s.slice(5, 7) - 1]} ${+s.slice(8, 10)}`, words = days.from.slice(0, 4) === days.today.slice(0, 4) ? `${word(days.from)} to ${word(days.today)}` : null;
                await waitFor(`document.getElementById('cost-range-text').textContent !== 'Last 24 hours' && document.getElementById('cost-range-text').textContent !== 'Custom range'`, `${tag}: the range line changed`, 8000);
                const said = await ev(`document.getElementById('cost-range-text').textContent`);
                if (words) assert.equal(said, words, `${tag}: the range in words`); else assert.match(said, / to /);
                await waitFor(`window.__urls.some(u => /\\/api\\/token-usage\\/summary\\?/.test(u) && /[?&]from=/.test(u) && /[?&]to=/.test(u))`, `${tag}: the Overview's summary read carries from and to`, 8000);
                const sum = params((await urls('/\\/api\\/token-usage\\/summary\\?(.*&)?from=/')).at(-1)); // the range's summary (Today and This month beside Total cost read their own since)
                assert.match(sum.from, new RegExp('^' + days.from + 'T00:00:00[+-]\\d{2}:\\d{2}$'), `${tag}: from is the first day's local midnight: ${sum.from}`);
                assert.ok(Date.parse(sum.to) - Date.parse(sum.from) === 10 * 86400000 || Math.abs(Date.parse(sum.to) - Date.parse(sum.from) - 10 * 86400000) <= 3600000, `${tag}: to is the midnight after today (ten days, an offset change allowed): ${sum.to}`);
                assert.equal(await ev(`JSON.parse(localStorage.getItem('coral-analytics-period')).key`), 'custom', `${tag}: the range is kept in this browser`);

                // another tab: the same range, its read carries it, and no Period of its own
                await ev(`window.__urls.length = 0; true`);
                await open('tasks');
                await waitFor(`window.__urls.some(u => /\\/api\\/analytics\\/tasks\\?/.test(u))`, `${tag}: the Tasks tab reads`, 10000);
                const tq = params((await urls('/\\/api\\/analytics\\/tasks\\?/')).at(-1));
                assert.deepEqual([tq.from, tq.to, tq.range], [sum.from, sum.to, undefined], `${tag}: the tab's read is the Overview's range`);
                assert.equal(await ev(`document.getElementById('cost-range-text').textContent`), said, `${tag}: the range line on the tab`);
                assert.equal(await ev(`[...document.querySelectorAll('#cost-tasks select')].some(s => /^(period|team)$/i.test(s.getAttribute('aria-label') || ''))`), false, `${tag}: the tab has no Period or Team of its own`);
                const exportShown = mobile ? `(m => !!m && m.getClientRects().length > 0 && !!document.querySelector('#cost-phone-menu [data-cost-menu="export"]'))(document.querySelector('#cost-dashboard-view .cost-phone-more'))` : `getComputedStyle(document.getElementById('cost-export')).display !== 'none' && document.getElementById('cost-export').getClientRects().length > 0`;
                assert.equal(await ev(exportShown), true, mobile ? `${tag}: Export CSV is in the header's ⋯ on the tab too (task #26251)` : `${tag}: Export CSV is in the bar on the tab too`);

                await open('usage'); // a tab that once had its own Period: the page bar's is shown there now, with the range line
                await waitFor(`window.__urls.some(u => /\\/api\\/token-usage\\/timeseries\\?.*&until=/.test(u))`, `${tag}: Usage reads the range`, 10000);
                assert.deepEqual(await ev(`['cost-time-range', 'cost-range-line', 'cost-team', 'cost-export'].map(id => { const e = document.getElementById(id), c = e.dataset.teamPicker ? e.nextElementSibling : e; return c.getClientRects().length > 0 && getComputedStyle(c).visibility !== 'hidden'; })`), [true, true, true, !mobile], mobile ? `${tag}: Usage shows the page bar's Period, Team and the range line (Export CSV is in the ⋯, task #26251)` : `${tag}: Usage shows the page bar's Period, Team, Export CSV and the range line`);
                if (mobile) assert.equal(await ev(exportShown), true, `${tag}: Usage keeps Export CSV in the header's ⋯`);
                assert.equal(await ev(`document.querySelectorAll('#cost-usage select[aria-label="Period"], #cost-usage select[aria-label="Team"]').length`), 0, `${tag}: and no Period or Team of its own`);

                // a reload: the page bar still holds the range, and every read carries it
                await Page.reload(); await Page.loadEventFired(); await install(); await coralReady(ev);
                await waitFor(`document.getElementById('cost-time-range') && document.getElementById('cost-time-range').value === 'custom'`, `${tag}: after a reload the Period is still Custom range`, 15000);
                await waitFor(`window.__urls.some(u => /\\/api\\/token-usage\\/summary\\?(.*&)?from=/.test(u))`, `${tag}: the page's reads after the reload carry the range`, 15000);
                const after = params((await urls('/\\/api\\/token-usage\\/summary\\?(.*&)?from=/')).at(-1));
                assert.deepEqual([after.from, after.to], [sum.from, sum.to], `${tag}: the summary after the reload is the same range`);
                assert.deepEqual(await ev(`[document.getElementById('cost-from').value, document.getElementById('cost-to').value, !document.getElementById('cost-custom-range').hidden]`), [days.from, days.today, true], `${tag}: From and To are kept`);
                assert.equal(await ev(`document.getElementById('cost-range-text').textContent`), said, `${tag}: the range line after the reload`);
                await ev(`window.__urls.length = 0; true`);
                await open('tasks');
                await waitFor(`window.__urls.some(u => /\\/api\\/analytics\\/tasks\\?/.test(u))`, `${tag}: the tab reads after the reload`, 10000);
                const rq = params((await urls('/\\/api\\/analytics\\/tasks\\?/')).at(-1));
                assert.deepEqual([rq.from, rq.to], [sum.from, sum.to], `${tag}: the tab's read after the reload carries the same range`);
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
