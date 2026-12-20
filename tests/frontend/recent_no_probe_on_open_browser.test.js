// Task #28237 (from #28191, "the folder-access prompt pops 4-5 times"): opening New agent or New team listed every Recent folder at once (pruneMissingRecents), so ~/Desktop and other protected
// folders were read before the person clicked anything, and macOS asked for access early, several times on an unsigned build. Now opening a dialog lists no Recent folder; only the folder the
// person picks is asked about, and when it is gone it leaves Recent (#11336 item 9 still holds), and a field left empty gets the dialog's own folder. The isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNA, openNewAgent, stubModels, scenarios } = require('./helpers/new_agent');
const { install: installNT, openNewTeam } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const EXISTS = require('node:os').tmpdir(); // a folder this machine has, and so the server beside it
const GONE = '/no-such-folder-for-coral-28237', GONE2 = '/another/missing/28237';

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    const S = scenarios();
    const ST = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // A fresh page whose browser holds these Recent folders, with every folder list the page sends written down.
        const fresh = async recents => {
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { window.__lists = []; const R = window.fetch; window.fetch = (u, o) => { const p = new URL(String(u), location.href); if (p.pathname === '/api/filesystem/list') window.__lists.push(p.searchParams.get('path')); return R(u, o); }; return true; })()`);
            await ev(`import(${ST} + 'browser.js').then(m => { for (const k of Object.keys(localStorage)) if (k.includes('coral-recent-dirs')) localStorage.removeItem(k); for (const d of ${JSON.stringify(recents)}) m.recordRecentDir(d); return true; })`);
        };
        // One answer from the server after the dialog is drawn: a list the dialog started while opening has been sent by then.
        const settled = () => ev(`fetch('/api/health', { cache: 'no-store' }).then(() => true, () => true)`);
        const recentLists = () => ev(`window.__lists.filter(p => ${JSON.stringify([GONE, GONE2, EXISTS])}.includes(p))`);
        const stored = () => ev(`Object.keys(localStorage).filter(k => k.includes('coral-recent-dirs')).flatMap(k => JSON.parse(localStorage.getItem(k) || '[]'))`);

        await S.run('opening New agent lists no Recent folder', async () => {
            await fresh([GONE2, EXISTS, GONE]); await installNA(ev); await stubModels(ev); await openNewAgent(ev, waitFor);
            await waitFor(`document.querySelectorAll('#launch-dir-recents button').length === 3`, 'the three Recent buttons', 8000);
            await settled();
            assert.deepEqual(await recentLists(), [], 'no folder list for a Recent folder when the dialog opens');
            assert.deepEqual((await stored()).sort(), [EXISTS, GONE, GONE2].sort(), 'and the Recent folders are all still kept');
        });
        await S.run('picking a Recent folder that is gone drops it and empties the field; one that exists is kept', async () => {
            await ev(`document.querySelector('#launch-dir-recents button[data-dir=${JSON.stringify(JSON.stringify(GONE))}]').click(); true`);
            await waitFor(`!document.querySelector('#launch-dir-recents button[data-dir=${JSON.stringify(JSON.stringify(GONE))}]')`, 'the gone folder leaves Recent', 8000);
            assert.deepEqual(await recentLists(), [GONE], 'only the picked folder was asked about');
            assert.ok(!(await stored()).includes(GONE), 'and it is no longer stored');
            assert.notEqual(await ev(`document.getElementById('launch-dir').value`), GONE, 'the field does not keep a folder that is gone');
            await ev(`document.querySelector('#launch-dir-recents button[data-dir=${JSON.stringify(JSON.stringify(EXISTS))}]').click(); true`);
            await waitFor(`window.__lists.includes(${JSON.stringify(EXISTS)})`, 'the picked folder is asked about', 8000);
            await settled();
            assert.equal(await ev(`document.getElementById('launch-dir').value`), EXISTS, 'a folder that exists stays in the field');
            assert.ok((await stored()).includes(EXISTS), 'and in Recent');
        });
        await S.run('opening New team and its Choose a folder window lists no Recent folder', async () => {
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`);
            await fresh([EXISTS, GONE]); await installNT(ev); await openNewTeam(ev, waitFor);
            await waitFor(`!!document.getElementById('btn-browse-team') && document.getElementById('btn-browse-team').getClientRects().length > 0`, 'step 1 with Browse', 8000);
            await settled();
            assert.deepEqual(await recentLists(), [], 'no folder list for a Recent folder when New team opens');
            await ev(`document.getElementById('btn-browse-team').click(); true`);
            await waitFor(`document.querySelectorAll('#dir-browser-team .dir-browser-recent').length === 2`, 'the Recent folders in the window', 8000);
            await settled();
            assert.deepEqual(await recentLists(), [], 'nor when the window opens');
        });
        await S.run('New team: a gone Recent folder picked in the window leaves Recent, and the empty field gets a new folder', async () => {
            await ev(`(() => { const i = document.getElementById('launch-team-dir'); i.value = ''; return true; })()`);
            await ev(`document.querySelector('#dir-browser-team .dir-browser-recent[data-dir=${JSON.stringify(JSON.stringify(GONE))}]').click(); true`);
            await waitFor(`!document.querySelector('#dir-browser-team .dir-browser-recent[data-dir=${JSON.stringify(JSON.stringify(GONE))}]')`, 'the gone folder leaves the window', 8000);
            assert.ok(!(await stored()).includes(GONE), 'and is no longer stored');
            assert.ok((await stored()).includes(EXISTS), 'the one that exists is kept');
            const v = await ev(`document.getElementById('launch-team-dir').value`);
            assert.notEqual(v, GONE, 'the field never holds the gone folder: ' + v);
        });
        await S.run('another computer is never asked', async () => {
            const r = await ev(`import(${ST} + 'browser.js').then(async m => { m.recordRecentDir(${JSON.stringify(GONE)}, 'box-b'); return m.dropRecentIfGone(${JSON.stringify(GONE)}, 'box-b'); })`);
            assert.equal(r, false, 'a Recent folder of another computer is kept');
        });
        S.finish();
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
