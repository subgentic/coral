// Task #25981: Add computer, the second-Hub join, offers "Allow a private network address" (off by default, with one plain line), and sends allow_private only when it is ticked,
// so a computer on the person's own LAN or tailnet can be added from the main form. Run: node second_hub_join_private.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'cloud' });
const doc = dom.window.document;
HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
const { mountSecondHubJoin } = await importUi('second_hub_join');

let sent = [];
globalThis.fetch = async (url, init = {}) => { sent.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null }); return new Response(JSON.stringify({ join: 'j1', state: 'pending' }), { status: 200, headers: { 'Content-Type': 'application/json' } }); };
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
const fill = (el, v) => { el.value = v; el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
async function ask(tickIt) {
    sent = [];
    const m = mountSecondHubJoin({ taken: [] });
    await tick(30);
    const dlg = doc.querySelector('dialog.shj-dialog');
    const box = dlg.querySelector('input[type=checkbox]');
    assert.ok(box, 'the form has the private-address choice');
    assert.equal(box.checked, false, 'off by default');
    assert.match(dlg.textContent, /Allow a private network address/);
    assert.match(dlg.textContent, /LAN, your tailnet or this computer that you trust/);
    assert.match(dlg.textContent, /A plain http address is not encrypted/, 'the help says plain http is not encrypted (Security INFO)');
    const inputs = [...dlg.querySelectorAll('form input')];
    fill(inputs.find(i => i.type === 'text'), 'me@nas.local'); // the SSH address
    fill(inputs.find(i => i.type === 'url'), 'http://192.168.1.20:8420');
    if (tickIt) box.checked = true;
    dlg.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(30);
    const call = sent.find(c => c.url.endsWith('/api/servers/join'));
    m.unmount(); doc.querySelectorAll('dialog').forEach(d => d.remove());
    return call.body;
}
assert.equal((await ask(false)).allow_private, undefined, 'not ticked: the public-only default is kept');
assert.equal((await ask(true)).allow_private, true, 'ticked: allow_private is sent');
// a refusal for a private address: unticked, the panel names the choice that fixes it; ticked, it does not
globalThis.fetch = async () => new Response(JSON.stringify({ error: 'remote server URL resolves to a private or reserved IP address' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
async function refused(tickIt) {
    const m = mountSecondHubJoin({ taken: [] });
    await tick(30);
    const dlg = doc.querySelector('dialog.shj-dialog'), inputs = [...dlg.querySelectorAll('form input')];
    fill(inputs.find(i => i.type === 'text'), 'me@nas.local'); fill(inputs.find(i => i.type === 'url'), 'http://192.168.1.20:8420');
    if (tickIt) dlg.querySelector('input[type=checkbox]').checked = true;
    dlg.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(60);
    const text = dlg.textContent; m.unmount(); doc.querySelectorAll('dialog').forEach(d => d.remove());
    return text;
}
assert.match(await refused(false), /edit it and tick Allow a private network address/, 'unticked: the hint');
assert.doesNotMatch(await refused(true), /edit it and tick Allow a private network address/, 'ticked: no hint');
console.log('second_hub_join_private: ok');
process.exit(0);
