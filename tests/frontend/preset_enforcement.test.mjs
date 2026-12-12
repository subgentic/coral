// What the agent form says each CLI enforces (#4545, Security's #4550): preset_enforcement.js's Codex and
// Antigravity modes for every built-in preset match internal/agent/testdata/preset_enforcement.golden, which
// the Go translation (the one each launch uses) writes; the wording names the mode and says Deny and shell
// patterns aren't enforced there, and that Claude's Allow restricts nothing in Bypass Permissions mode.
//   node preset_enforcement.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { AGENT_PRESETS } = await importUi('agent_presets');
const pe = await importUi('preset_enforcement');

const golden = readFileSync(fileURLToPath(new URL('../../coral-go/internal/agent/testdata/preset_enforcement.golden', import.meta.url)), 'utf8');
const rows = new Map();
for (const line of golden.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [name, agent, enforced] = line.split('\t');
    rows.set(`${name}\t${agent}`, enforced);
}
const codexToken = m => !m ? 'sandbox=default approval=default' : `sandbox=${m.sandbox} approval=${m.approval}${m.search ? ' search' : ''}`;
let checked = 0;
for (const p of AGENT_PRESETS) {
    if (p.agent_type) continue;
    assert.equal(codexToken(pe.codexEnforced(p.capabilities)), rows.get(`${p.name}\tcodex`), `${p.name}: Codex mode as the Go translation emits it`);
    assert.equal(`mode=${pe.agyEnforced(p.capabilities)}`, rows.get(`${p.name}\tagy`), `${p.name}: Antigravity mode as the Go translation emits it`);
    checked++;
}
assert.equal(checked * 3, rows.size, 'every golden row is a built-in preset');
// Every capability set of internal/agent/testdata/codex_sandbox_rule.json (#6419): the file Go's TestCodexSandboxRuleFixture holds the Codex translation and the launch flags to. The form says what
// a launch will do, so codexEnforced gives the same sandbox, approval and search for every one of them; the file is written from the rule, not by either side.
const rule = JSON.parse(readFileSync(fileURLToPath(new URL('../../coral-go/internal/agent/testdata/codex_sandbox_rule.json', import.meta.url)), 'utf8'));
assert.ok(rule.cases.length >= 60, 'the fixture is the whole table, not a few rows');
for (const c of rule.cases) {
    const got = pe.codexEnforced({ allow: c.allow, deny: c.deny });
    assert.deepEqual(got, c.expect, `codexEnforced for "${c.name}" is what the Go launch does (${JSON.stringify(c.flags)})`);
}
// The combinations no preset uses, against the Go translation's branches
assert.deepEqual(pe.codexEnforced({ allow: ['shell'], deny: ['git_write'] }), { sandbox: 'workspace-write', approval: 'on-request', search: false });
assert.deepEqual(pe.codexEnforced({ allow: ['web_access'] }), { sandbox: 'read-only', approval: 'on-request', search: true });
assert.equal(pe.codexEnforced({}), null);
assert.equal(pe.agyEnforced({ allow: ['shell', 'file_write'], deny: ['file_write'] }), 'accept-edits', 'a Deny on Agy only changes the mode');

