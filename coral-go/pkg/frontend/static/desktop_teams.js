/* Teams and Projects share a single list on desktop and phone (#28179). */
import {loadStyles} from './lazy_styles.js';
await Promise.all([loadStyles('desktop_teams.css'),loadStyles('chat_status_bar.css')]);
import {state} from './state.js';
import {isPhoneLayout,DESKTOP_QUERY} from './phone_layout.js';
import {getListComparator} from './agent_filter.js';
import {browserLocal} from './safe_storage.js';
import {escapeHtml as esc,escapeAttr} from './html_escape.js';
import {LOCAL_SERVER,sessionServer,sessionTeamKey,keyLabel} from './server_base.js';
import {serversShown,serverGroupHeaderHtml} from './server_status.js';
import {_isServerCollapsed,_openServerDetails} from './server_rows.js';
import {isGroupedByServer,_renderAgentListWithSubgroups,_renderSessionItem,inView,withNameTitles} from './session_rows.js';
import {_sortByOrder,_getGroupOrder,_sortGroups} from './list_order.js';
import {_renderGroups,quickPick,teamKebab} from './group_cards.js';
import {_rowServerLine} from './list_card_parts.js';
import {distillChip} from './knowledge_distill.js';
import {registerActions} from './actions.js';
import {redrawLiveList,liveListEl} from './list_hooks.js';
import {importOnce,loadedModule} from './import_once.js';

// A team row's second line (task #27173): the newest message any of its agents sent or was sent (last_message of the live rows, which a computer reached through the Hub carries too), else the lead's goal.
let teamActivity, teamActivityText, activityLoading = false, activityFailed = false;
function activityReady() {
    const activity = loadedModule('./team_activity.js');
    if (activity) { ({teamActivity, teamActivityText} = activity); return true; }
    if (!activityLoading && !activityFailed) {
        activityLoading = true;
        importOnce('./team_activity.js').then(() => {
            activityLoading = false;
            syncDesktopTeams();
            loadedModule('./phone_teams.js')?.syncPhoneTeams();
        }, () => { activityLoading = false; activityFailed = true; syncDesktopTeams(); });
    }
    return false;
}
const folds=new Set();
// The fold's chevron is drawn the size of the menu's dots (MORE_DOTS_SVG), so the two sit on one line (the Operator on task #26605: the text › sat lower than ⋯)
const chev=d=>`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`,CHEV_RIGHT=chev('M9 5l7 7-7 7'),CHEV_DOWN=chev('M5 9l7 7 7-7');
let teams=new Map(), shown=[], current=null, renderedHTML=null, revealedMember=null, quietMember=null; // quietMember: the selection a team click or a fold made, which the reveal must not answer by opening its team (task #27870)
const memberOf=s=>s?.type==='live'&&!state.selectedTeam&&!state.atWelcome?sessionServer(s)+':'+s.session_id:null; // the selected agent the reveal has seen
const attention=new Map(), pendingAttention=new Set();
const blocked=key=>loadedModule('./inbox_sidebar.js')?.teamBlockedCount(key)||0; // the row's bar and words: only what an agent is blocked on (task #27118); the header bar keeps the tab's count
// Each team's review count is one read per team on each computer; on a Hub they would hold back Needs you's first paint (hub_inbox_first_paint_requests: six remote calls per computer before it, task #27886).
// The first round waits until every computer has answered its first question read, then a frame for the paint.
let attentionOpen=false,attentionGate=null;
const afterFirstAsks=()=>attentionGate||=importOnce('./operator_asks.js').then(m=>{m.onOperatorAsksChanged(recountOpen);return m;}).then(m=>new Promise(done=>{const check=()=>{if(!m.operatorAsksSettled())return;off();requestAnimationFrame(()=>setTimeout(done));},off=m.onOperatorAsksChanged(check);m.refreshOperatorAsks();check();})).catch(()=>{}).then(()=>{attentionOpen=true;});
function refreshAttention(){if(!attentionOpen){afterFirstAsks().then(()=>{if(enabled())refreshAttention();});return;}for(const t of teams.values()){if(pendingAttention.has(t.key)||Date.now()-(attention.get(t.key)?.at||0)<30000)continue;pendingAttention.add(t.key);importOnce('./inbox_sidebar.js').then(m=>m.refreshTeamNeedsCount(t.key)).then(count=>{attention.set(t.key,{...count,at:Date.now()});if(enabled())syncDesktopTeams();}).catch(()=>attention.set(t.key,{at:Date.now(),value:0})).finally(()=>pendingAttention.delete(t.key));}}
const enabled=()=>!document.body.classList.contains('popout-mode');
const desktop=()=>enabled()&&!isPhoneLayout();
const orchTitle=s=>/^orchestrator$/i.test(s.board_job_title||s.role||s.display_name||s.name||''),orch=s=>s.board_is_orchestrator===true||(s.board_is_orchestrator!==false&&orchTitle(s));
// The lead is the agent titled Orchestrator. board_is_orchestrator is the board's can-peek flag, which a real team gives to more than one agent (DevOps, Release Prep), so the flag alone picks whichever of them is first (task #27878).
// phone_teams.js has its own copy of leadOf (a lazy module cannot import this one): change the two together (task #27917, UIA INFO on #27904)
const leadOf=(agents,all)=>agents.find(s=>s.board_is_orchestrator!==false&&orchTitle(s))||all.find(s=>s.board_is_orchestrator!==false&&orchTitle(s))||agents.find(orch)||all.find(orch);

