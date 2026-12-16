// #11370: the set-up-over-SSH flow of the Servers tab. The hub does the work; the page walks the person through plan, connect and run, shows the host fingerprints and the terms as TEXT, sends back only
// "I accept" and the digest of the terms that were shown (never a key), and keeps Set up, Upgrade and Remove disabled until what must be confirmed is. Run: node server_ssh_setup.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'local' });
const doc = dom.window.document;
const { mountSshSetup } = await importUi('server_ssh_setup');

const options = { hosts: ['build-box', 'second'], acceptance_label: 'hub-owner@my-mac', records_acceptance: true };
const steps = (states = {}) => ['connect', 'detect', 'install', 'start', 'register'].map(n => ({ name: n, title: `Step ${n}`, state: states[n] || 'pending', detail: n === 'detect' && states.detect === 'ok' ? 'Linux x86_64, tmux found.' : '' }));

let calls, polls, planKind, runBody;
function hub({ keys = [], failConnect = false, keyChanged = false, kind = 'setup', extra = {}, staleKeys = null } = {}) {
    calls = []; polls = 0; runBody = null;
    globalThis.fetch = async (url, init = {}) => {
        const method = init.method || 'GET';
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ method, path: String(url), body });
        const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
        if (url === '/api/servers/provision/options') return json(options);
        if (url === '/api/servers/provision/plan') {
            planKind = body.action || 'setup';
            return json({ plan: 'p1', target: body.target || 'build-box (from your SSH config)', server_id: body.server_id || 'ssh-box', label: 'Build box', kind: planKind, phase: 'planned', steps: steps(), delete_data: !!body.delete_data }, 201);
        }
        if (url === '/api/servers/provision/p1/connect') {
            if (keyChanged) return json({ plan: 'p1', kind: planKind, phase: 'failed', error: 'The host key has changed since you confirmed it. This may be a different computer.', key_changed: true, steps: steps({ connect: 'failed' }) });
            if (failConnect) return json({ plan: 'p1', kind: planKind, phase: 'failed', error: 'Could not connect.', steps: steps({ connect: 'failed' }) });
            return json({ plan: 'p1', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: planKind, phase: keys.length ? 'needs_keys' : 'connected', ...extra, host_keys: keys, system: 'Linux x86_64', steps: steps() });
        }
        if (url === '/api/servers/provision/p1/forget-key') return json({ plan: 'p1', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: planKind, phase: 'planned', forgotten_keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:oldoldold<img src=x onerror=alert(1)>' }], steps: steps() });
        if (url === '/api/servers/provision/p1/run' && staleKeys && !staleKeys.served) {
            staleKeys.served = true; runBody = body;
            return json({ error: 'the host keys shown are not the ones this computer has now: check the fingerprints again before confirming' }, 400);
        }
        if (url === '/api/servers/provision/p1' && method === 'GET' && staleKeys && staleKeys.served && !staleKeys.after) return json({ plan: 'p1', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind: planKind, phase: 'needs_keys', host_keys: staleKeys.keys, steps: steps() });
        if (url === '/api/servers/provision/p1/run') {
            if (staleKeys) staleKeys.after = true; // the second press, with the new keys, runs
            runBody = body;
            return json({ plan: 'p1', kind: planKind, phase: 'running', steps: steps({ connect: 'ok' }) }, 202);
        }
        if (url === '/api/servers/provision/p1' && method === 'GET') {
            polls++;
            return polls < 2 ? json({ plan: 'p1', kind: planKind, phase: 'running', steps: steps({ connect: 'ok', detect: 'ok' }) })
                : json({ plan: 'p1', kind: planKind, phase: 'done', steps: steps({ connect: 'ok', detect: 'ok', install: 'ok', start: 'ok', register: 'ok' }) });
        }
        if (url === '/api/servers/provision/p1' && method === 'DELETE') return json({ status: 'cancelled' });
        return json({}, 404);
    };
}

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
async function until(fn, what) { for (let i = 0; i < 200; i++) { if (fn()) return; await tick(); } assert.fail('timed out: ' + what); }
const $ = (host, sel) => host.querySelector(sel);
const btn = (host, label) => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label);

function fresh() { const host = doc.createElement('div'); doc.body.append(host); return host; }

