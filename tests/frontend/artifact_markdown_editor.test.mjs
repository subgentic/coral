import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { installDom, importUi, STATIC } from './helpers/jsdom_env.mjs';
const dom = installDom({ mode: 'local' });
dom.window.eval(fs.readFileSync(STATIC + 'vendor/marked.min.js', 'utf8')); globalThis.marked = dom.window.marked;
dom.window.eval(fs.readFileSync(STATIC + 'vendor/purify.min.js', 'utf8')); globalThis.DOMPurify = dom.window.DOMPurify;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
const { createMarkdownEditor } = await importUi('artifact_markdown_editor'); const api = await importUi('artifact_markdown_api');
const hex = 'a'.repeat(64), next = 'b'.repeat(64), latest = 'c'.repeat(64);
function setup(source, onSaved = () => {}, contextOverride = null) {
    const dialog = document.createElement('div'), body = document.createElement('div'), footer = document.createElement('div'); dialog.append(body, footer); document.body.append(dialog); let exited = 0, exitDigest;
    const editor = createMarkdownEditor({ body, footer, dialog, context: contextOverride || api.editContext('local', 'dev', hex), source, onExit: digest => { exited++; exitDigest = digest; }, onSaved });
    return { editor, body, footer, dialog, get exited() { return exited; }, get exitDigest() { return exitDigest; }, close() { editor.destroy(); dialog.remove(); } };
}
// The editor opens in Live (#25475); these tests type through Raw text, whose bytes they check. Live's own typing is artifact_markdown_pm.test.js and artifact_markdown_live_browser.
const change = (body, oldText, value) => { if (!body.querySelector('.amd-raw')) body.querySelector('.amd-mode-raw').click(); const t = body.querySelector('.amd-raw'); assert.ok(t.value.includes(oldText), oldText); t.value = t.value.replace(oldText, value); t.dispatchEvent(new Event('input')); };
test('a real editor save posts only the edited source bytes and preserves inline marks/BOM/CRLF', async () => {
    const source = '\ufeff# Keep\r\n\r\nA **careful sentence**.\r\n'; let sent;
    globalThis.fetch = window.fetch = async (url, options) => { sent = { url, ...options }; return Response.json({ digest: "sha256:" + next, id: next, version: 2 }); };
    let done; const saved = new Promise(resolve => { done = resolve; }); const ui = setup(source, done);
    change(ui.body, 'careful sentence', 'revised sentence'); ui.footer.querySelector('.amd-save').click();
    await saved; assert.deepEqual(Buffer.from(sent.body), Buffer.from(source.replace('careful', 'revised'))); assert.equal(ui.editor.dirty, false); ui.close();
});
test('Cancel/leave guard keeps a typed draft until explicit discard, and Raw warns about hidden characters', () => {
    const ui = setup('Safe words.\n\nHidden\u202e content.\n');
    change(ui.body, 'Safe words.', 'Revised words.'); assert.equal(ui.editor.dirty, true); assert.equal(ui.body.querySelector('.amd-raw-warning').hidden, false);
    ui.editor.cancel(); assert.equal(ui.exited, 0); document.querySelector('.amd-discard .btn:not(.btn-danger)').click(); assert.equal(ui.editor.dirty, true);
    ui.editor.cancel(); document.querySelector('.amd-discard .btn-danger').click(); assert.equal(ui.exited, 1); ui.close();
});
const observeUntil = (host, predicate) => new Promise(resolve => {
    const observer = new MutationObserver(() => { if (predicate()) { observer.disconnect(); resolve(); } });
    observer.observe(host, { childList: true, subtree: true }); if (predicate()) { observer.disconnect(); resolve(); }
});
test('both stale codes keep drafts and never resend, even when the edited block is unchanged', async () => {
 for(const code of ['stale_version','stale_base']) {
    const base='Old sentence.\n\nOld second block.\n',theirs='Old sentence.\n\nAgent second block.\n';let calls=[];
    globalThis.fetch=window.fetch=async(url,options={})=>{calls.push({url,...options});if(options.method!=='POST')return new Response(theirs);if(calls.filter(c=>c.method==='POST').length===1)return Response.json({code,latest_digest:latest,latest_version:2},{status:409});return Response.json({id:next,version:3});};
    let done;const saved=new Promise(r=>{done=r;});const ui=setup(base,done);change(ui.body,'Old sentence.','My sentence.');
    const ready=observeUntil(ui.body,()=>!!ui.body.querySelector('.amd-open-latest'));ui.footer.querySelector('.amd-save').click();await ready;
    assert.equal(ui.body.querySelector('.amd-reapply'),null);assert.equal(calls.filter(c=>c.method==='POST').length,1);
    const opened=observeUntil(ui.body,()=>!!ui.body.querySelector('.amd-kept:not([hidden])'));ui.body.querySelector('.amd-open-latest').click();await opened;
    assert.equal(calls.filter(c=>c.method==='POST').length,1,'opening latest must not save');assert.match(ui.body.querySelector('.amd-kept-source').value,/My sentence/);assert.equal(ui.footer.querySelector('.amd-save').disabled,true);
    change(ui.body,'Old sentence.','My sentence.');ui.footer.querySelector('.amd-save').click();await saved;
    const posts=calls.filter(c=>c.method==='POST');assert.equal(posts.length,2);assert.ok(posts[1].url.includes('/artifacts/'+latest+'/edit?expected_latest='+latest));assert.equal(Buffer.from(posts[1].body).toString(),'My sentence.\n\nAgent second block.\n');ui.close();
 }
});
test('a changed edited block is not saved; latest is editable and the old draft stays guarded', async () => {
    let calls=[],saved=0,settled;const reached=new Promise(resolve=>{settled=resolve;});
    globalThis.fetch = window.fetch = async (url,options={})=>{calls.push({url,...options});if(options.method!=='POST')return new Response('Agent sentence.\n\nAgent second block.\n');if(calls.filter(c=>c.method==='POST').length===1)return Response.json({latest_digest:latest,latest_version:2},{status:409});return Response.json({id:next,version:3});};
    const ui=setup('Old sentence.\n\nOld second block.\n',()=>{saved++;settled();});change(ui.body,'Old sentence.','My sentence.');
    const ready=observeUntil(ui.body,()=>!!ui.body.querySelector('.amd-see-theirs'));ui.footer.querySelector('.amd-save').click();await ready;
    observeUntil(ui.body,()=>!!ui.body.querySelector('.amd-kept:not([hidden])')).then(settled);ui.body.querySelector('.amd-open-latest').click();await reached;
    assert.equal(saved,0);assert.equal(calls.filter(c=>c.method==='POST').length,1,'no blind second POST');assert.match(ui.body.querySelector('.amd-kept-source').value,/My sentence/);assert.match(ui.body.querySelector('.amd-raw').value,/Agent sentence/);
    assert.equal(ui.footer.querySelector('.amd-save').disabled,true);assert.equal(ui.editor.dirty,true,'kept draft is still guarded');ui.editor.cancel();assert.ok(document.querySelector('.amd-discard[open]'));document.querySelector('.amd-discard .btn:not(.btn-danger)').click();ui.editor.cancel();document.querySelector('.amd-discard .btn-danger').click();assert.equal(ui.exited,1);assert.equal(ui.exitDigest,latest,'discard after redo opens the latest baseline, not the stale version');ui.close();
});

