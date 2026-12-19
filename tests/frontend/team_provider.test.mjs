import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../../coral-go/pkg/frontend/static/team_provider.js', import.meta.url), 'utf8');
const { checkTeamProviders, selectTeamProvider, templateMemberProvider, TEAM_PROVIDER_TYPES } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const checks = Object.fromEntries(TEAM_PROVIDER_TYPES.map(type => [type, { found: ['codex', 'gemini'].includes(type) }]));
assert.equal(selectTeamProvider(checks), 'codex');
assert.equal(selectTeamProvider(checks, 'gemini'), 'agy');
assert.equal(selectTeamProvider(checks, 'claude'), 'codex');
const fallback = templateMemberProvider({ agent_type: 'claude', model: 'opus', flags: '--claude-only' }, { checks, type: 'codex' });
assert.equal(fallback.agent_type, 'codex'); assert.equal(fallback.model, ''); assert.equal(fallback.flags, ''); assert.equal(fallback.permission_mode, 'auto'); assert.equal(fallback.fallback, true);
assert.equal(templateMemberProvider({ agent_type: 'gemini' }, { checks, type: 'codex' }).agent_type, 'agy');
const calls = [];
const result = await checkTeamProviders('other-computer', async (server, url) => { calls.push([server, url]); const type = new URL(url, 'http://test').searchParams.get('type'); return { ok: true, json: async () => checks[type] }; });
assert.equal(result.type, 'codex'); assert.equal(calls.length, 7); assert.ok(calls.every(([server]) => server === 'other-computer'));
const failed = await checkTeamProviders('local', async () => { throw Error('offline'); });
assert.equal(failed.type, ''); assert.equal(failed.unknown, true);
assert.equal(selectTeamProvider({ codex: { found: true, refused: 'unsafe' } }), '');
// task #26035: a signed-in CLI before one the CLI says is signed out; a sign-in nobody could ask (undefined) is not signed out; signed out is still better than none
assert.equal(selectTeamProvider({ claude: { found: true, signed_in: false }, codex: { found: true, signed_in: true } }), 'codex');
assert.equal(selectTeamProvider({ claude: { found: true, signed_in: false }, codex: { found: true, signed_in: true } }, 'claude'), 'codex');
assert.equal(selectTeamProvider({ claude: { found: true }, codex: { found: true, signed_in: true } }), 'claude');
assert.equal(selectTeamProvider({ claude: { found: true, signed_in: false }, codex: { found: false } }), 'claude');
assert.equal(templateMemberProvider({ agent_type: 'claude' }, { checks: { claude: { found: true, signed_in: false }, codex: { found: true, signed_in: true } }, type: 'codex' }).agent_type, 'codex');
const asked = [];
await checkTeamProviders('local', async (server, url) => { asked.push(new URL(url, 'http://test').searchParams.get('signin')); return { ok: true, json: async () => ({ found: false }) }; });
assert.deepEqual(asked, ['1', '1', null, null, null, null, null], 'Claude and Codex are asked whether they are signed in; the others cannot be');
console.log('team_provider: signed in first, installed default, fallback, aliases, all CLIs, target server and unknown checks pass');

// #27987: one deadline covers the fetch and response body, preserves answered
// providers, aborts pending requests, and ignores late answers after returning.
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const timers = new Map(); let nextTimer = 0;
globalThis.setTimeout = (fn, ms) => { const id = ++nextTimer; timers.set(id,{fn,ms}); return id; };
globalThis.clearTimeout = id => timers.delete(id);
try {
    let late; const signals = [];
    const pending = checkTeamProviders('remote', async (server,url,options) => {
        signals.push(options.signal);
        const type = new URL(url,'http://test').searchParams.get('type');
        if(type==='pi') return new Promise(resolve=>{late=resolve;});
        if(type==='hermes') return {ok:true,json:()=>new Promise(()=>{})};
        return {ok:true,json:async()=>({found:type==='codex',signed_in:true})};
    },'claude');
    for(let i=0;i<10;i++) await Promise.resolve();
    assert.equal(timers.size,1,'one aggregate deadline, not seven serial waits');
    const deadline=[...timers.values()][0];assert.ok(deadline.ms>0&&deadline.ms<=10000,'provider selection has a short finite deadline');
    deadline.fn();
    const bounded=await pending;
    assert.equal(bounded.type,'codex','answered ready providers remain selectable');assert.equal(bounded.unknown,true);
    assert.equal(bounded.checks.pi,null);assert.equal(bounded.checks.hermes,null,'a stalled response body is bounded too');
    assert.ok(signals.every(signal=>signal?.aborted),'timeout aborts pending requests');
    assert.equal(timers.size,0,'deadline timer is cleared');
    late({ok:true,json:async()=>({found:true})});for(let i=0;i<10;i++) await Promise.resolve();
    assert.equal(bounded.checks.pi,null,'late answer cannot mutate the result after timeout');
    await checkTeamProviders('local',async()=>({ok:true,json:async()=>({found:false})}));
    assert.equal(timers.size,0,'successful checks clear the deadline too');
} finally {globalThis.setTimeout=realSetTimeout;globalThis.clearTimeout=realClearTimeout;}
console.log('team_provider: stalled fetch/body bounded, answered provider retained, abort and timer cleanup, late answers ignored');
