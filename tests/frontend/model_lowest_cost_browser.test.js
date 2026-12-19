// Each provider's lowest-cost model says so in the model lists (task #27969, the beta walk: 14 models and nothing said which is cheapest, so a new user running a small job could not tell).
// The server marks it (agentmodels.MarkLowestCost, lowest_cost on the model); the picker of New agent and New team's Run settings (model_picker.js) and the agent's model chip menu (model_chip.js) put
// "lowest cost" after its name, words and never a price, and nothing else in the lists changes. Against a stubbed /api/agents/models, at 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

const CLAUDE = { agent_type: 'claude', source: 'account', models: [
    { value: 'default', display_name: 'Default (recommended)' },
    { value: 'opus', display_name: 'Opus 5.5', efforts: ['low', 'high'] },
    { value: 'sonnet', display_name: 'Sonnet 5.5', efforts: ['low', 'high'] },
    { value: 'haiku', display_name: 'Haiku 5.5', lowest_cost: true }] };
const PI = { agent_type: 'pi', source: 'account', groups: [{ name: 'anthropic', signed_in: true }, { name: 'openai', signed_in: false }], models: [
    { value: 'anthropic/claude-opus-5', display_name: 'Claude Opus 5', group: 'anthropic' },
    { value: 'anthropic/claude-sonnet-5', display_name: 'Claude Sonnet 5', group: 'anthropic', lowest_cost: true },
    { value: 'openai/gpt-5.4', display_name: 'GPT-5.4', group: 'openai' },
    { value: 'openai/gpt-5.4-mini', display_name: 'GPT-5.4 mini', group: 'openai', lowest_cost: true }] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); (() => { const R = window.fetch;
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/agents/models') return Promise.resolve(json(url.searchParams.get('type') === 'pi' ? ${JSON.stringify(PI)} : ${JSON.stringify(CLAUDE)}));
                return R(u, o); };
            window.__m.add('lc-a', 'A', 3, { sleeping: false, agent_type: 'claude' }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);

        // The picker New agent and New team's Run settings use: the options' words, as a person reads them.
        const picker = type => ev(`(async () => {
            const m = await import(${S} + 'model_picker.js');
            document.getElementById('zz-lc')?.remove();
            const box = document.createElement('div'); box.id = 'zz-lc'; box.innerHTML = '<select class="acf-agent-type"><option value="' + ${JSON.stringify(type)} + '" selected>x</option></select><label>Model ' + m.modelPickerHtml() + '<input type="text" class="acf-model"></label>'; document.body.append(box);
            m.wireModelPicker(box); await m.loadModelPicker(box, ${JSON.stringify(type)});
            const out = [...box.querySelectorAll('.acf-model-select option')].map(o => o.textContent);
            box.remove(); return out; })()`);
        const chipMenu = () => ev(`[...document.querySelectorAll('#model-chip-menu .model-chip-item')].map(i => ({ text: i.textContent.trim(), fits: i.scrollWidth <= i.clientWidth + 1, inside: i.getBoundingClientRect().right <= innerWidth }))`);

        for (const [label, w, h, mobile] of [['1280', 1280, 900, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            const claude = await picker('claude');
            assert.deepEqual(claude.filter(t => /lowest cost/.test(t)), ['Haiku 5.5 · lowest cost'], `${label}: the picker marks the lowest-cost Claude model, and only it: ${JSON.stringify(claude)}`);
            assert.ok(claude.includes('Opus 5.5') && claude.includes('Sonnet 5.5') && claude[0] === 'Default (recommended)', `${label}: the other models and the Default are as they were: ${JSON.stringify(claude)}`);
            assert.ok(!claude.some(t => /\$|per million|\/\s*M\b|tokens/i.test(t)), `${label}: no price is shown: ${JSON.stringify(claude)}`);
            const pi = await picker('pi');
            assert.deepEqual(pi.filter(t => /lowest cost/.test(t)), ['Claude Sonnet 5 · lowest cost', 'GPT-5.4 mini · lowest cost'], `${label}: a list of several providers marks one model of each: ${JSON.stringify(pi)}`);
            console.log(`   ✓ ${label}: the model picker says which model of each provider costs least`);

            await ev(`(() => { const a = window.__m.agents['lc-a-id']; T.ws.handleCoralMessage({ type: 'coral_diff', changed: [{ ...window.__m.entry(a), agent_type: 'claude', model: 'opus' }] }); return true; })()`);
            await select('lc-a');
            await waitFor(`!document.getElementById('model-chip-bar').hidden`, 'the model chip', 8000);
            await ev(`document.getElementById('model-chip').click(); true`);
            await waitFor(`!document.getElementById('model-chip-menu').hidden && document.querySelectorAll('#model-chip-menu .model-chip-item').length > 1`, 'the model menu', 5000);
            const items = await chipMenu();
            const marked = items.filter(i => /lowest cost/.test(i.text));
            assert.equal(marked.length, 1, `${label}: the chip menu marks one model: ${JSON.stringify(items)}`);
            assert.match(marked[0].text, /^Haiku 5\.5 · lowest cost/, `${label}: the Haiku item says it`);
            assert.ok(marked[0].fits && marked[0].inside, `${label}: the hint fits the item, inside the screen: ${JSON.stringify(marked[0])}`);
            await ev(`document.getElementById('model-chip-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
            await waitFor(`document.getElementById('model-chip-menu').hidden`, 'the menu closes', 5000);
            console.log(`   ✓ ${label}: the model chip menu says it too, and the words fit`);
        }
    } finally { await client.close(); }
    console.log('PASS model lists: each provider\'s lowest-cost model says so');
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1; });
