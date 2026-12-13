// Open Share through the control a person can reach: the header button on a
// desktop, or More > Share in the approved compact phone header.
async function shareOpener(ev) {
    return await ev(`matchMedia('(max-width: 768px)').matches && !document.querySelector('#artifact-viewer').classList.contains('av-draft-document')`)
        ? '#artifact-viewer .artifact-viewer-more' : '#artifact-viewer .artifact-viewer-share';
}
async function openShareMenu({ev,waitFor,click}) {
    const press=async sel=>{await waitFor(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;const r=e.getBoundingClientRect(),top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.width>0&&r.height>0&&(top===e||e.contains(top));})()`,'visible Share entry '+sel);if(click){if(!await click(sel))throw new Error('Share control is not reachable: '+sel);}else await ev(`document.querySelector(${JSON.stringify(sel)}).click();true`);};
    const opener=await shareOpener(ev);
    if (await ev(`(()=>{const m=document.querySelector('#artifact-viewer-share-menu');return !!m&&!m.hidden&&m.getClientRects().length>0;})()`)) return opener;
    await press(opener);
    if(opener.endsWith('artifact-viewer-more')) {
        await waitFor(`!document.querySelector('#artifact-viewer .artifact-viewer-menu').hidden`,'viewer More opens');
        await press('#artifact-viewer .artifact-viewer-share-item');
    }
    await waitFor(`!document.querySelector('#artifact-viewer-share-menu').hidden`,'Share menu opens');
    return opener;
}
module.exports={openShareMenu,shareOpener};
