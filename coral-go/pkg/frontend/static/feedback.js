/* Send feedback or a bug report (#620, the Operator's request): the top bar's feedback icon (and the phone menu's entry) opens this dialog. Send posts it to
 * this Coral (POST /api/feedback), which passes it on to its Coral Hub; the Hub stores it, sends no mail, and Coral's makers read it in the Hub's admin console.
 * The page never calls the Hub itself.
 *   GET  /api/feedback  -> { available, email, diagnostics }   available: this Coral has a Coral Hub to send through; email: the "Email us instead" address ('' hides the link)
 *   POST /api/feedback  { kind, message, reply_to?, include_diagnostics } -> { ok, id } | { error, code[, field] }, a limit with Retry-After when known
 *                       with images: multipart, that JSON as the "form" part and up to three "image" parts
 * "Email us instead" opens the person's own mail app with the same text (a mailto: link): nothing goes through Coral. Lazy: loaded on the first click. */
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud } from './server_base.js';

const MAX = 10000;          // characters, as the server counts them
const MAIL_BODY_MAX = 1800; // a mailto: link longer than about 2,000 characters is cut or refused by some mail apps
const KIND_WORDS = { bug: 'Bug report', feedback: 'Feedback' }; // the form's two types (the server takes the keys), Bug report first
const KINDS = Object.entries(KIND_WORDS);
const IMAGE_LIMITS = { max: 3, max_bytes: 5 * 1048576, types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] }; // GET /api/feedback's, when it answers
/** The send screen's privacy line (#674), what coral-hub asked the person to be told. Interim words: coral-hub's final wording drops in here. It is about
 *  the Hub path only: "Email us instead" is the person's own mail. */
export const PRIVACY_WORDS = 'What you send (your message, a reply-to email if you give one, any images, and the diagnostics if ticked) is stored by Coral Hub, where its operators read it in the admin console. It is kept for up to 37 days, and Coral Hub sends no email about it. To have it deleted, quote the reference shown after you send.';
const kindWord = kind => (KIND_WORDS[kind] || KIND_WORDS.feedback).toLowerCase();

