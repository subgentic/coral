import assert from 'node:assert/strict';
import { requestJson } from '../../coral-go/pkg/frontend/static/request_json.js';
import { apiFetch, apiRead } from '../../coral-go/pkg/frontend/static/server_base.js';
const original=globalThis.fetch;
let reply, seen;
globalThis.fetch=async (url, init)=>{seen={url,init};return reply;};
const response=(status,text)=>({ok:status>=200&&status<300,status,statusText:`S${status}`,text:async()=>text,json:async()=>JSON.parse(text),clone(){return response(status,text);}});
try {
    reply=response(200,'{"value":1}');
    assert.deepEqual(await requestJson('GET','/x'),{value:1});
    assert.deepEqual(seen,{url:'/x',init:{method:'GET'}});
    reply=response(204,'');
    assert.deepEqual(await requestJson('POST','/x',{a:1}),{});
    assert.deepEqual(seen.init,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"a":1}'});
    await requestJson('POST','/x',null); assert.equal(seen.init.body,'null');
    for(const [status,text,message,data] of [[403,'{"error":"denied","why":1}','denied',{error:'denied',why:1}],[502,'<html>bad</html>','HTTP 502',{}],[409,'null','HTTP 409',{}],[404,'{"error":42}','HTTP 404',{error:42}]]) {
        reply=response(status,text);
        await assert.rejects(requestJson('GET','/x'),e=>e.message===message&&e.status===status&&assert.deepEqual(e.data,data)===undefined);
    }
    reply=response(200,'bad json'); await assert.rejects(requestJson('GET','/x'),SyntaxError);
    reply={ok:true,status:200,text:async()=>{throw Error('body gone');}};
    assert.deepEqual(await requestJson('GET','/x'),{});

    // apiFetch: server routing, json shorthand (default POST, method override, header merge, null body, 204), and httpError with .status/.body/.data
    reply=response(200,'{"saved":true}');
    assert.deepEqual(await apiFetch('/api/items',{server:'x',json:{a:1}}),{saved:true});
    assert.deepEqual(seen,{url:'/api/remote/x/api/items',init:{method:'POST',headers:{'Content-Type':'application/json'},body:'{"a":1}'}});
    assert.deepEqual(await apiFetch('/api/items',{server:'x',method:'PUT',json:{a:2},headers:{'X-Test':'1'}}),{saved:true});
    assert.deepEqual(seen,{url:'/api/remote/x/api/items',init:{method:'PUT',headers:{'Content-Type':'application/json','X-Test':'1'},body:'{"a":2}'}});
    reply=response(204,'');
    assert.deepEqual(await apiFetch('/api/items',{json:null}),{});
    assert.equal(seen.url,'/api/items'); assert.equal(seen.init.body,'null');
    reply=response(200,'');
    assert.deepEqual(await apiFetch('/api/items',{method:'PUT',json:{b:1}}),{});
    reply=response(200,'not json');
    await assert.rejects(apiFetch('/api/items',{method:'PUT',json:{b:1}}),SyntaxError);
    let jsonCalls=0;
    reply={ok:true,status:200,text:async()=>{throw Error('text should not be called');},json:async()=>{jsonCalls++;return {viaJson:1};}};
    assert.deepEqual(await apiFetch('/api/items'),{viaJson:1});
    assert.equal(jsonCalls,1);
    reply={ok:true,status:200,text:async()=>'',json:async()=>({mocked:1})};
    assert.deepEqual(await apiFetch('/api/items'),{mocked:1});
    reply=response(403,'{"error":"operator_only","detail":1}');
    await assert.rejects(apiFetch('/api/items',{server:'x'}),e=>e.message==='operator_only'&&e.status===403&&e.data?.detail===1);
    reply=response(409,'{"error":"coral_too_old","min":"2.3.0"}');
    await assert.rejects(apiFetch('/api/items',{server:'x'}),e=>e.code==='coral_too_old'&&e.min==='2.3.0');

    // apiRead: optional read returns parsed JSON or null (non-2xx, invalid JSON, network error) and routes via server without leaking it into init
    reply=response(200,'{"ok":1}');
    assert.deepEqual(await apiRead('/api/items',{server:'x',cache:'no-store'}),{ok:1});
    assert.deepEqual(seen,{url:'/api/remote/x/api/items',init:{cache:'no-store'}});
    assert.deepEqual(await apiRead('/api/items',{server:'x'}),{ok:1});
    assert.deepEqual(seen,{url:'/api/remote/x/api/items',init:undefined});
    reply=response(404,'{"error":"missing"}');
    assert.equal(await apiRead('/api/items',{server:'x'}),null);
    reply=response(200,'not json');
    assert.equal(await apiRead('/api/items'),null);

    const network=Error('offline');globalThis.fetch=async()=>{throw network;};
    await assert.rejects(requestJson('GET','/x'),e=>e===network);
    assert.equal(await apiRead('/api/items',{server:'x'}),null);
} finally {globalThis.fetch=original;}
console.log('request_json: body, empty response, server errors, invalid JSON, apiFetch and apiRead preserved');
