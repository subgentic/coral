// Claude mode labels and footer parsing. Run with node mode_cycle.test.js.
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
    const m = await import(pathToFileURL(path.resolve(__dirname, '../../coral-go/pkg/frontend/static/mode_cycle.js')).href);
    // Claude's own names, from its footer
    for (const [text, mode] of [['⏸ manual mode on (shift+tab to cycle)', 'default'], ['⏵⏵ accept edits on', 'acceptEdits'], ['⏸ plan mode on', 'plan'], ['⏵⏵ auto mode on (shift+tab to cycle)', 'auto'], ['⏵⏵ bypass permissions on', 'bypassPermissions'], ["⏵⏵ don't ask on", 'dontAsk'], ['? for shortcuts', 'default']]) assert.strictEqual(m.modeFromFooterText(text), mode, text);
    assert.strictEqual(m.modeFromFooterText(''), null); assert.strictEqual(m.modeFromFooterText('> some prompt, no mode line'), null); assert.strictEqual(m.modeFromFooterText('no capture available'), null);
    assert.strictEqual(m.modeFromFooterText('we talked about plan mode\n' + 'x\n'.repeat(12) + '⏵⏵ accept edits on'), 'acceptEdits', 'only the last lines count');
    assert.strictEqual(m.modeFromFooterText('⏸ plan mode on\n' + 'x\n'.repeat(12)), null, 'words higher up are history');
    // the table: Claude's names and the steps that always hold
    assert.strictEqual(m.MODES.default.label, 'Manual'); assert.strictEqual(m.MODES.auto.label, 'Auto'); assert.strictEqual(m.MODES.acceptEdits.label, 'Accept Edits');
    assert.strictEqual(m.MODES.default.next, 'acceptEdits'); assert.strictEqual(m.MODES.acceptEdits.next, 'plan'); assert.strictEqual(m.MODES.plan.next, null); assert.strictEqual(m.MODES.auto.next, 'default');
    console.log('mode_cycle.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
