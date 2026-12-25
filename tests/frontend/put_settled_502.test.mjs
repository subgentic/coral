// Task #29487 (Hub #380067): a settings PUT that Coral Hub answers 502 is read back, never sent again. Saved and confirmed by the read: no false error. Read failed: the edits are kept and the line says the save is unconfirmed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'local' });
let calls = [];
let script = () => new Response('{}');
globalThis.fetch = window.fetch = async (url, init = {}) => {
    const call = { method: init.method || 'GET', url: String(url) };
    calls.push(call);
    return script(call);
};
const puts = () => calls.filter(c => c.method === 'PUT');
const bad = () => new Response('<html>bad gateway</html>', { status: 502 });

const { settlePut, unconfirmedSave } = await importUi('request_json');
const { saveSettings } = await importUi('team_settings_page');
const { createGuideRoster } = await importUi('team_guide_roster');

test('settlePut: a 2xx is ok, another status is refused, and only a 502 reads back', async () => {
    let reads = 0;
    const again = async () => { reads++; return Response.json({ a: 1 }); };
    assert.equal((await settlePut(new Response('{}'), again, () => true)).state, 'ok');
    assert.equal((await settlePut(new Response('{}', { status: 403 }), again, () => true)).state, 'refused');
    assert.equal(reads, 0, 'no read for a 2xx or a 403');
    assert.equal((await settlePut(bad(), again, j => j.a === 1)).state, 'confirmed');
    assert.equal((await settlePut(bad(), again, j => j.a === 2)).state, 'different');
    assert.equal((await settlePut(bad(), async () => new Response('x', { status: 502 }), () => true)).state, 'unconfirmed');
    assert.equal((await settlePut(bad(), async () => { throw new Error('offline'); }, () => true)).state, 'unconfirmed');
    assert.equal((await settlePut(bad(), async () => new Response('not json'), () => true)).state, 'unconfirmed');
});

const st = () => ({ boardSettingsURL: '/api/board/team1/settings', workingModeURL: '/api/board/team1/working-mode', team: 'team1' });

test('require a goal: a 502 then a read that holds the change is a save, with the PUT sent once', async () => {
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : Response.json({ require_goal: true, goal_requests: false }));
    const out = await saveSettings(st())({ require_goal: true }, { before: {}, values: { require_goal: true } });
    assert.deepEqual(puts().map(c => c.url), ['/api/board/team1/settings'], 'the PUT is not repeated');
    assert.equal(calls.filter(c => c.method === 'GET').length, 1, 'one read back');
    assert.ok(out && 'note' in out, 'it resolves: no false error');
});

test('goal requests: a 502 then a read that shows the old value says it did not save', async () => {
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : Response.json({ goal_requests: false }));
    await assert.rejects(saveSettings(st())({ goal_requests: true }, { before: {}, values: { goal_requests: true } }), e => /did not save/.test(e.message) && Array.isArray(e.saved) && !e.saved.includes('goal_requests'));
    assert.equal(puts().length, 1);
});

test('require a goal: a 502 and a failed read keeps the draft and says the save could not be confirmed', async () => {
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : new Response('', { status: 502 }));
    await assert.rejects(saveSettings(st())({ require_goal: true }, { before: {}, values: { require_goal: true } }), e => {
        assert.equal(e.message, unconfirmedSave('require a goal'));
        assert.ok(!e.saved.includes('require_goal'), 'not reported as saved: the field stays edited');
        return true;
    });
    assert.equal(puts().length, 1, 'the PUT is never retried');
    assert.equal(calls.filter(c => c.method === 'GET').length, 1);
});

test('the planning limits and the working mode read back the same way', async () => {
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : Response.json({ max_open_goals: 3, goals_need_approval: true }));
    const out = await saveSettings(st())({ max_open_goals: 3, goals_need_approval: true }, { before: {}, values: { max_open_goals: 3, goals_need_approval: true } });
    assert.ok(out);
    assert.equal(puts().length, 1);
    calls = [];
    script = c => {
        if (c.method === 'PUT') return bad();
        return Response.json({ mode: 'none', dependency_guidance: false, asks_are_tasks: false, custom_instructions: 'kept' });
    };
    const s = st();
    const res = await saveSettings(s)({ custom_instructions: 'kept' }, { before: { mode: 'none', dependency_guidance: false, asks_are_tasks: false, custom_instructions: '' }, values: { mode: 'none', dependency_guidance: false, asks_are_tasks: false, custom_instructions: 'kept' } });
    assert.ok(res);
    assert.equal(puts().length, 1, 'one PUT of the working mode');
    assert.equal(s.workingMode.custom_instructions, 'kept');
});

test('guide names: a 502 is read back; a failed read keeps the rows and never repeats the PUT', async () => {
    const roster = createGuideRoster('team1');
    const slot = document.createElement('div');
    document.body.append(slot);
    const field = roster.fields()[0];
    slot.append(document.createElement('div'));
    field.render(slot);
    script = () => Response.json({ roster: { 'hub-user-1234abcd': '' } });
    await roster.load();
    // type a name on the one drawn row
    const row = [...slot.querySelectorAll('.gr-name')][0];
    row.value = 'Ada'; row.dispatchEvent(new Event('input', { bubbles: true }));
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : Response.json({ roster: { 'hub-user-1234abcd': 'Ada' } }));
    const kept = await roster.save();
    assert.ok(kept.includes('Ada'), 'confirmed by the read');
    assert.equal(puts().length, 1);
    calls = [];
    script = c => (c.method === 'PUT' ? bad() : new Response('', { status: 502 }));
    await assert.rejects(roster.save(), e => e.message === unconfirmedSave('the guide names'));
    assert.equal(puts().length, 1, 'never retried');
    assert.equal([...slot.querySelectorAll('.gr-name')][0].value, 'Ada', 'the draft is still on the screen');
});

test.after(() => dom.window.close());
