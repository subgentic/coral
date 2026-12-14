import assert from 'node:assert/strict';
import {installDom, importUi} from './helpers/jsdom_env.mjs';
installDom();
const {closeEscapeLayer}=await importUi('escape_layer');
const layer=document.createElement('section'), button=document.createElement('button');layer.append(button);document.body.append(layer);
let closed=0, page=0;
layer.addEventListener('keydown', e=>closeEscapeLayer(e,layer,()=>closed++));
document.addEventListener('keydown',()=>page++);
const esc=()=>button.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
esc();assert.equal(closed,1);assert.equal(page,0,'closing the preview never reaches the page');
for(const role of ['menu','dialog']){
 const above=document.createElement('div');above.setAttribute('role',role);above.getClientRects=()=>[{}];document.body.append(above);
 esc();assert.equal(closed,1,role+' above preview owns Escape');above.remove();
}
const input=document.createElement('input');layer.append(input);input.addEventListener('keydown',e=>e.preventDefault());input.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(closed,1,'a control already consumed Escape');
layer.setAttribute('role','dialog');layer.getClientRects=()=>[{}];esc();assert.equal(closed,2,'the phone preview itself is not another dialog');
console.log('PASS Escape layer: one close, no page fallback, menus/dialogs and consumed input keys retained');
