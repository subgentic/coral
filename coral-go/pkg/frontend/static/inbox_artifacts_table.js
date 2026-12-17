/* Inbox Artifacts only: the shared row table, server sorting, goal groups and the phone fact strip.
 * Team/agent/task/goal artifact tables keep their own adapter. All names and facts enter as text or owned DOM nodes. */
const { artifactTypeTone } = await importOnce('./artifact_icon_kind.js');
import { importOnce } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
const [{ rowList, rowOf, rowHeader, swapRows, groupBody, parts }, { el }, Item, { artifactSelection }] = await Promise.all([
    importOnce('./inbox_row.js'), importOnce('./data_table.js'), importOnce('./artifact_item.js'), importOnce('./inbox_artifact_selection.js'), loadStyles('inbox_artifacts_table.css'), loadStyles('filter_menu.css')]);
const SORT_KEY = 'coral-artifact-table-sort';
// One contract for header availability and the server's order. Never sort a loaded page.
export const SORT_WORDS = { name: ['name', 'name_desc'], goal: ['goal', 'goal_desc'], type: ['type', 'type_desc'], size: ['size_asc', 'size'], team: ['team', 'team_desc'], uploader: ['uploader', 'uploader_desc'], status: ['status', 'status_desc'], updated: ['oldest', 'newest'] };
const columns = [{key:'name',label:'Name'}, {key:'goal',label:'Goal'}, {key:'type',label:'Type'}, {key:'size',label:'Size',align:'end',firstDir:'desc'}, {key:'star',label:'Star',hideLabel:true}, {key:'team',label:'Team'}, {key:'uploader',label:'Uploaded by'}, {key:'status',label:'Status',align:'end'}, {key:'updated',label:'Updated',align:'end',firstDir:'desc'}];
// A page may contain many goals: keep its metadata reads to three concurrent requests.
let goalReads = 0;
const goalQueue = [];
async function readGoalLimited(run) {
    if (goalReads < 3) goalReads++; else await new Promise(resolve => goalQueue.push(resolve));
    try { return await run(); } finally { const next = goalQueue.shift(); if (next) next(); else goalReads--; }
}
const views = new WeakMap();
const button = (text, run, cls = 'btn btn-small') => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
// a phone's Sort and Group: the key ("Sort: ") goes when the row is too narrow (css @container atc-row), the value stays, the name is whole (task #27475)
const keyed = (key, value, run, cls) => { /* the key, then the value: a phone's row puts the value first (order) and lays it out right to left, so the key is the one that drops to the clipped second line when the row has no room for it (task #27475) */ const b = button('', run, cls + ' atc-keyed'); const box = el('span', 'atc-in'); box.append(el('span', 'atc-key', key), el('span', 'atc-val', value)); b.append(box); b.setAttribute('aria-label', key + value); b.title = key + value; return b; };
const status = (words, review = 'To review') => /Approved/.test(words) ? {text:'✓ Approved',tone:'green'} : /denied|refused/i.test(words) ? {text:'× Denied',tone:'red'} : /Changes requested/.test(words) ? {text:'↺ Sent back',tone:'amber'} : /Saved/.test(words) ? {text:'Saved',tone:'neutral'} : /review|decision/i.test(words) ? {text:review,tone:/Read/.test(words)?'neutral':'blue'} : words ? {text:words,tone:'neutral'} : null;
const sizeWords = n => { const b = Number(n); return n == null || !Number.isFinite(b) ? '' : b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`; }; // inbox mock v4: 48 KB, 1.2 MB (task #22620)
const fileKind = item => /html/.test(item.media_type || '') ? 'html' : /^image/.test(item.media_type || '') ? 'image' : /csv|spreadsheet/.test(item.media_type || '') ? 'table' : 'doc';
// A list narrower than this (the side panel is open beside it) reads in the phone row layout: the facts (type, size, goal) under the name, not columns that drop away until nothing is left (task #23301).
const NARROW_PX = 600;
const narrowList = () => { const h = document.querySelector('.inbox-artifacts-table'); return !!h && h.clientWidth > 0 && h.clientWidth < NARROW_PX; }; // the list's own box (its width is what the columns have)
// Row size (Settings > Appearance, task #24396): Normal adds the Rows mock's second line under the name (its version and task, then the question it was sent with); Compact hides it in CSS, so the columns, headers and row nodes are the same in both (mock v4 keeps its table).
function normalLine(r,item){
    const cell=r.querySelector('.ir-name-cell');if(!cell)return;
    const number=Number(item.version||item.version_number||1),line=el('span','ia-normal-line');line.append(el('span','',`version ${number}`));
    if(item.task_id){const t=el('button','ir-link',`task #${Number(item.task_id)}`);t.type='button';t.dataset.taskLink=String(item.task_id);t.addEventListener('click',e=>{e.stopPropagation();window.openTeamPage?.(item.board_id,{tab:'tasks',item:Number(item.task_id)});});line.append(el('span','ia-normal-dot','\u00b7'),t);}
    cell.append(line);
    const ask=item.review_question||item.review_note;if(ask)cell.append(el('span','ia-normal-quote',`\u201c${ask}\u201d`));
}
export function artifactsTable(cfg) {
    const st = cfg.state, phone = isPhoneLayout() || narrowList(), keyOf = cfg.rowKey || Item.itemKey;
    if (st.ctx !== cfg.selectable.contextKey) { st.selected.clear(); st.rowCache.clear(); st.ctx = cfg.selectable.contextKey; }
    cfg.controlsHost?.querySelector('.inbox-folder-head')?.classList.toggle('sr-only',isPhoneLayout()); // the phone's app bar says the title; a narrow list on a wide screen (beside the Calendar's month, task #25813) keeps its title
    cfg.rows.forEach(item => st.rowCache.set(keyOf(item), item));
    let v = views.get(st);
    if (!v) { v = { el: el('div', 'inbox-artifacts-table'), list: rowList({label:'Artifacts',select:true,star:true,table:!phone,cls:'ia-table'}), folds:new Map() }; v.el.append(v.list);v.list.addEventListener('ir-escape',()=>v.selection?.clear());wirePress(v);views.set(st,v); }
    if (!v.watched && typeof ResizeObserver === 'function') { v.watched = true; v.narrow = !!phone; new ResizeObserver(() => { const n = isPhoneLayout() || narrowList(); if (n !== v.narrow) { v.narrow = n; v.signature = null; cfg.redraw?.(); } }).observe(v.el); } // the panel opening or closing narrows or widens the list: draw it again in the layout that fits
    const signature=JSON.stringify([cfg.rows,phone,st.sort,cfg.group,cfg.current,[...st.selected],st.select,cfg.footer?.text,cfg.footer?.more?.busy]);
    if(v.signature===signature)return v.result;
    v.signature=signature;
    const {list} = v;
    if(v.context!==cfg.selectable.contextKey){v.context=cfg.selectable.contextKey;v.goals=new Map();}
    list.classList.toggle('ir-table', !phone);list.classList.toggle('ir-narrow', phone && !isPhoneLayout());list.classList.toggle('ia-noteam',!!cfg.noTeam);if(phone)list.setAttribute('role','list');else list.setAttribute('role','table');
    list.setAttribute('aria-label', cfg.label); if (!phone && Number.isFinite(cfg.total)) list.setAttribute('aria-rowcount', String(cfg.total + 1)); else list.removeAttribute('aria-rowcount');
    let saved = null; try { saved = JSON.parse(browserLocal.get(SORT_KEY)); } catch { /* use newest */ }
    st.sort ||= saved && SORT_WORDS[saved.key] && ['asc','desc'].includes(saved.dir) ? saved : {key:'updated',dir:'desc'};
    const order = (key,dir) => { st.sort={key,dir}; browserLocal.set(SORT_KEY,JSON.stringify(st.sort)); cfg.onPageSort(SORT_WORDS[key][dir==='desc'?1:0]); };
    const eligible = item => cfg.selectable.canSelect(item);
    const sync = () => {
        if(!phone&&cfg.controlsHost&&!cfg.controlsHost.classList.contains('team-toolbar-selecting'))cfg.controlsHost.style.setProperty('--artifact-toolbar-height',cfg.controlsHost.getBoundingClientRect().height+'px');
        for (const row of list.querySelectorAll('.ir-row[data-key]')) { const on=st.selected.has(row.dataset.key); row.setAttribute('aria-selected',String(on)); const box=row.querySelector('[data-ir-ctl=select]'); if(box)box.checked=on; }
        if(v.pressSelection&&!st.selected.size){st.select=false;v.pressSelection=false;}
        const available=cfg.rows.filter(eligible), box=list.querySelector('.ir-head [data-ir-ctl=selectall]');
        if(box){const n=available.filter(i=>st.selected.has(keyOf(i))).length;box.checked=n>0&&n===available.length;box.indeterminate=n>0&&n<available.length;box.disabled=!available.length;}
        for(const [head,items] of v.groups||[]){const cb=head.querySelector('[data-ir-ctl=select]'), n=items.filter(i=>st.selected.has(keyOf(i))).length;if(cb){cb.checked=n>0&&n===items.length;cb.indeterminate=n>0&&n<items.length;}}
        list.classList.toggle('ir-selecting',!!st.select); v.selection?.draw(); cfg.selectable.onChange(new Set(st.selected));
    };
    const select = (item,on,event) => {
        const key=keyOf(item), keys=cfg.rows.filter(eligible).map(keyOf), i=keys.indexOf(key), a=keys.indexOf(st.anchor);
        for(const k of event?.shiftKey && a>=0 ? keys.slice(Math.min(a,i),Math.max(a,i)+1) : [key]) { if(on)st.selected.add(k);else st.selected.delete(k); }
        st.anchor=key;sync();
    };
    v.press = key => {const item=st.rowCache.get(key);if(item&&eligible(item)){st.select=true;v.pressSelection=true;select(item,true);}};
    const all = items => ({checked:items.length>0&&items.every(i=>st.selected.has(keyOf(i))),indeterminate:items.some(i=>st.selected.has(keyOf(i)))&&!items.every(i=>st.selected.has(keyOf(i))),label:'Select artifacts',onChange:on=>{items.filter(eligible).forEach(i=>{if(on)st.selected.add(keyOf(i));else st.selected.delete(keyOf(i));});sync();}});
    const nodes=[];v.groups=[];
    const makeRow=(item,grouped=false,depth=grouped?1:0)=>{
        const name=Item.readableName(item),hex=Item.managedHex(item),goalLink=cfg.noGoal?null:cfg.goalCell(item),goal=goalLink?parts.contextLine([{goal:{id:Number(item.goal_id),title:item.goal_title,run:()=>goalLink.click()}}]):null,unverified=!!cfg.isUnverified?.(item),typ=unverified?'—':Item.typeText(item),size=unverified?'—':sizeWords(item.size)||'—'; // a link nobody verified gives no type or size (the file's own claims are not trusted)
        if(goal){const link=goal.querySelector('.ir-link');if(link){link.title=goalLink.title;link.setAttribute('aria-label',goalLink.getAttribute('aria-label'));link.dataset.goalLink=String(item.goal_id);link.addEventListener('click',()=>goalLink.click());}}
        const facts=el('span','artifact-fact-strip');facts.append(el('span','chip chip-tag dt-tag artifact-type',typ),el('span','',size));
        const bd=cfg.nameBadge?.(item),badge=bd&&!/^v\d/.test(bd.textContent)?bd:null; // the team's badges (where a received file is from, Link not verified, New comments, Superseded) stay on the row; the version is the row's own label
        const m={kind:'item',key:keyOf(item),depth,file:fileKind(item),kindTone:artifactTypeTone(item),title:name,badges:badge?[{text:badge.textContent,tone:badge.classList.contains('dt-warning')?'amber':badge.classList.contains('team-artifact-badge-news')?'blue':'neutral'}]:[],version:item.version?`v${Number(item.version)}`:null,data:{key:keyOf(item)},
            select:{checked:st.selected.has(keyOf(item)),disabled:!eligible(item),label:`Select ${name}`,onChange:(on,e)=>select(item,on,e)},
            open:{run:opener=>{if(phone&&st.select){if(eligible(item))select(item,!st.selected.has(keyOf(item)));}else cfg.open(item,opener?.closest('.ir-row')||opener);}},context:phone?[{node:facts},...(goal&&!grouped?[{node:goal}]:[])]:[],
            cols:[...(grouped||cfg.noGoal?[]:[{key:'goal',...(goal?{node:goal}:{text:'—'})}]),{key:'type',node:el('span','chip chip-tag dt-tag artifact-type',typ)},{key:'size',text:size,align:'end'}],
            star:hex?{on:!!item.starred,run:async()=>{ const proxy=el('button');proxy.setAttribute('aria-pressed',String(!!item.starred));await cfg.starRun(item,proxy);v.signature=null;artifactsTable(cfg); }}:undefined,
            team:!grouped&&!cfg.noTeam?(item.board_id?{key:item.board_id,name:cfg.placeOf(item),full:cfg.placeOf(item)}:{text:cfg.placeOf(item)}):undefined,agent:{name:Item.uploaderText(item)||'—',board:item.board_id},status:status(cfg.statusOf(item)),time:{at:item.updated_at||item.created_at},
            actions:[{label:'Copy',run:()=>cfg.copy(item)},{label:'Download',run:()=>cfg.download(item)}],more:[{label:'Details',run:opener=>cfg.open(item,opener?.closest('.ir-row')||opener)}]};
        if(phone)m.cols=[];
        const r=rowOf(m,{phone,table:!phone}).row;if(!phone)normalLine(r,item);if(badge){const slot=r.querySelector('.ir-badge');if(slot){badge.classList.add('chip','ir-badge',...[...slot.classList].filter(c=>c.startsWith('ir-tone-')));badge.classList.remove('dt-tag','dt-note');slot.replaceWith(badge);}}r.classList.toggle('artifact-child',grouped);if(cfg.current&&cfg.current===keyOf(item))r.setAttribute('aria-current','true');r.setAttribute('aria-selected',String(st.selected.has(keyOf(item))));r.querySelector('.ir-name')?.setAttribute('data-artifact-id',keyOf(item));return r;
    };
    list.querySelector('.ir-head')?.remove();
    if(!phone) list.prepend(rowHeader({columns:columns.filter(c=>!((cfg.group==='goal'||cfg.group==='task')&&['goal','team'].includes(c.key))&&!(cfg.noGoal&&c.key==='goal')).map(c=>({...c,key:c.key==='uploader'?'agent':c.key==='updated'?'time':c.key,sort:!!SORT_WORDS[c.key]})),sort:st.sort?{...st.sort,key:st.sort.key==='uploader'?'agent':st.sort.key==='updated'?'time':st.sort.key}:null,onSort:(key,dir)=>order(key==='agent'?'uploader':key==='time'?'updated':key,dir),select:all(cfg.rows.filter(eligible))}));
    if(cfg.group==='goal'||cfg.group==='task'){
        const byTask=cfg.group==='task',gk=item=>`${item.board_id}:${byTask?'t'+(item.task_id||0):item.goal_id||0}`; // Group by task (a goal's own page, task #23709): a head per task, its files under it
        const groups=new Map();for(const item of cfg.rows){const k=gk(item);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(item);}
        for(const [key,items] of groups){const first=items[0],id=`artifact-goal-${encodeURIComponent(key)}`,open=v.folds.get(key)!==false,headTitle=byTask?(first.task_id?Item.taskText(first):'No task'):first.goal_title||'No goal',body=groupBody(id,open,headTitle,{table:!phone});
            const meta=v.goals.get(key);
            if(!byTask&&first.goal_id&&!v.goals.has(key)&&cfg.readGoal){const context=v.context;v.goals.set(key,null);readGoalLimited(()=>v.context===context?cfg.readGoal(first):null).then(g=>{if(v.context!==context||!g||Number(g.id)!==Number(first.goal_id))return;v.goals.set(key,g);v.signature=null;cfg.redraw?.();}).catch(()=>{});}
            const n=items.length,reviews=items.filter(i=>/review|decision/i.test(cfg.statusOf(i))&&!/approved|denied|refused|requested/i.test(cfg.statusOf(i))).length;
            const summary=`${n} ${cfg.total>cfg.rows.length?'loaded ':''}artifact${n===1?'':'s'}${reviews?` · ${reviews} to review`:''}`;
            const words={proposed:'Proposed',active:'Active',blocked:'Blocked',done:'Done',dropped:'Dropped'},tones={proposed:'neutral',active:'blue',blocked:'amber',done:'green',dropped:'neutral'};
            const team={key:first.board_id,name:cfg.placeOf(first),full:cfg.placeOf(first)};
            const head=rowOf({kind:first.goal_id&&!byTask?'goal':'collection',kindLabel:byTask?'Task':first.goal_id?'Goal':'Artifacts without a goal',context:[summary],team:cfg.noTeam?undefined:team,status:meta?.state?{text:words[meta.state]||'Unknown',tone:tones[meta.state]||'neutral'}:undefined,agent:meta?.driver?{name:meta.driver,board:first.board_id}:undefined,key:'goal:'+key,id:byTask?undefined:first.goal_id||undefined,title:headTitle,open:first.goal_id&&!byTask?{run:()=>importOnce('./nav.js').then(m=>m.go({view:'inbox-goals',sub:'goals',id:first.board_id,item:Number(first.goal_id)}))}:undefined,time:{at:items.map(i=>i.updated_at||i.created_at).filter(Boolean).sort().at(-1)},select:first.goal_id&&!byTask?undefined:all(items.filter(eligible)),/* no checkbox on a goal's head (task #24167, as on Needs you): its files keep theirs */fold:{open,controls:id,onToggle:on=>v.folds.set(key,on)}},{phone,table:!phone,span:3}).row;
            head.classList.add('artifact-goal-head');
            if(!phone){const caption=parts.contextLine([summary]);caption.classList.add('artifact-goal-caption');head.querySelector('.ir-name-cell')?.append(caption);head.setAttribute('aria-label',head.getAttribute('aria-label')+'. '+summary);}
            v.groups.push([head,items.filter(eligible)]);body.append(...items.map(i=>makeRow(i,true)));nodes.push(head,body);}
    }else nodes.push(...cfg.rows.map(i=>makeRow(i)));
    swapRows(list,nodes);
    v.selection=artifactSelection(st,cfg.selectable,sync);v.bar=v.selection.bar;
    v.controls?.remove();const controls=el('div','artifact-table-controls');controls.setAttribute('role','toolbar');controls.setAttribute('aria-label','Artifact order and grouping');controls.append(v.selection.live);
    const cycle=[['updated','desc','Updated ↓'],['name','asc','Name ↑'],['size','desc','Size ↓'],['type','asc','Type ↑']];
    if(phone){const i=cycle.findIndex(([key,dir])=>key===st.sort.key&&dir===st.sort.dir);controls.append(keyed('Sort: ',cycle[i]?.[2]||'Updated ↓',()=>{const next=cycle[(i+1)%cycle.length];order(next[0],next[1]);},'btn btn-small toolbar-toggle'));}
    const gw=cfg.noGoal?'task':'goal',groupValue=cfg.group===gw?gw==='task'?'Task':'Goal':'None',groupRun=()=>cfg.setGroup(cfg.group===gw?'':gw),groupButton=phone?keyed('Group: ',groupValue,groupRun,'btn btn-small toolbar-toggle'):button('Group by: '+groupValue,groupRun,'btn btn-small toolbar-toggle');/* the toggles' outline make (task #24554), not a grey fill */groupButton.setAttribute('aria-pressed',String(cfg.group===gw));controls.append(groupButton);
    const selectButton=button(st.select?'Done':'Select',()=>{st.select=!st.select;sync();selectButton.textContent=st.select?'Done':'Select';},'btn btn-small dt-select-toggle');selectButton.setAttribute('aria-pressed',String(!!st.select)); // inbox mock v4 (task #22620): a phone's bar is Sort and Group only; a held row selects and the selection bar's Cancel ends it
    v.controls=controls;if(cfg.controlsHost)cfg.controlsHost.append(controls);else v.el.prepend(controls);v.moreObserver?.disconnect();v.el.querySelector('.dt-foot')?.remove();
    if(cfg.footer&&(!cfg.footer.auto||cfg.footer.more)){const foot=el('div','dt-foot');foot.append(el('span','dt-foot-text',cfg.footer.text));if(cfg.footer.more){const more=cfg.footer.more;foot.append(button(more.busy?'Loading…':more.label,more.run,'btn dt-more'));if(more.busy)foot.setAttribute('aria-busy','true');else if(cfg.footer.auto&&typeof IntersectionObserver==='function'){v.moreObserver=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){v.moreObserver.disconnect();if(foot.isConnected)more.run();}},{rootMargin:'300px'});v.moreObserver.observe(foot);}}v.el.append(foot);}
    list.classList.toggle('ir-has-fold',cfg.group==='goal'||cfg.group==='task');list.classList.toggle('ir-selecting',!!st.select);Object.assign(v.result||={}, {el:v.el,bar:v.bar,selectButton,state:st});return v.result;
}