// The blue count is the agents on a task (task #27802); a team whose agents work with no task says how many work, never Idle while a row reads Working (task #28169; v2.1.52 said N working).
const load=c=>c.onTask?`${c.onTask} on a task`:c.working?`${c.working} working`:'';
function pulse(t){if(!teamActivity)return 'Loading counts…';const c=teamActivity(t.agents),n=blocked(t.key);return [n?`${n} needs you`:'',load(c)].filter(Boolean).join(' · ')||(c.awake?'Idle':`${c.asleep} asleep`);}
// Task #27802 (the Operator): the blue count is the agents on a task (the On a task box's number), not the ones working this second. Task #27667 (the approved Calm Tree list, A1): line 2 says only signals: N needs you (amber, unseen only, #27631) and M working (blue); with neither, Idle, or N asleep on an all-asleep team.
function pulseHtml(t){if(!teamActivity)return esc(pulse(t));const c=teamActivity(t.agents),needs=blocked(t.key),seg=(cls,text)=>`<span class="${cls}">${text}</span>`,sep=' <span class="pt-sep" aria-hidden="true">·</span> ',parts=[needs?seg('pt-needs-inline',`${needs} needs you`):'',load(c)?seg('pt-working-count',load(c)):''].filter(Boolean);return parts.length?parts.join(sep):seg('pt-muted-seg',esc(pulse(t)));}
function build(rows){teams=new Map();for(const s of rows.filter(s=>!s.archived&&!s.team_archived&&!(s.agent_type==='terminal'&&s.sleeping))){const key=sessionTeamKey(s);if(!key)continue;if(!teams.has(key))teams.set(key,{key,name:keyLabel(key),agents:[]});teams.get(key).agents.push(s);}
    const phone=isPhoneLayout();
    for(const t of teams.values()){
        // Match the phone chat header: prefer a visible titled lead, then a
        // sleeping titled lead, before falling back to the permission flag.
        const shown=phone?t.agents.filter(s=>inView(s)||isSelectedAgent(s)):t.agents;
        const all=state.liveSessions.filter(s=>sessionTeamKey(s)===t.key&&(!phone||(!s.archived&&!s.team_archived)));
        t.lead=leadOf(shown,all);
    }
}
const phoneLead=t=>s=>!!t.lead && s.session_id===t.lead.session_id;
const TEAM_ICON='<svg class="desktop-team-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'; // the Teams glyph, the Operator's pick (Lucide "users": two head-and-shoulders, one behind the other): a team name carries it, a project folder has its own (task #27802)
const OPEN_ICON='<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>';
let rowDrag=null;
// Task #27667 (Calm Tree A1): line 1 is the name and awake count (one button: it opens and closes the team's agents), the Open team page icon (the only way to the page from the header), then the drag grip (desktop 2+ teams, #28181), menu and chevron at the right; line 2 the signals. No dot, bar or tint on the row; no Team page link under the agents.
function row(t){const open=folds.has(t.key),selected=(state.currentSession&&sessionTeamKey(state.currentSession)===t.key)||state.selectedTeam===t.key,k=t.key,fold=`${open?'Collapse':'Expand'} ${t.name}`,sig=teamActivity?pulseHtml(t).replace(/<[^>]*>/g,'').replace(/\s*·\s*/g,', '):'',name=sig?`Open ${t.name}, ${sig}`:`Open ${t.name}`,dragGroup=rowDrag?.groups.get(k)||'',canDrag=!!rowDrag&&!rowDrag.phone&&(rowDrag.counts.get(dragGroup)||0)>1;return `<li class="list-row desktop-team-row${escapeAttr((selected?' is-selected':'')+(open?' is-open':'')+(t.agents.every(s=>s.sleeping)?' is-asleep':''))}" data-team="${escapeAttr(k)}" data-team-group="${escapeAttr(dragGroup)}"${selected?' aria-current="true"':''}><div class="desktop-team-line" data-on-click="desktop-team-line"><div class="desktop-team-line1"><button type="button" class="desktop-team-toggle" data-on-click="desktop-team-open" data-team="${escapeAttr(k)}" aria-label="${escapeAttr(name)}"><span class="desktop-team-label"><span class="desktop-team-head">${TEAM_ICON}<strong title="${escapeAttr(t.name)}">${esc(t.name)}</strong>${teamActivity&&teamActivity(t.agents).awake?` <span class="desktop-team-count" title="Awake agents">${esc(String(teamActivity(t.agents).awake))}</span>`:''}${distillChip(t.key)}</span>${_rowServerLine(t.key)}</span></button><button type="button" class="desktop-team-open-page" data-on-click="desktop-team-page" data-team="${escapeAttr(k)}" aria-label="Open ${escapeAttr(t.name)} team page" title="Open ${escapeAttr(t.name)} team page">${OPEN_ICON}</button><span class="desktop-team-tools">${canDrag?`<button type="button" class="desktop-team-grip" data-team-grip="" data-team="${escapeAttr(k)}" aria-label="Move ${escapeAttr(t.name)}: drag it, or press Alt and the up or down arrow" title="Drag to move, or Alt+Up / Alt+Down"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg></button>`:''}${kebab(t)}<button type="button" class="desktop-team-fold" data-on-click="desktop-team-fold" data-team="${escapeAttr(k)}" aria-label="${escapeAttr(fold)}" aria-expanded="${escapeAttr(open)}">${open?CHEV_DOWN:CHEV_RIGHT}</button></span></div><div class="desktop-team-pulse-line"><small class="desktop-team-pulse">${pulseHtml(t)}</small></div></div>${open?`<ul class="board-card-agents desktop-team-agents">${members(t)}</ul>`:pinsUnder(t)}</li>`;}
// The team's menu with Open team page as its first item (task #26605, mock Option 1: the row's people icon is gone), then Needs you, then the rest as the Agents view's.
function kebab(t){const html=teamKebab(t.key,t.agents,'Team actions for '),needs=loadedModule('./active_teams.js')?.needsItem(t.key)||'',at=html.indexOf('<button class="menu-item overflow-menu-item" data-on-click="team-working-mode"');if(at<0)return html;const page=`<button class="menu-item overflow-menu-item desktop-team-menu-page" data-on-click="desktop-team-page" data-team="${escapeAttr(t.key)}"><span class="material-icons" aria-hidden="true">group</span> Open team page</button><hr class="menu-sep" role="separator">`;return html.slice(0,at)+page+needs+(needs?html.slice(at).replace(needs,''):html.slice(at));}
/** An open team's members in Teams view (#26436, #26968): awake members keep the Agents view's task split; plain asleep members fold behind one "Sleeping N" heading (unfolded on click), keeping any selected/open asleep agent visible. An all-asleep team omits On a task / No task headers. Its terminals are a Terminals group after them (task #27669). */
let pinsLoad=null,usageLoad=null;
const pinsMod=()=>{const v=state.settings?.pinned_agents;if(!v||v==='[]')return null;const m=loadedModule('./pins.js');if(!m)pinsLoad||=importOnce('./pins.js').then(()=>{pinsLoad=null;if(enabled())syncDesktopTeams();},()=>{pinsLoad=null;});return m;};
function pinsUnder(t) {
    const pins=pinsMod(), groups=loadedModule('./status_groups.js');
    if (!pins) return '';
    if (desktop() || !groups) return pins.pinnedUnder(t.key,t.agents,t.name);
    const rows=pins.pinnedIds(t.key).map(id=>t.agents.find(s=>s.session_id===id)).filter(Boolean);
    if (!rows.length) return '';
    return `<ul class="desktop-team-agents team-pins" aria-label="${escapeAttr('Pinned in '+t.name)}">${rows.map(s=>groups.pinMark(groups.withTaskLine(_renderSessionItem(s,t.key,true,false,''),s),s)).join('')}</ul>`;
} // a folded team's pinned agents under its row (task #27639); pins.js only when something is pinned
const isPinnedMember=s=>!s.archived&&!!pinsMod()?.isPinned(s);
const isSelectedAgent=s=>!state.selectedTeam&&!state.atWelcome&&state.currentSession?.type==='live'&&state.currentSession.session_id===s.session_id&&sessionServer(state.currentSession)===sessionServer(s);
function asleepFold(asleep,t){
    if(!asleep.length)return '';
    // The phone roster promotes only the chosen lead. Several team members
    // can have the orchestrator permission without being the lead.
    const first=isPhoneLayout()?phoneLead(t):orch;
    const expanded=browserLocal.get(`coral-sleeping-expanded:${t.key}`)==='true',ordered=[...asleep.filter(first),...asleep.filter(s=>!first(s))];
    // Keep sleeping-summary-row for arrow navigation, with the same heading as On a task / No task.
    const restarted=asleep.filter(s=>s.sleep_reason==='coral_stopped').length,reason=restarted?`, ${restarted===asleep.length?'all':restarted} after Coral restarted`:'',label=`Sleeping ${asleep.length}${reason} in ${t.name}`; // The compact heading keeps the restart explanation in its hover text and accessible name (#10057, #27886).
    return `<li class="sleeping-summary-row status-sub"><button type="button" data-on-click="group-sleeping-expand" data-group="${escapeAttr(t.key)}" class="btn btn-quiet status-head-toggle" aria-expanded="${escapeAttr(String(expanded))}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"><span class="status-caret" aria-hidden="true"></span><span class="status-name">Sleeping</span> <span class="session-group-count">${asleep.length}</span></button></li>`+(expanded?ordered.map(s=>_renderSessionItem(s,t.key,true,false,'')).join(''):'');
}
// The team's Needs you group at its top (task #27984, team_needs.js): one heading whose number is the team row's count, each agent behind it once with what it needs.
// Asked for by the first team drawn, not when this module loads (task #28211): it sits in the Inbox's lazy file, which a start with no team never needs (startup_sequence_golden).
let needsLoad=null;const NO_NEEDS={n:0,by:new Map(),loose:0},teamNeeds=t=>{const m=loadedModule('./team_needs.js');if(!m)needsLoad||=importOnce('./team_needs.js').then(()=>{if(enabled())syncDesktopTeams();},()=>{needsLoad=null;});return m?.teamNeeds(t)||NO_NEEDS;}; // loaded with importOnce, so a failed load is retried on the next draw (import_hygiene); the list redraws when it arrives
const ROW_END=/\s*<\/div>\s*<div class="session-tooltip">/;
const needLine=(h,words)=>h.replace(ROW_END,m=>`<span class="session-need-line">${esc(words.join(' · '))}</span>`+m);
function needsGroup(t,needs,renderRow){
    if(!needs.n)return '';
    const head=`<li class="status-sub desktop-team-needs-head" data-status="needs:${escapeAttr(t.key)}"><span class="status-name">Needs you</span><span class="session-group-count">${Number(needs.n)}</span></li>`;
    const rows=[...needs.by].map(([s,words])=>needLine(renderRow(s),words)).join('');
    const more=needs.loose?`<li class="desktop-team-needs-more"><button type="button" class="btn btn-quiet" data-on-click="team-needs-open" data-board="${escapeAttr(t.key)}">${needs.loose===needs.n?'Open Needs you':`${Number(needs.loose)} more in Needs you`}</button></li>`:'';
    if(needs.loose)importOnce('./team_row_needs.js').catch(()=>{}); // its team-needs-open action
    return head+rows+more;
}
const restHead=(t,n)=>`<li class="status-sub desktop-team-rest-head" data-status="rest:${escapeAttr(t.key)}"><span class="status-name">Others</span><span class="session-group-count">${Number(n)}</span></li>`;
function members(t){return withNameTitles(()=>teamRows(t));} // its rows show a cut name in full on hover (task #27817, M2)
function teamRows(t){
    const found=teamNeeds(t),renderNeed=s=>{const h=_renderSessionItem(s,t.key,true,false,''),g=loadedModule('./status_groups.js');return g?g.withTaskLine(h,s):h;},pinNeed=new Map([...found.by].filter(([s])=>isPinnedMember(s))); // a pinned agent keeps its place under the orchestrator, above Needs you, with what it needs on its row (task #27984: a pin means keep it at the top)
    const needs=pinNeed.size?{...found,by:new Map([...found.by].filter(([s])=>!pinNeed.has(s))),n:found.n-[...pinNeed.values()].reduce((a,w)=>a+w.length,0)}:found;
    const all=_sortByOrder(t.agents).filter(s=>!needs.by.has(s)),sorted=all.filter(s=>s.agent_type!=='terminal'),hasAwake=sorted.some(s=>!s.sleeping),inTeam=s=>inView(s)||isPinnedMember(s),visible=sorted.filter(inTeam),plainAsleep=sorted.filter(s=>!inTeam(s)),openAsleep=plainAsleep.filter(isSelectedAgent),foldedAsleep=plainAsleep.filter(s=>!isSelectedAgent(s)),renderRow=s=>{const h=_renderSessionItem(s,t.key,true,false,''),w=pinNeed.get(s);return w?needLine(h,w):h;},m=loadedModule('./status_groups.js');
    let html='';
    if(hasAwake){html+=(visible.length?(m?m.teamList(visible,t.key,a=>_renderAgentListWithSubgroups(a,'',true,t.key),renderRow,t.name,isPhoneLayout()?phoneLead(t):undefined):visible.map(renderRow).join('')):'')+openAsleep.map(renderRow).join('');}
    else{const inViewVisible=visible.filter(inView),pinnedAsleep=visible.filter(s=>!inView(s));html+=openAsleep.map(renderRow).join('')+(inViewVisible.length?_renderAgentListWithSubgroups(inViewVisible,'',true,t.key):'')+pinnedAsleep.map(renderRow).join('');}
    const group=needsGroup(t,needs,renderNeed),at=html.search(/<li[^>]*class="status-sub/);
    if(group && at>=0) html=html.slice(0,at)+group+html.slice(at);
    else if(group){
        // With no task headings, keep the phone lead and pins above Needs you.
        // Only the remaining workers belong under Others.
        const rows=html.split(/(?=<li )/);
        let firstWorker=0;
        if(isPhoneLayout() && t.lead && rows[0].includes(`data-session-id="${escapeAttr(t.lead.session_id)}"`)){
            firstWorker=1;
            while(rows[firstWorker]?.startsWith('<li data-pinned=')) firstWorker++;
        }
        const rest=rows.slice(firstWorker).join('');
        html=rows.slice(0,firstWorker).join('')+group+(rest?restHead(t,(rest.match(/class="session-group-item/g)||[]).length):'')+rest;
    }
    return html+asleepFold(foldedAsleep,t)+(m?m.terminalGroup(all,t.key,l=>l.map(renderRow).join(''),t.name):all.filter(s=>s.agent_type==='terminal').map(renderRow).join('')); // terminals last, in their own group (task #27669)
}
/** One Tab stop per open team (task #27813, beta H3; the Orchestrator's call): its row holding the focus, else its selected agent, else its first row. The list's one-stop rule (#10579) left the
 *  agents of a second team out of Tab entirely while their task links and Sleeping toggle stayed in it. A row that is not its team's stop keeps its task link out of Tab too; the Sleeping
 *  toggle is reached with the arrows (LIST_STOPS). Up, Down, Home and End are unchanged. render.js, controls.js and kbd_areas.js call this after they move the list's stop. */
export function syncTeamStops(list=liveListEl()){if(!list)return;const a=document.activeElement,oneStop=all=>{const rows=all.filter(r=>r.getClientRects().length),stop=rows.find(r=>r.contains(a))||rows.find(r=>r.classList.contains('active'))||rows[0];for(const r of all){const on=r===stop;r.tabIndex=on?0:-1;for(const l of r.querySelectorAll('.task-id-link'))l.tabIndex=on?0:-1;}};for(const team of list.querySelectorAll('li.desktop-team-row')){oneStop([...team.querySelectorAll('li.session-group-item[data-session-id]')]);for(const b of team.querySelectorAll('li.sleeping-summary-row > button'))b.tabIndex=-1;}
 if(list.classList.contains('desktop-teams-list'))oneStop([...list.querySelectorAll('li.session-group-item[data-session-id]')].filter(r=>!r.closest('li.desktop-team-row')));} // the Projects rows, outside every team, are one more stop (task #27886): drawn with tabindex 0 each, they were a stop apiece
/** Open a folded team's roster (Alt/Option+Down and Up step into it, nav_keys.js, task #27886): true when it was folded. */
export function unfoldTeam(k){if(!k||folds.has(k))return false;folds.add(k);syncDesktopTeams();return true;}
export function syncDesktopTeams(rows){
 const list=liveListEl();if(!list)return;
 if(rows===undefined&&!list.classList.contains('desktop-teams-list'))return;
 if(rows!==undefined)shown=rows;else rows=shown;
 if(!list.classList.contains('desktop-teams-list'))renderedHTML=null;
 list.classList.toggle('desktop-teams-list',enabled());if(!enabled()){renderedHTML=null;syncHeader(null);return;}if(!activityReady()&&activityFailed){
     const error='<li class="notice notice-error" role="alert">Could not load team counts. <button type="button" class="btn btn-small" data-on-click="desktop-teams-retry">Retry</button></li>';if(list.innerHTML!==error)list.innerHTML=error;renderedHTML=null;syncHeader(null);
     return true;
 }const compare=getListComparator();if(compare)rows=[...rows].sort(compare);build(rows);
 const selected=state.currentSession, memberId=memberOf(selected);
 if(memberId!==revealedMember){revealedMember=memberId;const key=selected&&sessionTeamKey(selected),quiet=memberId&&memberId===quietMember;if(quiet)quietMember=null;if(memberId&&!quiet&&!orch(selected)&&teams.has(key))folds.add(key);} // a jump opens its team (search, a notification); a team click and a fold mark their own selection as seen first, so they never re-open it (task #27870); shared status_groups reveals and scrolls the selected row
 if(teams.size)refreshAttention();
 const AT=loadedModule('./active_teams.js');if(!AT&&teams.size)importOnce('./active_teams.js').then(()=>{if(enabled())syncDesktopTeams();},()=>{}); // the Agents list's own active-teams rule: the teams of only asleep agents are one folded Asleep row (task #26576). Only once there is a team, as group_cards.js asks: it brings team_row_needs.js and with it the Inbox (inbox_sidebar.js, inbox_reviews.js), which a list with no team never needs (modals_lazy, task #27886)
 const draw=(own,serverId)=>{
    const keys=new Set(own.map(sessionTeamKey)),solo=own.filter(s=>!sessionTeamKey(s)&&!s.archived);
    const withPins=serverId===undefined||serverId===LOCAL_SERVER;
    const soloHtml=_renderGroups(solo,true,withPins,`<span class="group-chevron group-chevron-deco group-chevron-end" aria-hidden="true">${CHEV_DOWN}</span>`);
    // Phone keeps the first drawn order across feed and activity changes (#27626). Desktop follows its current sort until an order is saved.
    const byKey=new Map([...teams].filter(([key])=>keys.has(key)));
    const entries=[...byKey].map(([key,t])=>[key,t.agents]);
    const phone=isPhoneLayout();
    const ordered=phone||_getGroupOrder().length?_sortGroups(entries):entries;
    const picked=ordered.length?(AT?AT.pick(ordered,{hold:phone}):Object.assign(quickPick(ordered),{row:''})):[];
    const srv=serverId===undefined?'':String(serverId),groups=new Map(),counts=new Map();
    for(const [k] of picked){const t=byKey.get(k),g=srv+':'+(t.agents.every(s=>s.sleeping)?'asleep':'active');groups.set(k,g);counts.set(g,(counts.get(g)||0)+1);}
    rowDrag={phone,groups,counts};
    return `<li class="desktop-teams-section"><strong>Teams · ${picked.length}</strong></li>${picked.map(([k])=>row(byKey.get(k))).join('')}${picked.row||''}${soloHtml?`<li class="desktop-teams-section desktop-solo-section"><strong>${solo.length?`Projects · ${solo.length}`:'Projects'}</strong></li>`:''}${soloHtml}`;
 };
 const active=rows.filter(s=>!s.archived&&!s.team_archived);
 const usage=loadedModule('./usage_limit.js');
 if(!usage&&active.some(s=>s.blocked?.kind==='usage_limit'))usageLoad||=importOnce('./usage_limit.js').then(()=>{usageLoad=null;if(enabled())syncDesktopTeams();},()=>{usageLoad=null;});
 usage?.scheduleUsageLimitRefresh(active,redrawLiveList);
 const usageHtml=usage?.usageLimitSummary(active,esc)||'';
 if(desktop()&&!state.computerOrder&&serversShown().length)importOnce('./computer_order.js');/* two or more computers: their own order, Move up / down and dragging, as the Agents draw does (render.js, #27126) */const html=usageHtml+(desktop()&&isGroupedByServer()?serversShown().map(e=>{const own=rows.filter(s=>sessionServer(s)===e.id),collapsed=_isServerCollapsed(e.id);return serverGroupHeaderHtml(e,own.filter(s=>!s.archived&&!s.team_archived&&inView(s)).length,collapsed,_openServerDetails.has(e.id))+(collapsed?'':draw(own,e.id));}).join(''):draw(rows));
 if(renderedHTML!==html){renderedHTML=html;const active=document.activeElement,focus=active&&list.contains(active)?['data-on-click','data-team-grip','data-team','data-session-id','data-server','data-group'].filter(k=>active.hasAttribute(k)).map(k=>`[${k}="${CSS.escape(active.getAttribute(k))}"]`).join(''):'';const team=b=>b.closest('.desktop-team-row')?.querySelector('[data-team]')?.dataset.team,focusTeam=focus&&team(active),menu=[...list.querySelectorAll('.desktop-team-tools .sidebar-kebab-menu')].find(m=>m.style.display!=='none'),openKey=menu&&team(menu),item=menu&&menu.contains(active)?active.textContent.trim():'';const rowMenu=[...list.querySelectorAll('.session-group-item[data-session-id] .sidebar-kebab-menu')].find(m=>m.style.display!=='none'),rowKey=rowMenu?.closest('.session-group-item')?.dataset.sessionId||'',rowItem=rowMenu&&rowMenu.contains(active)?active.textContent.replace(/\s+/g,' ').trim():'';const back=loadedModule('./status_groups.js')?.hold(list);const draw=loadedModule('./render.js')?.applyListHtml;if(draw)draw(list,html,'',false);else list.innerHTML=html;back?.();loadedModule('./team_order.js')?.reapplyDrag?.();if(focus){const own=focusTeam&&[...list.querySelectorAll('.desktop-team-row')].find(r=>team(r)===focusTeam);(own?.querySelector(focus)||list.querySelector(focus))?.focus({preventScroll:true});}/* the focus stays in its own team: a team's ⋯ or Collapse button matches every team's (task #27813) */const btn=openKey&&[...list.querySelectorAll('.desktop-team-tools .sidebar-kebab-btn')].find(b=>team(b)===openKey);syncTeamStops(list);const rowBtn=rowKey&&list.querySelector(`.session-group-item[data-session-id="${CSS.escape(rowKey)}"] .sidebar-kebab-btn`);if(rowBtn)Promise.resolve(rowBtn.nextElementSibling.style.display==='none'?window.toggleSidebarKebab?.(rowBtn):undefined).then(()=>{if(rowItem)[...rowBtn.nextElementSibling.querySelectorAll('.overflow-menu-item, [role=menuitem]')].find(i=>i.textContent.replace(/\s+/g,' ').trim()===rowItem)?.focus({preventScroll:true});});if(btn)Promise.resolve(btn.nextElementSibling.style.display==='none'?window.toggleSidebarKebab?.(btn):undefined).then(()=>{if(item)[...btn.nextElementSibling.querySelectorAll('.overflow-menu-item')].find(i=>i.textContent.trim()===item)?.focus({preventScroll:true});});}/* an open team menu stays open across the redraw, as an Agents view row's does (render.js, #10786) */syncHeader(state.currentSession);return true;}
async function openPage(key,tab){await (await importOnce('./team_page.js')).openTeamPage(key,tab?{tab}:{});}
export function syncHeader(s){const t=s&&desktop()&&orch(s)&&teams.get(sessionTeamKey(s));current=t||null;const input=document.getElementById('command-input');const live=s&&state.liveSessions?.find(x=>x.session_id===s.session_id&&sessionServer(x)===sessionServer(s))||s;const disabled=!input||input.disabled||live?.sleeping||live?.archived||input.dataset.hubDisabled||input.dataset.sleepDisabled||input.dataset.hooksPlaceholder||input.dataset.notesOn;if(!t){document.getElementById('desktop-team-needs')?.remove();if(input?.dataset.desktopTeamPlaceholder!==undefined){if(!disabled&&input.placeholder===input.dataset.desktopTeamShown)input.placeholder=input.dataset.desktopTeamPlaceholder;delete input.dataset.desktopTeamShown;delete input.dataset.desktopTeamPlaceholder;}return;}const count=attention.get(t.key);let needs=document.getElementById('desktop-team-needs');if(count?.value){if(!needs){needs=document.createElement('button');needs.id='desktop-team-needs';needs.type='button';needs.setAttribute('data-on-click','desktop-team-needs');document.querySelector('#live-session-view .terminal-header')?.after(needs);}needs.dataset.team=t.key;needs.textContent=`${count.value} ${count.value===1?'item':'items'} waiting on you${count.firstReviewName?' · '+count.firstReviewName:''} · Review ›`;}else needs?.remove();if(!disabled){const teamPh=`Message ${t.name}…`;if(input.placeholder!==teamPh)input.dataset.desktopTeamPlaceholder=input.placeholder;input.placeholder=teamPh;input.dataset.desktopTeamShown=teamPh;}else if(input?.dataset.desktopTeamPlaceholder!==undefined){delete input.dataset.desktopTeamPlaceholder;delete input.dataset.desktopTeamShown;}}
// A click needs the same node under the pointer at mousedown and mouseup; a live-update redraw between them replaces the row and the click never fires (the Operator: "sometimes it does", task #27878; fold chevron, task #28347). A mouse acts on pointerdown; the click that follows is skipped, and a keyboard click (detail 0) still works.
let downKey='',downAt=0,foldDownKey='',foldDownAt=0;
function openTeam(k){const t=teams.get(k);loadedModule('./active_teams.js')?.clearSlept?.(k);syncDesktopTeams();const a=t&&(t.lead||t.agents.find(s=>!s.sleeping));if(a){const id=sessionServer(a)+':'+a.session_id;if(id===memberOf(state.currentSession)&&document.getElementById('live-session-view')?.getClientRects().length)return; /* its chat is the open one: a click on the open team keeps it as it is, no re-enter that rebuilds every message and fetches its images again (task #28003) */if(id!==revealedMember)quietMember=id; /* an agent the reveal has already seen is not marked, or the mark would outlive the click and swallow a later jump's reveal (task #27901) */return window.selectLiveSession?.(a.name,a.agent_type,a.session_id||'',sessionServer(a));}}
function foldTeam(k){const m=memberOf(state.currentSession);if(m!==revealedMember)quietMember=m;folds.has(k)?folds.delete(k):folds.add(k);syncDesktopTeams();}
const lineTeam=el=>el.querySelector('.desktop-team-toggle')?.dataset.team,openOnce=(k,e)=>{if(e&&e.detail>0&&k===downKey&&performance.now()-downAt<3000){downKey='';return;}return openTeam(k);},foldOnce=(k,e)=>{if(e&&e.detail>0&&k===foldDownKey&&performance.now()-foldDownAt<3000){foldDownKey='';return;}return foldTeam(k);};
const warmOrder=()=>{if(!loadedModule('./team_order.js'))importOnce('./team_order.js').catch(()=>{});};
if(typeof document!=='undefined'){
    for(const ev of ['pointerover','focusin'])document.addEventListener(ev,e=>{if(desktop()&&e.target.closest?.('#live-sessions-list .desktop-team-line'))warmOrder();},true);
    document.addEventListener('pointerdown',e=>{
        if(e.pointerType==='touch'){downKey='';foldDownKey='';}
        if(e.button!==0||e.ctrlKey)return;
        const grip=e.target.closest?.('#live-sessions-list [data-team-grip]');
        if(grip&&desktop()){
            e.preventDefault();
            const m=loadedModule('./team_order.js');
            if(m){m.startTeamDrag(e);return;}
            // Belt-and-suspenders when a pointer starts dragging before hover/focus warmed team_order.js
            const snap={target:grip,pointerId:e.pointerId,clientX:e.clientX,clientY:e.clientY,button:e.button,ctrlKey:e.ctrlKey,metaKey:e.metaKey,altKey:e.altKey};
            let alive=true,lastX=e.clientX,lastY=e.clientY;
            const onMove=ev=>{if(ev.pointerId===snap.pointerId){lastX=ev.clientX;lastY=ev.clientY;}};
            const onEnd=ev=>{if(ev.pointerId===snap.pointerId){alive=false;off();}};
            const off=()=>{window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',onEnd);window.removeEventListener('pointercancel',onEnd);};
            window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',onEnd);window.addEventListener('pointercancel',onEnd);
            importOnce('./team_order.js').then(mod=>{off();if(!alive)return;mod.startTeamDrag(snap,{clientX:lastX,clientY:lastY});}).catch(off);
            return;
        }
        if(e.pointerType==='touch')return;
        const b=e.target.closest?.('[data-on-click],[data-team-grip]'),on=b?.dataset.onClick;
        if(on==='desktop-team-fold'){
            foldDownKey=b.dataset.team||'';
            if(!foldDownKey)return;
            foldDownAt=performance.now();
            foldTeam(foldDownKey);
            return;
        }
        if(on!=='desktop-team-open'&&on!=='desktop-team-line')return;
        downKey=on==='desktop-team-line'?lineTeam(b):b.dataset.team;
        if(!downKey)return;downAt=performance.now();openTeam(downKey);
    },true); // Capture team and fold presses before a redraw can replace the target. A grip press only starts a drag.
    document.addEventListener('keydown',e=>{
        if((e.key!=='ArrowUp'&&e.key!=='ArrowDown')||e.ctrlKey||e.metaKey||e.shiftKey||!desktop())return;
        const line=e.target.closest?.('#live-sessions-list .desktop-team-line');
        if(!line||e.target.closest?.('.sidebar-kebab-menu'))return;
        const grip=e.target.closest?.('[data-team-grip]');
        if(!grip&&!e.altKey)return;
        const rowEl=line.closest('.desktop-team-row'),key=rowEl?.dataset.team;
        if(!key)return;
        e.preventDefault();
        e.stopPropagation();
        const group=rowEl.dataset.teamGroup||'',delta=e.key==='ArrowUp'?-1:1,label=rowEl.querySelector('.desktop-team-toggle strong')?.textContent?.trim()||'';
        const focusTarget=grip?'grip':e.target.closest?.('.desktop-team-toggle')?'toggle':e.target.closest?.('.desktop-team-open-page')?'page':e.target.closest?.('.desktop-team-fold')?'fold':'menu';
        const run=m=>m.moveTeam(key,delta,{group,focusTarget,label});
        const m=loadedModule('./team_order.js');
        if(m)run(m);else importOnce('./team_order.js').then(run).catch(()=>{});
    },true);
}
// A pin is already visible in its folded team: selecting its chat must not run
// the jump-to-hidden-member reveal. Capture also covers a button's native Enter/Space click.
if(typeof document!=='undefined')document.addEventListener('click',e=>{const pin=e.target.closest?.('#live-sessions-list .team-pin-row, #mobile-session-list .team-pins .session-group-item');if(!pin||!enabled())return;const id=pin.dataset.server+':'+pin.dataset.sessionId;if(id!==revealedMember)quietMember=id;},true);
registerActions({
    'desktop-teams-retry':()=>{activityFailed=false;syncDesktopTeams();},
    'desktop-team-open':(el,e)=>openOnce(el.dataset.team,e), // the team's name and status line open its Orchestrator by title (else the first awake agent), not the row order or a pin, and leave the fold alone (tasks #27802, #27857, #27878); the chevron alone folds. Only the icon opens the Team page (task #27667). Same action name: team_order.js finds the row by it
    'desktop-team-line':(el,e)=>{if(e?.target?.closest?.('[data-on-click],[data-team-grip]')!==el)return;return openOnce(lineTeam(el),e);}, // a click on the team line's free space or its pulse line opens the team as its name button does (task #27886): the button is the keyboard's way to it, so the line holds no mouse-only control. The dispatcher also runs an ancestor's action, so a click on a button in the line (the name, the fold, the menu, the grip) is that button's alone
    'desktop-team-fold':(el,e)=>foldOnce(el.dataset.team,e), // a fold sticks: a selection the reveal has not seen yet must not re-open the team on this redraw (task #27870 R1a)
    'desktop-team-page':el=>{loadedModule('./active_teams.js')?.clearSlept?.(el.dataset.team);return openPage(el.dataset.team);},
    'desktop-team-needs':()=>current&&openPage(current.key,'needs')
});

matchMedia(DESKTOP_QUERY).addEventListener('change',()=>{syncHeader(state.currentSession);redrawLiveList();});

document.addEventListener('coral:team-sleep-changed', e => {
    const key = e.detail?.team;
    if (key && teams.get(key)?.agents.every(s => s.sleeping)) folds.delete(key);
    if (enabled()) syncDesktopTeams();
});
// Task #28043: a question answered from Needs you (or anywhere this page reads), or a new one, counts the open Orchestrator's bar again at once from the Inbox's own rows,
// not after its 30 s: the person approved a plan and the chat still said 1 item waiting on you. Subscribed in afterFirstAsks, not when this module loads: an import here would read
// the questions on a cold open and so load inbox_sidebar.js before the list's first draw (team_needs_group_browser, start speed).
function recountOpen() {
    const ib = loadedModule('./inbox_sidebar.js');
    if (!current || !ib || !enabled()) return;
    const was = attention.get(current.key), now = ib.teamNeedsCount(current.key);
    if (!was || was.value === now.value && was.firstReviewName === now.firstReviewName) return; // not counted yet: the first count (with its files) is refreshAttention's
    attention.set(current.key, {...now, at: Date.now()});
    syncHeader(state.currentSession);
}
document.addEventListener('coral:team-needs-count', e => {
    const key = e.detail?.team;
    if (!teams.has(key)) return;
    importOnce('./inbox_sidebar.js').then(m => {
        attention.set(key, {...m.teamNeedsCount(key), at: Date.now()});
        if (enabled()) syncDesktopTeams();
    });
});
