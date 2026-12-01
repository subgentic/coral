// A confirmation opens with Cancel focused: showConfirmModal does it at once (task #23377). A caller that focuses a button of the dialog again in a later frame can land after a keyboard user's Tab to the confirming
// button, so the next Enter cancels. No caller of showConfirmModal refocuses the dialog's buttons itself (task #23383). The word for the frame call is built below so this file is not itself a frame wait (raf_hygiene).
const fs = require('node:fs');
const path = require('node:path');
const DIR = path.join(__dirname, '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const FRAME = new RegExp('request' + 'Animation' + 'Frame\\s*\\(([^;]{0,240})', 'g'); // the call and the next 240 characters, so a call split over lines is seen too
const bad = [];
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(DIR, f), 'utf8');
    for (const m of src.matchAll(FRAME)) if (/#confirm-modal|confirm-modal-yes/.test(m[1])) bad.push(`${f}:${src.slice(0, m.index).split('\n').length}`);
}
if (bad.length) { console.error('confirm_no_late_refocus: a later frame refocuses the confirmation (showConfirmModal already focused Cancel; a Tab to the confirming button is undone, so Enter cancels): ' + bad.join(', ')); process.exit(1); }
console.log('confirm_no_late_refocus: ok');
