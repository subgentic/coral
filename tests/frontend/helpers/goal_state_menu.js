// Exercise the visible State menu rather than the former tabs/select. It is in View's panel (task #22678): the panel is opened first, as a person would.
module.exports.pickGoalState = async (ev, waitFor, key) => {
    const opened = await ev(`(()=>{const v=document.querySelector('.goals-view-switch');if(v&&v.getAttribute('aria-expanded')!=='true'){v.click();return true}return false})()`);
    await ev(`document.querySelector('.gl-state-menu>button').click();true`);
    await waitFor(`document.querySelector('.gl-state-menu [role=menu]:not([hidden])')`, 'State menu opens');
    await ev(`(()=>{const label=${JSON.stringify(key==='all'?'All':key[0].toUpperCase()+key.slice(1))};[...document.querySelectorAll('.gl-state-menu [role=menuitemcheckbox]')].find(b=>b.textContent.startsWith(label+' ')).click();return true})()`);
    if (opened) await ev(`(()=>{const v=document.querySelector('.goals-view-switch');if(v&&v.getAttribute('aria-expanded')==='true')v.click();return true})()`); // shut again: a suite that measures the bar sees it as it was
};
