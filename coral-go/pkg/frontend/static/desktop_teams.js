/* #26271: opt-in desktop Teams; the classic list remains the default. */
import {loadStyles} from './lazy_styles.js';
await loadStyles('desktop_teams.css');
import {state} from './state.js';
import {toggleAgentSleep} from './agent_actions.js';
import {getListComparator} from './agent_filter.js';
import {browserLocal} from './safe_storage.js';
import {escapeHtml as esc,escapeAttr} from './html_escape.js';
import {sessionServer,sessionTeamKey,keyLabel} from './server_base.js';
import {serverLabel,serversShown,serverGroupHeaderHtml} from './server_status.js';
import {_isServerCollapsed,_openServerDetails} from './server_rows.js';
import {sessionGoalText} from './session_state.js';
import {modelName,typeName,sessionLevel} from './model_labels.js';
import {isRowLineShown,isServerShownOnRows,isGroupedByServer} from './session_rows.js';
import {registerActions} from './actions.js';
import {redrawLiveList,liveListEl} from './list_hooks.js';
import {importOnce} from './import_once.js';
const KEY='coral-desktop-agent-view', folds=new Set(), closedGroups=new Set(), allGroups=new Set();
let teams=new Map(), shown=[], current=null, renderedHTML=null;
const attention=new Map(), pendingAttention=new Set();
function refreshAttention(){for(const t of teams.values()){if(pendingAttention.has(t.key)||Date.now()-(attention.get(t.key)?.at||0)<30000)continue;pendingAttention.add(t.key);importOnce('./inbox_sidebar.js').then(m=>m.refreshTeamNeedsCount(t.key)).then(count=>{attention.set(t.key,{...count,at:Date.now()});if(enabled())syncDesktopTeams();}).catch(()=>attention.set(t.key,{at:Date.now(),value:0})).finally(()=>pendingAttention.delete(t.key));}}
const desktop=()=>innerWidth>=640&&!document.body.classList.contains('popout-mode');
const enabled=()=>desktop()&&browserLocal.get(KEY)==='teams';
const label=s=>s.display_name||s.auto_name||s.name||'Agent';
const orch=s=>s.board_is_orchestrator===true||(s.board_is_orchestrator!==false&&/^orchestrator$/i.test(s.role||s.display_name||s.name||''));
const model=s=>[typeName(s.agent_type),modelName(s.agent_type,s.model,sessionServer(s)),sessionLevel(s)?.name].filter(Boolean).join(' · ');
const task=s=>s.board_task?.id;
const dot=s=>`<span class="desktop-team-dot${s.waiting_for_input?' needs':s.working?' working':''}" aria-hidden="true"></span>`;
function pulse(t){return `${t.agents.filter(s=>s.working&&!s.sleeping).length}/${t.agents.length} working · ${(attention.get(t.key)?.value||0)?`${attention.get(t.key).value} needs you`:`${t.agents.filter(s=>!s.working&&!s.waiting_for_input).length} ready`}`;}
function elapsed(s){const time=Date.parse(s.last_activity||s.created_at||'');if(!time)return '';const m=Math.max(0,Math.floor((Date.now()-time)/60000));return m<1?'now':m<60?m+'m':Math.floor(m/60)+'h';}
function build(rows){teams=new Map();for(const s of rows.filter(s=>!s.archived&&!s.team_archived)){const key=sessionTeamKey(s);if(!key)continue;if(!teams.has(key))teams.set(key,{key,name:keyLabel(key),agents:[]});teams.get(key).agents.push(s);}for(const t of teams.values())t.lead=t.agents.find(orch)||state.liveSessions.find(s=>sessionTeamKey(s)===t.key&&orch(s));}
function worker(s,lead=false){return `<button type="button" class="desktop-worker" data-on-click="desktop-worker-open" data-session-id="${escapeAttr(s.session_id)}" data-server="${escapeAttr(sessionServer(s))}">${dot(s)}<span><strong>${esc(label(s))}</strong>${lead?'<small>Leads the team</small>':''}${isServerShownOnRows()?`<small>${esc(serverLabel(sessionServer(s)))}</small>`:''}${isRowLineShown('task')&&s.board_task?`<small>${esc(s.board_task.title||'No task')}</small>`:''}${isRowLineShown('model')?`<small>${esc(model(s))}</small>`:''}</span></button>`;}
function groups(t,roster=false){let html=t.lead?worker(t.lead,true):'';for(const [name,on] of [['On a task',true],['No task',false]]){const own=t.agents.filter(s=>s!==t.lead&&!!task(s)===on),key=t.key+':'+name,closed=closedGroups.has(key);html+=`<div class="desktop-worker-group"><button type="button" data-on-click="desktop-team-group" data-group="${escapeAttr(key)}" aria-expanded="${escapeAttr(!closed)}">${closed?'›':'⌄'} ${name} · ${own.length}</button>${closed?'':(allGroups.has(key)?own:own.slice(0,2)).map(s=>worker(s)).join('')}${!closed&&own.length>2&&!allGroups.has(key)?`<button type="button" data-on-click="desktop-team-show-all" data-group="${escapeAttr(key)}">and ${own.length-2} more · Show all</button>`:''}</div>`;}return html+(roster?'':`<button type="button" class="desktop-team-page" data-on-click="desktop-team-page" data-team="${escapeAttr(t.key)}">Team page ›</button>`);}
function row(t){const lead=t.lead||t.agents[0],open=folds.has(t.key),selected=state.currentSession&&sessionTeamKey(state.currentSession)===t.key;return `<li class="list-row desktop-team-row${escapeAttr(selected?' is-selected':'')}"><div class="desktop-team-line"><button type="button" data-on-click="desktop-team-open" data-team="${escapeAttr(t.key)}">${dot({...lead,working:t.agents.some(s=>s.working),waiting_for_input:!!attention.get(t.key)?.value})}<span><strong>${esc(t.name)}</strong> <span class="desktop-team-count">${t.agents.length}</span>${isServerShownOnRows()?` <span class="desktop-team-computer">${esc(serverLabel(sessionServer(lead)))}</span>`:''}${isRowLineShown('summary')?`<small title="${escapeAttr(sessionGoalText(lead))}">${esc(sessionGoalText(lead)||'No messages yet')}</small>`:''}<small>${esc(pulse(t))}</small></span><time>${esc(elapsed(lead))}</time></button><button type="button" class="desktop-team-fold" data-on-click="desktop-team-fold" data-team="${escapeAttr(t.key)}" aria-label="${escapeAttr(open?'Collapse':'Expand')} ${escapeAttr(t.name)} agents" aria-expanded="${escapeAttr(open)}">${open?'⌄':'›'}</button></div>${open?`<div class="desktop-team-workers">${groups(t)}</div>`:''}</li>`;}
export function syncDesktopTeams(rows=shown){shown=rows;const panel=document.getElementById('display-panel');if(panel&&!panel.querySelector('[data-desktop-view]')){const choice=document.createElement('div');choice.className='desktop-team-choice';choice.setAttribute('role','group');choice.setAttribute('aria-label','List view');choice.innerHTML='View <button type="button" data-on-click="desktop-team-view" data-desktop-view="agents">Agents</button><button type="button" data-on-click="desktop-team-view" data-desktop-view="teams">Teams</button>';panel.prepend(choice);}panel?.querySelectorAll('[data-desktop-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.desktopView===(enabled()?'teams':'agents'))));
 const list=liveListEl();if(!list)return;list.classList.toggle('desktop-teams-list',enabled());if(!enabled()){renderedHTML=null;syncHeader(null);return;}const compare=getListComparator();if(compare)rows=[...rows].sort(compare);build(rows);refreshAttention();
 const draw=own=>{const keys=new Set(own.map(sessionTeamKey)),mine=[...teams.values()].filter(t=>keys.has(t.key)),solo=own.filter(s=>!sessionTeamKey(s)&&!s.archived);return `<li class="desktop-teams-section"><strong>Teams · ${mine.length}</strong><span>Click to open Orchestrator</span></li>${mine.map(row).join('')}<li class="desktop-teams-section"><strong>Solo · ${solo.length}</strong><span>No team</span></li>${solo.map(s=>`<li class="desktop-solo-row">${worker(s)}<time>${esc(elapsed(s))}</time></li>`).join('')}`;};
 const html=isGroupedByServer()?serversShown().map(e=>{const own=rows.filter(s=>sessionServer(s)===e.id),collapsed=_isServerCollapsed(e.id);return serverGroupHeaderHtml(e,own.length,collapsed,_openServerDetails.has(e.id))+(collapsed?'':draw(own));}).join(''):draw(rows);
 if(renderedHTML!==html){renderedHTML=html;const active=document.activeElement,focus=active&&list.contains(active)?['data-on-click','data-team','data-session-id','data-server','data-group'].filter(k=>active.hasAttribute(k)).map(k=>`[${k}="${CSS.escape(active.getAttribute(k))}"]`).join(''):'';list.innerHTML=html;if(focus)list.querySelector(focus)?.focus({preventScroll:true});}syncHeader(state.currentSession);return true;}
async function openAgent(s){if(s)await (await importOnce('./sessions.js')).selectLiveSession(s.name,s.agent_type,s.session_id,sessionServer(s));syncHeader(s);}
async function openPage(key,tab){closeRoster();await (await importOnce('./team_page.js')).openTeamPage(key,tab?{tab}:{});}
function closeRoster(){document.querySelector('.desktop-team-roster')?.remove();document.querySelector('[data-desktop-roster]')?.setAttribute('aria-expanded','false');}
export function syncHeader(s){const t=s&&enabled()&&orch(s)&&teams.get(sessionTeamKey(s));current=t||null;document.body.classList.toggle('desktop-team-chat',!!t);const identity=document.getElementById('terminal-header-identity'),input=document.getElementById('command-input');if(!t){closeMore();document.getElementById('desktop-team-existing-actions')?.removeAttribute('id');document.getElementById('desktop-team-needs')?.remove();document.getElementById('desktop-team-identity')?.remove();document.querySelector('.desktop-team-header-actions')?.remove();if(input?.dataset.desktopTeamPlaceholder!==undefined){input.placeholder=input.dataset.desktopTeamPlaceholder;delete input.dataset.desktopTeamPlaceholder;}closeRoster();return;}if(!identity)return;let el=document.getElementById('desktop-team-identity');if(!el){el=document.createElement('span');el.id='desktop-team-identity';identity.after(el);}el.innerHTML=`<strong>${esc(t.name)}</strong><small>${esc(pulse(t).split(' · ')[0])} · Orchestrator${isRowLineShown('model')?' · '+esc(model(s)):''}</small>`;let actions=document.querySelector('.desktop-team-header-actions');if(!actions){actions=document.createElement('span');actions.className='desktop-team-header-actions';identity.parentElement.after(actions);}const extras=document.querySelector('#live-session-view .terminal-header-actions');if(extras)extras.id='desktop-team-existing-actions';const actionHTML=`<button type="button" class="btn btn-quiet" data-on-click="desktop-team-page" data-team="${escapeAttr(t.key)}">Team page</button><button type="button" class="btn btn-quiet" data-on-click="desktop-team-roster" data-desktop-roster aria-expanded="false" aria-label="Show ${Number(t.agents.length)} team agents"><span class="material-icons" aria-hidden="true">group</span> ${t.agents.length}</button><button type="button" class="btn btn-quiet" data-on-click="desktop-team-sleep">${s.sleeping?'Wake':'Sleep'}</button><button type="button" class="btn btn-quiet" data-on-click="desktop-team-more" aria-label="More team chat controls" aria-expanded="false" aria-controls="desktop-team-existing-actions"><span aria-hidden="true">⋯</span></button>`;if(actions.dataset.content!==actionHTML){actions.innerHTML=actionHTML;actions.dataset.content=actionHTML;}const count=attention.get(t.key);let needs=document.getElementById('desktop-team-needs');if(count?.value){if(!needs){needs=document.createElement('button');needs.id='desktop-team-needs';needs.type='button';needs.setAttribute('data-on-click','desktop-team-needs');document.querySelector('#live-session-view .terminal-header')?.after(needs);}needs.textContent=`${count.value} ${count.value===1?'item':'items'} waiting on you${count.firstReviewName?' · '+count.firstReviewName:''} · Review ›`;}else needs?.remove();if(input){if(input.dataset.desktopTeamPlaceholder===undefined)input.dataset.desktopTeamPlaceholder=input.placeholder;input.placeholder=`Message ${t.name}…`;}}
function showRoster(){closeMore();if(document.querySelector('.desktop-team-roster')){closeRoster();return;}if(!current)return;const box=document.createElement('section');box.className='desktop-team-roster';box.setAttribute('aria-label',current.name+' agents');box.innerHTML=`<header><strong>${esc(current.name)}</strong><small>${current.agents.length} agents · ${current.agents.filter(s=>s.working).length} working</small><button type="button" class="btn btn-quiet" data-on-click="desktop-team-page" data-team="${escapeAttr(current.key)}">Team page</button></header>${groups(current,true)}`;document.querySelector('.terminal-header')?.after(box);document.querySelector('[data-desktop-roster]')?.setAttribute('aria-expanded','true');}
registerActions({
    'desktop-team-view':el=>{browserLocal.set(KEY,el.dataset.desktopView);redrawLiveList();},
    'desktop-team-open':el=>{const t=teams.get(el.dataset.team);if(t?.lead)openAgent(t.lead);else if(t)openPage(t.key);},
    'desktop-team-fold':el=>{const k=el.dataset.team;folds.has(k)?folds.delete(k):folds.add(k);syncDesktopTeams();},
    'desktop-team-show-all':el=>{allGroups.add(el.dataset.group);const roster=!!document.querySelector('.desktop-team-roster');closeRoster();syncDesktopTeams();if(roster)showRoster();},
    'desktop-team-group':el=>{const k=el.dataset.group;closedGroups.has(k)?closedGroups.delete(k):closedGroups.add(k);const roster=!!document.querySelector('.desktop-team-roster');closeRoster();syncDesktopTeams();if(roster)showRoster();},
    'desktop-worker-open':el=>{const s=state.liveSessions.find(s=>s.session_id===el.dataset.sessionId&&sessionServer(s)===el.dataset.server);closeRoster();openAgent(s);},
    'desktop-team-page':el=>openPage(el.dataset.team),
    'desktop-team-needs':()=>current&&openPage(current.key,'needs'),
    'desktop-team-sleep':()=>{const s=current?.lead;if(s){closeMore();toggleAgentSleep(s.name,s.agent_type,s.session_id,s.sleeping?'wake':'sleep');}},
    'desktop-team-more':toggleMore,
    'desktop-team-roster':showRoster
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.querySelector('.desktop-team-roster')){closeRoster();document.querySelector('[data-desktop-roster]')?.focus();}});