const fe = AGENT_PRESETS.find(p => p.name === 'Frontend Dev').roleLimits; // explicitly applying the original narrow role limits
let e = pe.presetEnforcement('codex', fe, 'bypassPermissions');
assert.match(e.text, /only a sandbox and an approval mode: a sandbox that can change files in its folder, with no network, and it asks only when the model requests it/);
assert.match(e.text, /Deny entries and shell patterns are not enforced/);
assert.equal(e.denyEnforced, false);
assert.equal(e.patternsEnforced, false);
e = pe.presetEnforcement('codex', AGENT_PRESETS.find(p => p.name === 'Lead Developer').capabilities, 'default');
assert.match(e.text, /a sandbox that can change files in its folder and use the network, and it never asks/, 'Codex git_write is no sandbox-free choice (#6422): four chips are workspace-write, never');
assert.doesNotMatch(e.text, /without a sandbox/, 'no sandbox is only an explicit choice');
// A Shell list for Codex on Default or Auto is a sandbox choice, not an approval gate (#21358, Security's SHOULD on #21335): the line says so where Shell is allowed or patterns are listed; Accept edits and Plan ask, so they do not say it; Claude is unchanged.
{
    const SAYS = /Shell: Codex runs these without asking; the list does not stop other commands\. Pick Accept edits or Plan to be asked\./;
    for (const mode of ['default', 'auto', '']) {
        assert.match(pe.presetEnforcement('codex', { allow: ['shell'] }, mode).text, SAYS, `Codex ${mode || 'no mode'} with Shell`);
        assert.match(pe.presetEnforcement('codex', { allow: ['shell:git *'] }, mode).text, SAYS, `Codex ${mode || 'no mode'} with a shell pattern`);
    }
    for (const mode of ['acceptEdits', 'plan', 'bypassPermissions']) assert.doesNotMatch(pe.presetEnforcement('codex', { allow: ['shell'] }, mode).text, SAYS, `Codex ${mode} asks or says its own thing`);
    assert.doesNotMatch(pe.presetEnforcement('codex', { allow: ['web_access'] }, 'default').text, SAYS, 'no Shell list, no line');
    assert.doesNotMatch(pe.presetEnforcement('claude', { allow: ['shell'] }, 'default').text, SAYS, 'Claude is unchanged');
}
for (const t of ['agy', 'gemini', 'antigravity']) {
    e = pe.presetEnforcement(t, AGENT_PRESETS.find(p => p.name === 'Security Reviewer').roleLimits, 'default');
    assert.match(e.text, /^Antigravity keeps only a mode: read-only planning/, t);
    assert.equal(e.denyEnforced, false, t);
}
e = pe.presetEnforcement('claude', fe, 'bypassPermissions');
assert.match(e.text, /Bypass Permissions mode: nothing asks, so Allow restricts nothing; only Deny blocks/);
assert.equal(e.denyEnforced, true);
e = pe.presetEnforcement('claude', fe, 'default');
assert.match(e.text, /Allow pre-approves these tools and others still run after it asks; Deny blocks/);
e = pe.presetEnforcement('claude', {allow:['shell','git_write']}, 'default');
assert.match(e.text, /git patterns don't limit git while Shell is allowed/, 'Security F');
e = pe.presetEnforcement('claude', {allow:['shell','git_write']}, 'auto');
assert.match(e.text, /Auto checks git commands/);
assert.doesNotMatch(e.text, /git patterns don't limit git/);
assert.equal(pe.presetEnforcement('terminal', {}, 'default').text, '');

// The permission mode a launch starts with when nobody picked one (#5836): Claude starts in Auto, not in a bypass of every prompt; the other CLIs keep their own default; a saved mode is
// the person's and applies to every CLI as before.
assert.equal(pe.defaultPermissionMode({}, 'claude'), 'auto');
assert.equal(pe.defaultPermissionMode(undefined, 'claude'), 'auto');
assert.equal(pe.defaultPermissionMode({}, ''), 'auto', 'no agent type named: Claude');
assert.equal(pe.defaultPermissionMode({}, undefined), 'auto');
assert.equal(pe.defaultPermissionMode({}, 'codex'), 'auto', 'Codex uses the workspace sandbox');
for (const other of ['agy', 'antigravity', 'gemini', 'pi']) assert.equal(pe.defaultPermissionMode({}, other), 'bypassPermissions', other + ' keeps its default');
assert.equal(pe.defaultPermissionMode({}, 'hermes'), 'bypassPermissions', 'the shipped full Hermes default is yolo; saved lower modes still win');
for (const saved of ['bypassPermissions', 'default', 'plan', 'acceptEdits', 'dontAsk', 'auto']) {
    for (const type of ['claude', 'codex', 'agy', 'pi', 'hermes']) assert.equal(pe.defaultPermissionMode({ default_permission_mode: saved }, type), saved, `a saved ${saved} stays for ${type}`);
}
assert.equal(pe.defaultPermissionMode({ default_permission_mode: '' }, 'claude'), 'auto', 'an empty value is not a saved one');

// A select that still shows the default follows the agent type; a mode the person picked is never overridden
const fakeSelect = () => { const handlers = []; return { value: '', dataset: {}, addEventListener: (ev, fn) => { if (ev === 'change') handlers.push(fn); }, pick(v) { this.value = v; handlers.forEach(h => h()); } }; };
let sel = fakeSelect();
pe.syncDefaultPermissionMode(sel, {}, 'claude');
assert.equal(sel.value, 'auto');
pe.syncDefaultPermissionMode(sel, {}, 'codex');
assert.equal(sel.value, 'auto', 'Codex also uses Auto while the select follows the default');
pe.syncDefaultPermissionMode(sel, {}, 'agy');
assert.equal(sel.value, 'bypassPermissions', 'the type changed while it still showed the default');
pe.syncDefaultPermissionMode(sel, {}, 'claude');
assert.equal(sel.value, 'auto');
sel.pick('plan');
pe.syncDefaultPermissionMode(sel, {}, 'codex');
assert.equal(sel.value, 'plan', 'a picked mode stays when the agent type changes');
pe.syncDefaultPermissionMode(sel, { default_permission_mode: 'dontAsk' }, 'claude');
assert.equal(sel.value, 'plan');
sel = fakeSelect();
pe.syncDefaultPermissionMode(sel, { default_permission_mode: 'acceptEdits' }, 'claude');
assert.equal(sel.value, 'acceptEdits', 'a saved default is the default');
pe.syncDefaultPermissionMode(null, {}, 'claude'); // no select: nothing

console.log(`preset_enforcement: ok (${checked} presets)`);

// the network sentences only where the network is on: workspace-write that never asks
const lead = pe.presetEnforcement('codex', AGENT_PRESETS.find(p => p.name === 'Lead Developer').roleLimits, 'default');
assert.equal(lead.more, pe.NETWORK_OFF_FLAG);
assert.match(lead.text, /Leaving out Web Access does not turn the network off\./);
const onRequest = pe.presetEnforcement('codex', AGENT_PRESETS.find(p => p.name === 'Frontend Dev').roleLimits, 'default');
assert.equal(onRequest.more, undefined, 'on-request has no network to turn off');
assert.doesNotMatch(onRequest.text, /use the network|Leaving out Web Access/);
for (const mode of ['acceptEdits', 'default', 'plan']) assert.equal(pe.presetEnforcement('codex', null, mode).more, undefined, `no chips under ${mode}: nothing to turn off`);
for (const mode of ['auto', 'dontAsk']) assert.equal(pe.presetEnforcement('codex', null, mode).more, undefined, `no chips under ${mode}: full access (task #26030), no sandbox network switch to offer`);