// ── setup: plan, connect, keys, terms, run, progress ──────────────────────────────────────────────
{
    hub({ keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:abc<img src=x onerror=alert(1)>' }] });
    const host = fresh();
    let closed = 0, changed = 0;
    mountSshSetup(host, { mode: 'setup', pollMs: 5, onClose: () => closed++, onChanged: () => changed++ });
    await until(() => $(host, '#ssh-host'), 'the target form');
    const opts = [...host.querySelectorAll('#ssh-picked option')].map(o => o.value);
    assert.deepEqual(opts, ['', 'build-box', 'second'], 'the SSH config hosts are the choices');

    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    assert.deepEqual(calls.filter(c => c.path.includes('plan')).map(c => c.body), [{ target: 'user@box.example.com' }]);
    assert.ok(!calls.some(c => c.path.endsWith('/connect')), 'the plan screen connected before the press');
    assert.ok(host.textContent.includes('Nothing has connected yet'));
    assert.equal(host.querySelectorAll('.ssh-step').length, 5, 'the steps are listed');

    btn(host, 'Connect').click();
    await until(() => $(host, '#ssh-keys-ok'), 'the fingerprints');
    assert.equal(host.querySelector('.ssh-key-fp').textContent, 'SHA256:abc<img src=x onerror=alert(1)>');
    assert.equal(host.querySelector('img'), null, 'a fingerprint from the hub became markup');
    assert.equal(host.querySelector('.ssh-terms'), null, 'no terms are shown: the person accepted them when they opened Coral');
    assert.ok(!/By pressing|you accept/.test(host.textContent), 'the dialog asks for no acceptance');
    assert.equal(host.querySelector('.ssh-consent').textContent, 'That computer records who accepted (hub-owner@my-mac), when, and which version.', 'the one line is information');
    assert.ok(host.textContent.includes('hub-owner@my-mac'), 'the record names the hub computer');
    const go = btn(host, 'Set up');
    assert.equal(go.disabled, true, 'Set up is pressed only after the fingerprints are confirmed');
    $(host, '#ssh-keys-ok').checked = true; $(host, '#ssh-keys-ok').dispatchEvent(new dom.window.Event('change'));
    assert.equal(btn(host, 'Set up').disabled, false);

    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { accept_keys: true, key_fingerprints: ['SHA256:abc<img src=x onerror=alert(1)>'], backend: 'pty' }, 'the key confirmation with the fingerprints that were shown (the hub trusts only those), and the backend choice (pty by default): no key, and no terms (the hub makes the acceptance from its own)');
    await until(() => host.textContent.includes('Done. The computer is in your list.'), 'the progress to finish');
    assert.ok(changed >= 1, 'the server list was not told');
    btn(host, 'Close').click();
    assert.equal(closed, 1);
}

// ── a host whose key is already known: no fingerprint step ────────────────────────────────────────
{
    hub({ keys: [] });
    const host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-picked').value = 'build-box'; $(host, '#ssh-picked').dispatchEvent(new dom.window.Event('change'));
    assert.equal($(host, '#ssh-host').disabled, true, 'a picked host and a typed one at once');
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    assert.deepEqual(calls.find(c => c.path.endsWith('/plan')).body, { alias: 'build-box' });
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Set up'), 'the terms');
    assert.equal($(host, '#ssh-keys-ok'), null);
    assert.equal(btn(host, 'Set up').disabled, false);
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { backend: 'pty' }, 'no terms are sent: the hub makes the acceptance (only the backend choice)');
}

// ── a failure says the hub's fixed sentence, and nothing is run ──────────────────────────────────
{
    hub({ failConnect: true });
    const host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-host'), 'the form');
    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => host.querySelector('[role="alert"]'), 'the failure');
    assert.equal(host.querySelector('[role="alert"]').textContent, 'Set up did not finish.');
    assert.equal(host.querySelector('.ssh-failure-detail').open, false);
    assert.match(host.querySelector('.ssh-failure-detail').textContent, /Could not connect\./);
    assert.equal(runBody, null);
    assert.equal(btn(host, 'Set up'), undefined, 'a failed connect offers Set up');
    btn(host, 'Edit').click();
    await until(() => $(host, '#ssh-host'), 'Edit returns to the form');
    assert.equal($(host, '#ssh-host').value, 'user@box.example.com');
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the edited plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Retry'), 'the failed edited plan');
    const plansBefore = calls.filter(c => c.path.endsWith('/plan')).length;
    const connectsBefore = calls.filter(c => c.path.endsWith('/connect')).length;
    btn(host, 'Retry').click();
    await until(() => btn(host, 'Connect'), 'Retry returns a fresh plan to review');
    assert.equal(calls.filter(c => c.path.endsWith('/plan')).length, plansBefore + 1);
    assert.equal(calls.filter(c => c.path.endsWith('/connect')).length, connectsBefore, 'Retry does not skip Connect or confirmation');
    assert.equal(runBody, null);

}

// ── an empty form says what to do and sends nothing ───────────────────────────────────────────────
{
    hub();
    const host = fresh();
    mountSshSetup(host, { mode: 'setup' });
    await until(() => $(host, '#ssh-host'), 'the form');
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => host.querySelector('[role="alert"]'), 'the message');
    assert.match(host.querySelector('[role="alert"]').textContent, /Choose a host/);
    assert.ok(!calls.some(c => c.path.endsWith('/plan')));
}

