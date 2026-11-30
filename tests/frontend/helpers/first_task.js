'use strict';
// New team step 3: the first-task box opens empty and Launch team stays off until it has words (task #22821). A suite that launches a team writes a first task after it reaches step 3.
async function fillFirstTask(ev, text = 'Build a small invoice calculator with tests and a README') {
    await ev(`(() => { const box = document.getElementById('team-goal'); if (!box) return false; box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}
module.exports = { fillFirstTask };
