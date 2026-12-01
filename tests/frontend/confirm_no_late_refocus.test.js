// A confirmation opens with Cancel focused: showConfirmModal does it at once (task #23377). A caller that focuses Cancel again in a later frame (requestAnimationFrame) can land after a keyboard user's Tab to the confirming
// button, so the next Enter cancels. No caller of showConfirmModal refocuses the dialog's buttons itself (task #23383).
const fs = require('node:fs');
const path = require('node:path');
const DIR = path.join(__dirname, '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const bad = [];
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.js'))) {
    fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').forEach((line, i) => {
        if (/requestAnimationFrame/.test(line) && /#confirm-modal[^'"`]*\.focus\(\)|confirm-modal-yes/.test(line)) bad.push(`${f}:${i + 1}`);
    });
}
if (bad.length) { console.error('confirm_no_late_refocus: a later frame refocuses the confirmation (showConfirmModal already focused Cancel; a Tab to the confirming button is undone, so Enter cancels): ' + bad.join(', ')); process.exit(1); }
console.log('confirm_no_late_refocus: ok');
