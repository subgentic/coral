// Task #25335: a table in the Markdown Live editor is edited in place (the Operator: "I can't edit the tables in .md view"). Real artifacts, the real person-only version route, no save stubs.
// At 1280 and 390: the table has no read-only notice; typing in a cell, Tab to the next cell, Tab in the last cell (a new row), and the toolbar's + Row are saved as one version whose bytes
// differ from the original only in the table, written back as a pipe table with its alignment, a typed | escaped. On a phone a table too wide to wrap scrolls sideways in itself and still takes typing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { coralReady, waitStable } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/, '');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'mdtable-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    const person = (method, p) => ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
    const upload = async (name, text) => { const r = await fetch(BASE + `/api/agent/artifacts?session_id=${author.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(text) }); const data = await r.json(); assert.equal(r.status, 201, JSON.stringify(data)); return hexOf(data); };
    const bytes = hex => ev(`fetch('/api/artifacts/${hex}?v=2').then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))`);
    const nativeClick = async selector => {
        await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();if(!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))e.scrollIntoView({block:'nearest',inline:'nearest'});})()`);
        await waitStable(ev, `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,disabled:!!e.disabled};})()`, selector + ' enabled stable rectangle', 40, { timeout: 5000, accept: r => !r.disabled && r.w > 0 && r.h > 0 });
        const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error('Covered '+${JSON.stringify(selector)}+' by '+document.elementFromPoint(x,y)?.outerHTML);return{x,y};})()`);
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', ...r, button: 'left', clickCount: 1 }); await client.Input.dispatchMouseEvent({ type: 'mouseReleased', ...r, button: 'left', clickCount: 1 }); };
    const edit = async () => { if (await ev(`document.querySelector('.artifact-viewer-edit').getClientRects().length > 0`)) await nativeClick('.artifact-viewer-edit'); else { await nativeClick('.artifact-viewer-more'); await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`, 'phone More actions', 5000); await nativeClick('.artifact-viewer-edit-item'); } };
    const open = async (hex, name) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`); await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`, 'the real Markdown document', 10000); };
    const key = async (k, code, vk, extra = {}) => { await client.Input.dispatchKeyEvent({ type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, ...extra }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    const tab = () => key('Tab', 'Tab', 9);
    const settle = () => waitFor(`document.querySelector('.amd-document')?.dataset.liveSynced === 'true'`, 'every typed change written to the source', 8000);
    const goLive = async () => { await waitFor(`!!document.querySelector('.amd-mode-live')`, 'editor mode controls', 8000); await nativeClick('.amd-mode-live'); await waitFor(`!!document.querySelector('.amd-pm') && !!document.querySelector('.amd-live-tools')`, 'live editor and tools', 8000); };
    // the caret at the end of the cell that says `text`, as a click there puts it
    const caretInCell = text => ev(`(() => { const c = [...document.querySelectorAll('.amd-pm td, .amd-pm th')].find(c => c.textContent === ${JSON.stringify(text)}); if (!c) throw Error('No cell ' + ${JSON.stringify(text)}); document.querySelector('.amd-pm').focus(); c.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = document.createRange(); r.selectNodeContents(c); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
    const cellText = () => ev(`[...document.querySelectorAll('.amd-pm .amd-table tr')].map(r => [...r.children].map(c => c.textContent))`);
    const shotTo = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        author = await launchStandIn(httpJson, { displayName: 'Table Writer' }); assert.ok(author.sid && author.token, 'real stand-in agent token');
        const liveReply = await (await fetch(BASE + '/api/sessions/live')).json(); const live = (Array.isArray(liveReply) ? liveReply : liveReply.sessions || []).find(s => s.session_id === author.sid); assert.ok(live);
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Table Writer', job_title: 'Writer', session_name: `${live.agent_type}-${author.sid}` })).status < 300);

        for (const [w, h] of [[1280, 900], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: w === 390 });
            const name = `chapters-${w}.md`;
            const source = `# Video script ${w} ${B}\n\nThe chapters, in order.\n\n|Chapter|Start|Notes on what the viewer sees in this part of the film|\n|:--|:-:|--:|\n|Opening|0:00|The team page, a long slow pan across every_agent_on_the_team_in_one_unbroken_name|\n|Inbox|1:30|Needs you|\n\nThe end.\n`;
            const original = await upload(name, source); await open(original, name); await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`, 'owner edit ready', 10000); await edit(); await goLive();
            await shotTo(`md-table-live-${w}-open`);
            assert.equal(await ev(`[...document.querySelectorAll('.amd-readonly')].some(e => e.textContent.includes('Table'))`), false, 'no read-only notice on the table');
            assert.ok(await ev(`!!document.querySelector('.amd-pm .amd-table td')`), 'the table is in the editor itself');
            const toolsHeight = await ev(`document.querySelector('.amd-live-tools').getBoundingClientRect().height`);
            assert.equal(await ev(`document.querySelector('.amd-live-row-add').hidden`), true, 'the row and column controls are quiet until the cursor is in a table');
            // the preview's own table style (content_table.css): words wrap, and a table too wide even so scrolls in itself, never the page
            if (w === 390) assert.deepEqual(await ev(`(() => { const t = document.querySelector('.amd-pm .amd-table table'); return { scrolls: t.scrollWidth > t.clientWidth, overflow: getComputedStyle(t).overflowX, page: document.documentElement.scrollWidth <= innerWidth }; })()`), { scrolls: true, overflow: 'auto', page: true }, 'on a phone the wide table scrolls sideways in itself');
            // type in a cell; Tab to the next cell and type; a | typed is kept as words
            await caretInCell('Inbox'); await client.Input.insertText({ text: ' tab' }); await tab(); await client.Input.insertText({ text: ' at 1:45' }); await settle();
            assert.deepEqual(await ev(`['row-add','row-remove','col-add','col-remove','heading','bullets','ordered','quote'].map(k => document.querySelector('.amd-live-' + k).hidden)`), [false, false, false, false, true, true, true, true], 'in a table the row and column controls take the place of Heading, the lists and Quote');
            assert.equal(await ev(`document.querySelector('.amd-live-tools').getBoundingClientRect().height`), toolsHeight, 'the toolbar keeps its size: nothing on the page moves');
            // Tab in the last cell adds a row and moves to it
            await caretInCell('Needs you'); await client.Input.insertText({ text: ' | asks' }); await tab(); await client.Input.insertText({ text: 'Close' }); await settle();
            // + Row adds a row below the cursor's
            await nativeClick('.amd-live-tools .amd-live-row-add'); await client.Input.insertText({ text: 'Credits' }); await settle();
            assert.deepEqual(await cellText(), [['Chapter', 'Start', 'Notes on what the viewer sees in this part of the film'], ['Opening', '0:00', 'The team page, a long slow pan across every_agent_on_the_team_in_one_unbroken_name'], ['Inbox tab', '1:30 at 1:45', 'Needs you | asks'], ['Close', '', ''], ['Credits', '', '']], 'the cells as typed');
            await shotTo(`md-table-live-${w}-edited`);
            await nativeClick('.amd-save'); await waitFor(`!document.querySelector('.amd-editor') && !!document.querySelector('.artifact-viewer-version')`, 'table version saved', 10000);
            const v = (await person('GET', `/api/artifacts/${original}/versions`)).data; assert.equal(v.length, 2);
            const got = Buffer.from(await bytes(hexOf(v.find(x => x.is_latest) || v.at(-1)))).toString();
            const table = '| Chapter | Start | Notes on what the viewer sees in this part of the film |\n| :--- | :---: | ---: |\n| Opening | 0:00 | The team page, a long slow pan across every_agent_on_the_team_in_one_unbroken_name |\n| Inbox tab | 1:30 at 1:45 | Needs you \\| asks |\n| Close |  |  |\n| Credits |  |  |';
            assert.equal(got, source.replace(/\|Chapter[\s\S]*?\|Needs you\|/, table), 'only the table changed, written as a pipe table with its alignment and an escaped |');
            console.log(`PASS md table ${w}px: no read-only notice; type in a cell, Tab, Tab in the last cell adds a row, + Row; saved as a pipe table, the rest byte for byte`);
        }
    } finally { if (author) await author.stop().catch(() => {}); await httpJson('DELETE', `/api/board/${B}`).catch(() => {}); await client.close(); } // QA: the suite's own board must not leak (--fail-on-leak); a board with a running agent refuses the delete (409), so the stand-in stops first
})().catch(e => { console.error(e); process.exit(1); });