// One touch gesture per list, independent of redraws. A held row selects; the finger lift cannot open it.
function wirePress(v) {
    let timer, from;
    const cancel=()=>{clearTimeout(timer);timer=null;from=null;};
    v.list.addEventListener('pointerdown',e=>{
        cancel();if(e.pointerType!=='touch'||!isPhoneLayout()||e.target.closest('[data-ir-own], [data-ir-ctl]:not([data-ir-ctl=open])'))return;
        const row=e.target.closest('.ir-row[data-key]');if(!row)return;
        const hold=()=>{timer=null;if(!row.isConnected||!v.list.contains(row))return;v.press?.(row.dataset.key);
            const mute=e=>{e.preventDefault();e.stopImmediatePropagation();};document.addEventListener('click',mute,{capture:true,once:true});setTimeout(()=>document.removeEventListener('click',mute,true),800);
        };
        from={x:e.clientX,y:e.clientY,at:e.timeStamp,hold};timer=setTimeout(hold,450);
    });
    v.list.addEventListener('pointerup',e=>{if(timer&&from&&e.timeStamp-from.at>=450){clearTimeout(timer);from.hold();}});// a finger held 450 ms is a long press even when the timer is late: a loaded phone can run it after the lift (task #27505)
    v.list.addEventListener('pointermove',e=>{if(from&&Math.hypot(e.clientX-from.x,e.clientY-from.y)>8)cancel();});
    v.list.addEventListener('pointerup',cancel);v.list.addEventListener('pointercancel',cancel);
}
