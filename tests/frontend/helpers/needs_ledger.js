// Drive the approved Needs you controls; legacy team/Waiting-on-agent tables keep their own selectors.
async function expandGoals(ev, waitFor) {
    await waitFor(`document.querySelector('.needs-ledger .nl-row')`, 'Needs you records mounted');
    await ev(`document.querySelectorAll('.needs-ledger .nl-group-toggle[aria-expanded=false]').forEach(b=>b.click());true`);
}
async function openKinds(ev, waitFor) {
    await ev(`(()=>{const b=document.querySelector('.inbox-kind-control>button');if(!b?.getClientRects().length)document.querySelector('.nl-phone-count')?.click();return true})()`);
    await waitFor(`document.querySelector('.inbox-kind-control>button')?.getClientRects().length>0`, 'Kind control visible');
    await ev(`(()=>{if(document.querySelector('.inbox-kind-control [role=menu]')?.hidden!==false)document.querySelector('.inbox-kind-control>button').click();return true})()`);
    await waitFor(`document.querySelector('.inbox-kind-control [role=menu]')?.hidden===false`, 'Kind menu opens');
}
async function kindItems(ev, waitFor) {
    await openKinds(ev, waitFor);
    const words = await ev(`[...document.querySelectorAll('.inbox-kind-control [role=menuitemcheckbox]')].map(b=>b.textContent.trim())`);
    await ev(`document.querySelector('.inbox-kind-control>button').click();true`);
    await waitFor(`document.querySelector('.inbox-kind-control [role=menu]')?.hidden===true`, 'Kind menu closes');
    return words;
}
async function pickKind(ev, waitFor, label) {
    await openKinds(ev, waitFor);
    await ev(`(()=>{const b=[...document.querySelectorAll('.inbox-kind-control [role=menuitemcheckbox]')].find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.textContent.trim().startsWith(${JSON.stringify(label+' ')}));if(!b)throw Error('Kind missing: '+${JSON.stringify(label)});b.click();return true})()`);
    await waitFor(`document.querySelector('.inbox-kind-control [role=menu]')?.hidden===true`, 'Kind choice closes its menu');
}
async function waitForKind(ev, waitFor, label) {
    await ev(`window.__kindFocusBefore=document.activeElement;true`);
    await openKinds(ev, waitFor);
    await waitFor(`(()=>{const m=document.querySelector('.inbox-kind-control [role=menu]');if(m?.hidden)document.querySelector('.inbox-kind-control>button').click();return [...document.querySelectorAll('.inbox-kind-control [role=menuitemcheckbox]')].some(b=>b.textContent.trim()===${JSON.stringify(label)})})()`, 'Kind count '+label);
    await ev(`(()=>{const m=document.querySelector('.inbox-kind-control [role=menu]');if(m&&!m.hidden)document.querySelector('.inbox-kind-control>button').click();if(window.__kindFocusBefore?.isConnected)window.__kindFocusBefore.focus({preventScroll:true});delete window.__kindFocusBefore;return true})()`);
}
// task #28842: a closed Needs you row (a permission, an approval) is one compact line; this opens every such row (its Show details button) so a suite that works on the command, the card or the buttons can reach them.
async function openFolded(ev, waitFor) {
    await ev(`(() => { for (const t of document.querySelectorAll('[data-automation-toggle][aria-expanded=false]')) t.click(); return true; })()`);
    if (waitFor) await waitFor(`![...document.querySelectorAll('[data-automation-toggle]')].some(t => t.getAttribute('aria-expanded') === 'false')`, 'every folded row opened', 4000);
}
module.exports = { openFolded, expandGoals, kindItems, pickKind, waitForKind };
