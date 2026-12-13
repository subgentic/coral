// #620 (the Operator's request): feedback and bug reports from inside Coral. The top bar's feedback icon opens the Send feedback dialog.
//   1. The icon: in the top bar, a focusable button named "Send feedback" with a tooltip.
//   2. The real server (a dev build, which has no Coral Hub): the dialog says sending needs Coral Hub, and shows no Send.
//   3. With a Hub (GET and POST /api/feedback answered in the page, so nothing leaves this computer): the form, the diagnostics' "What's included"
//      list, the email link built from the form, a blank message refused before any send, a send and its reference, and the errors that offer email.
//   3c. Coral Hub's answers (#624, #628): its limit, with a time to try again or no quick retry promised, feedback off on the Hub, an image
//       it cannot take (too large or unreadable: Send without images), and a
//       reply-to outside ASCII refused before any send.
//   3b. Images: the picker, paste, drop, Remove, the count, type and size limits said in the dialog, the email link's words with images, and a
//      send with images (multipart: the form, then the images).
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
    const reply = (e, code, body, headers = []) => Fetch.fulfillRequest({ requestId: e.requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, ...(code === 429 ? [{ name: 'X-Coral-Limit', value: 'action' }] : []), ...headers], body: Buffer.from(JSON.stringify(body)).toString('base64') });
    // A post as the server would read it: JSON, or multipart with the "form" part's JSON and each image's name, type and size.
    const postOf = r => {
        const raw = r.postDataEntries ? Buffer.concat(r.postDataEntries.map(x => Buffer.from(x.bytes || '', 'base64'))) : Buffer.from(r.postData || '', 'latin1');
        const ct = Object.entries(r.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
        const boundary = /boundary=(.+)$/.exec(ct)?.[1];
        if (!boundary) return JSON.parse(raw.toString('utf8') || '{}');
        const out = { multipart: true, form: null, images: [] };
        for (const chunk of raw.toString('latin1').split('--' + boundary).slice(1, -1)) {
            const cut = chunk.indexOf('\r\n\r\n'), head = chunk.slice(0, cut), body = chunk.slice(cut + 4, -2);
            const name = /name="([^"]*)"/.exec(head)?.[1], file = /filename="([^"]*)"/.exec(head)?.[1], type = /Content-Type: (\S+)/i.exec(head)?.[1];
            if (name === 'form') out.form = JSON.parse(Buffer.from(body, 'latin1').toString('utf8'));
            else out.images.push({ name, file, type, size: body.length });
        }
        return out;
    };
    safePaused(client, async e => {
        if (!stub) return Fetch.continueRequest({ requestId: e.requestId });
        if (e.request.method === 'GET') return reply(e, 200, { available: true, email: EMAIL, diagnostics: DIAG });
        posts.push(postOf(e.request));
        if (stub.post === 'fail') return Fetch.failRequest({ requestId: e.requestId, errorReason: 'ConnectionRefused' });
        const next = stub.then && posts.length > 1 ? stub.then : stub.post; // a second send in the same case (Send without images)
        return reply(e, next.code, next.body, next.headers);
    });

    const DIALOG = `(() => { const d = document.getElementById('feedback-dialog'); if (!d) return null;
        const q = s => d.querySelector(s), shown = n => !!n && !n.hidden && n.getClientRects().length > 0;
        return { open: d.open, kind: q('input[name="feedback-kind"]:checked')?.value || '', kinds: [...d.querySelectorAll('input[name="feedback-kind"]')].map(r => r.parentElement.textContent.trim()),
            focus: document.activeElement?.id || '', count: q('#feedback-count')?.textContent || '', diag: !!q('#feedback-diagnostics')?.checked,
            included: [...d.querySelectorAll('.feedback-included-list li')].map(li => li.textContent), includedText: q('.feedback-included')?.textContent || '',
            send: shown(q('#feedback-send')), sendLabel: q('#feedback-send')?.textContent || '', mail: shown(q('#feedback-email')), href: q('#feedback-email')?.getAttribute('href') || '',
            note: shown(q('.feedback-unavailable')) ? q('.feedback-unavailable').textContent : '', status: q('.feedback-status')?.textContent || '', statusRole: q('.feedback-status')?.getAttribute('role') || '',
            privacy: shown(q('#feedback-privacy')) ? q('#feedback-privacy').textContent : '', refEls: d.querySelectorAll('.feedback-reference *').length, hasRef: !!q('.feedback-reference'),
            done: q('.feedback-done')?.textContent || '', invalid: [...d.querySelectorAll('[aria-invalid="true"]')].map(n => n.id),
            images: shown(q('.feedback-images-box')), thumbs: [...d.querySelectorAll('.feedback-thumb img')].map(i => i.alt), addOff: !!q('#feedback-add-image')?.disabled,
            mailText: q('#feedback-email')?.textContent || '', imagesMsg: shown(q('#feedback-images-msg')) ? q('#feedback-images-msg').textContent : '' }; })()`;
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
        check('no Coral Hub (the real dev server): the dialog says sending needs Coral Hub, and has no Send nor the Hub\'s privacy line', s.open && /needs Coral Hub/.test(s.note) && !s.send && !s.privacy, JSON.stringify(s));
        check('no Coral Hub: Email us instead goes to the support address, and there is nothing to attach images to', s.mail && /^mailto:support@subgentic\.ai\?/.test(s.href) && !s.images, JSON.stringify(s));
        await close();
        check('closing gives focus back to the icon', await ev(`document.activeElement?.id`) === 'feedback-btn');

        // 3. with a Hub
        stub = { post: { code: 200, body: { ok: true, id: 'FB-1234<b>x</b>' } } };
        await open();
        s = await dialog();
        check('with a Hub, the send screen says what is sent, who reads it, for how long, that the Hub sends no email, and how to have it deleted (#674)', /What you send/.test(s.privacy) && /admin console/.test(s.privacy) && /up to 37 days/.test(s.privacy) && /Coral Hub sends no email/.test(s.privacy) && /quote the reference/.test(s.privacy), JSON.stringify(s));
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
        check('sent: thanks, and the Hub\'s reference as plain text, to quote for deletion', /Thank you\. Your feedback was sent\./.test(s.done) && s.done.includes('Reference: FB-1234<b>x</b>. Quote it to have this report deleted.') && s.refEls === 0 && !s.send && !s.mail && s.focus !== 'feedback-send', JSON.stringify(s));
        await shot('sent');
        await close();

        // 3b. images
        stub = { post: { code: 200, body: { ok: true } } }; // no reference from the Hub: none is shown
        posts.length = 0;
        await open(); await type('feedback-message', 'Screenshot of the frozen terminal');
        // Files made in the page: a real small PNG, or any bytes of a given size and type.
        const MAKE = `(async (name, type, size) => { if (size || type !== 'image/png') return new File([new Uint8Array(size || 10)], name, { type });
            const c = document.createElement('canvas'); c.width = 40; c.height = 30; const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 40, 30); g.fillStyle = '#fff'; g.fillRect(6, 6, 20, 4);
            return new File([await new Promise(r => c.toBlob(r, 'image/png'))], name, { type }); })`;
        const files = list => `(async () => { const mk = ${MAKE}; const dt = new DataTransfer(); for (const f of ${JSON.stringify(list)}) dt.items.add(await mk(...f)); return dt; })()`;
        const pick = list => ev(`(async () => { const dt = await ${files(list)}; const input = document.getElementById('feedback-image-input'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        const paste = list => ev(`(async () => { const dt = await ${files(list)}; const ok = document.getElementById('feedback-message').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return !ok; })()`);
        const drop = list => ev(`(async () => { const dt = await ${files(list)}; const d = document.getElementById('feedback-dialog');
            d.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); const over = d.classList.contains('feedback-dropping');
            d.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return over && !d.classList.contains('feedback-dropping'); })()`);
        s = await dialog();
        check('images: an Add images button, the limits and a reminder to check them for anything private', s.images && /Up to 3 PNG, JPEG, GIF or WebP images, 5 MB each/.test(await ev(`document.getElementById('feedback-images-hint').textContent`))
            && /anything private/.test(await ev(`document.querySelector('.feedback-images-note').textContent`)), JSON.stringify(s));
        await pick([['first shot.png', 'image/png']]);
        s = await dialog();
        check('the picker adds a thumbnail, and the email link says to attach the screenshot in the mail app', JSON.stringify(s.thumbs) === '["Image 1: first shot.png"]'
            && /attach your screenshots in your mail app/.test(s.mailText) && /\[Attach your screenshot here, in your mail app\.\]/.test(new URL(s.href).searchParams.get('body') || ''), JSON.stringify(s));
        const pasted = await paste([['image.png', 'image/png']]);
        s = await dialog();
        check('pasting an image adds it (and keeps it out of the message box)', pasted && s.thumbs.length === 2 && s.count === '33 / 10,000', JSON.stringify(s));
        const dropped = await drop([['dropped.png', 'image/png']]);
        s = await dialog();
        check('dropping an image on the dialog adds it, with a drop outline while over it; at three, Add images is off', dropped && s.thumbs.length === 3 && s.addOff, JSON.stringify(s));
        await paste([['fourth.png', 'image/png']]);
        s = await dialog();
        check('a fourth image is refused, and the dialog says why under the images', s.thumbs.length === 3 && s.imagesMsg === 'Up to 3 images can be attached.', JSON.stringify(s));
        await shot('images');
        await ev(`document.querySelector('#feedback-thumbs li:nth-child(2) .feedback-remove-image').click(), true`);
        s = await dialog();
        check('Remove takes that image away, clears the message, keeps focus on a Remove button and turns Add images on again', JSON.stringify(s.thumbs) === '["Image 1: first shot.png","Image 2: dropped.png"]' && !s.addOff && !s.imagesMsg
            && /Remove image/.test(await ev(`document.activeElement?.getAttribute('aria-label') || ''`)), JSON.stringify(s));
        await pick([['notes.txt', 'text/plain'], ['huge.png', 'image/png', 5 * 1048576 + 1]]);
        s = await dialog();
        check('a file that is not an image, and an image over 5 MB, are refused with both reasons', s.thumbs.length === 2 && s.imagesMsg === 'Only PNG, JPEG, GIF and WebP images can be attached. Each image can be at most 5 MB.', JSON.stringify(s));
        await submit();
        await waitFor(`!!document.querySelector('#feedback-dialog .feedback-done')`, 'the sent state with images', 10000);
        const sent = posts[0] || {};
        check('Send with images posts multipart: the form, then the two images as attached', posts.length === 1 && sent.multipart && sent.form?.message === 'Screenshot of the frozen terminal' && sent.form?.kind === 'bug'
            && JSON.stringify(sent.images.map(i => [i.name, i.file, i.type])) === '[["image","first shot.png","image/png"],["image","dropped.png","image/png"]]' && sent.images.every(i => i.size > 50), JSON.stringify(sent));
        s = await dialog();
        check('sent with no reference from the Hub: thanks, and no reference is made up', /was sent\./.test(s.done) && !s.hasRef && !/Reference/.test(s.done), JSON.stringify(s));
        await close();
        stub = { post: { code: 400, body: { error: 'An image has other data after the picture; save it again as PNG or JPEG and attach that', code: 'invalid', field: 'images' } } };
        await open(); await type('feedback-message', 'Another one'); await pick([['odd.png', 'image/png']]);
        await submit();
        await waitFor(`/other data after the picture/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the refused-image error', 10000);
        s = await dialog();
        check('an image the server refuses: its words, the way out (remove it, or email), focus on Add images, the image kept', /other data after the picture.*Remove it, or email us instead\./.test(s.status) && s.focus === 'feedback-add-image' && s.thumbs.length === 1, JSON.stringify(s));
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

        // 3c. Coral Hub's answers (#624)
        stub = { post: { code: 429, body: { error: 'Coral Hub is taking no more feedback for now', code: 'hub_rate_limited' }, headers: [{ name: 'Retry-After', value: '5400' }] } };
        await submit();
        await waitFor(`/Try again after/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the Hub limit with a time', 10000);
        s = await dialog();
        check("the Hub's limit (totals for all its users): the time to try again from its Retry-After, with the email offered", /^Coral Hub is taking no more feedback for now\. Try again after \d{1,2}:\d{2}.*\. You can also email us instead\.$/.test(s.status), s.status);
        stub = { post: { code: 429, body: { error: 'Coral Hub is taking no more feedback for now', code: 'hub_rate_limited' } } };
        await submit();
        await waitFor(`/it may be tomorrow/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the Hub limit with no time', 10000);
        s = await dialog();
        check("the Hub's limit with no Retry-After: no quick retry promised", /^Coral Hub is taking no more feedback for now\. Try again later; it may be tomorrow\. You can also email us instead\.$/.test(s.status), s.status);
        stub = { post: { code: 502, body: { error: 'Coral Hub is not taking feedback yet', code: 'hub_feedback_off' } } };
        await submit();
        await waitFor(`/not taking feedback yet/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'feedback off on the Hub', 10000);
        check('feedback off on the Hub: said, with the email offered', /Coral Hub is not taking feedback yet\. You can also email us instead\./.test((await dialog()).status));
        stub = { post: { code: 503, body: { error: 'Coral Hub could not take the feedback just now', code: 'hub_busy' } } };
        await submit();
        await waitFor(`/could not take the feedback just now/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the Hub busy', 10000);
        s = await dialog();
        check('the Hub could not take it now (hub_busy): said, with a later retry and the email offered; the form is kept', s.status === 'Coral Hub could not take the feedback just now. Try again later. You can also email us instead.' && s.send, s.status);
        let before = posts.length;
        await ev(`(() => { const r = document.getElementById('feedback-reply'); r.value = 'josé@example.com'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await submit();
        await waitFor(`/plain ASCII/.test(document.querySelector('#feedback-dialog .feedback-status')?.textContent || '')`, 'the reply-to refusal', 10000);
        s = await dialog();
        check('a reply-to outside ASCII: refused in the dialog, focused, nothing sent', s.focus === 'feedback-reply' && posts.length === before, JSON.stringify({ focus: s.focus, sent: posts.length - before }));
        await ev(`(() => { const r = document.getElementById('feedback-reply'); r.value = ''; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await close();
        stub = { post: { code: 502, body: { error: 'Coral Hub could not take an attached image: it may be too large or unreadable: image could not be processed', code: 'hub_image_refused' } }, then: { code: 200, body: { ok: true, id: 'fb-noimg' } } };
        posts.length = 0;
        await open(); await type('feedback-message', 'With a picture'); await pick([['shot.png', 'image/png']]);
        await submit();
        await waitFor(`(() => { const b = document.getElementById('feedback-without-images'); return !!b && !b.hidden; })()`, 'Send without images', 10000);
        s = await dialog();
        check('an image the Hub cannot take: too large or unreadable, with Send without images focused and the email offered; nothing resent by itself', /too large or unreadable: image could not be processed\. You can send the feedback without the images\. You can also email us instead\./.test(s.status) && s.focus === 'feedback-without-images' && posts.length === 1 && s.thumbs.length === 1, JSON.stringify({ status: s.status, focus: s.focus, posts: posts.length }));
        await ev(`document.getElementById('feedback-without-images').click(), true`);
        await waitFor(`!!document.querySelector('#feedback-dialog .feedback-done')`, 'the send without images', 10000);
        check('Send without images: sent once more, as JSON with no images, and thanked', posts.length === 2 && !posts[1].multipart && posts[1].message === 'With a picture', JSON.stringify(posts[1]));
        await ev(`document.getElementById('feedback-dialog').close(), true`);
        await waitFor(`!document.getElementById('feedback-dialog')`, 'the dialog to close', 5000);

        // 3c. a tight tab row (768 px with a Hub's Computers tab): the icon gives way first (nav_tabs.js layoutRow), and the Menu's Send feedback opens the dialog
        await Emulation.setDeviceMetricsOverride({ width: 768, height: 860, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup');
        await ev(`document.getElementById('nav-tab-servers').hidden = false; window.dispatchEvent(new Event('resize')); true`);
        await waitFor(`document.getElementById('feedback-btn').getClientRects().length === 0`, 'the icon to give way', 5000);
        check('768 px, a tight row: the icon gives way (nav_tabs_browser checks the row then fits)', true);
        await ev(`document.querySelector('[data-on-click="m-toggle-top-bar-settings"]').click(); true`);
        await waitFor(`[...document.querySelectorAll('#top-bar-settings-menu [data-on-click="m-feedback"]')].some(b => b.getClientRects().length > 0)`, 'the Menu', 5000);
        await ev(`document.querySelector('#top-bar-settings-menu [data-on-click="m-feedback"]').click(); true`);
        await waitFor(`!!document.getElementById('feedback-dialog')?.open && !!document.querySelector('#feedback-dialog .feedback-included-list li')`, 'the dialog from the Menu', 10000);
        check('the Menu lists Send feedback, which opens the dialog and closes the Menu', (await ev(`document.getElementById('top-bar-settings-menu').getClientRects().length === 0`)), 'the Menu stayed open');
        await close();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup');
        check('a wide window shows the icon again', await ev(`document.getElementById('feedback-btn').getClientRects().length > 0`));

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
        await pick([['phone.png', 'image/png']]);
        await waitFor(`!!document.querySelector('#feedback-dialog .feedback-thumb .btn')`, 'the phone thumbnail', 5000);
        const taps = await ev(`(() => { const d = document.getElementById('feedback-dialog'), h = n => Math.round(n.getBoundingClientRect().height);
            return { width: window.innerWidth, kinds: [...d.querySelectorAll('label.feedback-kind')].map(h), check: [...d.querySelectorAll('label.feedback-check')].map(h),
                remove: [...d.querySelectorAll('.feedback-thumb .btn')].map(h), summary: [...d.querySelectorAll('.feedback-included summary')].map(h) }; })()`);
        const tall = a => a.length > 0 && a.every(x => x >= 44);
        check('a phone (390 px): the Bug report and Feedback rows, Include diagnostics, Remove and What\'s included are each at least 44 px tall', taps.width === 390 && taps.kinds.length === 2 && tall(taps.kinds) && tall(taps.check) && tall(taps.remove) && tall(taps.summary), JSON.stringify(taps));
    } finally { await client.close(); }
    const failed = results.filter(r => !r).length;
    console.log(failed ? `FAIL ${failed} of ${results.length}` : `PASS all ${results.length}`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
