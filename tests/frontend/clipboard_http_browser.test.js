// #25462: the network HTTP dashboard has no navigator.clipboard. Exercise the
// real copy command, normal async API, shared callers, and honest failure UI.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    let saved;
    const click = async selector => {
        const p = await ev(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x+r.width/2, y: r.y+r.height/2 }; })()`);
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
    };
    const toast = word => waitFor(`[...document.querySelectorAll('.toast-message')].some(n => n.textContent === ${JSON.stringify(word)})`, word, 5000);
    try {
        await Page.enable();
        await client.Browser.grantPermissions({ origin: new URL(BASE).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
        await Emulation.setFocusEmulationEnabled({ enabled: true });
        const loaded = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await loaded; await coralReady(ev);
        // Preserve text, HTML and images on the person's clipboard; no fixture
        // changes the OS clipboard without restoring its supported content.
        saved = await ev(`navigator.clipboard.read().then(items => Promise.all(items.map(async it => { const out = {}; for (const t of it.types.filter(t => ['text/plain','text/html','image/png'].includes(t))) { const b = await it.getType(t); out[t] = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); } return out; })))`);
        await ev(`(async () => {
            window.__clipboard = navigator.clipboard;
            window.__execCopy = document.execCommand.bind(document);
            const st = window.__coralStatic || '/static/';
            window.__copyUtils = await import(st + 'utils.js'); window.__copyClip = await import(st + 'artifact_viewer.js');
            const host = document.createElement('div'); host.id = 'clipboard-test'; host.style.cssText = 'position:fixed;top:100px;left:20px;z-index:99999;background:var(--bg-primary);padding:12px';
            const branch = document.createElement('span'); branch.className = 'branch-chip';
            const text = document.createElement('span'); text.className = 'branch-text'; text.textContent = 'feature/clipboard';
            const b = document.createElement('button'); b.id = 'clipboard-branch'; b.textContent = 'Copy branch'; b.dataset.onClick = 'copy-branch'; branch.append(text,b); host.append(branch);
            for (const [id, label, run] of [
                ['folder','Copy folder',() => window.copyFolderPath('/tmp/Coral notes/é.txt')],
                ['file','Copy file',() => window.copyFilePath('/tmp/second.txt')],
                ['id','Copy ID',() => __copyClip.copyFileId({file_id:'a'.repeat(32)}, __copyUtils.showToast)]
            ]) { const b = document.createElement('button'); b.id = 'clipboard-' + id; b.textContent = label; b.onclick = run; host.append(b); }
            document.body.append(host);
        })()`);
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: false });
            await ev(`Object.defineProperty(navigator, 'clipboard', { configurable:true, value: __clipboard }); document.querySelectorAll('.toast').forEach(n => n.remove()); true`);
            await click('#clipboard-folder');
            await toast('Copied path to clipboard');
            assert.equal(await ev('__clipboard.readText()'), '/tmp/Coral notes/é.txt', `${width}: normal async clipboard`);

            await ev(`Object.defineProperty(navigator, 'clipboard', { configurable:true, value: undefined }); document.querySelectorAll('.toast').forEach(n => n.remove()); true`);
            for (const [id, text, feedback] of [
                ['folder','/tmp/Coral notes/é.txt','Copied path to clipboard'],
                ['branch','feature/clipboard','Copied branch name'],
                ['file','/tmp/second.txt','Path copied'],
                ['id','a'.repeat(32),'File ID copied'],
            ]) {
                await click('#clipboard-' + id); await toast(feedback);
                assert.equal(await ev('__clipboard.readText()'), text, `${width}: ${id} copies without navigator.clipboard`);
                assert.equal(await ev(`document.querySelectorAll('#clipboard-test textarea').length`), 0, 'no fallback field left behind');
            }
            console.log(`PASS ${width}: async API and missing-API copy paths with exact clipboard text`);
        }
        // The fallback textarea must live inside a native modal, with the input
        // selection and focus put back after both success and failure.
        await ev(`(() => { const d=document.createElement('dialog'); d.id='clipboard-modal'; const input=document.createElement('textarea'); input.id='clipboard-selection'; input.value='Keep this selection'; const b=document.createElement('button'); b.id='clipboard-modal-copy'; b.textContent='Copy modal'; b.onclick=async()=>{ input.focus(); input.setSelectionRange(5,9); window.__modalCopied=await __copyUtils.copyText('First line\\nSecond line é'); }; d.append(input,b); document.body.append(d); d.showModal(); })()`);
        await click('#clipboard-modal-copy'); await waitFor('window.__modalCopied === true', 'native modal copied');
        const eol = t => process.platform === 'win32' ? String(t).replace(/\r\n/g, '\n') : t; // Windows' clipboard holds text with CRLF line ends, as Chrome writes it there (task #27603)
        assert.equal(eol(await ev('__clipboard.readText()')), 'First line\nSecond line é');
        assert.deepEqual(await ev(`(() => { const t=document.querySelector('#clipboard-selection'); return [document.activeElement===t,t.selectionStart,t.selectionEnd]; })()`), [true,5,9]);
        await ev(`document.querySelector('#clipboard-modal').close(); document.querySelector('#clipboard-modal').remove(); Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject(new Error('refused'))}}); true`);
        await click('#clipboard-branch');
        await waitFor(`__clipboard.readText().then(t=>t==='feature/clipboard')`, 'async refusal falls back to real copy');
        for (const throws of [false,true]) {
            await ev(`document.querySelectorAll('.toast').forEach(n=>n.remove()); document.execCommand=()=>{ ${throws ? "throw new Error('refused');" : 'return false;'} }; true`);
            await click('#clipboard-folder'); await toast('Could not copy the path');
            assert.equal(await ev(`[...document.querySelectorAll('.toast-message')].some(n=>n.textContent==='Copied path to clipboard')`), false, 'failure never claims success');
        }
        assert.equal(await ev(`document.querySelectorAll('textarea[readonly]').length`), 0, 'failed copy also cleans up');
        console.log('PASS native modal, focus/selection restoration, rejected async API, and false/throw failure feedback');
    } finally {
        if (saved) await ev(`(async () => { const rows=${JSON.stringify(saved)}; const items=[]; for(const row of rows){const blobs={}; for(const [t,u] of Object.entries(row)) blobs[t]=await (await fetch(u)).blob(); if(Object.keys(blobs).length)items.push(new ClipboardItem(blobs));} if(items.length)await __clipboard.write(items);else await __clipboard.writeText(''); })()`).catch(e => console.error('clipboard restore failed:', e));
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