/** When a limit ends, as the person reads a time: "3:45 PM", or with the day when it is not within the next 20 hours. */
export function retryWords(seconds, now = Date.now()) {
    const secs = Number(seconds);
    if (!Number.isFinite(secs) || secs <= 0) return '';
    const at = new Date(now + Math.ceil(secs) * 1000);
    return secs > 20 * 3600 ? at.toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** The ASCII the Hub takes in a reply-to (printable, no space): the server says the same words when it refuses one. */
export const REPLY_ASCII_WORDS = 'The reply-to email can use only plain ASCII letters, digits and symbols: no spaces, accents or other scripts.';
export const replyToASCII = s => /^[!-~]*$/.test(s);

const sentence = s => { const t = String(s || '').trim(); return t && !/[.!?]$/.test(t) ? t + '.' : t; };

/** The words the dialog shows for a failed send, by the server's code; retryAfter is the limit's seconds (Retry-After), when known. */
export function errorWords(code, serverWords, hasEmail, retryAfter) {
    const email = hasEmail ? ' You can also email us instead.' : '';
    switch (code) {
        case 'rate_limited': {
            const when = retryWords(retryAfter);
            return 'Too much feedback was sent from here for now. ' + (when ? `Try again after ${when}.` : 'Try again later.') + email;
        }
        case 'hub_rate_limited': { // the Hub's limits are totals for all its users, a day's as well as an hour's: no quick retry is promised
            const when = retryWords(retryAfter);
            return 'Coral Hub is taking no more feedback for now. ' + (when ? `Try again after ${when}.` : 'Try again later; it may be tomorrow.') + email;
        }
        case 'feedback_unavailable': return 'This Coral has no Coral Hub to send feedback through.' + email;
        case 'hub_feedback_off': return 'Coral Hub is not taking feedback yet.' + email;
        case 'hub_image_refused': return sentence(serverWords || 'Coral Hub could not take an attached image: it may be too large or unreadable') + ' You can send the feedback without the images.' + email;
        case 'hub_too_large': return 'Coral Hub found the feedback too large. Try fewer or smaller images.' + email;
        case 'hub_unsupported': return 'This Coral and Coral Hub do not agree on how feedback is sent. Updating Coral may fix it.' + email;
        case 'hub_busy': return 'Coral Hub could not take the feedback just now. Try again later.' + email;
        case 'hub_refused': return sentence(serverWords || 'Coral Hub did not take the feedback') + email;
        case 'offline': return 'Coral could not be reached. Check that it is running, then try again.' + email;
        default: return 'Coral Hub could not be reached. Try again in a moment.' + email;
    }
}

/** The diagnostics as the "What's included" list shows them: label and value, in the order they are sent. */
export function diagnosticLines(d) {
    if (!d) return [];
    return [['Coral version', d.version], ['Build tier', d.tier], ['Operating system and architecture', [d.os, d.arch].filter(Boolean).join(' / ')], ['Terminal backend', d.backend]]
        .map(([label, value]) => [label, value || 'unknown']);
}

/** A plain address only, so the link cannot carry a second recipient or a header. */
export const plainAddress = s => typeof s === 'string' && /^[^\s@<>"',;:?&%()\\]+@[^\s@<>"',;:?&%()\\]+\.[^\s@<>"',;:?&%()\\]+$/.test(s);

/** The mailto: link for the form as it stands: the same type, message and reply-to, and the diagnostics only when ticked. A long message is cut to fit a link.
 *  A link cannot carry files: with images attached, the body asks for them to be attached in the mail app. */
export function mailtoHref(address, { kind, message, replyTo, diagnostics, images = 0 }) {
    if (!plainAddress(address)) return '';
    const subject = `Coral ${kindWord(kind)}`;
    let body = String(message || '').trim();
    // cut by code point, not UTF-16 unit: half an emoji (a lone surrogate) makes encodeURIComponent throw
    const points = Array.from(body);
    if (points.length > MAIL_BODY_MAX) body = points.slice(0, MAIL_BODY_MAX).join('') + '\n[The message was cut to fit an email link; paste the rest here.]';
    const extra = [];
    if (replyTo) extra.push(`Reply to: ${replyTo}`);
    for (const [label, value] of diagnosticLines(diagnostics)) extra.push(`${label}: ${value}`);
    if (images > 0) extra.unshift(`[Attach your ${images > 1 ? images + ' ' : ''}screenshot${images > 1 ? 's' : ''} here, in your mail app.]`);
    if (extra.length) body += '\n\n' + extra.join('\n');
    return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

let dialog = null;

/** Opens the dialog (one at a time). Not at a Coral Hub's dashboard: it sends through this computer's own Coral. */
export async function showFeedback(opener = document.activeElement) {
    if (isCloud()) return;
    await loadStyles('feedback.css');
    if (dialog?.open) { dialog.querySelector('textarea')?.focus(); return; }
    let info = { available: false, email: '', diagnostics: null };
    let infoFailed = false;
    try {
        const r = await fetch('/api/feedback');
        if (!r.ok) throw new Error(String(r.status));
        info = { ...info, ...(await r.json()) };
    } catch { infoFailed = true; }
    const email = plainAddress(info.email) ? info.email : '';

    const d = el('dialog', 'modal-content dlg-form feedback-dialog'); dialog = d;
    d.id = 'feedback-dialog';
    d.setAttribute('aria-labelledby', 'feedback-title');
    const head = el('div', 'modal-header'), title = el('h2', null, 'Send feedback'); title.id = 'feedback-title'; head.append(title);
    const body = el('form', 'modal-body feedback-form'); body.noValidate = true;

    const kinds = el('fieldset', 'feedback-kinds'); kinds.append(el('legend', null, 'Type'));
    for (const [value, label] of KINDS) {
        const row = el('label', 'feedback-kind'), radio = el('input');
        radio.type = 'radio'; radio.name = 'feedback-kind'; radio.value = value; radio.checked = value === 'bug';
        row.append(radio, document.createTextNode(' ' + label)); kinds.append(row);
    }

    const msgLabel = el('label', 'feedback-label', 'Message'); msgLabel.htmlFor = 'feedback-message';
    const msg = el('textarea', 'field feedback-message'); msg.id = 'feedback-message'; msg.required = true; msg.maxLength = MAX; msg.rows = 7;
    msg.placeholder = 'What happened, or what would you like to see?';
    const count = el('p', 'feedback-hint feedback-count', `0 / ${MAX.toLocaleString('en-US')}`); count.id = 'feedback-count';
    msg.setAttribute('aria-describedby', 'feedback-count');

    const replyLabel = el('label', 'feedback-label', 'Reply-to email (optional)'); replyLabel.htmlFor = 'feedback-reply';
    const reply = el('input', 'field feedback-reply'); reply.id = 'feedback-reply'; reply.type = 'email'; reply.autocomplete = 'email'; reply.maxLength = 254;
    reply.placeholder = 'you@example.com';
    const replyHint = el('p', 'feedback-hint', 'Only sent if you fill it in, so we can answer you.'); replyHint.id = 'feedback-reply-hint';
    reply.setAttribute('aria-describedby', 'feedback-reply-hint');

    // Images (#620 revision 2): a picker, drop and paste; the server checks each one from its bytes and removes its metadata.
    const limits = { ...IMAGE_LIMITS, ...(info.images || {}) };
    const pics = []; // { file, url }
    const picsBox = el('div', 'feedback-images-box');
    const picsLabel = el('p', 'feedback-label', 'Images (optional)'); picsLabel.id = 'feedback-images-label';
    const picker = el('input'); picker.type = 'file'; picker.multiple = true; picker.accept = limits.types.join(','); picker.hidden = true; picker.id = 'feedback-image-input';
    const addBtn = el('button', 'btn feedback-add-image', 'Add images'); addBtn.type = 'button'; addBtn.id = 'feedback-add-image';
    addBtn.setAttribute('aria-describedby', 'feedback-images-hint');
    const thumbs = el('ul', 'feedback-thumbs'); thumbs.id = 'feedback-thumbs'; thumbs.setAttribute('aria-labelledby', 'feedback-images-label');
    const picsHint = el('p', 'feedback-hint', `Up to ${limits.max} PNG, JPEG, GIF or WebP images, ${Math.floor(limits.max_bytes / 1048576)} MB each. You can also paste or drop them here.`); picsHint.id = 'feedback-images-hint';
    const picsNote = el('p', 'feedback-hint feedback-images-note', 'Images are sent as you attach them, with their location and camera details removed. Check them for anything private (names, addresses, keys) before you send.');
    const picsMsg = el('p', 'feedback-hint feedback-error feedback-images-msg'); picsMsg.id = 'feedback-images-msg'; picsMsg.setAttribute('role', 'alert'); // why a file was not added, next to the images
    const picsRow = el('div', 'feedback-images-row'); picsRow.append(addBtn, picker);
    picsBox.append(picsLabel, picsRow, thumbs, picsMsg, picsHint, picsNote);
    picsBox.hidden = !info.available; // a mail link cannot carry them: with no Hub there is nothing to attach them to

    const diagRow = el('label', 'feedback-check'), diag = el('input', 'check'); diag.type = 'checkbox'; diag.id = 'feedback-diagnostics'; diag.checked = true;
    diagRow.append(diag, document.createTextNode(' Include diagnostics'));
    const what = el('details', 'feedback-included'), summary = el('summary', null, "What's included");
    const list = el('ul', 'feedback-included-list');
    for (const [label, value] of diagnosticLines(info.diagnostics || { version: '', tier: '', os: '', arch: '', backend: '' })) {
        const li = el('li'); li.append(el('span', 'feedback-included-name', label + ': '), el('span', 'feedback-included-value', value)); list.append(li);
    }
    what.append(summary, list,
        el('p', 'feedback-hint', 'Nothing else: no install ID, no file paths, no agent, session or board content, and no logs.'),
        el('p', 'feedback-hint', 'Feedback is sent only when you press Send. It is separate from usage analytics, and is sent even when telemetry is turned off.'));

    const status = el('p', 'feedback-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    // Coral Hub refused an image (too large or unreadable for it, or images off there): the person may send the rest without them, never automatically
    const without = el('button', 'btn feedback-without-images', 'Send without images'); without.type = 'button'; without.id = 'feedback-without-images'; without.hidden = true;
    const unavailable = !info.available;
    const note = el('p', 'feedback-hint feedback-unavailable', infoFailed
        ? 'Coral could not be reached, so feedback cannot be sent from here right now.' + (email ? ' You can email us instead.' : '')
        : 'Sending from Coral needs Coral Hub, which is off on this Coral.' + (email ? ' You can email us instead.' : ''));
    note.hidden = !unavailable;
    const privacy = el('p', 'feedback-hint feedback-privacy', PRIVACY_WORDS); privacy.id = 'feedback-privacy'; privacy.hidden = unavailable; // shown only where Send goes through the Hub
    body.append(kinds, msgLabel, msg, count, replyLabel, reply, replyHint, picsBox, diagRow, what, privacy, note, status, without);

    const foot = el('div', 'modal-footer feedback-footer');
    const mail = el('a', 'btn btn-quiet feedback-email', 'Email us instead'); mail.id = 'feedback-email'; mail.hidden = !email; mail.rel = 'noopener';
    const cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    const send = el('button', 'btn btn-primary feedback-send', 'Send'); send.type = 'submit'; send.id = 'feedback-send';
    body.id = 'feedback-form'; send.setAttribute('form', body.id); // the button is in the footer, outside the form it submits
    send.hidden = unavailable;
    foot.append(mail, send, cancel); // Send first, then Cancel: the order of the other dialogs; the email link on its own at the start
    d.append(head, body, foot);

    const kind = () => body.querySelector('input[name="feedback-kind"]:checked')?.value || 'bug';
    const form = () => ({ kind: kind(), message: msg.value, replyTo: reply.value.trim(), diagnostics: diag.checked ? info.diagnostics : null, images: pics.length });
    const refreshMail = () => {
        mail.href = email ? mailtoHref(email, form()) : '';
        mail.textContent = pics.length ? 'Email us instead (attach your screenshots in your mail app)' : 'Email us instead';
    };
    const say = (text, isError) => { status.textContent = text; status.classList.toggle('feedback-error', !!isError); status.setAttribute('role', isError ? 'alert' : 'status'); };

    const drawPics = () => {
        thumbs.replaceChildren(...pics.map((p, i) => {
            const li = el('li', 'feedback-thumb'), img = el('img');
            img.src = p.url; img.alt = `Image ${i + 1}: ${p.file.name || 'pasted'}`;
            const rm = el('button', 'btn btn-quiet feedback-remove-image', 'Remove'); rm.type = 'button';
            rm.setAttribute('aria-label', `Remove image ${i + 1}`);
            rm.addEventListener('click', () => {
                const [gone] = pics.splice(i, 1); URL.revokeObjectURL(gone.url); drawPics(); refreshMail(); picsMsg.textContent = '';
                (thumbs.querySelectorAll('.feedback-remove-image')[Math.min(i, pics.length - 1)] || addBtn).focus();
            });
            li.append(img, rm); return li;
        }));
        addBtn.disabled = pics.length >= limits.max;
    };
    // Adds what fits and says why the rest did not: the count, the type (as the browser names it; the server checks the bytes) and the size.
    const addFiles = list => {
        const problems = new Set();
        for (const file of Array.from(list || [])) {
            if (pics.length >= limits.max) { problems.add(`Up to ${limits.max} images can be attached.`); continue; }
            if (!limits.types.includes(file.type)) { problems.add('Only PNG, JPEG, GIF and WebP images can be attached.'); continue; }
            if (file.size > limits.max_bytes) { problems.add(`Each image can be at most ${Math.floor(limits.max_bytes / 1048576)} MB.`); continue; }
            pics.push({ file, url: URL.createObjectURL(file) });
        }
        drawPics(); refreshMail();
        picsMsg.textContent = [...problems].join(' ');
    };
    addBtn.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });
    if (info.available) {
        d.addEventListener('paste', e => {
            const files = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith('image/'));
            if (files.length) { e.preventDefault(); addFiles(files); }
        });
        d.addEventListener('dragover', e => { if (Array.from(e.dataTransfer?.types || []).includes('Files')) { e.preventDefault(); d.classList.add('feedback-dropping'); } });
        d.addEventListener('dragleave', e => { if (e.target === d) d.classList.remove('feedback-dropping'); });
        d.addEventListener('drop', e => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); d.classList.remove('feedback-dropping'); addFiles(e.dataTransfer.files); });
    }
    msg.addEventListener('input', () => { count.textContent = `${msg.value.length.toLocaleString('en-US')} / ${MAX.toLocaleString('en-US')}`; msg.removeAttribute('aria-invalid'); refreshMail(); });
    reply.addEventListener('input', () => { reply.removeAttribute('aria-invalid'); refreshMail(); });
    diag.addEventListener('change', refreshMail);
    kinds.addEventListener('change', refreshMail);
    refreshMail();

    let sending = false;
    body.addEventListener('submit', async e => {
        e.preventDefault();
        if (sending || unavailable) return;
        const f = form();
        if (!f.message.trim()) { msg.setAttribute('aria-invalid', 'true'); say('Write a message to send.', true); msg.focus(); return; }
        if (f.replyTo && !replyToASCII(f.replyTo)) { reply.setAttribute('aria-invalid', 'true'); say(REPLY_ASCII_WORDS, true); reply.focus(); return; }
        if (f.replyTo && !reply.checkValidity()) { reply.setAttribute('aria-invalid', 'true'); say('The reply-to email is not an email address.', true); reply.focus(); return; }
        without.hidden = true;
        sending = true; send.disabled = true; send.textContent = 'Sending…'; say('Sending…', false);
        let res = null, data = {};
        try {
            const report = JSON.stringify({ kind: f.kind, message: f.message, reply_to: f.replyTo, include_diagnostics: diag.checked });
            if (pics.length) { // multipart: the form as a "form" part, then the images (the browser sets the boundary)
                const fd = new FormData();
                fd.append('form', new Blob([report], { type: 'application/json' }));
                for (const p of pics) fd.append('image', p.file, p.file.name || 'pasted');
                res = await fetch('/api/feedback', { method: 'POST', body: fd });
            } else {
                res = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: report });
            }
            data = await res.json().catch(() => ({}));
        } catch { res = null; }
        if (!d.open) return;
        sending = false; send.disabled = false; send.textContent = 'Send';
        if (res?.ok && data.ok) {
            const done = el('div', 'modal-body feedback-done');
            done.append(el('p', 'feedback-done-title', `Thank you. Your ${kindWord(f.kind)} was sent.`));
            if (typeof data.id === 'string' && data.id) done.append(el('p', 'feedback-hint feedback-reference', `Reference: ${data.id.slice(0, 64)}. Quote it to have this report deleted.`)); // the Hub's, as text; none is made up
            done.setAttribute('role', 'status');
            body.replaceWith(done);
            send.remove(); mail.remove(); cancel.textContent = 'Close'; cancel.focus();
            return;
        }
        if (data.code === 'invalid' && data.field === 'images') { say((data.error || 'An image could not be sent.') + (email ? ' Remove it, or email us instead.' : ' Remove it and try again.'), true); (addBtn.disabled ? thumbs.querySelector('button') : addBtn)?.focus(); return; }
        if (data.code === 'invalid' && (data.field === 'message' || data.field === 'reply_to')) {
            const box = data.field === 'message' ? msg : reply;
            box.setAttribute('aria-invalid', 'true'); say(data.error || 'Check this field.', true); box.focus(); return;
        }
        say(errorWords(res ? data.code : 'offline', data.error, !!email, res?.headers.get('Retry-After')), true);
        if (data.code === 'hub_image_refused' && pics.length) { without.hidden = false; without.focus(); return; }
        if (email) mail.focus();
    });
    without.addEventListener('click', () => {
        for (const p of pics.splice(0)) URL.revokeObjectURL(p.url);
        drawPics(); refreshMail(); picsMsg.textContent = '';
        body.requestSubmit();
    });
    cancel.addEventListener('click', () => d.close());
    d.addEventListener('close', () => { for (const p of pics) URL.revokeObjectURL(p.url); d.remove(); if (dialog === d) dialog = null; if (opener?.isConnected) opener.focus({ preventScroll: true }); }, { once: true });
    document.body.append(d);
    d.showModal();
    msg.focus();
}
