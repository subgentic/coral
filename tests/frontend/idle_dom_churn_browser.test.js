// Task #26982 (the v2.1.48 scroll walk, SHOULD 4): a page nobody touches writes to the DOM only what changed. The records of a MutationObserver are counted while a message a second arrives:
// the agent page's Board panel (60 posts with a glossary word in each: every row was unmarked and marked again on every post), the Needs you rows while the computers' list is read again, and the
// team page's More menu and status. A row already drawn keeps its nodes, a new post is drawn with its word marked, and a changed row and a word's new meaning are still drawn. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'churn-' + Date.now().toString(36), problems = [];
    const check = (ok, what) => { console.log(`${ok ? 'ok' : 'FAIL'}  ${what}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    const post = i => api(`/api/board/${B}/messages`, { subscriber_id: 'Writer', content: `Post ${i}: the next slice is ready for the gate.` });
    /** Counts the records under `sel` from here to counted(): all of them, and what they were. */
    const count = sel => ev(`(() => { const by = {}; let n = 0; const eat = rs => { for (const r of rs) { n++; const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; const k = r.type + ' ' + (t ? t.tagName + '.' + String(t.className).split(' ')[0] : '?') + ' ' + (r.attributeName || ''); by[k] = (by[k] || 0) + 1; } };
        const o = new MutationObserver(eat); o.observe(document.querySelector(${JSON.stringify(sel)}), { childList: true, subtree: true, attributes: true, characterData: true });
        window.__counted = () => { eat(o.takeRecords()); o.disconnect(); return { n, by: Object.fromEntries(Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 6)) }; }; return true; })()`);
    const counted = () => ev(`window.__counted()`);
    // Offscreen marks are scheduled: visit each row before taking an idle/node-retention snapshot.
    const visit = async selector => {
        // Scrolling the Board can append an older page; include those rows too.
        for (let i = 0; i < await ev(`document.querySelectorAll(${JSON.stringify(selector)}).length`); i++) {
            await ev(`document.querySelectorAll(${JSON.stringify(selector)})[${i}].scrollIntoView({block:'center'}); true`);
            await waitFor(`!!document.querySelectorAll(${JSON.stringify(selector)})[${i}].querySelector('.glossary-word')`, 'visited row '+i+' has its meaning');
        }
        await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'}); true`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        let total = 0; for (; total < 60; total++) await post(total);

        for (const [w, mobile, dock] of [[1280, false, 420], [390, true, 390]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');

            // 1. the Board panel, six posts a second apart
            await ev(`(async () => { const view = document.getElementById('live-session-view'); if (view) view.style.display = ''; try { localStorage.setItem('coral.board.view', 'table'); } catch {}
                let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
                p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
                (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
            const ROWS = `document.querySelectorAll('#board-panel-msgs > .mb-message')`;
            await waitFor(`${ROWS}.length >= 40`, `${w}: panel rows loaded`);
            if (!mobile) await visit('#board-panel-msgs > .mb-message');
            // scrollIntoView aligns a row, not the panel's latest-post position.
            await ev(`document.getElementById('board-panel-msgs').scrollTop=0; true`);
            await waitFor(`document.getElementById('board-panel-msgs').scrollTop===0`, `${w}: back at the latest post`);
            // a phone marks the words of an open row only
            const marked = mobile ? `${ROWS}.length >= 40 && ${ROWS}[5].matches('.glossary-item')` : `${ROWS}.length >= 40 && [...${ROWS}].every(r => r.querySelector('.glossary-word'))`;
            await waitFor(marked, `${w}: the panel's rows with their words marked`, 20000, `(rs => ({ rows: rs.length, marked: rs.filter(r => r.querySelector('.glossary-word')).length, first: rs.filter(r => !r.querySelector('.glossary-word')).slice(0, 3).map(r => r.dataset.messageId + ' ' + r.className + ' ' + r.getClientRects().length) }))([...${ROWS}])`);
            if (mobile) { await ev(`${ROWS}[5].querySelector('.mb-row-toggle').click(); true`); await waitFor(`!!${ROWS}[5].querySelector('.glossary-word')`, `${w}: the open row's word`, 8000, `(r => ({ cls: r.className, open: r.querySelector('.mb-message-body')?.getClientRects().length, text: r.textContent.slice(0, 160), words: document.querySelectorAll('#board-panel-msgs .glossary-word').length }))(${ROWS}[5])`); }
            // a row opened on screen got its open parts there, so the next post draws that row's inside once from its markup; from then on posts leave it alone
            if (mobile) { const was = await ev(`${ROWS}.length`); await post(total++); await waitFor(`${ROWS}.length > ${was} && !!${ROWS}[6].querySelector('.glossary-word')`, `${w}: the first post after the row opened`, 12000); }
            await ev(`window.__kept = [...document.querySelectorAll('#board-panel-msgs .glossary-word')]; window.__rows = [...${ROWS}]; import(${S} + 'dom_morph.js').then(m => { window.__full = m.morphStats.full; }); true`);
            const held = await ev(`${ROWS}.length`);
            await count('#board-panel-msgs');
            for (let i = 0; i < 6; i++) { const was = await ev(`${ROWS}.length`); await post(total++); await waitFor(`${ROWS}.length > ${was} && ${ROWS}[0].matches('.glossary-item')${mobile ? '' : ` && !!${ROWS}[0].querySelector('.glossary-word')`}`, `${w}: post ${total} in the panel, its word marked`, 12000, `(()=>{const rows=[...${ROWS}],r=rows[0],p=document.getElementById("board-panel-msgs"),b=r?.getBoundingClientRect();return {was:${was},rows:rows.length,first:r?.outerHTML.slice(0,1000),box:b&&{top:b.top,bottom:b.bottom},scroll:p?.scrollTop,height:p?.clientHeight,hidden:document.hidden}})()`); }
            const panel = await counted(), kept = await ev(`({ all: window.__kept.length, on: window.__kept.filter(n => n.isConnected).length })`), rowsKept = await ev(`import(${S} + 'dom_morph.js').then(m => ({ all: window.__rows.length, on: window.__rows.filter(n => n.isConnected).length, full: m.morphStats.full - window.__full }))`);
            console.log(`MEASURE ${w} board panel rows: ${rowsKept.on} of ${rowsKept.all} kept, ${rowsKept.full} whole redraws`);
            check(rowsKept.on === rowsKept.all, `${w} board panel: every row drawn before keeps its node (${rowsKept.on} of ${rowsKept.all})`);
            console.log(`MEASURE ${w} board panel: ${panel.n} records for 6 posts over ${held} rows ${JSON.stringify(panel.by)}`);
            check(panel.n <= 6 * 40, `${w} board panel: a post writes its own row, not the others (${panel.n} records for 6 posts, at most 240)`);
            check(kept.on === kept.all && kept.all > 0, `${w} board panel: the words already marked keep their nodes (${kept.on} of ${kept.all})`);

            // 2. rows with a word in the name (as in Needs you), while the computers' list is read again
            await ev(`(async () => { const g = await import(${S} + 'glossary.js'); const box = document.createElement('div'); box.id = 'churn-rows'; box.style.cssText = 'position:fixed;left:0;top:60px;width:360px;height:calc(100vh - 120px);overflow:auto;z-index:60;background:var(--bg-primary)';
                for (let i = 0; i < 30; i++) { const r = document.createElement('article'); r.className = 'ir-row'; r.innerHTML = '<div class="ir-title"><button type="button" class="ir-name"></button></div>'; r.querySelector('.ir-name').textContent = 'Approve slice ' + i; box.append(r); }
                document.body.append(box); for (const r of box.children) await g.decorateGlossary(r, { server: 'local', board: '${B}' }, { selector: '.ir-name' }); return true; })()`);
            if (!mobile) await visit('#churn-rows .ir-row');
            const inRows = mobile ? 0 : 30; // a phone's folded rows have no marks
            await waitFor(`document.querySelectorAll('#churn-rows .glossary-word').length === ${inRows}`, `${w}: the rows' words`, 8000);
            await count('#churn-rows');
            await ev(`(async () => { for (let i = 0; i < 6; i++) { document.dispatchEvent(new CustomEvent('coral:servers-updated')); await new Promise(r => setTimeout(r, 60)); } return true; })()`);
            const rows = await counted();
            console.log(`MEASURE ${w} rows: ${rows.n} records for 6 reads of the computers ${JSON.stringify(rows.by)}`);
            check(rows.n === 0, `${w} rows: nothing changed, nothing is written (${rows.n} records)`);
            // what did change is drawn: a row's new text, then the switch that hides the meanings
            if (!mobile) {
                await ev(`document.querySelector('#churn-rows .ir-name').textContent = 'The slice and the gate'; true`);
                await waitFor(`document.querySelectorAll('#churn-rows .ir-row:first-child .glossary-word').length === 2`, `${w}: a changed name has its words marked again`, 4000);
                await ev(`import(${S} + 'glossary.js').then(g => { g.setMeanings(false); return true; })`);
                await waitFor(`!document.querySelector('#churn-rows .glossary-word, #board-panel-msgs .glossary-word')`, `${w}: meanings off takes the marks away`, 4000);
                await ev(`import(${S} + 'glossary.js').then(g => { g.setMeanings(true); return true; })`);
                await visit('#churn-rows .ir-row');
                await waitFor(`document.querySelectorAll('#churn-rows .glossary-word').length === 31 && !!document.querySelector('#board-panel-msgs .glossary-word')`, `${w}: meanings on draws them again`, 4000);
            }
            await ev(`document.getElementById('churn-rows').remove(); document.getElementById('agentic-panel-board').hidden = true; document.getElementById('agentic-panel-board').style.display = 'none'; true`);

            // 3. the team page's header, whose status is read again
            // A fast first status read can repair the order before the idle snapshot.
            // Track the Stop button from the first draw through board action adoption.
            await ev(`window.__removedStops = 0;
                window.__stopObserver = new MutationObserver(records => {
                    for (const r of records) for (const node of r.removedNodes)
                        if (node.dataset?.stop === 'kill') window.__removedStops++;
                });
                window.__stopObserver.observe(document.getElementById('team-page-view'), { childList: true, subtree: true });
                window.openTeamPage('${B}', { tab: 'agents' }); true`);
            await waitFor(`!!document.querySelector('#team-page-more-menu [data-stop="kill"]') && document.getElementById('team-page-status')?.textContent !== undefined`, `${w}: the team page`, 10000);
            await waitFor(`(() => { const n = document.querySelectorAll('#team-page-head *').length, same = window.__headN === n; window.__headN = n; return same; })()`, `${w}: the header is drawn`, 5000);
            await count('#team-page-more-menu');
            for (let i = 0; i < 6; i++) await ev(`document.dispatchEvent(new CustomEvent('coral:team-archived-changed')); new Promise(r => setTimeout(() => r(true), 60))`);
            const menu = await counted();
            check(await ev('window.__stopObserver.disconnect(); window.__removedStops === 0'), `${w} More menu: attaching board actions keeps the original Stop button`);
            console.log(`MEASURE ${w} More menu: ${menu.n} records for 6 reads of the status ${JSON.stringify(menu.by)}`);
            check(menu.n === 0, `${w} More menu: the same items are not built again (${menu.n} records)`);
        }
        assert.deepEqual(problems, [], 'an idle page writes only what changed');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS idle DOM churn: a post writes one row, unchanged rows and menus are left alone, changes are still drawn');
})().catch(e => { console.error(e); process.exit(1); });