// ── remove: the name must be typed; the plan says whether the data goes ───────────────────────────
{
    hub();
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'remove', deleteData: true, pollMs: 5 });
    await until(() => btn(host, 'Connect'), 'the plan');
    assert.deepEqual(calls.find(c => c.path.endsWith('/plan')).body, { server_id: 'ssh-box', action: 'remove', delete_data: true });
    assert.ok(host.textContent.includes('Deleted too'), 'the plan does not say the data goes');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Remove'), 'the confirm');
    assert.equal(btn(host, 'Remove').disabled, true, 'Remove before the name is typed');
    assert.equal(host.querySelector('.ssh-terms'), null, 'a remove shows no terms');
    $(host, '#ssh-typed').value = 'ssh-bo'; $(host, '#ssh-typed').dispatchEvent(new dom.window.Event('input'));
    assert.equal(btn(host, 'Remove').disabled, true);
    $(host, '#ssh-typed').value = 'ssh-box'; $(host, '#ssh-typed').dispatchEvent(new dom.window.Event('input'));
    assert.equal(btn(host, 'Remove').disabled, false);
    btn(host, 'Remove').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { confirm: 'ssh-box' }, 'a remove sends the typed name and no terms');
}

// ── upgrade: says it is a downgrade over a newer one, says what is recorded, and that a failure leaves it stopped ──
{
    hub();
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', pollMs: 5 });
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Upgrade'), 'the confirm');
    assert.match(host.textContent, /If it fails after Coral was stopped, Coral on that computer stays stopped/); // a newer computer is the downgrade page's (server_upgrade_page.test.mjs)
    assert.match(host.textContent, /stays stopped/);
    assert.equal(host.querySelector('.ssh-terms'), null, 'an upgrade shows no terms either');
    assert.ok(host.querySelector('.ssh-consent'), 'but says what the computer records');
    btn(host, 'Upgrade').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, {}, 'no terms are sent: the hub makes the acceptance');
}

// ── a changed host key offers Forget this host key, which asks the hub, then starts over and trusts nothing ─────
{
    hub({ keyChanged: true });
    const host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-host'), 'the form');
    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Forget this host key'), 'the Forget button on a changed key');
    assert.match(host.textContent, /If you did not expect it, do not: it may be a different computer/, 'the warning is on the page');
    assert.equal(calls.some(c => c.path.endsWith('/forget-key')), false, 'nothing is forgotten until the person presses it');
    btn(host, 'Forget this host key').click();
    await until(() => btn(host, 'Connect'), 'the setup back at the start');
    const forget = calls.find(c => c.path.endsWith('/forget-key'));
    assert.equal(forget.method, 'POST');
    assert.equal(forget.body, null, 'nothing is sent with it: no host, no key');
    assert.match(host.textContent, /now forgotten: ssh-ed25519 SHA256:oldoldold/, 'the forgotten key is shown, to set beside the new one');
    assert.equal(host.querySelector('img'), null, 'a fingerprint from the hub became markup');
    assert.equal(btn(host, 'Set up'), undefined, 'nothing was trusted by forgetting');
    assert.equal(host.querySelector('[role="alert"]'), null);
    // a failure that is not a changed key has no such button
    hub({ failConnect: true });
    const other = fresh();
    mountSshSetup(other, { mode: 'setup', pollMs: 5 });
    await until(() => $(other, '#ssh-host'), 'the form');
    $(other, '#ssh-host').value = 'user@box.example.com'; $(other, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(other, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(other, 'Connect'), 'the plan');
    btn(other, 'Connect').click();
    await until(() => other.querySelector('[role="alert"]'), 'the failure');
    assert.equal(btn(other, 'Forget this host key'), undefined, 'only a changed key offers it');
}
// ── cancel asks the hub to drop the plan ─────────────────────────────────────────────────────────
{
    hub();
    const host = fresh();
    let closed = 0;
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'stop', onClose: () => closed++ });
    await until(() => btn(host, 'Cancel'), 'the plan');
    btn(host, 'Cancel').click();
    await until(() => closed === 1, 'close');
    assert.ok(calls.some(c => c.method === 'DELETE' && c.path === '/api/servers/provision/p1'), 'the plan was left on the hub');
}
// ── a stop that was left while it ran is found again (#12372): the flow opens on the hub's plan, keeps watching it, and shows how it ended ──
{
    hub(); planKind = 'stop';
    const host = fresh();
    let changed = 0;
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'stop', resume: 'p1', pollMs: 5, onChanged: () => changed++ });
    await until(() => host.querySelector('.ssh-steps'), 'the steps of the plan the hub has');
    assert.ok(calls.some(c => c.method === 'GET' && c.path === '/api/servers/provision/p1'), 'it read the plan from the hub');
    assert.ok(!calls.some(c => c.path === '/api/servers/provision/plan'), 'it made no new plan');
    assert.ok(!calls.some(c => c.path.endsWith('/run')), 'and started nothing');
    await until(() => changed === 1 && btn(host, 'Close'), 'the plan finished while it was shown');
    assert.ok(polls >= 2, 'it kept polling until the plan ended: ' + polls);
}
{ // a plan the hub no longer has (it expired or was dismissed) says so
    hub(); planKind = 'stop';
    globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).endsWith('/options') ? options : { error: 'no such setup' }), { status: String(url).endsWith('/options') ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'stop', resume: 'gone', pollMs: 5 });
    await until(() => host.querySelector('[role="alert"]'), 'the sentence');
    assert.match(host.textContent, /no such setup|no longer on the hub/);
}
// QA's two shapes of the resume (#12372): a plan that already ended opens on its result and is not polled again, a failed one on its failure, and a running one goes on being polled until it ends
for (const [phase, word] of [['done', /Done/], ['failed', /did not|could not|Could not|failed/i]]) {
    hub(); planKind = 'stop'; let gets = 0;
    globalThis.fetch = async (url, init = {}) => {
        const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
        if (url === '/api/servers/provision/options') return json(options);
        if (url === '/api/servers/provision/p1' && (init.method || 'GET') === 'GET') { gets++; return json({ plan: 'p1', kind: 'stop', phase, error: phase === 'failed' ? 'Could not stop Coral on that computer.' : '', steps: steps({ connect: 'ok', detect: phase === 'done' ? 'ok' : 'failed' }) }); }
        return json({}, 404);
    };
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'stop', resume: 'p1', pollMs: 5 });
    await until(() => btn(host, 'Close'), `the ${phase} plan opens on its result`);
    assert.match(host.textContent, word, `${phase}: the result is on the screen`);
    const seen = gets;
    await tick(60);
    assert.equal(gets, seen, `${phase}: an ended plan is read once and not polled again`);
    assert.equal(seen, 1);
}

