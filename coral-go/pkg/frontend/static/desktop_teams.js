/* #26271: opt-in desktop Teams; the classic list remains the default. */
import {loadStyles} from './lazy_styles.js';
await loadStyles('desktop_teams.css');
import {state} from './state.js';
import {getListComparator} from './agent_filter.js';
import {browserLocal} from './safe_storage.js';
import {escapeHtml as esc,escapeAttr} from './html_escape.js';
import {sessionServer,sessionTeamKey,keyLabel} from './server_base.js';
import {serverLabel,serversShown,serverGroupHeaderHtml} from './server_status.js';
import {_isServerCollapsed,_openServerDetails} from './server_rows.js';
import {sessionGoalText} from './session_state.js';
import {modelName,typeName,sessionLevel} from './model_labels.js';
import {isRowLineShown,isServerShownOnRows,isGroupedByServer,_renderAgentListWithSubgroups,_renderSessionItem} from './session_rows.js';
import {_sortByOrder} from './list_order.js';
import {registerActions} from './actions.js';
import {redrawLiveList,liveListEl} from './list_hooks.js';
import {importOnce,loadedModule} from './import_once.js';
let teamActivity, teamActivityText, activityLoading = false, activityFailed = false;
function activityReady() {
    const activity = loadedModule('./team_activity.js');
    if (activity) { ({teamActivity, teamActivityText} = activity); return true; }
    if (!activityLoading && !activityFailed) {
        activityLoading = true;
        importOnce('./team_activity.js').then(() => { activityLoading = false; syncDesktopTeams(); }, () => { activityLoading = false; activityFailed = true; syncDesktopTeams(); });
    }
    return false;
}
const KEY='coral-desktop-agent-view', folds=new Set();
let teams=new Map(), shown=[], current=null, renderedHTML=null, revealedMember=null;
const attention=new Map(), pendingAttention=new Set();
function refreshAttention(){for(const t of teams.values()){if(pendingAttention.has(t.key)||Date.now()-(attention.get(t.key)?.at||0)<30000)continue;pendingAttention.add(t.key);importOnce('./inbox_sidebar.js').then(m=>m.refreshTeamNeedsCount(t.key)).then(count=>{attention.set(t.key,{...count,at:Date.now()});if(enabled())syncDesktopTeams();}).catch(()=>attention.set(t.key,{at:Date.now(),value:0})).finally(()=>pendingAttention.delete(t.key));}}
const desktop=()=>innerWidth>=640&&!document.body.classList.contains('popout-mode');
const enabled=()=>desktop()&&browserLocal.get(KEY)==='teams';
const label=s=>s.display_name||s.auto_name||s.name||'Agent';
const orch=s=>s.board_is_orchestrator===true||(s.board_is_orchestrator!==false&&/^orchestrator$/i.test(s.role||s.display_name||s.name||''));
const model=s=>[typeName(s.agent_type),modelName(s.agent_type,s.model,sessionServer(s)),sessionLevel(s)?.name].filter(Boolean).join(' · ');
const dot=s=>s.sleeping?'<span class="desktop-team-dot asleep" role="img" aria-label="Asleep" title="Asleep"></span>':`<span class="desktop-team-dot${s.waiting_for_input?' needs':s.working?' working':''}" aria-hidden="true"></span>`; // asleep: the regular sidebar's dotted grey ring and its word (task #26436)
function pulse(t){return teamActivity?teamActivityText(teamActivity(t.agents),attention.get(t.key)?.value||0):'Loading counts…';}
function elapsed(s){const time=Date.parse(s.last_activity||s.created_at||'');if(!time)return '';const m=Math.max(0,Math.floor((Date.now()-time)/60000));return m<1?'now':m<60?m+'m':Math.floor(m/60)+'h';}
function build(rows){teams=new Map();for(const s of rows.filter(s=>!s.archived&&!s.team_archived)){const key=sessionTeamKey(s);if(!key)continue;if(!teams.has(key))teams.set(key,{key,name:keyLabel(key),agents:[]});teams.get(key).agents.push(s);}for(const t of teams.values())t.lead=t.agents.find(orch)||state.liveSessions.find(s=>sessionTeamKey(s)===t.key&&orch(s));}
function worker(s,lead=false){return `<button type="button" class="desktop-worker${escapeAttr(s.sleeping?' is-asleep':'')}" data-on-click="desktop-worker-open" data-session-id="${escapeAttr(s.session_id)}" data-server="${escapeAttr(sessionServer(s))}">${dot(s)}<span><strong>${esc(label(s))}</strong>${lead?'<small>Leads the team</small>':''}${isServerShownOnRows()?`<small>${esc(serverLabel(sessionServer(s)))}</small>`:''}${isRowLineShown('task')&&s.board_task?`<small>${esc(s.board_task.title||'No task')}</small>`:''}${isRowLineShown('model')?`<small>${esc(model(s))}</small>`:''}</span></button>`;}
function row(t){const lead=t.lead||t.agents[0],open=folds.has(t.key),selected=state.currentSession&&sessionTeamKey(state.currentSession)===t.key;return `<li class="list-row desktop-team-row${escapeAttr(selected?' is-selected':'')}"><div class="desktop-team-line"><button type="button" data-on-click="desktop-team-open" data-team="${escapeAttr(t.key)}">${dot({...lead,sleeping:t.agents.every(s=>s.sleeping),working:t.agents.some(s=>s.working),waiting_for_input:!!attention.get(t.key)?.value})}<span><span class="desktop-team-head"><strong>${esc(t.name)}</strong> <span class="desktop-team-count" title="Awake agents">${esc(teamActivity?String(teamActivity(t.agents).awake):'…')}</span>${isServerShownOnRows()?` <span class="desktop-team-computer">${esc(serverLabel(sessionServer(lead)))}</span>`:''}</span>${isRowLineShown('summary')?`<small title="${escapeAttr(sessionGoalText(lead))}">${esc(sessionGoalText(lead)||'No messages yet')}</small>`:''}${isRowLineShown('model')&&t.lead&&t.lead.agent_type!=='terminal'?`<small class="desktop-team-model">${esc([modelName(t.lead.agent_type,t.lead.model,sessionServer(t.lead)),sessionLevel(t.lead)?.name].filter(Boolean).join(' · '))}</small>`:''}<small class="desktop-team-pulse">${esc(pulse(t))}</small></span></button><span class="desktop-team-tools"><button type="button" class="desktop-team-page-icon" data-on-click="desktop-team-page" data-team="${escapeAttr(t.key)}" aria-label="Open team page" title="Open team page"><span class="material-icons" aria-hidden="true">group</span></button><button type="button" class="desktop-team-fold" data-on-click="desktop-team-fold" data-team="${escapeAttr(t.key)}" aria-label="${escapeAttr(open?'Collapse':'Expand')} ${escapeAttr(t.name)} agents" aria-expanded="${escapeAttr(open)}">${open?'⌄':'›'}</button></span></div>${open?`<ul class="board-card-agents desktop-team-agents">${members(t)}</ul><button type="button" class="desktop-team-page" data-on-click="desktop-team-page" data-team="${escapeAttr(t.key)}">Team page ›</button>`:''}</li>`;}
/** An open team's members are the Agents view's own team body (task #26436, the Operator): its rows (mark, name, activity, model, task, time), On a task / No task, the asleep folded, the archived left out. */
function members(t){const m=loadedModule('./status_groups.js');return m?m.teamList(_sortByOrder(t.agents),t.key,a=>_renderAgentListWithSubgroups(a,'',true,t.key),s=>_renderSessionItem(s,t.key,true,false,'')):t.agents.map(s=>_renderSessionItem(s,t.key,true,false,'')).join('');}
export function syncDesktopTeams(rows=shown){shown=rows;const panel=document.getElementById('display-panel');if(panel&&!panel.querySelector('[data-desktop-view]')){const choice=document.createElement('div');choice.className='desktop-team-choice';choice.setAttribute('role','group');choice.setAttribute('aria-label','List view');choice.innerHTML='View <button type="button" data-on-click="desktop-team-view" data-desktop-view="agents">Agents</button><button type="button" data-on-click="desktop-team-view" data-desktop-view="teams">Teams</button>';panel.prepend(choice);}panel?.querySelectorAll('[data-desktop-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.desktopView===(enabled()?'teams':'agents'))));
 const list=liveListEl();if(!list)return;list.classList.toggle('desktop-teams-list',enabled());if(!enabled()){renderedHTML=null;syncHeader(null);return;}if(!activityReady()&&activityFailed){
     const error='<li class="notice notice-error" role="alert">Could not load team counts. <button type="button" class="btn btn-small" data-on-click="desktop-teams-retry">Retry</button></li>';if(list.innerHTML!==error)list.innerHTML=error;renderedHTML=null;syncHeader(null);
     return true;
 }const compare=getListComparator();if(compare)rows=[...rows].sort(compare);build(rows);
 const selected=state.currentSession, memberId=selected?.type==='live'&&!state.selectedTeam&&!state.atWelcome?sessionServer(selected)+':'+selected.session_id:null;
 if(memberId!==revealedMember){revealedMember=memberId;const key=selected&&sessionTeamKey(selected);if(memberId&&!orch(selected)&&teams.has(key))folds.add(key);} // a jump opens its team; shared status_groups reveals and scrolls the selected row
 refreshAttention();
 const draw=own=>{const keys=new Set(own.map(sessionTeamKey)),mine=[...teams.values()].filter(t=>keys.has(t.key)),solo=own.filter(s=>!sessionTeamKey(s)&&!s.archived);return `<li class="desktop-teams-section"><strong>Teams · ${mine.length}</strong></li>${mine.map(row).join('')}<li class="desktop-teams-section"><strong>Solo · ${solo.length}</strong><span>No team</span></li>${solo.map(s=>`<li class="desktop-solo-row">${worker(s)}<time>${esc(elapsed(s))}</time></li>`).join('')}`;};
 const html=isGroupedByServer()?serversShown().map(e=>{const own=rows.filter(s=>sessionServer(s)===e.id),collapsed=_isServerCollapsed(e.id);return serverGroupHeaderHtml(e,own.length,collapsed,_openServerDetails.has(e.id))+(collapsed?'':draw(own));}).join(''):draw(rows);
 if(renderedHTML!==html){renderedHTML=html;const active=document.activeElement,focus=active&&list.contains(active)?['data-on-click','data-team','data-session-id','data-server','data-group'].filter(k=>active.hasAttribute(k)).map(k=>`[${k}="${CSS.escape(active.getAttribute(k))}"]`).join(''):'';list.innerHTML=html;if(focus)list.querySelector(focus)?.focus({preventScroll:true});}syncHeader(state.currentSession);return true;}
async function openAgent(s){if(s)await (await importOnce('./sessions.js')).selectLiveSession(s.name,s.agent_type,s.session_id,sessionServer(s));syncHeader(s);}
async function openPage(key,tab){await (await importOnce('./team_page.js')).openTeamPage(key,tab?{tab}:{});}
export function syncHeader(s){const t=s&&enabled()&&orch(s)&&teams.get(sessionTeamKey(s));current=t||null;const input=document.getElementById('command-input');if(!t){document.getElementById('desktop-team-needs')?.remove();if(input?.dataset.desktopTeamPlaceholder!==undefined){input.placeholder=input.dataset.desktopTeamPlaceholder;delete input.dataset.desktopTeamPlaceholder;}return;}const count=attention.get(t.key);let needs=document.getElementById('desktop-team-needs');if(count?.value){if(!needs){needs=document.createElement('button');needs.id='desktop-team-needs';needs.type='button';needs.setAttribute('data-on-click','desktop-team-needs');document.querySelector('#live-session-view .terminal-header')?.after(needs);}needs.textContent=`${count.value} ${count.value===1?'item':'items'} waiting on you${count.firstReviewName?' · '+count.firstReviewName:''} · Review ›`;}else needs?.remove();if(input){if(input.dataset.desktopTeamPlaceholder===undefined)input.dataset.desktopTeamPlaceholder=input.placeholder;input.placeholder=`Message ${t.name}…`;}}
registerActions({
    'desktop-teams-retry':()=>{activityFailed=false;syncDesktopTeams();},
    'desktop-team-view':el=>{browserLocal.set(KEY,el.dataset.desktopView);redrawLiveList();},
    'desktop-team-open':el=>{const t=teams.get(el.dataset.team);if(t?.lead)openAgent(t.lead);else if(t)openPage(t.key);},
    'desktop-team-fold':el=>{const k=el.dataset.team;folds.has(k)?folds.delete(k):folds.add(k);syncDesktopTeams();},
    'desktop-worker-open':el=>{const s=state.liveSessions.find(s=>s.session_id===el.dataset.sessionId&&sessionServer(s)===el.dataset.server);openAgent(s);},
    'desktop-team-page':el=>openPage(el.dataset.team),
    'desktop-team-needs':()=>current&&openPage(current.key,'needs')
});

matchMedia('(min-width: 640px)').addEventListener('change',()=>{syncHeader(state.currentSession);redrawLiveList();});

// The shared Inbox count changes after reads and review actions as well as polls.
document.addEventListener('coral:team-needs-count', e => {
    const key = e.detail?.team;
    if (!teams.has(key)) return;
    importOnce('./inbox_sidebar.js').then(m => {
        attention.set(key, {...m.teamNeedsCount(key), at: Date.now()});
        if (enabled()) syncDesktopTeams();
    });
});
