import assert from 'node:assert/strict';
import {installDom,importUi} from './helpers/jsdom_env.mjs';
installDom({mode:'cloud'});
const {state}=await importUi('state');
const {readPageGlossary}=await importUi('glossary_data');
state.servers=[{id:'one',owner:true,status:'online',effective_mode:'launch'}];
let calls=0,release;
globalThis.fetch=url=>{calls++;assert.equal(url,'/api/remote/one/api/glossaries');return new Promise(r=>{release=r});};
const a=readPageGlossary('one','alpha'),b=readPageGlossary('one','beta');
assert.equal(calls,1,'teams share the in-flight request');
release(Response.json({teams:{alpha:[{term:'gate',meaning:'alpha'}],beta:[{term:'gate',meaning:'beta'}]}}));
assert.equal((await a)[0].meaning,'alpha');assert.equal((await b)[0].meaning,'beta');
await readPageGlossary('one','alpha');assert.equal(calls,1,'cached until change');
state.servers[0].owner=false;assert.deepEqual(await readPageGlossary('one','alpha'),[],'lost ownership blocks cached words');state.servers[0].owner=true;
document.dispatchEvent(new Event('coral-glossary-changed'));
const next=readPageGlossary('one','alpha');assert.equal(calls,2,'change invalidates cache');
const {forgetAccountMemory}=await importUi('local_store');forgetAccountMemory();release(Response.json({teams:{alpha:[{term:'private'}]}}));assert.deepEqual(await next,[],'late response discarded after account clear');
console.log('PASS page glossary: one read, team isolation, invalidation, ownership and late-account guard');

document.dispatchEvent(new Event('coral-glossary-changed'));const stale=readPageGlossary('one','alpha');document.dispatchEvent(new Event('coral-glossary-changed'));release(Response.json({teams:{alpha:[{term:'stale'}]}}));assert.deepEqual(await stale,[],'late response discarded after glossary change');

document.dispatchEvent(new Event('coral-glossary-changed'));
const legacyCalls=[];globalThis.fetch=async url=>{legacyCalls.push(url);return url.endsWith('/api/glossaries')?new Response('',{status:404}):Response.json({words:[{term:'legacy'}]})};
assert.equal((await readPageGlossary('one','legacy'))[0].term,'legacy');await readPageGlossary('one','legacy');assert.equal(legacyCalls.length,2,'one aggregate capability read plus the cached legacy team read');
console.log('PASS older linked Coral keeps cached per-team glossary');
