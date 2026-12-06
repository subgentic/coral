// Exercise the visible State menu rather than the former tabs/select: the row's one State menu (task #24554; it was in the Filters panel, task #22888). A suite that opened Filters still can.
module.exports.pickGoalState = async (ev, waitFor, key) => {
    // The shown menu, opened again if the list was drawn anew under it (the goals arrive after the toolbar: the first press can open a menu that is then replaced).
    await waitFor(`(()=>{const w=[...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu')].find(e=>e.getClientRects().length);if(!w)return false;const m=w.querySelector('[role=menu]');if(!m.hidden)return true;if(!w.dataset.pressed||Date.now()-Number(w.dataset.pressed)>500){w.dataset.pressed=String(Date.now());w.querySelector('.filter-menu-btn').click();}return false})()`, 'State menu opens');
    await ev(`(()=>{const w=[...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu')].find(e=>e.getClientRects().length);[...w.querySelectorAll('[role=menuitemcheckbox]')].find(b=>b.dataset.filter===${JSON.stringify(key)}).click();return true})()`);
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
