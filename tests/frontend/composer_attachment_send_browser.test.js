// A desktop Enter must clear the picture and text together, before POST resolves (#27520).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);
        await ev("localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('cl-a', 'A', 4, { sleeping: false }); true");
        await select('cl-a');
        await waitFor('window.__rendered().length > 0', 'conversation');
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'image_composer.js');
            const real = window.fetch;
            window.fetch = (url, opts = {}) => {
                if (opts.method !== 'POST' || !String(url).endsWith('/send')) return real(url, opts);
                window.__command = JSON.parse(opts.body).command;
                return new Promise(resolve => {
                    window.__reply = status => {
                        window.__reply = null;
                        resolve(Response.json(status === 409 ? { error: 'refused', not_sent: true } : {}, { status }));
                    };
                });
            };
            window.__attach = async path => {
                const blob = await new Promise(done => document.createElement('canvas').toBlob(done));
                m.getPendingAttachments().push({ path, name: path, previewUrl: URL.createObjectURL(blob) });
                m.renderAttachments();
            };
            window.__box = document.getElementById('command-input');
            __box.value = 'look here';
            __box.dispatchEvent(new Event('input', { bubbles: true }));
            await __attach('first.png');
        })()`);
        const chips = "document.querySelectorAll('#image-attachments .ac-thumb-ready').length";
        const enter = async () => {
            await ev(`__box.focus(); __box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))`);
            await waitFor('!!window.__reply', 'POST in flight');
            assert.equal(await ev('__command'), 'first.png look here');
            assert.deepEqual(await ev(`[__box.value, ${chips}]`), ['', 0], 'no chip left beside the cleared text');
        };
        await waitFor(`${chips} === 1`, 'picture ready');
        await enter();
        await ev('__reply(409)');
        await waitFor(`__box.value === "look here" && ${chips} === 1 && !document.getElementById('composer-error').hidden`, 'refused draft restored');
        await ev("document.querySelector('#image-attachments img').decode()");
        await enter();
        await ev("__attach('next.png')");
        await ev('__reply(200)');
        await waitFor("!!document.querySelector('#live-history-messages .pending-sent')", 'retry accepted');
        assert.equal(await ev(chips), 1, 'the next picture survives acceptance');
        await ev("document.querySelector('#image-attachments img').decode()");
        console.log('PASS desktop Enter, refusal, retry and next picture');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
