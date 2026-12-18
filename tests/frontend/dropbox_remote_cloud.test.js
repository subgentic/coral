// #27546: local Dropbox sharing is never offered on a Coral Hub page.
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
(async () => {
 const dom = new JSDOM('<!doctype html><script id="coral-boot" type="application/json">{"mode":"cloud"}</script><body></body>', {url:'https://hub.example.test/'});
 for(const k of ['window','document','location','navigator','localStorage','sessionStorage','HTMLElement','Node']) Object.defineProperty(globalThis,k,{value:dom.window[k],configurable:true});
 const root=path.resolve(__dirname,'../../coral-go/pkg/frontend/static');
 const load=name=>import(pathToFileURL(path.join(root,name)).href);
 assert.ok((await load('server_base.js')).isCloud());
 const host=document.createElement('div');document.body.append(host);
 const sharing=(await load('artifact_sharing.js')).artifactSharing(host,{footer:true});
 await sharing.open('a'.repeat(64),{server:'r7'});
 assert.ok(host.querySelector('[data-share="dropbox"]').hidden);
 console.log('PASS remote Dropbox hidden on Coral Hub');
 dom.window.close();
})().catch(e=>{console.error(e);process.exit(1)});
