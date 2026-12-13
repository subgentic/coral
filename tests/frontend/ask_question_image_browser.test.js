// Task #26032 (the Operator, through coral-hub): a picture in a board question showed as a broken image on the Hub. The question is drawn with renderMarkdownStrict, which writes an artifact
// image as a root-relative /api/artifacts/<hex>, and the dialog never sent it to the computer that asked: on the Hub (or any other computer's question) that path is this page's origin. Checked at
// 1280 and 390 for this computer's question and another computer's: the picture is read from the asking computer (/api/remote/<id>/... for another one), and one that cannot be read is its alt
// text, never a broken image. Task #26204 (coral-hub): the browser is never asked for the picture at this page's own /api/artifacts when another computer asked (the markup used to reach a
// document element before its src was rewritten: one wasted request, a 404 on the Hub), and this computer's question asks for it once.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const HEX = 'e'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], fetched = [];
    client.Network.requestWillBeSent(e => { if (e.request.url.includes(HEX)) fetched.push(new URL(e.request.url).pathname); }); // what the browser really asks for, markup parsing included
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const server of ['', 'other-computer']) {
            const at = `${w}/${server || 'this computer'}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (server) await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m => { m.state.servers = [{ id: ${JSON.stringify(server)}, label: 'Other computer' }]; return true; })`);
            // every src an image in the dialog is given, in order (the first one written is the one the browser asks for)
            await ev(`(() => { window.__srcs = []; const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'); Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, get() { return d.get.call(this); }, set(v) { window.__srcs.push(String(v)); d.set.call(this, v); } }); return true; })()`);
            fetched.length = 0;
            await ev(`import((window.__coralStatic||'/static/')+'operator_ask_dialog.js').then(m => m.openAskDialog({ kind: 'ask', id: 81, board: 'qi-board', asker: 'Writer', server: ${JSON.stringify(server)}, text: '@Operator Which one?\\n\\n![the chart](coral://artifacts/${HEX})', at: new Date().toISOString() })); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog .inbox-ask-text')`, `${at}: the question opens`, 10000);
            const want = server ? `/api/remote/${server}/api/artifacts/${HEX}` : `/api/artifacts/${HEX}`;
            const img = await ev(`(() => { const i = document.querySelector('dialog.inbox-ask-dialog .inbox-ask-text img'); return i ? { src: i.getAttribute('src') } : null; })()`);
            const asked = await ev(`window.__srcs.filter(s => s.includes('${HEX}'))`);
            if (img && !img.src.includes(want)) problems.push(`${at}: the picture is read from ${img.src}, not ${want}`);
            if (server && asked.some(s => !s.includes(want))) problems.push(`${at}: a src outside the asking computer was set: ${JSON.stringify(asked)}`);
            // the file is not there (an id no computer has): its alt text, not a broken image
            const network = () => `${JSON.stringify(fetched)}`;
            await waitFor(`!document.querySelector('dialog.inbox-ask-dialog .inbox-ask-text img') && document.querySelector('dialog.inbox-ask-dialog .inbox-ask-text').textContent.includes('the chart')`, `${at}: alt text`, 8000)
                .catch(async () => problems.push(`${at}: an unreadable picture is not its alt text: ${await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-text').innerHTML`)}`));
            const own = `/api/artifacts/${HEX}`;
            if (server && fetched.some(p => p.startsWith(own))) problems.push(`${at}: the browser asked this page's own origin for another computer's picture: ${network()}`);
            if (!fetched.some(p => p === want)) problems.push(`${at}: the picture was never asked for at ${want}: ${network()}`);
            if (fetched.length !== 1) problems.push(`${at}: the picture is asked for once, not ${fetched.length} times: ${network()}`);
            await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-buttons .btn:not(.btn-quiet)')?.click(); true`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'question pictures:\n  ' + problems.join('\n  '));
    console.log('PASS a picture in a question is read from the computer that asked, at 1280 and 390, and one that cannot be read is its alt text');
})().catch(e => { console.error(e); process.exit(1); });
