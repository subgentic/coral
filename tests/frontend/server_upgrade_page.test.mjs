// #12233: the Upgrade page and Set up's backend choice. The versions of the computer and of this hub side by side; "Up to date" when they match; a downgrade refused unless the person allows it (the checkbox gates the
// button and goes with the run); a warning before the upgrade when its agents will end; at Set up the two backends side by side with pty the default, tmux closed where it is not installed, and the choice sent
// with the run. Also the order of two versions. Run: node server_upgrade_page.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'local' });
const doc = dom.window.document;
const { mountSshSetup } = await importUi('server_ssh_setup');
const { compareVersions } = await importUi('server_status');

// the order of versions
assert.equal(compareVersions('2.0.33', '2.0.34'), -1);
assert.equal(compareVersions('2.1.0', '2.0.34'), 1);
assert.equal(compareVersions('2.0.34', '2.0.34'), 0);
assert.equal(compareVersions('2.0.34', '2.0.34-beta'), 1, 'a release is newer than its own pre-release');
assert.equal(compareVersions('v2.0.34', '2.0.34'), 0);
assert.equal(compareVersions('2.0.9', '2.0.10'), -1, 'numbers, not text');
assert.equal(compareVersions('', '2.0.34'), null, 'an unknown version is not older or newer');
// dotted pre-releases are compared identifier by identifier, as Go's semverorder does (QA, #12271)
assert.equal(compareVersions('2.0.34-rc.10', '2.0.34-rc.2'), 1, 'rc.10 is newer than rc.2');
assert.equal(compareVersions('2.0.34-rc.2', '2.0.34-rc.10'), -1);
assert.equal(compareVersions('2.0.34-rc.1', '2.0.34-rc.1.1'), -1, 'a shorter list is older');
assert.equal(compareVersions('2.0.34-1', '2.0.34-beta'), -1, 'numbers are below words');
assert.equal(compareVersions('2.0.34-alpha', '2.0.34-beta'), -1);
assert.equal(compareVersions('2.0.34-rc1', '2.0.34'), -1, 'a release is above its pre-release');
const { backendChoice } = await importUi('server_ssh_setup');
assert.equal(backendChoice('tmux', false), 'pty', 'tmux chosen, then the computer has none: back to pty');
assert.equal(backendChoice('tmux', true), 'tmux');
assert.equal(backendChoice('tmux', undefined), 'tmux', 'not known yet: the choice stays');
assert.equal(backendChoice('pty', false), 'pty');
assert.equal(backendChoice('', undefined), 'pty');
assert.equal(compareVersions('not a version', '2.0.34'), null);

const options = { hosts: ['build-box'], acceptance_label: 'hub-owner@my-mac', records_acceptance: true };
const steps = () => ['connect', 'detect', 'install', 'start', 'register'].map(n => ({ name: n, title: `Step ${n}`, state: 'pending', detail: '' }));
let runBody;
function hub({ kind, remote = '2.0.33', hubV = '2.0.34', agentsSurvive, tmux, system = 'Linux x86_64' } = {}) {
    runBody = null;
    const view = (phase, extra = {}) => ({ plan: 'p1', target: 'user@box.example.com:22', server_id: 'ssh-box', label: 'Build box', kind, phase, steps: steps(), ...(kind === 'upgrade' ? { hub_version: hubV, remote_version: remote, downgrade: remote !== '' && compareVersions(remote, hubV) === 1 } : {}), ...extra });
    globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : null;
        const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
        if (url === '/api/servers/provision/options') return json(options);
        if (url === '/api/servers/provision/plan') return json(view('planned'), 201);
        if (url === '/api/servers/provision/p1/connect') return json(view('connected', { system, ...(agentsSurvive === undefined ? {} : { agents_survive: agentsSurvive }), ...(tmux === undefined ? {} : { tmux }) }));
        if (url === '/api/servers/provision/p1/run') { runBody = body; return json(view('running'), 202); }
        if (url === '/api/servers/provision/p1') return json(view('done'));
        return json({}, 404);
    };
}
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
async function until(fn, what) { for (let i = 0; i < 200; i++) { if (fn()) return; await tick(); } assert.fail('timed out: ' + what); }
const btn = (host, re) => [...host.querySelectorAll('button')].find(b => re.test(b.textContent.trim()));
const fresh = () => { const h = doc.createElement('div'); doc.body.append(h); return h; };
async function toReady(host, mode, extra) {
    mountSshSetup(host, { mode, pollMs: 5, ...extra });
    if (mode === 'setup') {
        await until(() => host.querySelector('#ssh-picked'), 'the form');
        const sel = host.querySelector('#ssh-picked'); sel.value = 'build-box'; sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        host.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    }
    await until(() => btn(host, /^Connect$/), 'the plan');
    btn(host, /^Connect$/).click();
    await until(() => host.querySelector('[data-ssh-go]'), 'the ready page');
}

