// Task #26900 (the Operator, from a user): a code block in a Markdown file gets the chat's Copy (and Wrap), the same buttons and rule as chat (task #26894): hidden at rest, shown on hover or
// with focus inside, for 1.5 s after a copy, and after a tap on a touch screen (44 px). Copy puts the code's own text on the clipboard. A redraw of the file adds no second set of buttons.
// The artifact viewer is checked at 1280 with a mouse and at 390 on a touch screen; the preview pane (artifact_item.js renderText) is checked too.
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = d => String(d.digest || d.hex || d.id || '').replace(/^sha256:/, '');
const CODE1 = 'echo one\nls -la', CODE2 = 'const x = 1;\nconsole.log(x);';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, problems = [], shot = require('./helpers/browser_shot')(Page);
    const check = (ok, what, st) => { if (!ok) problems.push(`${what}: ${JSON.stringify(st)}`); };
    const soft = (cond, what) => waitFor(cond, what, 5000).catch(() => problems.push(`${what}: timed out`));
    const move = (x, y) => Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    const B = 'mdcopy-' + Date.now().toString(36); let a;
    const httpJson = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    const src = `# Two blocks ${B}\n\nFirst:\n\n\`\`\`\n${CODE1}\n\`\`\`\n\nSecond:\n\n\`\`\`js\n${CODE2}\n\`\`\`\n\nThe end.\n`;
    const ROOT = `#artifact-viewer .artifact-viewer-markdown`;
    // opacity and pointer-events of each block's Copy and Wrap, and how many blocks and buttons there are
    const STATE = root => `(() => { const blocks = [...document.querySelectorAll(${JSON.stringify(root)} + ' .code-block')], o = b => { if (!b) return null; const s = getComputedStyle(b), r = b.getBoundingClientRect(); return { o: parseFloat(s.opacity), pe: s.pointerEvents, w: Math.round(r.width), h: Math.round(r.height) }; };
        return { pres: document.querySelectorAll(${JSON.stringify(root)} + ' pre').length, blocks: blocks.length, copies: document.querySelectorAll(${JSON.stringify(root)} + ' .code-copy-btn').length, b: blocks.map(k => ({ copy: o(k.querySelector('.code-copy-btn')), wrap: o(k.querySelector('.code-wrap-btn')) })) }; })()`;
    const shown = s => !!s && s.o >= 0.99 && s.pe !== 'none', hidden = s => !!s && s.o < 0.01 && s.pe === 'none';
    const twoSets = st => st.pres === 2 && st.blocks === 2 && st.copies === 2;
    const open = async hex => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:'blocks.md',mediaType:'text/markdown'}))`); await waitFor(`!!document.querySelector('${ROOT} h1')`, 'the rendered Markdown document', 10000);
        await waitFor(`document.querySelectorAll('${ROOT} .code-block .code-copy-btn').length >= 2`, 'the code blocks get their buttons', 5000).catch(() => {}); await ev(framesJs(3)); };
    const close = () => ev(`document.querySelector('.artifact-viewer-close')?.click();true`);
    const noTransitions = `(()=>{if(!document.getElementById('zz-nt')){const s=document.createElement('style');s.id='zz-nt';s.textContent='.code-block *{transition:none!important}';document.head.append(s);}
        window.__copied=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>{window.__copied.push(t);return Promise.resolve();}},configurable:true});return true;})()`;
    try {
        if (!process.env.CORAL_TEST_DATA_DIR) throw new Error('isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        a = await launchStandIn(httpJson, { displayName: 'MD Writer' });
        const r = await fetch(BASE + `/api/agent/artifacts?session_id=${a.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': a.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'blocks.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(src) });
        const data = await r.json(); if (r.status !== 201) throw new Error(JSON.stringify(data)); const hex = hexOf(data);

        // 1. The viewer at 1280 with a mouse
        await ev(noTransitions); await open(hex); await move(5, 895); await ev(framesJs(3));
        let st = await ev(STATE(ROOT));
        check(twoSets(st), '1280: each of the two code blocks gets one Copy', st);
        check(st.b.every(k => hidden(k.copy) && hidden(k.wrap)), '1280 at rest: Copy and Wrap hidden', st);
        await shot('md-code-copy-1280-rest');
        const c = await ev(`(()=>{const r=document.querySelectorAll('${ROOT} .code-block')[1]?.getBoundingClientRect();return r?[Math.round(r.left+40),Math.round(r.top+r.height/2)]:[0,0];})()`);
        await move(c[0], c[1]); await ev(framesJs(3)); st = await ev(STATE(ROOT));
        check(st.b[1] && shown(st.b[1].copy) && shown(st.b[1].wrap) && hidden(st.b[0].copy), '1280 hover on the second block: its Copy and Wrap show, the first stays hidden', st);
        await shot('md-code-copy-1280-hover');
        // A real click on the second block's Copy: the clipboard gets that block's code text only (no language label)
        const b2 = await ev(`(()=>{const r=document.querySelectorAll('${ROOT} .code-copy-btn')[1]?.getBoundingClientRect();return r?{x:r.left+r.width/2,y:r.top+r.height/2}:null;})()`);
        if (b2) { await Input.dispatchMouseEvent({ type: 'mousePressed', ...b2, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', ...b2, button: 'left', clickCount: 1 }); }
        await soft(`(window.__copied||[]).length===1`, '1280 Copy writes to the clipboard');
        check(JSON.stringify(await ev(`window.__copied`)) === JSON.stringify([CODE2]), '1280 Copy puts the exact code text on the clipboard', await ev(`window.__copied`));
        // the clicked Copy keeps focus, and focus inside shows the buttons (chat's rule, task #26894): blur it to see the copied moment alone
        await move(5, 895); await ev(`document.activeElement?.blur();true`); await ev(framesJs(2)); st = await ev(STATE(ROOT));
        check(st.b[1] && shown(st.b[1].copy), '1280 just copied: Copy shows its check without hover', st);
        await soft(`!document.querySelectorAll('${ROOT} .code-copy-btn')[1]?.classList.contains('copied')`, '1280 the copied mark ends after 1.5 s'); await ev(framesJs(2));
        st = await ev(STATE(ROOT)); check(st.b[1] && hidden(st.b[1].copy), '1280 after the copied moment: hidden again', st);
        await ev(`document.querySelectorAll('${ROOT} .code-copy-btn')[0]?.focus();true`); await ev(framesJs(2)); st = await ev(STATE(ROOT));
        check(st.b[0] && shown(st.b[0].copy) && shown(st.b[0].wrap), '1280 keyboard focus in the first block: its Copy and Wrap show', st);
        await ev(`document.activeElement?.blur();true`);
        // A redraw (the file drawn again, as a live update does) and a second pass of the wrapper: still one set per block
        await open(hex); await ev(`import((window.__coralStatic||'/static/')+'chat_code_blocks.js').then(m=>{m.addCodeCopyButtons(document.querySelector('#artifact-viewer'), '.artifact-viewer-markdown pre');return true;})`); await ev(framesJs(2));
        st = await ev(STATE(ROOT)); check(twoSets(st), '1280 a redraw adds no second set of buttons', st);
        await close();

        // 2. The preview pane's Markdown (artifact_item.js renderText): the same buttons
        await ev(`(async()=>{const h=document.createElement('div');h.id='zz-pane';h.style.cssText='position:fixed;left:0;top:0;width:600px;z-index:99999;background:var(--bg-primary)';document.body.append(h);const m=await import((window.__coralStatic||'/static/')+'artifact_item.js');m.renderText(h,${JSON.stringify(src)},'blocks.md');return true;})()`);
        await waitFor(`document.querySelectorAll('#zz-pane .code-copy-btn').length >= 2`, 'the preview pane\'s code blocks get their buttons', 5000).catch(() => {});
        st = await ev(STATE('#zz-pane')); check(twoSets(st), 'preview pane: each code block gets one Copy', st);
        await ev(`document.getElementById('zz-pane').remove();true`);

        // 3. The viewer at 390 on a touch screen: hidden at rest; a tap on a block shows its buttons at 44 px; a tap elsewhere hides them
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(noTransitions); await open(hex);
        st = await ev(STATE(ROOT));
        check(twoSets(st), '390: each code block gets one Copy', st);
        check(st.b.every(k => hidden(k.copy) && hidden(k.wrap)), '390 touch at rest: hidden', st);
        await shot('md-code-copy-390-rest');
        await ev(`document.querySelector('${ROOT} .code-block pre')?.click();true`);
        await soft(`!!document.querySelector('${ROOT} .code-block.code-revealed')`, '390 a tap on the block reveals its buttons'); await ev(framesJs(2));
        st = await ev(STATE(ROOT));
        check(st.b[0] && shown(st.b[0].copy) && shown(st.b[0].wrap), '390 a tap on the block: Copy and Wrap show', st);
        check(st.b[0] && st.b[0].copy && st.b[0].copy.w >= 44 && st.b[0].copy.h >= 44 && st.b[0].wrap.w >= 44 && st.b[0].wrap.h >= 44, '390 shown: 44 px targets', st);
        await shot('md-code-copy-390-tap');
        await ev(`document.querySelector('${ROOT} h1')?.click();true`);
        await soft(`!document.querySelector('${ROOT} .code-block.code-revealed')`, '390 a tap elsewhere hides them'); await ev(framesJs(2));
        st = await ev(STATE(ROOT)); check(st.b.every(k => hidden(k.copy) && hidden(k.wrap)), '390 a tap elsewhere: hidden again', st);
        await close();
        await Emulation.setEmulatedMedia({ features: [] }); await Emulation.setTouchEmulationEnabled({ enabled: false });

        if (problems.length) { console.error('FAIL artifact_markdown_code_copy:\n  ' + problems.join('\n  ')); process.exitCode = 1; }
        else console.log('PASS artifact_markdown_code_copy: Copy and Wrap on Markdown code blocks (viewer 1280 hover/focus/copy, 390 tap, preview pane), exact text, no duplicates on redraw');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { if (a) await a.stop().catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})();