// ── a failed restart shows the commands to run by hand under its step, as text in one block (#12947) ──────────────────────────────────
{
    hub(); planKind = 'upgrade';
    const help = ['# To see why, and to start it yourself, sign in to that computer and run these lines.', 'tail -n 40 ~/.coral-server/coral.log', 'kill "$(cat ~/.coral-server/coral.pid)"',
        'start-the-release-line <img src=x onerror=alert(1)> & echo started', '# Then choose Upgrade here again.'];
    globalThis.fetch = async (url, init = {}) => {
        const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
        if (url === '/api/servers/provision/options') return json(options);
        if (url === '/api/servers/provision/p1' && (init.method || 'GET') === 'GET') {
            return json({ plan: 'p1', kind: 'upgrade', phase: 'failed', error: 'The new release could not be started on that computer: its start command ended with code 9.', steps: [
                { name: 'install', title: 'Install', state: 'ok', detail: 'Installed.' },
                { name: 'restart', title: 'Restart Coral', state: 'failed', detail: 'The new release could not be started on that computer: its start command ended with code 9.', help },
                { name: 'verify', title: 'Check the new release', state: 'pending' }] });
        }
        return json({}, 404);
    };
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', resume: 'p1', pollMs: 5 });
    await until(() => host.querySelector('.ssh-step-help'), 'the commands under the failed step');
    const pre = host.querySelector('.ssh-step-help');
    assert.equal(pre.tagName, 'PRE', 'one block of preformatted text');
    assert.equal(pre.textContent, help.join('\n'), 'the lines, one to a line, exactly');
    assert.equal(host.querySelector('img'), null, 'a line from the hub became markup');
    assert.equal(host.querySelectorAll('.ssh-step-help').length, 1, 'only the failed step has them');
    assert.ok(pre.closest('.ssh-step').classList.contains('ssh-step-failed'), 'and it is under the failed step');
    assert.equal(pre.tabIndex, 0, 'a keyboard can reach it to scroll or select');
    assert.ok(pre.getAttribute('aria-label'), 'and it is named');
}