matchMedia('(min-width: 640px)').addEventListener('change',()=>{syncHeader(state.currentSession);redrawLiveList();});
document.addEventListener('click',e=>{if(!e.target.closest('.desktop-team-roster, [data-desktop-roster]'))closeRoster();});

// The shared Inbox count changes after reads and review actions as well as polls.
document.addEventListener('coral:team-needs-count', e => {
    const key = e.detail?.team;
    if (!teams.has(key)) return;
    importOnce('./inbox_sidebar.js').then(m => {
        attention.set(key, {...m.teamNeedsCount(key), at: Date.now()});
        if (enabled()) syncDesktopTeams();
    });
});

// Keep the original controls and their handlers; only their desktop placement changes.
function closeMore(restoreFocus=false) {
    const open=document.body.classList.contains('desktop-team-more-open');
    if(open)document.body.classList.remove('desktop-team-more-open'); // a write of the same value is still a page write: a message that changes nothing must write nothing (perf_budgets, #26381)
    const button=document.querySelector('[data-on-click="desktop-team-more"]');
    if(button&&button.getAttribute('aria-expanded')!=='false')button.setAttribute('aria-expanded','false');
    if(open&&restoreFocus)button?.focus();
}
function toggleMore(button) {
    if(document.body.classList.contains('desktop-team-more-open')){closeMore();return;}
    closeRoster();
    document.body.classList.add('desktop-team-more-open');
    button.setAttribute('aria-expanded','true');
    [...document.querySelectorAll('#desktop-team-existing-actions button, #desktop-team-existing-actions a')].find(el=>el.getClientRects().length)?.focus();
}
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMore(true);});
document.addEventListener('click',e=>{if(!e.target.closest('.terminal-header-actions,[data-on-click="desktop-team-more"]'))closeMore();});
