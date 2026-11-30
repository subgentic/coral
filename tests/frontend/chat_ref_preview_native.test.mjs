// Exercise the real preview controller with native bridge/media conditions, without AppKit.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
const dom = installDom({mode: 'local'}), w = dom.window;
w.webkit = { messageHandlers: { coral: { postMessage() {} } } };
let phone = false;
// A webview may report no hover/fine pointer: neither is a prerequisite for pointer events.
w.matchMedia = query => ({ matches: query.includes('max-width: 767px') ? phone : false, addEventListener() {}, removeEventListener() {} });
await importUi('chat_ref_preview');
Object.defineProperty(w.navigator, 'userAgent', {configurable:true, value:'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15'});
const reads = [];
globalThis.fetch = async url => { reads.push(String(url)); return {ok:true,json:async()=>({id:123,board_id:'native-team',title:'Native goal',state:'active',done_when:'Preview stays reachable'})}; };
const a = document.createElement('a');
a.className = 'chat-task-ref'; a.href='#'; a.textContent='goal #123';
Object.assign(a.dataset,{kind:'goal',id:'123',team:'native-team',server:''}); document.body.append(a);
const pointer = type => a.dispatchEvent(new w.MouseEvent(type,{bubbles:true,relatedTarget:document.body}));
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const dismiss = () => document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
mock.timers.enable({apis:['setTimeout']});
try {
    pointer('pointerover'); mock.timers.tick(399);
    assert.equal(document.querySelector('#chat-ref-preview'),null,'hover observes the approved dwell');
    pointer('pointerout'); mock.timers.tick(1);
    assert.equal(reads.length,0,'leaving before the dwell cancels the read');
    pointer('pointerover'); mock.timers.tick(400); await flush();
    assert.match(document.querySelector('#chat-ref-preview').textContent,/Native goal/,'native bridge and no fine-pointer media do not suppress hover');
    assert.equal(document.querySelector('#chat-ref-preview').getAttribute('role'),'region');
    assert.match(reads[0],/\/api\/board\/native-team\/goals\/123$/,'read belongs to the link team');
    dismiss();
    a.dispatchEvent(new w.FocusEvent('focusin',{bubbles:true})); mock.timers.tick(400); await flush();
    assert.ok(document.querySelector('#chat-ref-preview'),'keyboard focus has the same dwell');
    dismiss();
    phone=true; pointer('pointerover'); mock.timers.tick(400);
    assert.equal(document.querySelector('#chat-ref-preview'),null,'phone layout uses the sheet rather than hover');
    a.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0})); await flush();
    assert.equal(document.querySelector('#chat-ref-preview').getAttribute('role'),'dialog','narrow native window opens a sheet on click');
    assert.equal(document.querySelector('#chat-ref-preview').getAttribute('aria-modal'),'true');
    document.dispatchEvent(new w.Event('coral:route-changed'));
} finally { mock.timers.reset(); dom.window.close(); }
console.log('PASS preview native-shaped DOM: pointer dwell/cancel, focus, link team and narrow-window sheet (no AppKit/WebView run)');
