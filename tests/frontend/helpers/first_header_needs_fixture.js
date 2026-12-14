'use strict';
// Real files on the runner's isolated Coral, so the Needs you opener and review lookup are exercised.
const assert = require('node:assert/strict');
const os = require('node:os');
async function seedNeedsFile(ev, html, state) {
    const api = (method, path, body, headers = { 'Content-Type': 'application/json' }) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)},headers:${JSON.stringify(headers)},body:${typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,body:await r.json()}))`);
    const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Header Writer' });
    state.sid = launch.body.session_id; state.sessionName = launch.body.session_name || launch.body.name;
    assert.ok(state.sid, 'isolated fixture session launched');
    state.team = 'first-header-' + process.pid + '-' + Date.now().toString(36);
    assert.ok((await api('POST', `/api/board/${state.team}/subscribe`, { subscriber_id: 'Header Writer', job_title: 'Writer', session_name: state.sessionName })).status < 300);
    const upload = async (name, text, previous) => {
        const out = await api('POST', `/api/agent/artifacts?session_id=${state.sid}&tag=for+review&question=Review+isolated+fixture`, text, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/html', ...(previous ? { 'X-Artifact-New-Version-Of': previous } : {}) });
        assert.ok(out.status < 300, 'isolated file upload: ' + JSON.stringify(out.body));
        return String(out.body.digest || out.body.id || out.body.hex || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
    };
    for (let i = 0; i < 11; i++) await upload(`sibling-${state.team}-${i}.html`, `<h1>Sibling ${i}</h1>`);
    state.name = `needs-${state.team}.html`;
    const previous = await upload(state.name, html + '\n<!-- earlier fixture version -->');
    state.hex = await upload(state.name, html, previous);
    assert.match(state.hex, /^[a-f0-9]{64}$/);
    assert.ok((await api('POST', `/api/artifacts/${state.hex}/comments`, { body: 'Please check this preview.', parent_id: null, anchor: { whole: true }, board: state.team })).status < 300, 'real comment seeded');
    return state;
}
module.exports = { seedNeedsFile };
