// Two teams called alpha on two computers (#8774, Hub audit #8762): in hub mode with a remote, the Inbox's Goals and Tasks folders and Needs you tell them apart by their computer ("alpha · This computer",
// "alpha · Box Two"), in the Team column and in the Team filter's choices and chips; Tasks has the Team filter. The goals, the tasks and the waiting agents are stood in (this computer's and the remote's
// at /api/remote/box-2/...). 1280 and 390. Drives Chrome over CDP against the isolated dev server.
const { connect } = require('./agent_view_harness');
const { showTasksTab } = require('./helpers/tasks_tab'); // the Inbox Tasks tab is out for now (#22109); the test build shows it for this suite
const BASE = require('./test_base').BASE;
const fs = require('node:fs');
const path = require('node:path');

const GOALS = { local: [{ id: 1, board_id: 'alpha', title: 'Local goal', outcome: 'Ship the local importer', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-26T10:00:00Z', rollup: { done: 0, active: 1, blocked: 0, queued: 0 } }],
    'box-2': [{ id: 1, board_id: 'alpha', title: 'Remote goal', outcome: 'Ship the remote importer', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-25T10:00:00Z', rollup: { done: 0, active: 1, blocked: 0, queued: 0 } }] };
const ARTS = { local: [{ id: '1'.repeat(64), name: 'local-report.md', media_type: 'text/markdown', size: 1000, created_at: '2026-10-26T10:00:00Z', task_id: 7, task_title: 'Local finished task with files', source: 'task', uri: 'coral://artifacts/' + '1'.repeat(64), available: true, inline: false, reference_count: 1, board_id: 'alpha', team: 'alpha', goal_id: 3, goal_title: 'Local goal for the importer' }],
    'box-2': [{ id: '2'.repeat(64), name: 'remote-report.md', media_type: 'text/markdown', size: 2000, created_at: '2026-10-25T10:00:00Z', task_id: 7, task_title: 'Remote finished task with files', source: 'task', uri: 'coral://artifacts/' + '2'.repeat(64), available: true, inline: false, reference_count: 1, board_id: 'alpha', team: 'alpha', goal_id: 3, goal_title: 'Remote goal for the importer' }] };
const SAVED = { local: [{ id: 1, kind: 'board', ref: 'alpha', key: '1001', title: 'alpha board', snippet: 'Local note', saved_at: '2026-10-26T10:00:00Z', team: 'alpha' }],
    'box-2': [{ id: 1, kind: 'board', ref: 'alpha', key: '1001', title: 'alpha board', snippet: 'Remote note', saved_at: '2026-10-25T10:00:00Z', team: 'alpha' }] };
const TASKS = { local: [{ id: 7, board_id: 'alpha', title: 'Local task', priority: 'high', status: 'queued', assigned_to: 'Operator', updated_at: '2026-10-26T10:00:00Z' }],
    'box-2': [{ id: 7, board_id: 'alpha', title: 'Remote task', priority: 'medium', status: 'queued', assigned_to: 'Operator', updated_at: '2026-10-25T10:00:00Z' }] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async (name, theme) => { // the review shots, when a folder is given (CORAL_SCREENSHOT_DIR)
        const dir = process.env.CORAL_SCREENSHOT_DIR || (process.env.RUNNER_TEMP && path.join(process.env.RUNNER_TEMP, 'out')); if (!dir) return;
        await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`); await settle(200);
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
    };
    const column = title => ev(`(() => { const th = [...document.querySelectorAll('#group-table-view th')].findIndex(h => h.textContent.replace(/[\\u2191\\u2193\\u2195]/g, '').trim() === ${JSON.stringify(title)}); if (th < 0 || document.querySelector('#group-table-view tr.dt-mailed')) return null; // a phone's mail rows have no columns (#9545)
        return [...document.querySelectorAll('#group-table-view tbody tr')].filter(r => r.querySelector('.dt-primary, td')).map(r => (r.children[th] || {}).textContent.replace(/\\s+/g, ' ').trim()); })()`);
    const teamChoices = () => ev(`[...document.querySelectorAll('.inbox-folder-toolbar select[id$="-team"] option')].map(o => [o.value, o.textContent.trim()])`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await showTasksTab(Page);
        for (const [label, w, h, mobile, touch] of [['1280', 1280, 900, false], ['1024 touch', 1024, 768, false, true], ['390', 390, 844, true]]) { // the tablet is a coarse pointer at desktop width (task #23683)
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile || !!touch });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings');
            await ev(`try { for (const k of Object.keys(localStorage)) if ((k.startsWith('coral-inbox-') || k.startsWith('coral-saved-filters'))) localStorage.removeItem(k); } catch {} true`);
            await ev(`(async () => { const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state; st.hub = true; st.servers = [{ id: 'box-2', label: 'Box Two', status: 'online' }];
                const R = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const url = new URL(String(u && u.url || u), location.href), where = url.pathname.startsWith('/api/remote/box-2/') ? 'box-2' : 'local', path = url.pathname.replace(/^\\/api\\/remote\\/box-2/, '');
                    if (path === '/api/goals') return json({ goals: ${JSON.stringify(GOALS)}[where] });
                    if (path === '/api/board/tasks') return json({ tasks: ${JSON.stringify(TASKS)}[where] });
                    if (path === '/api/team-artifacts') return json({ artifacts: ${JSON.stringify(ARTS)}[where], limit: 100, offset: 0, has_more: false, truncated: false, total: 1, all: 1, teams: [{ board_id: 'alpha', team: 'alpha', all: 1 }] });
                    if (path === '/api/saved') return json({ items: ${JSON.stringify(SAVED)}[where], open: 1, done: 0 });
                    if (path === '/api/system/artifact-store/kept') return json({ kept: [] });
                    return R(u, o); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders', 10000);
            const open = async key => {
                if (mobile) await ev(`(() => { const b = document.querySelector('.view-list-item[data-key=' + ${JSON.stringify(JSON.stringify(key))} + ']'); b.click(); return true; })()`);
                else await ev(`document.querySelector('.view-list-item[data-key="${key}"]').click(); true`);
                await settle(600);
            };
            const panel = async () => { if (!(await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-expanded')`) === 'true')) { await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(250); } };

            // Goals
            await open('goals');
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-title').length >= 2`, `${label}: two goals`, 10000);
            const gteams = await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-team')].map(e=>e.textContent)`);
            if (!mobile) check(`${label}: Goals' source label tells the two alpha teams apart`, gteams && gteams.length === 2 && gteams[0] !== gteams[1] && gteams.some(t => /alpha.*This computer/.test(t)) && gteams.some(t => /alpha.*Box Two/.test(t)), JSON.stringify(gteams));
            await shot(`team-labels-goals-${label}`, mobile ? 'dark' : 'light');
            await panel();
            await ev(`(() => { const s = document.getElementById('inbox-goals-team'); s.size = s.options.length; return true; })()`); // the choices as a list, for the shot (a native popup is not in one)
            await shot(`team-labels-goals-team-filter-${label}`, mobile ? 'dark' : 'light');
            await ev(`document.getElementById('inbox-goals-team').size = 0; true`);
            const gchoices = await teamChoices();
            check(`${label}: Goals' Team filter offers both, by their computer`, gchoices.filter(([v]) => v).length === 2 && new Set(gchoices.map(c => c[1])).size === gchoices.length && gchoices.some(([v, t]) => v === '@box-2/alpha' && /Box Two/.test(t)), JSON.stringify(gchoices));
            await ev(`(() => { const s = document.getElementById('inbox-goals-team'); s.value = '@box-2/alpha'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(400);
            check(`${label}: choosing the remote one shows its goal, with a chip that names the computer`, JSON.stringify(await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-title')].map(b => (b.querySelector('.dt-mail-title') || b).textContent.replace(/^#\\d+\\s+/, '').trim())`)) === '["Remote goal"]' && (mobile || /Box Two/.test(await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-text')].map(e => e.textContent).join('|')`))));

            // Tasks: the Team column, and the Team filter this folder did not have
            await open('tasks');
            await waitFor(`document.querySelectorAll('#group-table-view tbody .dt-primary').length >= 2`, `${label}: two tasks`, 10000);
            const tteams = await column('Team');
            if (!mobile) check(`${label}: Tasks' Team column tells the two alpha teams apart`, tteams && tteams.length === 2 && tteams[0] !== tteams[1] && tteams.some(t => /alpha.*This computer/.test(t)) && tteams.some(t => /alpha.*Box Two/.test(t)), JSON.stringify(tteams));
            await shot(`team-labels-tasks-${label}`, mobile ? 'dark' : 'light');
            await panel();
            await ev(`(() => { const s = document.getElementById('inbox-tk-team'); s.size = s.options.length; return true; })()`);
            await shot(`team-labels-tasks-filters-${label}`, mobile ? 'dark' : 'light');
            await ev(`document.getElementById('inbox-tk-team').size = 0; true`);
            const tchoices = await ev(`[...document.querySelectorAll('#inbox-tk-team option')].map(o => [o.value, o.textContent.trim()])`);
            check(`${label}: Tasks has a Team filter with both teams, by their computer`, tchoices.filter(([v]) => v).length === 2 && tchoices.some(([v, t]) => v === '@box-2/alpha' && /Box Two/.test(t)) && tchoices.some(([v, t]) => v === 'alpha' && /This computer/.test(t)), JSON.stringify(tchoices));
            await ev(`(() => { const s = document.getElementById('inbox-tk-team'); s.value = '@box-2/alpha'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(500);
            check(`${label}: choosing the remote one shows its task, with a chip that names the computer`, JSON.stringify(await ev(`[...document.querySelectorAll('#group-table-view tbody .dt-primary')].map(b => ((b.querySelector('.dt-mail-title') || b).textContent).replace(/^#\\d+\\s*/, '').trim())`)) === '["Remote task"]' && (mobile || /Box Two/.test(await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-text')].map(e => e.textContent).join('|')`))), JSON.stringify(await ev(`[...document.querySelectorAll('#group-table-view tbody .dt-primary')].map(b => b.textContent.trim())`)));

            // Needs you: two agents waiting, one on each computer's alpha
            await ev(`(async () => { const S = window.__coralStatic || '/static/'; const ago = m => new Date(Date.now() - m * 60000).toISOString();
                window.__m.add('Local Dev', 'A', 4, { sleeping: false, board_project: 'alpha', session_id: 'ld-id' }); window.__m.add('Remote Dev', 'B', 4, { sleeping: false, board_project: 'alpha', session_id: 'rd-id', server: 'box-2' });
                window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, waiting_for_input: true, waiting_kind: 'permission', waiting_since: ago(5) }));
                (await import(S + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
            await open('needs');
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 2`, `${label}: two waiting agents`, 10000);
            const nteams = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].map(r => (r.querySelector('.team-label') || {}).textContent || '').map(t => t.trim())`); // Needs you is the ledger (#22094): each row names the team after the agent, at 1280 and 390, and the computer joins it where a hub has several
            // Saved: a bookmark of each computer's alpha
            await open('saved');
            await waitFor(`document.querySelectorAll('#group-table-view .dt-primary, #group-table-view .dt-person').length >= 2 || /Local note/.test(document.getElementById('group-table-view').textContent) && /Remote note/.test(document.getElementById('group-table-view').textContent)`, `${label}: two saved messages`, 10000); await settle(400);
            await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-expanded') === 'true' || document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(250);
            await ev(`(() => { const s = document.getElementById('inbox-saved-team'); if (s) s.size = s.options.length; return true; })()`);
            await shot(`team-labels-saved-team-filter-${label}`, mobile ? 'dark' : 'light');
            await ev(`(() => { const s = document.getElementById('inbox-saved-team'); if (s) s.size = 0; return true; })()`);
            const schoices = await teamChoices();
            check(`${label}: Saved's Team filter lists the two alpha teams by their computer`, schoices.filter(([v]) => v).length === 2 && schoices.some(([v, t]) => v === '@box-2/alpha' && /alpha · Box Two/.test(t)) && schoices.some(([v, t]) => v === 'alpha' && /alpha · This computer/.test(t)), JSON.stringify(schoices));
            await ev(`(() => { const s = document.getElementById('inbox-saved-team'); s.value = '@box-2/alpha'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(500);
            const stext = await ev(`document.getElementById('group-table-view').textContent.replace(/\\s+/g, ' ')`);
            check(`${label}: choosing the remote one keeps only its bookmark, with a chip that names the computer`, /Remote note/.test(stext) && !/Local note/.test(stext) && /Box Two/.test(await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-text')].map(e => e.textContent).join('|')`)), stext);
            // Approved mock v4/spec v5: shared Team slot, source-qualified keys and Computer filter/preview; no Computer column.
            await open('artifacts');
            await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length>=2`,`${label}: two files`,10000);await settle(500);
            await shot(`team-labels-artifacts-${label}`,mobile?'dark':'light');
            const arows=await ev(`[...document.querySelectorAll('.ia-table .ir-row[data-key]')].map(r=>({key:r.dataset.key,text:r.textContent,name:r.querySelector('.ir-name')?.textContent}))`);
            check(`${label}: Artifacts retains both source-qualified alpha identities`,arows.some(r=>/local-report/.test(r.name)&&!r.key.startsWith('box-2:'))&&arows.some(r=>/remote-report/.test(r.name)&&r.key.startsWith('box-2:')),JSON.stringify(arows));
            await ev(`[...document.querySelectorAll('.ia-table .ir-name')].find(b=>/local-report/.test(b.textContent)).click();true`);
            await waitFor(`!!document.querySelector('.detail-facts')`,`${label}: source facts in preview`,8000);
            const phone=await ev(`(()=>{const facts=[...document.querySelectorAll('.detail-facts .detail-chip')].map(c=>{const t=c.textContent.trim(),i=t.indexOf(': ');return [t.slice(0,i),t.slice(i+2),!!c.querySelector('[data-task-link]')];});const tog=document.querySelector('.details-toggle:not([hidden])'),cnt=tog?.querySelector('.details-toggle-count:not([hidden])');return {facts,count:cnt?.textContent||'',named:tog?.getAttribute('aria-label')||''};})()`);
            check(`${label}: preview keeps Team, Computer and its Task link`,phone.facts.some(([k,v])=>k==='Team'&&v==='alpha')&&phone.facts.some(([k,v])=>k==='Computer'&&v==='This computer')&&phone.facts.some(([k,,link])=>k==='Task'&&link),JSON.stringify(phone));
            check(`${label}: any hidden-fact count is named on Details`,!phone.count||phone.named.includes(phone.count+' facts'),JSON.stringify([phone.count,phone.named]));
            await ev(`document.querySelector('.detail-close').click();true`);await waitFor(`!document.querySelector('.detail-facts') && (${mobile} || !!document.querySelector('.ia-table.ir-table .ir-head [data-col=name]'))`,`${label}: preview closes and the list restores its layout`,5000);
            const shape=await ev(`(()=>{const t=document.querySelector('.ia-table');return {w:t.clientWidth,s:t.scrollWidth,name:t.querySelector('.ir-head [data-col=name]')?.getBoundingClientRect().width,team:!!t.querySelector('.ir-head [data-col=team]'),computer:!!t.querySelector('.ir-head [data-col=server]'),heights:[...t.querySelectorAll('.ir-row[data-key]')].map(r=>r.getBoundingClientRect().height),facts:[...t.querySelectorAll('.artifact-fact-strip')].map(r=>r.getBoundingClientRect().height)};})()`);
            check(`${label}: shared rows keep one-line desktop tracks / phone fact strips`,shape.s<=shape.w+1&&shape.heights.every(h=>h<=(mobile?128:80)) /* a shared row is a name line and a quote line (task #22609) */&&(!mobile||shape.facts.every(h=>h<=24)),JSON.stringify(shape));
            if(!mobile)check(`${label}: amended Name floor and shared Team slot, no Computer column`,shape.name>=144&&shape.team&&!shape.computer,JSON.stringify(shape));
            if(!mobile){ // task #23675 (Codex Designer, 1280 light, first row): 'alpha · Box Two' ran ~33 px over the uploader's avatar; a team's text ends inside its own cell, before the uploader's
                const teamOver=await ev(`[...document.querySelectorAll('.ia-table .ir-row[data-key]')].filter(r=>r.getClientRects().length).flatMap(r=>{const t=r.querySelector('[data-col=team]'),a=r.querySelector('[data-col=agent]');if(!t||!a||!t.getClientRects().length)return [];const cs=getComputedStyle(t),ar=a.querySelector('.ir-agent')?.getBoundingClientRect()||a.getBoundingClientRect(),cr=t.getBoundingClientRect(),shown=t.scrollWidth<=t.clientWidth+1||(cs.overflowX!=='visible'&&cs.textOverflow==='ellipsis');return cr.right>ar.left-4||!shown?[{name:r.querySelector('.ir-name')?.textContent,cellR:Math.round(cr.right),agentL:Math.round(ar.left),shown,overflow:cs.overflowX,textOverflow:cs.textOverflow}]:[]})`);
                check(`${label}: the team text stays inside its own cell and ends (as an ellipsis if it is long) at least 4 px before the uploader avatar (task #23675)`,teamOver.length===0,JSON.stringify(teamOver));
            }
            { // task #23703 (Operator photo, a self-hosted Hub): a long 'team · computer' label and long uploader names; every cell's content ends in its own track, never over its neighbour
                const hubOver=await ev(`(()=>{const L='cost-analysis',C=' · Tailscale-Mac-Studio-self-hosted-Hub-computer';const out=[];let inj=0,ann=0;
                    for(const r of document.querySelectorAll('.ia-table .ir-row[data-key]')){ if(!r.getClientRects().length)continue;
                        const tl=r.querySelector('.ir-team .team-label'); if(tl){const a=document.createElement('a');a.className='team-label-link';a.textContent=L;tl.replaceChildren(a,document.createTextNode(C));inj++;}
                        const an=r.querySelector('.ir-agent-name'); if(an){an.textContent='Orchestrator-of-the-enrichment-platform';ann++;}}
                    for(const r of document.querySelectorAll('.ia-table .ir-row[data-key]')){ if(!r.getClientRects().length)continue;
                        const boxes=[];
                        for(const [k,sel] of [['team','.ir-team'],['agent','.ir-agent'],['status','.ir-status'],['time','.ir-time']]){const c=r.querySelector(sel);if(!c||!c.getClientRects().length)continue;
                            let l=1e9,rt=-1e9,top=1e9,bot=-1e9;const w=document.createTreeWalker(c,NodeFilter.SHOW_TEXT);
                            for(let n;n=w.nextNode();){if(!n.nodeValue.trim())continue;const rg=document.createRange();rg.selectNodeContents(n);
                                for(const q of rg.getClientRects()){let x0=q.left,x1=q.right;for(let e=n.parentElement;e;e=e===c?null:e.parentElement){if(getComputedStyle(e).overflowX!=='visible'){const er=e.getBoundingClientRect();x0=Math.max(x0,er.left);x1=Math.min(x1,er.right);}}
                                    if(x1<=x0)continue;l=Math.min(l,x0);rt=Math.max(rt,x1);top=Math.min(top,q.top);bot=Math.max(bot,q.bottom);}}
                            if(rt<0)continue; // what is drawn: text clipped by any ellipsis box between it and its cell is cut there
                            // the uploader's tap padding (a 12 px negative margin on a phone) is not content: its avatar and name are
                            boxes.push({k,l,r:rt,t:top,b:bot});}
                        for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j];if(Math.min(a.b,b.b)-Math.max(a.t,b.t)>2&&Math.min(a.r,b.r)-Math.max(a.l,b.l)>0.5)out.push({row:r.querySelector('.ir-name')?.textContent,a:a.k,b:b.k,aR:Math.round(a.r),bL:Math.round(b.l)});}}
                    return {out,inj,ann};})()`);
                await shot(`team-labels-hub-long-${label}`,'dark');
                if(label==='390'){ // the old guard's 44 px tap area (task #23683), kept: the clamp is at the cell's edge (the ellipsis), and the 12 px overflow-clip-margin keeps the link's padding hit-testable
                    const tap=await ev(`(()=>{const r=document.querySelector('.ia-table .ir-row[data-key]'),c=r.querySelector('.ir-team'),a=c.querySelector('.team-label-link'),cr=c.getBoundingClientRect(),ar=a.getBoundingClientRect(),cs=getComputedStyle(c);const x=ar.left+Math.min(20,ar.width/2),hit=y=>{const e=document.elementFromPoint(x,y);return !!e&&(e===a||a.contains(e))};const rg=document.createRange();rg.selectNodeContents(c);let right=0;for(const q of rg.getClientRects())right=Math.max(right,Math.min(q.right,cr.right));return {linkH:Math.round(ar.height),cellH:Math.round(cr.height),clip:cs.overflowX+'/'+cs.overflowClipMargin,textRight:Math.round(right),cellRight:Math.round(cr.right),hitAbove:hit(ar.top+2),hitBelow:hit(ar.bottom-2),hitMid:hit(ar.top+ar.height/2)};})()`);
                    console.log('team tap geometry (390): '+JSON.stringify(tap));
                    check(`390: the team link keeps its 44 px tap area (hit-tests 2 px inside its top and bottom edges) and its text ends at the cell's edge (task #23703, #23683)`,tap.linkH>=44&&tap.hitAbove&&tap.hitBelow&&tap.hitMid&&tap.textRight<=tap.cellRight+0.5,JSON.stringify(tap));
                }
                check(`${label}: a long 'team · computer' label and a long uploader name stay in their own tracks: no cell's content runs over its neighbour (task #23703)`,hubOver.inj>=1&&hubOver.out.length===0,JSON.stringify(hubOver));
            }
            await panel();
            const alabels = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-field-label')].filter(e => e.getClientRects().length).map(e => e.textContent.trim())`);
            check(`${label}: the Computer filter stays in the Artifacts Filters panel while the Computer column is hidden (UI/UX's condition on #8839; 'Server' became 'Computer' in #11217)`, alabels.includes('Computer'), JSON.stringify(alabels));
            const achoices = await teamChoices();
            check(`${label}: Artifacts' Team filter lists the two teams by their computer, each with its count`, achoices.filter(([v]) => v).length === 2 && achoices.some(([v, t]) => v === '@box-2/alpha' && /alpha · Box Two \(1\)/.test(t)) && achoices.some(([v, t]) => v === 'alpha' && /alpha · This computer \(1\)/.test(t)), JSON.stringify(achoices));
            check(`${label}: Needs you's rows name the team after the agent: the two alpha teams are told apart`, nteams && nteams.length === 2 && nteams[0] !== nteams[1] && nteams.some(t => /alpha.*This computer/.test(t)) && nteams.some(t => /alpha.*Box Two/.test(t)), JSON.stringify(nteams));
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} Inbox team label checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
