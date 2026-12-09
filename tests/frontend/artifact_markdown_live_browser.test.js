// Task #25130 (built on the spike, task #25083): live editing in the Markdown preview, on ProseMirror. Real artifacts, the real person-only version route, no save stubs.
// 1) A fixture with BOM, CRLF, front matter, a table and a code block: type, bold, italic, link, a new list item, a new paragraph and a heading are
//    saved as one version whose bytes differ from the original only in the blocks that were edited.
// 2) Hidden characters are refused, a stale save is refused (409) and makes no version.
// 3) On three real repository documents the saved diff is printed (CORAL_LIVE_REPORT_DIR) and every changed hunk is one of the edits;
//    the cost of re-writing each kind of block is measured (does the block's own bytes come back from its rendered form?).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, waitStable } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/,'');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    // Each run's bytes carry its team's name: a second run on the same server (stress, a rerun) would otherwise upload bytes another team already holds, and the versions route answers 409 ambiguous_series (#23929).
    const B = 'mdlive-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE+p,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json().catch(()=>({}))}; };
    const person = (method,p,body) => ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
    const upload = async (name, text, previous) => { const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown',...(previous?{'X-Artifact-New-Version-Of':previous}:{})},body:Buffer.from(text)});const data=await r.json();assert.equal(r.status,201,JSON.stringify(data));return hexOf(data); };
    const bytes = hex => ev(`fetch('/api/artifacts/${hex}?v=2').then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))`);
    const nativeClick = async selector => {
        // Scroll only an off-target control, then wait on its enabled, stable geometry.
        await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();if(!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))e.scrollIntoView({block:'nearest',inline:'nearest'});})()`);
        await waitStable(ev, `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,disabled:!!e.disabled};})()`, selector+' enabled stable rectangle', 40, {timeout:5000,accept:r=>!r.disabled&&r.w>0&&r.h>0});
        const r=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error('Covered '+${JSON.stringify(selector)}+' by '+document.elementFromPoint(x,y)?.outerHTML);return{x,y};})()`);
        await client.Input.dispatchMouseEvent({type:'mousePressed',...r,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',...r,button:'left',clickCount:1}); };
    const edit = async () => { if(await ev(`document.querySelector('.artifact-viewer-edit').getClientRects().length > 0`)) await nativeClick('.artifact-viewer-edit'); else { await nativeClick('.artifact-viewer-more'); await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`,'phone More actions',5000); await nativeClick('.artifact-viewer-edit-item'); } };
    const type = async (oldText,newText) => { await ev(`(()=>{const e=[...document.querySelectorAll('.amd-text')].find(e=>e.textContent===${JSON.stringify(oldText)});if(!e)throw Error('No editable words');e.focus();const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);})()`);await client.Input.insertText({text:newText}); };
    const shot = async name => { if(name.startsWith('raw-'))await waitStable(ev,`[...document.querySelectorAll('.amd-modes .btn')].map(e=>({color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor}))`,'mode button colors settled',40,{timeout:5000});const dir=process.env.CORAL_SCREENSHOT_DIR;if(!dir)return;fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    const open = async (hex,name,version=0) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`);await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`,'the real Markdown document',10000);
        if(version) {
            await waitFor(`document.querySelector('.av-current')?.getAttribute('aria-label')?.startsWith('Version: v${version} of ')`,'version header ready before Edit',8000);
        }
    };
    const { spawnSync } = require('./helpers/child_process'); const os = require('node:os');
    const REPO = path.resolve(__dirname, '..', '..'), REPORT = process.env.CORAL_LIVE_REPORT_DIR; if (REPORT) fs.mkdirSync(REPORT, { recursive: true });
    // rawKeyDown: no char event, as a real keyboard's keydown that the editor handles makes no keypress
    const key = async (k, code, vk, extra = {}) => { await client.Input.dispatchKeyEvent({ type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, ...extra }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    const HOST = text => `[...document.querySelectorAll('.amd-pm > *')].find(h => h.textContent.includes(${JSON.stringify(text)}))`;
    // Put the caret at the end of a block, or select some words inside it, the way a person would before typing.
    const caretEnd = text => ev(`(() => { const h = ${HOST(text)}; if (!h) throw Error('No live block with ' + ${JSON.stringify(text)}); document.querySelector('.amd-pm').focus(); const last = [...h.querySelectorAll('li')].filter(l => !l.querySelector('ul,ol')).pop() || h; const w = document.createTreeWalker(last, 4); let t = null, n; while ((n = w.nextNode())) t = n; const r = document.createRange(); if (t) { r.setStart(t, t.data.length); r.collapse(true); } else { r.selectNodeContents(last); r.collapse(false); } const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
    const select = (text, words) => ev(`(() => { const h = ${HOST(text)}; if (!h) throw Error('No live block with ' + ${JSON.stringify(text)}); document.querySelector('.amd-pm').focus(); const w = document.createTreeWalker(h, 4); let n; while ((n = w.nextNode())) { const at = n.data.indexOf(${JSON.stringify(words)}); if (at >= 0) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + ${JSON.stringify(words)}.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } } throw Error('No words ' + ${JSON.stringify(words)}); })()`);
    const enter = () => key('Enter', 'Enter', 13);
    let MOD = null; // the editor's Mod key: Command on a Mac, Control elsewhere
    const mod = async () => { if (MOD === null) MOD = (await ev(`/Mac|iPhone|iPad/.test(navigator.platform)`)) ? 4 : 2; return MOD; };
    const bold = async () => { await key('b', 'KeyB', 66, { modifiers: await mod() }); };
    const italic = async () => { await key('i', 'KeyI', 73, { modifiers: await mod() }); };
    const settle = () => waitFor(`document.querySelector('.amd-document')?.dataset.liveSynced === 'true'`, 'every typed change written to the source', 8000); // the editor writes the changes back 150 ms after the last key
    const goLive = async () => { await waitFor(`!!document.querySelector('.amd-mode-live')`, 'editor mode controls', 8000); await nativeClick('.amd-mode-live'); await waitFor(`!!document.querySelector('.amd-pm') && !!document.querySelector('.amd-live-tools')`, 'live editor and tools', 8000); };
    const savedText = async title => { const v = (await person('GET', `/api/artifacts/${title}/versions`)).data; return { versions: v.length, hex: hexOf(v.find(x => x.is_latest) || v.at(-1)) }; };
    const shotTo = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        author = await launchStandIn(httpJson, { displayName: 'Markdown Writer' }); assert.ok(author.sid && author.token, 'real stand-in agent token');
        const liveReply = await (await fetch(BASE + '/api/sessions/live')).json(); const live = (Array.isArray(liveReply) ? liveReply : liveReply.sessions || []).find(s => s.session_id === author.sid); assert.ok(live);
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Markdown Writer', job_title: 'Writer', session_name: `${live.agent_type}-${author.sid}` })).status < 300);

        for (const [w, h] of [[1280, 900], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: w === 390 });
            const name = `live-${w}.md`;
            const source = `\ufeff---\r\ntitle: Live ${w} ${B}\r\n---\r\n\r\n# Live ${w} ${B}\r\n\r\nFirst paragraph words.\r\n\r\nSecond paragraph with link-target and plain and slanted words.\r\n\r\n- one\r\n- two\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n\x60\x60\x60bash\r\nls -la\r\n\x60\x60\x60\r\n\r\nLast words.\r\n`;
            const original = await upload(name, source); await open(original, name); await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`, 'owner edit ready', 10000); await edit(); await goLive();
            assert.equal(await ev(`document.querySelectorAll('.amd-text').length`), 0, 'Live mode has no word-run editors');
            assert.ok(await ev(`!!document.querySelector('.amd-pm .amd-table td') && ![...document.querySelectorAll('.amd-readonly')].some(e => e.textContent.includes('Table')) && [...document.querySelectorAll('.amd-readonly')].some(e => e.textContent.includes('Front matter'))`), 'a table is editable in Live (task #25335); front matter stays read-only');
            await caretEnd('ls -la'); await client.Input.insertText({ text: ' -h' }); await settle();
            // type, in the preview itself
            await caretEnd('First paragraph'); await client.Input.insertText({ text: ' Extra.' }); await settle();
            await select('Second paragraph', 'plain'); await bold(); await select('Second paragraph', 'slanted'); await italic(); await settle();
            await select('Second paragraph', 'link-target'); await nativeClick('.amd-live-tools .amd-live-link'); await waitFor(`!document.querySelector('.amd-live-linkrow input').closest('div').hidden`, 'link address row', 5000);
            await ev(`document.querySelector('.amd-live-linkrow input').focus(); true`); await client.Input.insertText({ text: 'ftp://nope' }); await nativeClick('.amd-live-linkrow .btn-primary');
            assert.ok(await ev(`document.querySelector('.amd-status').classList.contains('is-error')`), 'a link that is not https or mailto is refused');
            await ev(`document.querySelector('.amd-live-linkrow input').select(); true`); await client.Input.insertText({ text: 'https://example.com/x' }); await nativeClick('.amd-live-linkrow .btn-primary'); await settle();
            // a new list item, a new paragraph, then that paragraph as a heading
            await caretEnd('two'); await enter(); await client.Input.insertText({ text: 'three' }); await settle();
            await caretEnd('Last words'); await enter(); await client.Input.insertText({ text: 'New paragraph.' }); await settle();
            await select('New paragraph', 'New'); await nativeClick('.amd-live-tools .amd-live-heading'); await settle();
            // hidden characters are refused and change nothing
            const before = await ev(`document.querySelector('.amd-save').disabled`);
            await caretEnd('First paragraph'); await client.Input.insertText({ text: '\u202e' }); await settle();
            assert.ok(await ev(`/hidden/i.test(document.querySelector('.amd-status').textContent)`), 'a bidirectional character is refused with a message');
            assert.equal(before, false);
            await shotTo(`live-edit-${w}`);
            await nativeClick('.amd-save'); await waitFor(`!document.querySelector('.amd-editor') && !!document.querySelector('.artifact-viewer-version')`, 'live version saved', 10000);
            const sv = await savedText(original); assert.equal(sv.versions, 2);
            const expected = source.replace('First paragraph words.', 'First paragraph words. Extra.').replace('plain and slanted', '**plain** and *slanted*').replace('link-target', '[link-target](https://example.com/x)').replace('- two\r\n', '- two\r\n- three\r\n').replace('ls -la\r\n', 'ls -la -h\r\n').replace('Last words.\r\n', 'Last words.\r\n\r\n## New paragraph.\r\n');
            const got = Buffer.from(await bytes(sv.hex)).toString(); let at = 0; while (at < got.length && got[at] === expected[at]) at++;
            assert.equal(got, expected, 'only the edited blocks change: BOM, CRLF, front matter, title and table stay byte for byte; first difference at ' + at + ': saved ' + JSON.stringify(got.slice(at - 20, at + 60)) + ' wanted ' + JSON.stringify(expected.slice(at - 20, at + 60)));
            console.log(`PASS live edit: type, bold, italic, link, list item, new paragraph, heading; exact saved bytes ${w}px`);
            // a stale save is refused
            await open(sv.hex, name, 2); await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`, 'edit saved version', 8000); await edit(); await goLive();
            await caretEnd('Last words'); await client.Input.insertText({ text: ' mine' }); await settle();
            await upload(name, expected.replace('Last words.', 'Agent words.'), sv.hex);
            await nativeClick('.amd-save'); await waitFor(`!!document.querySelector('.amd-open-latest')`, 'stale save refused', 10000);
            assert.equal((await savedText(original)).versions, 3, 'a stale live draft makes no version');
            await shotTo(`live-stale-${w}`);
            await nativeClick('.amd-cancel'); await waitFor(`!!document.querySelector('.amd-discard[open]')`, 'draft guarded', 5000); await nativeClick('.amd-discard .btn-danger'); await waitFor(`!document.querySelector('.amd-editor')`, 'editor closed', 8000);
            console.log(`PASS hidden characters refused, stale live save refused with no version ${w}px`);
        }

        // Three real documents: edit each, save, print what the save wrote, and measure the cost of re-writing each kind of block.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        const report = [];
        for (const rel of ['README.md', 'coral-go/agent_docs/redaction.md', 'coral-go/agent_docs/jobs.md']) {
            const text = fs.readFileSync(path.join(REPO, rel), 'utf8'), name = path.basename(rel), body = text + `\n<!-- ${B} -->\n`;
            const hex = await upload(name, body); await open(hex, name); await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`, 'owner edit ready', 10000); await edit(); await goLive();
            const stats = await ev(`(async () => { const S = window.__coralStatic || '/static/', M = await import(S + 'artifact_markdown_model.js'), L = await import(S + 'artifact_markdown_pm.js'), MD = await import(S + 'artifact_markdown_pm_md.js'), R = await import(S + 'utils.js'); const PM = window.CoralPM, schema = L.makeSchema(PM), ser = PM.DOMSerializer.fromSchema(schema);
                const render = (raw, refs) => { const d = document.createElement('div'); d.className = 'prose prose-doc amd-prose'; d.innerHTML = R.renderMarkdownStrict(raw + (refs ? '\\n\\n' + refs : '')); return d; };
                const model = M.analyze(${JSON.stringify(body)}, marked), built = L.buildDoc(PM, schema, model, render, ${JSON.stringify(body)}); const by = {}; const bad = [];
                model.blocks.forEach((b, i) => { const node = built.orig[i].node, raw = built.orig[i].rawBlock; const k = b.type + (raw ? ' (read-only: ' + built.raws.get(i).reason + ')' : ''); by[k] = by[k] || { blocks: 0, same: 0 }; by[k].blocks++; if (raw) return;
                    const holder = document.createElement('div'); holder.append(ser.serializeNode(node)); const md = MD.blockMarkdown(holder, b.raw), want = b.raw.replace(/\\r\\n/g, '\\n').trim();
                    if (md === want) by[k].same++; else if (bad.length < 40) { let j = 0; while (j < want.length && want[j] === md[j]) j++; bad.push({ type: b.type, at: j, raw: want.slice(Math.max(0, j - 40), j + 70), md: md.slice(Math.max(0, j - 40), j + 70) }); } });
                return { by, bad }; })()`);
            // choose far-apart plain paragraphs and a list, as a person editing the document would
            const picks = await ev(`(() => { const hs = [...document.querySelectorAll('.amd-pm > *')]; const paras = hs.filter(h => h.tagName === 'P' && h.textContent.length > 60 && !h.querySelector('a,code,strong,em,img')); const lists = hs.filter(h => h.tagName === 'UL' && !h.querySelector('ul ul,ol,a,code,strong,em')); const at = i => paras.length ? paras[Math.min(paras.length - 1, Math.floor(paras.length * i))].textContent : null; return { a: at(0.15), b: at(0.5), c: at(0.85), list: lists.length ? lists[Math.floor(lists.length / 2)].querySelector('li').textContent.trim().slice(0, 40) : null, total: hs.length }; })()`);
            let edits = 0;
            if (picks.a) { await caretEnd(picks.a.slice(0, 40)); await client.Input.insertText({ text: ' (reviewed)' }); await settle(); edits++; }
            if (picks.b) { const word = picks.b.split(/\s+/).filter(x => /^[A-Za-z]{5,}$/.test(x))[2]; if (word) { await select(picks.b.slice(0, 40), word); await bold(); await settle(); edits++; } }
            if (picks.c) { const word = picks.c.split(/\s+/).filter(x => /^[A-Za-z]{5,}$/.test(x))[1]; if (word) { await select(picks.c.slice(0, 40), word); await italic(); await settle(); edits++; } }
            if (picks.list) { await caretEnd(picks.list); await enter(); await client.Input.insertText({ text: 'A new item' }); await settle(); edits++; }
            await shotTo(`live-real-${name.replace('.md', '')}`);
            await nativeClick('.amd-save'); await waitFor(`!document.querySelector('.amd-editor') && !!document.querySelector('.artifact-viewer-version')`, 'saved ' + name, 10000);
            const sv = await savedText(hex); assert.equal(sv.versions, 2, name); const after = Buffer.from(await bytes(sv.hex)).toString();
            const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdlive-')); fs.writeFileSync(path.join(tmp, 'before'), body); fs.writeFileSync(path.join(tmp, 'after'), after);
            const diff = spawnSync('diff', ['-U1', 'before', 'after'], { cwd: tmp, encoding: 'utf8' }).stdout.replace(/^--- before.*\n\+\+\+ after.*\n/, `--- ${rel} (before)\n+++ ${rel} (saved by Live)\n`);
            const hunks = (diff.match(/^@@/gm) || []).length; assert.ok(edits > 0 && hunks >= 1 && hunks <= edits, `${name}: ${hunks} hunks for ${edits} edits`);
            const lines = body.split('\n'), keep = after.split('\n').filter(l => lines.includes(l)).length;
            report.push({ rel, bytes: body.length, edits, hunks, linesUnchanged: `${keep}/${lines.length}`, stats });
            if (REPORT) { fs.writeFileSync(path.join(REPORT, name + '.diff'), diff); }
            console.log(`PASS real document ${rel}: ${edits} edits -> ${hunks} changed hunks, ${keep}/${lines.length} source lines untouched`);
        }
        if (REPORT) fs.writeFileSync(path.join(REPORT, 'roundtrip.json'), JSON.stringify(report, null, 1));
    } finally { if (author) await author.stop().catch(() => {}); await removeBoards(ev, [B]); await client.close(); }
})().catch(error => { console.error(error); process.exit(1); });