// ── the data folder on that computer is a setting the person can set (a Coral set up by hand keeps its data in .coral) ──
{
    const { cleanDataDir, dataDirOk, dataDirProblem } = await importUi('server_ssh_setup');
    assert.equal(cleanDataDir('  ~/.coral/ '), '.coral', 'a typed ~/ and a trailing slash are dropped');
    assert.equal(cleanDataDir('/x/y'), 'x/y');
    for (const ok of ['', '.coral', 'my-coral/data', '.coral-server/data']) assert.equal(dataDirOk(ok), true, ok);
    for (const bad of ['..', '../x', 'a/../b', 'a..b', 'my..coral/data', 'x/y..', 'a.', 'a b', 'a;b', '-x', '$HOME', 'a//b', 'a/b/c/d/e/f', '.ssh', '.ssh/x', '.gnupg', '.config/data']) assert.equal(dataDirOk(bad), false, bad);
    assert.match(dataDirProblem('.ssh'), /keys or settings/, 'a folder of keys says why');
    assert.match(dataDirProblem('../x'), /plain folder names/, 'a bad name says why');
    assert.equal(dataDirOk('.ssh-old') && dataDirOk('myconfig/.config'), true, 'only a first name of .ssh, .gnupg or .config is refused');

    hub({ keys: [] });
    let host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-picked').value = 'build-box'; $(host, '#ssh-picked').dispatchEvent(new dom.window.Event('change'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Set up'), 'the connected step');
    const input = $(host, '#ssh-datadir-input');
    assert.ok(input, 'the data folder is a field of the set up');
    assert.equal(input.value, '', 'empty is the default');
    assert.match($(host, '#ssh-datadir-note').textContent, /~\/\.coral-server\/data/, 'and the note says what the default is');
    input.value = '../x'; input.dispatchEvent(new dom.window.Event('input'));
    assert.equal(input.getAttribute('aria-invalid'), 'true', 'a folder that goes up is flagged');
    assert.match($(host, '#ssh-datadir-note').textContent, /Set up waits until this is fixed/, 'and the note says why Set up is closed');
    assert.equal(btn(host, 'Set up').disabled, true, 'Set up is closed while the folder is not one Coral will use');
    input.value = '.ssh'; input.dispatchEvent(new dom.window.Event('input'));
    assert.match($(host, '#ssh-datadir-note').textContent, /keys or settings/, 'a folder of keys is refused with its reason');
    assert.equal(btn(host, 'Set up').disabled, true);
    btn(host, 'Use .coral (a Coral set up by hand)').click();
    assert.equal($(host, '#ssh-datadir-input').value, '.coral');
    assert.match($(host, '#ssh-datadir-note').textContent, /~\/\.coral\./, 'the note says what will be used');
    assert.equal(btn(host, 'Set up').disabled, false, 'and open again once it is');
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { backend: 'pty', data_dir: '.coral' }, 'the chosen folder is sent');
}

// ── the port Coral listens on over there is a setting too (#13081): 1024 to 65535, default 8420 ──
{
    const { portProblem, portOk } = await importUi('server_ssh_setup');
    for (const ok of ['', '  ', '1024', '8420', '8461', '65535']) assert.equal(portOk(ok), true, ok);
    for (const bad of ['80', '1023', '65536', '99999', '08420', '84 20', '8420;ls', '-1', '8.4', 'abc', '+8461']) assert.equal(portOk(bad), false, bad);
    assert.match(portProblem('80'), /1024 to 65535/, 'a bad port says why');

    hub({ keys: [] });
    let host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-picked').value = 'build-box'; $(host, '#ssh-picked').dispatchEvent(new dom.window.Event('change'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Set up'), 'the connected step');
    const pin = $(host, '#ssh-port-input');
    assert.ok(pin, 'the port is a field of the set up');
    assert.equal(pin.value, '', 'empty is the default');
    assert.match($(host, '#ssh-port-note').textContent, /Default: 8420/);
    pin.value = '80'; pin.dispatchEvent(new dom.window.Event('input'));
    assert.equal(pin.getAttribute('aria-invalid'), 'true', 'a port below 1024 is flagged');
    assert.match($(host, '#ssh-port-note').textContent, /Set up waits until this is fixed/);
    assert.equal(btn(host, 'Set up').disabled, true, 'Set up is closed while the port is not one Coral can use');
    pin.value = '8461'; pin.dispatchEvent(new dom.window.Event('input'));
    assert.match($(host, '#ssh-port-note').textContent, /port 8461/, 'the note says where Coral will listen');
    assert.equal(btn(host, 'Set up').disabled, false, 'and Set up opens again');
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { backend: 'pty', port: 8461 }, 'the chosen port is sent as a number');

    // the default is not sent
    hub({ keys: [] });
    host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-picked').value = 'build-box'; $(host, '#ssh-picked').dispatchEvent(new dom.window.Event('change'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Set up'), 'the connected step');
    $(host, '#ssh-port-input').value = '8420'; $(host, '#ssh-port-input').dispatchEvent(new dom.window.Event('input'));
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.deepEqual(runBody, { backend: 'pty' }, 'port 8420 is the default and is not sent');
}

// ── task #26890: "Start Coral when this computer starts" is checked by default; unchecked sends start_at_boot=false ──
{
    for (const unchecked of [false, true]) {
        hub({ keys: [] });
        const host = fresh();
        mountSshSetup(host, { mode: 'setup', pollMs: 5 });
        await until(() => $(host, '#ssh-picked'), 'the form');
        $(host, '#ssh-picked').value = 'build-box'; $(host, '#ssh-picked').dispatchEvent(new dom.window.Event('change'));
        $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
        await until(() => btn(host, 'Connect'), 'the plan');
        btn(host, 'Connect').click();
        await until(() => btn(host, 'Set up'), 'the connected step');
        const cb = $(host, '#ssh-boot-start');
        assert.ok(cb, 'the choice is on the page');
        assert.equal(cb.checked, true, 'checked by default');
        assert.match(cb.closest('label').textContent, /Start Coral when this computer starts/);
        if (unchecked) { cb.checked = false; cb.dispatchEvent(new dom.window.Event('change')); }
        btn(host, 'Set up').click();
        await until(() => runBody, 'the run');
        assert.deepEqual(runBody, unchecked ? { backend: 'pty', start_at_boot: false } : { backend: 'pty' }, unchecked ? 'unchecked sends start_at_boot=false' : 'checked sends nothing (the hub default is to start at boot)');
    }
}

