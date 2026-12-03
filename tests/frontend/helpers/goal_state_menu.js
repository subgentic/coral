// Exercise the visible State menu rather than the former tabs/select. It is in the Filters panel (task #22888; it was View's, task #22678): the panel is opened first, as a person would.
module.exports.pickGoalState = async (ev, waitFor, key) => {
    const opened = await ev(`(()=>{const v=document.querySelector('.inbox-folder-toolbar .list-bar-toggle');if(v&&v.getAttribute('aria-expanded')!=='true'){v.click();return true}return false})()`);
    await ev(`document.querySelector('.gl-state-menu>button').click();true`);
    await waitFor(`document.querySelector('.gl-state-menu [role=menu]:not([hidden])')`, 'State menu opens');
    await ev(`(()=>{const label=${JSON.stringify(key==='all'?'All':key[0].toUpperCase()+key.slice(1))};[...document.querySelectorAll('.gl-state-menu [role=menuitemcheckbox]')].find(b=>b.textContent.startsWith(label+' ')).click();return true})()`);
    if (opened) await ev(`(()=>{const v=document.querySelector('.inbox-folder-toolbar .list-bar-toggle');if(v&&v.getAttribute('aria-expanded')==='true')v.click();return true})()`); // shut again: a suite that measures the bar sees it as it was
};
// The toolbar's View menu (task #22888): Nested or Flat tasks, picked through Filters when the compact toolbar places it there.
module.exports.pickGoalView = async (ev, waitFor, view) => {
    const opened = await ev(`(()=>{const b=document.getElementById('inbox-goals-view'),panel=b?.closest('.list-bar-menu'),toggle=document.getElementById('inbox-goals-toggle');if(panel?.hidden){toggle.click();return true}return false})()`);
    await ev(`document.getElementById('inbox-goals-view').click(); true`);
    await waitFor(`document.getElementById('inbox-goals-view-menu') && !document.getElementById('inbox-goals-view-menu').hidden`, 'View menu opens');
    await ev(`[...document.querySelectorAll('#inbox-goals-view-menu [role=menuitemcheckbox]')][${JSON.stringify(view)} === 'flat' ? 1 : 0].click(); true`);
    await waitFor(`document.getElementById('inbox-goals-view').dataset.view === ${JSON.stringify(view)}`, `View says ${view}`);
    if (opened) await ev(`document.getElementById('inbox-goals-toggle').click();true`);
};
