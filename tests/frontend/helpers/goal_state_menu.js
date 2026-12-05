// Exercise the visible State menu rather than the former tabs/select: the row's one State menu (task #24554; it was in the Filters panel, task #22888). A suite that opened Filters still can.
module.exports.pickGoalState = async (ev, waitFor, key) => {
    await ev(`document.querySelector('.gc-states.filter-menu>button').click();true`);
    await waitFor(`document.querySelector('.gc-states.filter-menu [role=menu]:not([hidden])')`, 'State menu opens');
    await ev(`(()=>{[...document.querySelectorAll('.gc-states.filter-menu [role=menuitemcheckbox]')].find(b=>b.dataset.filter===${JSON.stringify(key)}).click();return true})()`);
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