test('raw editing changes structure through plain text, uses strict preview, and saves exact bytes',async()=>{
 const source='\ufeff# Old\r\n\r\nKeep.\r\n';let sent;globalThis.fetch=window.fetch=async(url,options)=>{sent=options.body;return Response.json({id:next,version:2});};let done;const saved=new Promise(r=>{done=r;});const ui=setup(source,done);
 assert.ok(ui.body.querySelector('.amd-mode-raw'));ui.body.querySelector('.amd-mode-raw').click();const text=ui.body.querySelector('.amd-raw');assert.equal(text.value,'# Old\n\nKeep.\n');
 const inserted='<script>window.BAD=1</script>\n[bad](javascript:alert(1))\n![remote](https://example.com/x.png)\n[local](coral://artifacts/'+hex+')\n\u202e';text.value=text.value.replace('Keep.',inserted);text.dispatchEvent(new Event('input'));
 assert.match(ui.body.querySelector('.amd-raw-warning').textContent,/bidirectional/);ui.body.querySelector('.amd-preview-toggle').click();const preview=ui.body.querySelector('.amd-preview');assert.equal(preview.querySelector('script'),null);assert.ok(preview.textContent.includes('<script>'));assert.equal(preview.querySelector('[href^="javascript:"],img[src^="https:"]'),null);assert.ok(preview.querySelector('[href^="coral:"]'));
 ui.body.querySelector('.amd-mode-live').click();ui.body.querySelector('.amd-mode-raw').click();assert.ok(ui.body.querySelector('.amd-raw').value.includes(inserted));ui.footer.querySelector('.amd-save').click();await saved;assert.equal(Buffer.from(sent).toString(),source.replace('Keep.',inserted.replace(/\n/g,'\r\n')));ui.close();
});

test('raw mode retains the exact draft after either stale refusal and never auto-posts',async()=>{
 for(const code of ['stale_version','stale_base']) {
  const source='\ufeff# Old\r\n',theirs='# Agent\r\n';let posts=0;globalThis.fetch=window.fetch=async(url,options={})=>{if(options.method==='POST'){posts++;return Response.json({code,latest_digest:latest,latest_version:2},{status:409});}return new Response(theirs);};
  const ui=setup(source);ui.body.querySelector('.amd-mode-raw').click();const input=ui.body.querySelector('.amd-raw');input.value='# My draft\n[link](https://example.com)\n';input.dispatchEvent(new Event('input'));ui.footer.querySelector('.amd-save').click();await observeUntil(ui.body,()=>!!ui.body.querySelector('.amd-open-latest'));assert.equal(input.value,'# My draft\n[link](https://example.com)\n');ui.body.querySelector('.amd-open-latest').click();await observeUntil(ui.body,()=>!ui.body.querySelector('.amd-kept').hidden);
  assert.equal(posts,1);assert.equal(ui.body.querySelector('.amd-kept-source').value,'\ufeff# My draft\n[link](https://example.com)\n');assert.equal(ui.body.querySelector('.amd-raw').value,'# Agent\n');assert.equal(ui.footer.querySelector('.amd-save').disabled,true);ui.close();
 }
});

