// #620 (the Operator's request): feedback and bug reports from inside Coral. The top bar's feedback icon opens the Send feedback dialog.
//   1. The icon: in the top bar, a focusable button named "Send feedback" with a tooltip.
//   2. The real server (a dev build, which has no Coral Hub): the dialog says sending needs Coral Hub, and shows no Send.
//   3. With a Hub (GET and POST /api/feedback answered in the page, so nothing leaves this computer): the form, the diagnostics' "What's included"
//      list, the email link built from the form, a blank message refused before any send, a send and its reference, and the errors that offer email.
//   4. On a phone the icon is hidden and the menu lists Send feedback.
// The server's own checks and its forwarding to a Hub are internal/server/routes/feedback_test.go (a fake Hub).
// CORAL_SCREENSHOT_DIR set: the icon and the dialog are saved there as PNGs.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { safePaused } = require('./helpers/paused');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const DIAG = { version: '9.9.9-test', tier: 'dev', os: 'windows', arch: 'amd64', backend: 'pty' };
const EMAIL = 'feedback@example.com';

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Fetch } = client;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => {
        const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return;
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, `feedback-${name}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
    };

    // The Hub is played in the page: stub = null lets the request reach the real server.
    let stub = null; const posts = [];
    // A 429 carries X-Coral-Limit: action, as the server's (httputil.WriteActionLimit): the action's own limit, not a busy Coral.
    const reply = (e, code, body) => Fetch.fulfillRequest({ requestId: e.requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, ...(code === 429 ? [{ name: 'X-Coral-Limit', value: 'action' }] : [])], body: Buffer.from(JSON.stringify(body)).toString('base64') });
    safePaused(client, async e => {
        if (!stub) return Fetch.continueRequest({ requestId: e.requestId });
        if (e.request.method === 'GET') return reply(e, 200, { available: true, email: EMAIL, diagnostics: DIAG });
        posts.push(JSON.parse(e.request.postData || '{}'));
        if (stub.post === 'fail') return Fetch.failRequest({ requestId: e.requestId, errorReason: 'ConnectionRefused' });
        return reply(e, stub.post.code, stub.post.body);
    });

    const DIALOG = `(() => { const d = document.getElementById('feedback-dialog'); if (!d) return null;
        const q = s => d.querySelector(s), shown = n => !!n && !n.hidden && n.getClientRects().length > 0;
        return { open: d.open, kind: q('input[name="feedback-kind"]:checked')?.value || '', kinds: [...d.querySelectorAll('input[name="feedback-kind"]')].map(r => r.parentElement.textContent.trim()),
            focus: document.activeElement?.id || '', count: q('#feedback-count')?.textContent || '', diag: !!q('#feedback-diagnostics')?.checked,
            included: [...d.querySelectorAll('.feedback-included-list li')].map(li => li.textContent), includedText: q('.feedback-included')?.textContent || '',
            send: shown(q('#feedback-send')), sendLabel: q('#feedback-send')?.textContent || '', mail: shown(q('#feedback-email')), href: q('#feedback-email')?.getAttribute('href') || '',
            note: shown(q('.feedback-unavailable')) ? q('.feedback-unavailable').textContent : '', status: q('.feedback-status')?.textContent || '', statusRole: q('.feedback-status')?.getAttribute('role') || '',
            done: q('.feedback-done')?.textContent || '', invalid: [...d.querySelectorAll('[aria-invalid="true"]')].map(n => n.id) }; })()`;
    const dialog = () => ev(DIALOG);
    const open = async () => {
        await ev(`document.getElementById('feedback-btn').click(), true`);
        await waitFor(`!!document.getElementById('feedback-dialog')?.open && !!document.querySelector('#feedback-dialog .feedback-included-list li')`, 'the feedback dialog', 10000);
    };
    const close = async () => {
        await ev(`[...document.querySelectorAll('#feedback-dialog .modal-footer button')].find(b => /Cancel|Close/.test(b.textContent)).click(), true`);
        await waitFor(`!document.getElementById('feedback-dialog')`, 'the dialog to close', 5000);
    };
    const type = (id, text) => ev(`(() => { const n = document.getElementById(${JSON.stringify(id)}); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const submit = () => ev(`document.getElementById('feedback-send').click(), true`);

    try {
        await Page.enable();
        await Fetch.enable({ patterns: [{ urlPattern: '*/api/feedback', requestStage: 'Request' }] });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired();
        await coralReady(ev, 'startup');

        // 1. the icon
        const icon = await ev(`(() => { const b = document.getElementById('feedback-btn'); if (!b) return null; b.focus(); const r = b.getBoundingClientRect();
            return { label: b.getAttribute('aria-label'), title: b.title, tag: b.tagName, focused: document.activeElement === b, visible: r.width > 0 && r.height > 0,
                inBar: !!b.closest('.top-bar .top-bar-actions'), right: r.right > window.innerWidth * 0.6 }; })()`);
        check('the top bar has a Send feedback button at the right, focusable, with a tooltip', icon && icon.label === 'Send feedback' && icon.tag === 'BUTTON' && icon.focused && icon.visible && icon.inBar && icon.right && /feedback/i.test(icon.title), JSON.stringify(icon));
        await shot('icon');

        // 2. the real server: a dev build has no Coral Hub
        await open();
        let s = await dialog();
        check('no Coral Hub (the real dev server): the dialog says sending needs Coral Hub, and has no Send', s.open && /needs Coral Hub/.test(s.note) && !s.send, JSON.stringify(s));
        check('no email address set: no Email us instead link', !s.mail, JSON.stringify(s));
        await close();
        check('closing gives focus back to the icon', await ev(`document.activeElement?.id`) === 'feedback-btn');

        // 3. with a Hub
        stub = { post: { code: 200, body: { ok: true, id: 'FB-1234' } } };
        await open();
        s = await dialog();
        check('the form: Bug report or Feedback (Bug report first), the message focused, the counter, diagnostics ticked', JSON.stringify(s.kinds) === '["Bug report","Feedback"]' && s.kind === 'bug' && s.focus === 'feedback-message' && s.count === '0 / 10,000' && s.diag && s.send, JSON.stringify(s));
        check("What's included names exactly the five values, with this Coral's", JSON.stringify(s.included) === JSON.stringify(['Coral version: 9.9.9-test', 'Build tier: dev', 'Operating system and architecture: windows / amd64', 'Terminal backend: pty']), JSON.stringify(s.included));
        check("What's included says nothing else is sent, and that feedback is apart from telemetry", /no install ID, no file paths, no agent, session or board content, and no logs/.test(s.includedText) && /even when telemetry is turned off/.test(s.includedText), s.includedText);
        await ev(`document.querySelector('#feedback-dialog details').open = true, true`);
        await shot('dialog');

        await submit();
        await waitFor(`/Write a message/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the blank-message error', 5000);
        s = await dialog();
        check('a blank message is refused in the dialog, marked, and nothing is sent', posts.length === 0 && s.invalid.includes('feedback-message') && s.statusRole === 'alert' && s.focus === 'feedback-message', JSON.stringify(s));

        await ev(`document.querySelector('input[name="feedback-kind"][value="feedback"]').click(), true`);
        await type('feedback-message', 'The new layout & search are great?');
        await type('feedback-reply', 'person@example.com');
        s = await dialog();
        const href = new URL(s.href);
        const mailBody = href.searchParams.get('body') || '';
        check('Email us instead: a mailto to the address, with the subject, the message, the reply-to and the diagnostics', s.mail && href.protocol === 'mailto:' && href.pathname === EMAIL && href.searchParams.get('subject') === 'Coral feedback'
            && mailBody.startsWith('The new layout & search are great?') && /Reply to: person@example\.com/.test(mailBody) && /Coral version: 9\.9\.9-test/.test(mailBody), s.href);
        check('the counter follows the message', s.count === '34 / 10,000', s.count);
        await ev(`document.getElementById('feedback-diagnostics').click(), true`);
        s = await dialog();
        check('unticked: the email has no diagnostics either', !/Coral version/.test(new URL(s.href).searchParams.get('body') || '') && !s.diag, s.href);

        // a long message is cut for the email link by character: an emoji across the cut stays whole (half of one used to throw on every keystroke)
        const longMail = await ev(`(() => {
            const errs = []; const onErr = e => errs.push(String(e.message || e.error)); window.addEventListener('error', onErr);
            const box = document.getElementById('feedback-message'), keep = box.value;
            box.value = 'x'.repeat(1799) + '\\u{1F600}' + 'rest of the message'; box.dispatchEvent(new Event('input', { bubbles: true }));
            const href = document.getElementById('feedback-email').href;
            box.value = keep; box.dispatchEvent(new Event('input', { bubbles: true }));
            window.removeEventListener('error', onErr);
            const body = new URL(href).searchParams.get('body') || '';
            return { errs, cutWhole: body.startsWith('x'.repeat(1799) + '\\u{1F600}\\n[The message was cut'), restBack: document.getElementById('feedback-email').href !== href };
        })()`);
        check('a long message with an emoji at the cut: the email link keeps the emoji whole, says it was cut, and nothing throws', longMail.errs.length === 0 && longMail.cutWhole && longMail.restBack, JSON.stringify(longMail));

        await submit();
        await waitFor(`!!document.querySelector('#feedback-dialog .feedback-done')`, 'the sent state', 10000);
        s = await dialog();
        check('Send posts the form as it stands, once', posts.length === 1 && JSON.stringify(posts[0]) === JSON.stringify({ kind: 'feedback', message: 'The new layout & search are great?', reply_to: 'person@example.com', include_diagnostics: false }), JSON.stringify(posts));
        check('sent: thanks, and the Hub\'s reference', /Thank you\. Your feedback was sent\./.test(s.done) && /Reference: FB-1234/.test(s.done) && !s.send && !s.mail && s.focus !== 'feedback-send', JSON.stringify(s));
        await shot('sent');
        await close();

        // the errors offer the email link
        stub = { post: { code: 429, body: { error: 'too many', code: 'rate_limited' } } };
        await open(); await type('feedback-message', 'It froze');
        await submit();
        await waitFor(`/Too much feedback/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the rate-limit error', 10000);
        s = await dialog();
        check('rate-limited: no "Coral is busy" toast (the limit belongs to this action)', !(await ev(`/Coral is busy/.test(document.body.innerText)`)));
        check('rate-limited: said, with the email offered and focused; the form is kept', /Try again later\. You can also email us instead\./.test(s.status) && s.statusRole === 'alert' && s.focus === 'feedback-email' && s.send && s.sendLabel === 'Send', JSON.stringify(s));
        await shot('error');
        stub = { post: 'fail' };
        await submit();
        await waitFor(`/Coral could not be reached/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the offline error', 10000);
        s = await dialog();
        check('Coral not reached: said, with the email offered', /Coral could not be reached\. Check that it is running, then try again\. You can also email us instead\./.test(s.status), JSON.stringify(s));
        stub = { post: { code: 502, body: { error: 'Coral Hub could not be reached', code: 'hub_unreachable' } } };
        await submit();
        await waitFor(`/Coral Hub could not be reached\\. Try again/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the Hub error', 10000);
        check('the Hub not reached: said, with the email offered', /You can also email us instead\./.test((await dialog()).status));
        await ev(`document.getElementById('feedback-dialog').close(), true`);
        await waitFor(`!document.getElementById('feedback-dialog')`, 'the dialog to close', 5000);

        // 4. a phone: the icon is hidden, and the menu lists Send feedback, which opens the same dialog
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup');
        const hidden = await ev(`document.getElementById('feedback-btn').getClientRects().length === 0`);
        await ev(`document.getElementById('top-menu-btn')?.click(); true`);
        await waitFor(`(() => { const m = document.getElementById('nav-more-menu'); return !!m && !m.hidden && m.querySelectorAll('.nav-more-item').length > 0; })()`, 'the phone menu', 10000);
        const listed = await ev(`[...document.querySelectorAll('#nav-more-menu .nav-more-item')].some(i => i.textContent.trim().endsWith('Send feedback'))`);
        check('a phone: the icon is hidden and the menu lists Send feedback', hidden && listed, JSON.stringify({ hidden, listed }));
        await ev(`[...document.querySelectorAll('#nav-more-menu .nav-more-item')].find(i => i.textContent.trim().endsWith('Send feedback')).click(), true`);
        await waitFor(`!!document.getElementById('feedback-dialog')?.open && !!document.querySelector('#feedback-dialog .feedback-included-list li')`, 'the dialog from the phone menu', 10000);
        await shot('phone');
        check('a phone: the menu entry opens the dialog', !!(await dialog())?.open);
    } finally { await client.close(); }
    const failed = results.filter(r => !r).length;
    console.log(failed ? `FAIL ${failed} of ${results.length}` : `PASS all ${results.length}`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
