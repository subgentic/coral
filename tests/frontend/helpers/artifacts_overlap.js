// Where a shared-row Artifacts cell's text is really DRAWN, and whether any cell paints over its neighbour (task #23703). A Range reports the whole text, clipped to nothing, so each ancestor up to the cell
// cuts it: an ellipsis box at its edge (the ellipsis replaces what does not fit), a plain overflow box at its edge plus its overflow-clip-margin, an overflow:visible box not at all. The reader has negative
// controls (controls()) that must make it fail on the unfixed behaviour, so a pass means something.
const PAINT = `(()=>{const clipOf=(e,x1)=>{const cs=getComputedStyle(e);if(cs.overflowX==='visible')return x1;const er=e.getBoundingClientRect(),m=cs.overflowX==='clip'?parseFloat(cs.overflowClipMargin)||0:0;return Math.min(x1,cs.textOverflow==='ellipsis'?er.right:er.right+m);};
    return cell=>{let l=1e9,rt=-1e9,t=1e9,b=-1e9;const w=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);for(let n;n=w.nextNode();){if(!n.nodeValue.trim())continue;const rg=document.createRange();rg.selectNodeContents(n);
        for(const q of rg.getClientRects()){let x1=q.right;for(let e=n.parentElement;e;e=e===cell?null:e.parentElement)x1=clipOf(e,x1);if(x1<=q.left)continue;l=Math.min(l,q.left);rt=Math.max(rt,x1);t=Math.min(t,q.top);b=Math.max(b,q.bottom);}}
        for(const d of cell.querySelectorAll('.ir-agent-dot')){const q=d.getBoundingClientRect();l=Math.min(l,q.left);rt=Math.max(rt,q.right);t=Math.min(t,q.top);b=Math.max(b,q.bottom);}
        return rt<0?null:{l,r:rt,t,b};};})()`;
/** The cells of every drawn row in `scope` (a table selector) that paint over a neighbour: [] when none do. */
const overJs = scope => `(()=>{const paint=${PAINT},rows=[...document.querySelectorAll('${scope} .ir-row[data-key]:not(.artifact-goal-head)')].filter(r=>r.getClientRects().length),out=[];
    for(const r of rows){const boxes=[];for(const [k,sel] of [['team','.ir-team'],['agent','.ir-agent'],['status','.ir-status'],['time','.ir-time']]){const c=r.querySelector(sel);if(!c||!c.getClientRects().length)continue;const bx=paint(c);if(bx)boxes.push({k,...bx});}
        for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j];if(Math.min(a.b,b.b)-Math.max(a.t,b.t)>2&&Math.min(a.r,b.r)-Math.max(a.l,b.l)>0.5)out.push({row:r.querySelector('.ir-name')?.textContent,a:a.k,b:b.k,aR:Math.round(a.r),bL:Math.round(b.l)});}}
    return out;})()`;
/** Negative controls: the reader must report an overlap when the team text or the uploader's name is left unclipped, or cut by a clip margin wider than the gap. */
async function controls(ev, check, label, scope) {
    const sel = `${scope} .ir-row[data-key] :is(.ir-team, .ir-agent-name)`; // the team text, and on a width with no Team column the uploader's name: whichever can run over a neighbour there
    for (const [css, what] of [['overflow:visible;text-overflow:clip', 'text that is not clipped at all'], ['overflow:clip;overflow-clip-margin:60px;text-overflow:clip', 'text cut by a clip margin wider than the gap (the reader counts the margin)']]) {
        await ev(`document.querySelectorAll(${JSON.stringify(sel)}).forEach(c=>{c.style.cssText=${JSON.stringify(css)}});true`);
        const bad = await ev(overJs(scope));
        await ev(`document.querySelectorAll(${JSON.stringify(sel)}).forEach(c=>{c.style.cssText=''});true`);
        check(`${label}: the overlap reader catches ${what} (negative control)`, bad.length > 0, JSON.stringify(bad.slice(0, 2)));
    }
    check(`${label}: after the controls the cells are clean again`, (await ev(overJs(scope))).length === 0);
}
module.exports = { PAINT, overJs, controls };
