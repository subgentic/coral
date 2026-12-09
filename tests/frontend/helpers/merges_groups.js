// Merges release groups start folded except the current release (#25341).
// Suites checking row contents explicitly open the groups, as a person would.
async function openMergeGroups(ev, waitFor) {
    await waitFor("!!document.querySelector('.queue-merges .dt-group-toggle')", 'the Merges group headings', 15000);
    // Each click redraws the table; reacquire the next button after every click.
    for (let i = 0; i < 200; i++) {
        const opened = await ev(`(() => { const b = document.querySelector('.queue-merges .dt-group-toggle[aria-expanded="false"]'); if (!b) return false; b.click(); return true; })()`);
        if (!opened) return;
    }
    throw new Error('Merges groups did not finish opening');
}
module.exports = { openMergeGroups };