// ── upgrade: older computer ───────────────────────────────────────────────────────────────────────
{
    hub({ kind: 'upgrade', remote: '2.0.33', agentsSurvive: false });
    const host = fresh();
    await toReady(host, 'manage', { server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade' });
    const text = host.textContent;
    assert.ok(/This computer runs\s*Coral 2\.0\.33/.test(text) && /This hub runs\s*Coral 2\.0\.34/.test(text), 'both versions: ' + text);
    assert.equal(host.querySelector('[data-ssh-go]').textContent.trim(), 'Upgrade to v2.0.34');
    assert.equal(host.querySelector('[data-ssh-go]').disabled, false);
    assert.ok(/runs with the pty backend, not tmux/.test(host.querySelector('.ssh-agents-end')?.textContent || ''), 'a pty computer is warned before the upgrade, in words that are true whether or not tmux is installed there');
    assert.equal(host.querySelector('#ssh-allow-downgrade'), null);
    host.querySelector('[data-ssh-go]').click();
    await until(() => runBody, 'the run');
    assert.ok(!('allow_downgrade' in runBody), 'an upgrade asks for no downgrade');
}

// ── upgrade: the same version, and a computer that keeps its agents ──────────────────────────────
{
    hub({ kind: 'upgrade', remote: '2.0.34', agentsSurvive: false });
    const host = fresh();
    await toReady(host, 'manage', { server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade' });
    assert.ok(host.querySelector('.ssh-uptodate'), 'Up to date is said');
    assert.equal(host.querySelector('[data-ssh-go]').disabled, true, 'nothing to do');
    assert.equal(host.querySelector('.ssh-agents-end'), null, 'no warning when nothing restarts');
    hub({ kind: 'upgrade', remote: '2.0.30', agentsSurvive: true });
    const host2 = fresh();
    await toReady(host2, 'manage', { server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade' });
    assert.equal(host2.querySelector('.ssh-agents-end'), null, 'a tmux computer keeps its agents');
}

// ── upgrade: a downgrade is refused unless allowed ───────────────────────────────────────────────
{
    hub({ kind: 'upgrade', remote: '2.1.0' });
    const host = fresh();
    await toReady(host, 'manage', { server: { id: 'ssh-box', label: 'Build box' }, action: 'upgrade' });
    assert.ok(host.querySelector('.ssh-downgrade'), 'the newer version is said');
    const go = () => host.querySelector('[data-ssh-go]');
    assert.equal(go().textContent.trim(), 'Downgrade to v2.0.34');
    assert.equal(go().disabled, true, 'refused until allowed');
    host.querySelector('#ssh-allow-downgrade').click();
    await until(() => !go().disabled, 'the checkbox opens the button');
    go().click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.allow_downgrade, true, 'the choice goes with the run');
}

// ── set up: one sentence and Set up; the backends side by side are behind Options (tasks #26586, #12233) ─────
{
    hub({ kind: 'setup', tmux: true });
    const host = fresh();
    await toReady(host, 'setup');
    const pty = host.querySelector('#ssh-backend-pty'), tmux = host.querySelector('#ssh-backend-tmux');
    assert.ok(pty && tmux, 'both choices');
    assert.equal(tmux.checked, true, 'tmux is the default where the computer has it');
    assert.equal(pty.checked, false);
    assert.equal(tmux.disabled, false);
    const sentence = host.querySelector('.ssh-defaults').textContent;
    assert.ok(/Coral will be set up there/.test(sentence) && /keep running when Coral restarts/.test(sentence) && !/\n/.test(sentence) && sentence.split('. ').length === 1, 'one sentence says what will happen: ' + sentence);
    assert.equal(host.querySelector('.ssh-no-tmux'), null, 'no reason line where tmux is there');
    const opts = host.querySelector('details.ssh-options');
    assert.ok(opts && !opts.open && opts.querySelector('summary').textContent === 'Options', 'every choice is behind a closed Options');
    for (const sel of ['.ssh-backend', '.ssh-datadir', '.ssh-port', '.ssh-source']) { const e = host.querySelector(sel); if (e) assert.ok(opts.contains(e), sel + ' is inside Options'); }
    assert.ok(opts.contains(host.querySelector('#ssh-datadir-input')) && opts.contains(host.querySelector('#ssh-port-input')), 'the folder and the port are inside Options');
    const text = host.querySelector('.ssh-backend').textContent;
    assert.ok(/to sleep when Coral restarts/.test(text) && /Keep agents running when Coral restarts/.test(text) && /Recommended/.test(text), 'each choice is named by what it does: ' + text);
    host.querySelector('[data-ssh-go]').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.backend, 'tmux', 'untouched, the run sends tmux');
}
{
    hub({ kind: 'setup', tmux: true });
    const host = fresh();
    await toReady(host, 'setup');
    const pty = host.querySelector('#ssh-backend-pty');
    pty.click(); pty.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    host.querySelector('[data-ssh-go]').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.backend, 'pty', 'an explicit choice wins');
}
{
    hub({ kind: 'setup', tmux: false });
    const host = fresh();
    await toReady(host, 'setup');
    assert.equal(host.querySelector('#ssh-backend-tmux').disabled, true, 'tmux is closed where it is not installed');
    assert.equal(host.querySelector('#ssh-backend-pty').checked, true, 'and pty is the default there');
    assert.ok(/tmux is not installed there/.test(host.querySelector('.ssh-backend').textContent));
    assert.equal(host.querySelector('.ssh-no-tmux').textContent, "No tmux on that computer, so Coral uses its own terminal.", 'one plain line says why');
    assert.ok(!/keep running when Coral restarts/.test(host.querySelector('.ssh-defaults').textContent), 'the sentence does not promise tmux');
    host.querySelector('[data-ssh-go]').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.backend, 'pty');
}
{
    // tmux not known yet (the host key is still to be confirmed): pty until it is known, tmux open, with a note
    hub({ kind: 'setup' });
    const host = fresh();
    await toReady(host, 'setup');
    assert.equal(host.querySelector('#ssh-backend-tmux').disabled, false, 'tmux stays open while it is not known');
    assert.equal(host.querySelector('#ssh-backend-pty').checked, true);
    assert.ok(/Checked when you press Set up/.test(host.querySelector('.ssh-backend').textContent));
}
{
    const { backendChoice } = await importUi('server_ssh_setup');
    assert.equal(backendChoice('', true), 'tmux', 'unchosen, with tmux there: tmux');
    assert.equal(backendChoice('', false), 'pty');
    assert.equal(backendChoice('', undefined), 'pty');
    assert.equal(backendChoice('pty', true), 'pty', 'an explicit pty wins');
}
{ // a Mac's setup says before the start that Coral runs at each login and may use that user's keychain (task #23910)
    const { macNote, MAC_NOTE } = await importUi('server_ssh_setup');
    assert.equal(macNote('Darwin arm64'), MAC_NOTE);
    assert.equal(macNote('Linux x86_64'), '');
    assert.equal(macNote(undefined), '');
    assert.ok(/each login/.test(MAC_NOTE) && /keychain/.test(MAC_NOTE) && /Stop and Remove turn this off/.test(MAC_NOTE), MAC_NOTE);
}
{ // a Windows PC's setup (task #24047): the note before the start, the system by name, no tmux, a fixed data folder, and no download by the PC itself (Security's MUST 7 of #23907)
    const { windowsNote, WINDOWS_NOTE, systemLabel, isWindows } = await importUi('server_ssh_setup');
    assert.equal(windowsNote('Windows_NT AMD64'), WINDOWS_NOTE);
    assert.equal(windowsNote('Linux x86_64'), '');
    assert.equal(windowsNote(undefined), '');
    assert.ok(/each logon/.test(WINDOWS_NOTE) && /saved sign-ins/.test(WINDOWS_NOTE) && /Stop and Remove turn this off/.test(WINDOWS_NOTE) && /No administrator/.test(WINDOWS_NOTE), WINDOWS_NOTE);
    assert.equal(systemLabel('Windows_NT AMD64'), 'Windows (x64)');
    assert.equal(systemLabel('Linux x86_64'), 'Linux x86_64');
    assert.equal(isWindows('Windows_NTX'), false);
    hub({ kind: 'setup', system: 'Windows_NT AMD64', tmux: false });
    const host = fresh();
    await toReady(host, 'setup');
    const text = host.textContent;
    assert.ok(/Windows \(x64\)\./.test(text) && !/Windows_NT/.test(text), 'the system is named: ' + text);
    assert.equal(host.querySelector('.ssh-windows-note'), null, 'no short line before the start (the Operator removed it)');
    const more = host.querySelector('details.ssh-windows-more');
    assert.ok(more && !more.open, 'the rest is behind a closed More');
    assert.equal(more.querySelector('summary').textContent, 'More about how it runs');
    assert.ok(more.textContent.includes(WINDOWS_NOTE), 'the full text is in it');
    assert.equal(host.querySelector('.ssh-backend'), null, 'no terminal choice is shown on Windows');
    assert.equal(host.querySelector('#ssh-backend-tmux'), null);
    assert.ok(/Windows has no tmux/.test(host.querySelector('.ssh-windows-more').textContent), 'said in More');
    const adv = host.querySelector('details.ssh-advanced');
    assert.ok(adv && !adv.open && adv.querySelector('#ssh-port-input'), 'the port is under a closed Advanced');
    assert.equal(adv.querySelector('summary').textContent, 'Advanced');
    assert.equal(host.querySelector('#ssh-datadir-input'), null, 'no data folder field: it is fixed there');
    assert.ok(/Coral-server folder/.test(host.querySelector('.ssh-windows-data').textContent));
    assert.equal(host.querySelector('#ssh-source-far'), null, 'the PC never downloads the package itself');
    assert.ok(host.querySelector('#ssh-source-hub') && host.querySelector('#ssh-source-upload'));
    assert.equal(host.querySelector('.ssh-source legend').textContent, 'Get Coral from');
    assert.ok(/The hub downloads it and sends it/.test(host.querySelector('.ssh-source').textContent) && /Install a file I already downloaded/.test(host.querySelector('.ssh-source').textContent));
    assert.equal(host.querySelectorAll('.ssh-source-info').length, 2, 'each choice has a More info');
    assert.ok(host.querySelector('.ssh-source').compareDocumentPosition(host.querySelector('.ssh-advanced')) & 4, 'Advanced follows the source');
    assert.ok(host.querySelector('.ssh-advanced').compareDocumentPosition(host.querySelector('.ssh-windows-more')) & 4, 'More about how it runs is last');
    host.querySelector('[data-ssh-go]').click();
    await until(() => runBody, 'the run');
    assert.equal(runBody.backend, 'pty');
    assert.equal(runBody.data_dir, undefined, 'no data folder is sent');
    // a Linux computer has none of this
    hub({ kind: 'setup', system: 'Linux x86_64', tmux: true });
    const lin = fresh();
    await toReady(lin, 'setup');
    assert.equal(lin.querySelector('.ssh-windows-note'), null);
    assert.ok(lin.querySelector('#ssh-datadir-input') && lin.querySelector('#ssh-source-far'));
}
console.log('server_upgrade_page: ok');
process.exit(0);