test('raw oversize refusal keeps the entire draft and does not call fetch',async()=>{
 const ui=setup('Old.\n');let posts=0;globalThis.fetch=window.fetch=async()=>{posts++;throw Error('must not call');};ui.body.querySelector('.amd-mode-raw').click();const input=ui.body.querySelector('.amd-raw'),value='x'.repeat(2*1024*1024+1);input.value=value;input.dispatchEvent(new Event('input'));ui.footer.querySelector('.amd-save').click();await observeUntil(ui.body,()=>ui.body.querySelector('.amd-status').textContent.includes('2 MiB'));assert.equal(posts,0);assert.equal(input.value,value);assert.equal(ui.editor.dirty,true);ui.close();
});

test('raw Hub save accepts exactly 64 KiB with expected-latest and retains 64 KiB plus one without fallback',async()=>{
 const {state}=await importUi('state');state.hub=true;
 try {
  let calls=[];globalThis.fetch=window.fetch=async(url,options)=>{calls.push({url,...options});return Response.json({id:next,version:2});};
  let done;const saved=new Promise(r=>{done=r;});let ui=setup('Old.',done,api.editContext('m1','dev',hex));ui.body.querySelector('.amd-mode-raw').click();let input=ui.body.querySelector('.amd-raw');input.value='x'.repeat(64*1024);input.dispatchEvent(new Event('input'));ui.footer.querySelector('.amd-save').click();await saved;assert.equal(calls.length,1);assert.equal(calls[0].body.byteLength,64*1024);assert.ok(String(calls[0].url).includes('expected_latest='+hex));assert.ok(String(calls[0].url).includes('/remote/m1/'));ui.close();
  calls=[];ui=setup('Old.',()=>{},api.editContext('m1','dev',hex));ui.body.querySelector('.amd-mode-raw').click();input=ui.body.querySelector('.amd-raw');const value='x'.repeat(64*1024+1);input.value=value;input.dispatchEvent(new Event('input'));ui.footer.querySelector('.amd-save').click();await observeUntil(ui.body,()=>ui.body.querySelector('.amd-status').textContent.includes('64 KiB'));assert.equal(calls.length,0);assert.equal(input.value,value);assert.equal(ui.editor.dirty,true);ui.close();
 }finally{state.hub=false;}
});

test('mode switches never serialize DOM or normalize untouched source bytes',async()=>{
 const source='\ufeff# Title\r\n\r\nOld words.\nTail.\r\n';let sent;globalThis.fetch=window.fetch=async(url,options)=>{sent=options.body;return Response.json({id:next,version:2});};let done;const saved=new Promise(r=>{done=r;});const ui=setup(source,done);
 change(ui.body,'Old words.\nTail.','New words.\nTail.');for(let i=0;i<2;i++){ui.body.querySelector('.amd-mode-raw').click();ui.body.querySelector('.amd-mode-live').click();}ui.body.querySelector('.amd-mode-raw').click();ui.footer.querySelector('.amd-save').click();await saved;assert.equal(Buffer.from(sent).toString(),source.replace('Old','New'));ui.close();
 const noOp=setup(source);noOp.body.querySelector('.amd-mode-raw').click();const input=noOp.body.querySelector('.amd-raw');input.dispatchEvent(new Event('input'));noOp.body.querySelector('.amd-mode-live').click();assert.equal(noOp.editor.dirty,false);assert.equal(noOp.footer.querySelector('.amd-save').disabled,true);noOp.close();
});

test('the editor opens in Live and offers only Live and Raw text (#25475)',()=>{
 const ui=setup('# Title\n\nWords.\n');
 const modes=[...ui.body.querySelectorAll('.amd-modes .btn')].filter(b=>!b.hidden).map(b=>[b.textContent,b.getAttribute('aria-pressed')]);
 assert.deepEqual(modes,[['Live','true'],['Raw text','false']],'Live is pressed, Raw text is the other mode, Preview waits for Raw');
 assert.equal(ui.body.querySelector('.amd-mode-rendered'),null,'no Rendered text mode');assert.equal(ui.body.querySelector('.amd-text'),null,'no word-run editors');
 assert.match(ui.body.querySelector('.amd-hint').textContent,/Edit the document as it looks/);
 ui.body.querySelector('.amd-mode-raw').click();assert.equal(ui.body.querySelector('.amd-mode-raw').getAttribute('aria-pressed'),'true');assert.equal(ui.body.querySelector('.amd-raw').value,'# Title\n\nWords.\n');ui.close();
});
