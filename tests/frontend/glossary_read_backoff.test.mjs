// Task #26638 (coral-hub: GET /api/board/{project}/glossary about 95 times a minute through the Hub, each a closed-route 404): a failed glossary read is remembered.
// A 404 is not asked again for 10 minutes, a 500 or a network error not for 30 s, and a fresh read (the Glossary page) does not get past it; words are read again
// on a change event for that team or after five minutes. The clock is the test's own (Date.now), so nothing waits.
import assert from 'node:assert/strict';
import {installDom,importUi} from './helpers/jsdom_env.mjs';
installDom({mode:'local'});
const {readGlossary,glossaryWords}=await importUi('glossary_data');
let now=1_000_000;Date.now=()=>now;
let calls=0,answer=()=>new Response('{"error":"not found"}',{status:404});globalThis.fetch=async()=>{calls++;return answer();};
const read=(board,fresh=false)=>readGlossary('local',board,fresh).then(w=>w,e=>'error');

assert.equal(await read('gone'),'error','a 404 is an error to the caller');
for(let i=0;i<50;i++)assert.equal(await read('gone'),'error');
assert.equal(calls,1,'50 reads after a 404 ask once');
assert.equal(await read('gone',true),'error');assert.equal(calls,1,'a fresh read does not get past a 404');
now+=9*60_000;await read('gone');assert.equal(calls,1,'still nothing 9 minutes on');
now+=61_000;await read('gone');assert.equal(calls,2,'asked again after 10 minutes');
console.log('PASS a 404 is remembered for 10 minutes, a fresh read included');

calls=0;answer=()=>new Response('{}',{status:500});
assert.equal(await read('broken'),'error');for(let i=0;i<20;i++)await read('broken');await read('broken',true);
assert.equal(calls,1,'a 500 is remembered too');
now+=31_000;await read('broken');assert.equal(calls,2,'asked again after 30 s');
console.log('PASS a 500 is remembered for 30 s');

calls=0;answer=()=>{throw new TypeError('Failed to fetch');};
assert.equal(await read('offline'),'error');for(let i=0;i<20;i++)await read('offline');
assert.equal(calls,1,'no answer at all is remembered too');
console.log('PASS a network error is remembered for 30 s');

calls=0;
const seen=[];
let version=1;
answer=(_u,o)=>{
    const etag='"v'+version+'"', prior=o.headers?.['If-None-Match']||'';
    seen.push(prior);
    return prior===etag ? new Response(null,{status:304}) : Response.json({words:[{id:1,term:'slice'},...(version===2?[{id:2,term:'batch'}]:[])]},{headers:{ETag:etag}});
};
globalThis.fetch=async(u,o)=>{calls++;return answer(u,o);};
assert.equal((await read('team')).length,1);
version=2; // added by an agent elsewhere, without a page event
now+=299999;
document.dispatchEvent(new CustomEvent('coral-glossary-changed',{detail:{server:'local',board:'other'}}));
assert.equal((await read('team')).length,1);assert.equal(calls,1,'other teams do not invalidate the cache');
now++;
assert.equal((await read('team'))[1]?.term,'batch','an external edit arrives on the first read at five minutes');
document.dispatchEvent(new CustomEvent('coral-glossary-changed',{detail:{server:'local',board:'team'}}));
assert.equal((await read('team')).length,2);
assert.deepEqual(seen,['','"v1"','"v2"'],'a local change revalidates just that team immediately');
now+=299999;await read('team');assert.equal(calls,3,'a 304 restarts the five minute window');
now++;await read('team');assert.equal(calls,4,'the next conditional check is still scheduled after a 304');
console.log('PASS external words arrive after five minutes, local changes revalidate immediately');

now+=300000;
answer=()=>Response.json({}, {status:503});
assert.equal((await glossaryWords('local','team')).length,2,'decoration keeps verified words through a transient failure');
assert.equal(await read('team',true),'error','Settings still reports the failure');
now+=30000;
answer=()=>Response.json({}, {status:403});
assert.deepEqual(await glossaryWords('local','team'),[],'access refusal drops the cached glossary');
console.log('PASS glossary fallback preserves transient errors and clears words on refusal');
