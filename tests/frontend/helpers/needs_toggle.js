// Set the native two-state toolbar control without depending on a redraw's timing.
async function setNeedsToggle(ev, waitFor, on, selector = '#needs-group-by') {
    await waitFor(`!!document.querySelector('${selector}')`, 'the toolbar toggle');
    await ev(`(() => { const b = document.querySelector('${selector}'); if (b.getAttribute('aria-pressed') !== '${on}') b.click(); return true; })()`);
    await waitFor(`document.querySelector('${selector}')?.getAttribute('aria-pressed') === '${on}'`, 'the toggle state');
}
module.exports = { setNeedsToggle };