// ── the host-key confirmation is its own gate: no field's validity, redraw or correction can open Set up while the box is unticked (#13081, UI Reviewer's MUST) ──
for (const field of ['dataDir', 'port']) {
    for (const order of ['untick-then-fix', 'fix-then-untick']) {
        hub({ keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:abc' }] });
        const host = fresh();
        mountSshSetup(host, { mode: 'setup', pollMs: 5 });
        await until(() => $(host, '#ssh-picked'), 'the form');
        $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
        $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
        await until(() => btn(host, 'Connect'), 'the plan');
        btn(host, 'Connect').click();
        await until(() => $(host, '#ssh-keys-ok'), 'the host keys');
        const id = field === 'port' ? '#ssh-port-input' : '#ssh-datadir-input';
        const bad = field === 'port' ? '80' : '../x', good = field === 'port' ? '8461' : '.coral';
        const type = (v) => { const i = $(host, id); i.value = v; i.dispatchEvent(new dom.window.Event('input')); };
        const box = () => $(host, '#ssh-keys-ok');
        const label = `${field}, ${order}: `;
        assert.equal(btn(host, 'Set up').disabled, true, label + 'closed until the keys are confirmed');
        type(bad);
        if (order === 'untick-then-fix') { box().click(); box().click(); } // ticked, then unticked: each is a redraw while the field is invalid
        else { box().click(); }          // ticked while the field is invalid
        type(good);
        if (order === 'fix-then-untick') box().click(); // unticked after the field became valid
        assert.equal(box().checked, false, label + 'the box is unticked');
        assert.equal(btn(host, 'Set up').disabled, true, label + 'Set up stays closed with the box unticked, whatever the field did');
        btn(host, 'Set up').click(); // even a click that reaches run() sends nothing
        await new Promise(r => setTimeout(r, 30));
        assert.equal(runBody, null, label + 'nothing was sent without the confirmation');
        box().click();
        assert.equal(btn(host, 'Set up').disabled, false, label + 'ticked and valid: open');
        type(bad);
        assert.equal(btn(host, 'Set up').disabled, true, label + 'ticked but invalid: closed again');
        type(good);
        btn(host, 'Set up').click();
        await until(() => runBody, 'the run');
        assert.equal(runBody.accept_keys, true, label + 'the confirmation is sent once the box is ticked and the field valid');
        assert.deepEqual(runBody.key_fingerprints, ['SHA256:abc'], label + 'and it echoes the fingerprint that was shown');
    }
}
// both fields together: fixing one does not open a gate the other holds
{
    hub({ keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:abc' }] });
    const host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => $(host, '#ssh-keys-ok'), 'the host keys');
    const type = (id, v) => { const i = $(host, id); i.value = v; i.dispatchEvent(new dom.window.Event('input')); };
    $(host, '#ssh-keys-ok').click();
    type('#ssh-datadir-input', '../x'); type('#ssh-port-input', '80');
    type('#ssh-port-input', '8461');
    assert.equal(btn(host, 'Set up').disabled, true, 'the folder is still invalid: closed');
    type('#ssh-datadir-input', '.coral');
    assert.equal(btn(host, 'Set up').disabled, false, 'both valid and the keys confirmed: open');
}

// ── the gates also hold when run() itself is reached: a click that is forced past a disabled button sends nothing, whichever gate is closed (UI Reviewer's and QA Engineer's SHOULDs on the hotfix) ──
{
    const runCalls = () => calls.filter(c => c.path.endsWith('/run')).length;
    const force = (host, label) => { const b = btn(host, label); b.disabled = false; b.removeAttribute('disabled'); b.click(); }; // what a script, a stale handler or a dispatched click does
    const settle = () => new Promise(r => setTimeout(r, 30));
    // a setup with host keys: the keys gate, then the folder gate, then the busy gate
    hub({ keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:abc' }] });
    let host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => $(host, '#ssh-keys-ok'), 'the host keys');
    force(host, 'Set up'); await settle();
    assert.equal(runCalls(), 0, 'keys not confirmed: a forced click sends nothing');
    assert.match(host.textContent, /Confirm the host fingerprints first/, 'and the page says which gate holds');
    $(host, '#ssh-keys-ok').click();
    const f = $(host, '#ssh-datadir-input'); f.value = '../x'; f.dispatchEvent(new dom.window.Event('input'));
    force(host, 'Set up'); await settle();
    assert.equal(runCalls(), 0, 'folder invalid: a forced click sends nothing');
    assert.match(host.textContent, /plain folder names/, 'and the page gives the folder\'s reason');
    $(host, '#ssh-datadir-input').value = '.coral'; $(host, '#ssh-datadir-input').dispatchEvent(new dom.window.Event('input'));
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.equal(runCalls(), 1, 'every gate open: one run');
    const working = [...host.querySelectorAll('button')].find(b => /Working/.test(b.textContent));
    if (working) { working.disabled = false; working.removeAttribute('disabled'); working.click(); } // a second press while the run is going
    await settle();
    assert.equal(runCalls(), 1, 'busy: a forced second click does not start another run');

    // an upgrade that is not wanted (the computer already runs this hub\'s release): a forced click sends nothing
    hub({ extra: { remote_version: '2.0.42', hub_version: '2.0.42' } }); planKind = 'upgrade';
    host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', pollMs: 5 });
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => [...host.querySelectorAll('button')].some(b => /Upgrade|Up to date/i.test(b.textContent) && b.dataset.sshGo), 'the confirm');
    const up = host.querySelector('[data-ssh-go]');
    assert.equal(up.disabled, true, 'same version: closed');
    up.disabled = false; up.removeAttribute('disabled'); up.click(); await settle();
    assert.equal(runCalls(), 0, 'upgrade not wanted: a forced click sends nothing');
}

// ── the keys changed between the scan and the click: the hub says so (400), the page shows the keys it has now, unticked, and the person confirms those (#13088, Security's INFO) ──
{
    const nowKeys = [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:NEWKEY' }];
    hub({ keys: [{ host: 'box.example.com', type: 'ssh-ed25519', fingerprint: 'SHA256:OLDKEY' }], staleKeys: { keys: nowKeys } });
    const host = fresh();
    mountSshSetup(host, { mode: 'setup', pollMs: 5 });
    await until(() => $(host, '#ssh-picked'), 'the form');
    $(host, '#ssh-host').value = 'user@box.example.com'; $(host, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(host, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(host, 'Connect'), 'the plan');
    btn(host, 'Connect').click();
    await until(() => $(host, '#ssh-keys-ok'), 'the host keys');
    assert.match(host.textContent, /OLDKEY/);
    $(host, '#ssh-keys-ok').click();
    btn(host, 'Set up').click();
    await until(() => runBody, 'the refused run');
    assert.deepEqual(runBody.key_fingerprints, ['SHA256:OLDKEY'], 'the old fingerprint was what the person confirmed');
    await until(() => /NEWKEY/.test(host.textContent), 'the keys it has now');
    assert.doesNotMatch(host.textContent, /OLDKEY/, 'the old fingerprint is gone from the page');
    assert.match(host.textContent, /not the ones this computer has now/, 'and the page says why');
    assert.equal($(host, '#ssh-keys-ok').checked, false, 'the box is unticked: the new keys are not confirmed yet');
    assert.equal(btn(host, 'Set up').disabled, true, 'Set up is closed until they are');
    runBody = null;
    $(host, '#ssh-keys-ok').click();
    btn(host, 'Set up').click();
    await until(() => runBody, 'the run with the new keys');
    assert.deepEqual(runBody.key_fingerprints, ['SHA256:NEWKEY'], 'the new fingerprint is what is confirmed and sent');
}

// ── #15691: where the package comes from (set up and upgrade): built when the dialog opens; the hub's own choices; an upload gates Upgrade until it is complete ──
{
    hub({ extra: { remote_version: '2.0.1', hub_version: '2.0.2' } });
    const base = globalThis.fetch;
    const uploads = [];
    let uploadFails = false;
    globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes('/upload?')) {
            uploads.push({ url: String(url), method: init.method, size: init.body && init.body.size });
            if (uploadFails) return new Response(JSON.stringify({ error: 'That file is too big.' }), { status: 413, headers: { 'Content-Type': 'application/json' } });
            return new Response(JSON.stringify({ kind: String(url).split('kind=')[1], bytes: init.body.size, sha256: 'ab'.repeat(32) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return base(url, init);
    };
    const pick = (host, sel, text) => { const inp = $(host, sel); Object.defineProperty(inp, 'files', { value: [Object.assign(new Blob([text]), { name: 'file-' + sel.slice(1) })], configurable: true }); inp.dispatchEvent(new dom.window.Event('change')); };

    // nothing is drawn until the dialog is open at the connected step (zero start bytes)
    const host = fresh();
    mountSshSetup(host, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', pollMs: 5 });
    await until(() => btn(host, 'Connect'), 'the plan');
    assert.equal($(host, '.ssh-source'), null, 'no source choice before the computer is connected');
    btn(host, 'Connect').click();
    await until(() => btn(host, 'Upgrade to v2.0.2'), 'the confirm');
    assert.equal($(host, '#ssh-source-far').checked, true, 'the computer downloads it by default');
    assert.equal(btn(host, 'Upgrade to v2.0.2').disabled, false);
    assert.equal($(host, '#ssh-upload-package'), null, 'no file picker until Upload is chosen');

    // the hub sends it: sent in the run body
    $(host, '#ssh-source-hub').click();
    await until(() => $(host, '#ssh-source-hub').checked, 'the hub choice');
    runBody = null;
    btn(host, 'Upgrade to v2.0.2').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.package_source, 'hub');

    // upload: closed until a package is chosen, half of the sums is not enough, both open it
    hub({ extra: { remote_version: '2.0.1', hub_version: '2.0.2' } });
    const base2 = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => String(url).includes('/upload?') ? (uploads.push({ url: String(url), size: init.body && init.body.size }), new Response(JSON.stringify(uploadFails ? { error: 'That file is too big.' } : { bytes: init.body.size, sha256: 'ab'.repeat(32) }), { status: uploadFails ? 413 : 200, headers: { 'Content-Type': 'application/json' } })) : base2(url, init);
    const h2 = fresh();
    mountSshSetup(h2, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', pollMs: 5 });
    await until(() => btn(h2, 'Connect'), 'the plan');
    btn(h2, 'Connect').click();
    await until(() => btn(h2, 'Upgrade to v2.0.2'), 'the confirm');
    $(h2, '#ssh-source-upload').click();
    await until(() => $(h2, '#ssh-upload-package'), 'the pickers');
    assert.equal(btn(h2, 'Upgrade to v2.0.2').disabled, true, 'no package chosen: closed');
    assert.match(h2.textContent, /Choose the release package/);
    pick(h2, '#ssh-upload-package', 'pkg');
    await until(() => $(h2, '.ssh-upload-got'), 'the package uploaded');
    assert.match($(h2, '.ssh-upload-got').textContent, /3 bytes, SHA-256 (ab){32}/, 'the size and hash are shown');
    assert.equal(btn(h2, 'Upgrade to v2.0.2').disabled, false, 'a package alone is enough');
    pick(h2, '#ssh-upload-sums', 'sums');
    await until(() => h2.querySelectorAll('.ssh-upload-got').length === 2, 'the sums uploaded');
    assert.equal(btn(h2, 'Upgrade to v2.0.2').disabled, true, 'sums without their bundle: closed');
    assert.match(h2.textContent, /both SHA256SUMS.txt and its .sigstore.json file, or neither/);
    pick(h2, '#ssh-upload-bundle', 'bundle');
    await until(() => h2.querySelectorAll('.ssh-upload-got').length === 3, 'the bundle uploaded');
    assert.equal(btn(h2, 'Upgrade to v2.0.2').disabled, false);
    assert.deepEqual(uploads.map(u => u.url.split('kind=')[1]).slice(-3), ['package', 'sums', 'bundle']);
    runBody = null;
    btn(h2, 'Upgrade to v2.0.2').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.package_source, 'upload');

    // a refused upload says why and leaves the dialog closed
    hub({ extra: { remote_version: '2.0.1', hub_version: '2.0.2' } });
    uploadFails = true;
    const base3 = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => String(url).includes('/upload?') ? new Response(JSON.stringify({ error: 'That file is too big.' }), { status: 413, headers: { 'Content-Type': 'application/json' } }) : base3(url, init);
    const h3 = fresh();
    mountSshSetup(h3, { mode: 'manage', server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade', pollMs: 5 });
    await until(() => btn(h3, 'Connect'), 'the plan');
    btn(h3, 'Connect').click();
    await until(() => btn(h3, 'Upgrade to v2.0.2'), 'the confirm');
    $(h3, '#ssh-source-upload').click();
    await until(() => $(h3, '#ssh-upload-package'), 'the pickers');
    pick(h3, '#ssh-upload-package', 'pkg');
    await until(() => /too big/.test(h3.textContent), 'the refusal');
    assert.equal(btn(h3, 'Upgrade to v2.0.2').disabled, true);
    assert.equal($(h3, '.ssh-upload-got'), null);

    // set up has the same choice, and sends it
    hub();
    const h4 = fresh();
    mountSshSetup(h4, { mode: 'setup', pollMs: 5 });
    await until(() => $(h4, '#ssh-host'), 'the target form');
    $(h4, '#ssh-host').value = 'user@box.example.com'; $(h4, '#ssh-host').dispatchEvent(new dom.window.Event('input'));
    $(h4, 'form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await until(() => btn(h4, 'Connect'), 'the plan');
    btn(h4, 'Connect').click();
    await until(() => btn(h4, 'Set up'), 'the confirm');
    $(h4, '#ssh-source-hub').click();
    runBody = null;
    btn(h4, 'Set up').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.package_source, 'hub');
}

console.log('server_ssh_setup: ok');
