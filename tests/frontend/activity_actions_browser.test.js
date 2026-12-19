// #13619: new recorded actions have words and filters at desktop and phone widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
    const missing=[];
    try {
        await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        // Set the saved choice before desktop Teams eagerly loads Inbox state (#27886).
        await Page.addScriptToEvaluateOnNewDocument({source: `localStorage.setItem('coral-inbox-activity-filters', JSON.stringify({important:false}));`});
        for(const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
            await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();
            await coralReady(ev,'startup','liveList','liveListLoaded','settings');
            await ev(`(async()=>{
                const prefix=window.__coralStatic||'/static/';
                const filters=await import(prefix+'operator_activity_filters.js');
                const priority=['answer','prompt_allow','prompt_reject','task_complete']; const actions=[...priority,...filters.ACTIONS.filter(a=>!priority.includes(a))];
                window.__activityRows=actions.map((action,i)=>({id:actions.length-i,action,item_kind:action.startsWith('task_')?'task':action.startsWith('prompt_')||action.startsWith('wait_')||action==='agents_record'||action==='keep_full_access'?'agent':action.startsWith('file_')?'file':action.startsWith('saved_')||action==='message'?'message':action==='chat_flag'?'chat':action==='run_seen'?'workflow_run':action==='inbox_hide'?'setting':action.startsWith('goal_request_')?'goal_request':action.startsWith('goal_')?'goal':'question',item_id:action==='agents_record'?'':action.startsWith('file_')?'${'a'.repeat(64)}':action==='chat_flag'?'board:activity-team':action.startsWith('prompt_')||action.startsWith('wait_')?'claude-ada':'12',team:'activity-team',title:action==='answer'?'Ada':action.startsWith('task_')?'Ship release':'',note:action==='answer'?'Ship it':action==='prompt_allow'?'Yes, once':action==='prompt_reject'?'No':'',at:new Date().toISOString(),source:'local'}));
                window.__activityRows.push({...window.__activityRows.find(r=>r.action==='run_seen'),id:0,item_kind:'job_run'});
                window.__activityRows.push({...window.__activityRows[0],id:-1,action:'run_seen',item_kind:'job_run',item_id:'41:73',title:'Check release readiness',note:''},{...window.__activityRows[0],id:-2,action:'run_seen',item_kind:'job_run',item_id:'42:74',title:'__oneshot__',note:''});
                const original=window.fetch;
                window.fetch=(url,opts)=>new URL(String(url),location.origin).pathname==='/api/activity'?Promise.resolve(new Response(JSON.stringify({actions:window.__activityRows,check:{intact:true,rows:window.__activityRows.length}}),{headers:{'Content-Type':'application/json'}})):original(url,opts);
                // Everything was seeded before startup: every recorded kind is in scope.
                window.switchNavTab('hub-inbox');
                await (await import(prefix+'inbox_sidebar.js')).openInboxGroup('activity');
            })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .al-row').length===window.__activityRows.filter(r=>r.action!=='chat_send').length`,'all recorded actions (the Sent words rows are not shown, #18466)');
            if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-actions-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
            const words=await ev(`document.querySelector('#group-table-view').textContent`);
            assert.ok(!words.includes('__oneshot__'),'internal one-off name is never shown');
            assert.ok(words.includes('Check release readiness') && words.includes('Job 42'),'run display name and legacy fallback shown');
            if(!(words.includes('Answered')&&words.includes('Ada’s question')&&words.includes('“Ship it”'))) missing.push(width+': Answered | Ada’s question | “Ship it” (verb, object, the answer in quotes as the #22100 mock draws it)');
            if(!(words.includes('Allowed')&&words.includes('claude-ada asked for permission')&&!words.includes('(Yes, once)'))) missing.push(width+': Allowed | claude-ada asked for permission | no bare (Yes, once) label (#22100 round 2)');
            if(!(words.includes('Completed')&&words.includes('task #12 Ship release'))) missing.push(width+': Completed | task #12 Ship release');
            if(width===1280){const bad=await ev(`Array.from(document.querySelectorAll('#group-table-view .al-row button.ir-name')).filter(b=>!(b.getAttribute('aria-label')||'').replace(/\\s+/g,'').includes(b.textContent.replace(/\\s+/g,''))).map(b=>[b.textContent.trim(),b.getAttribute('aria-label')])`);assert.deepEqual(bad,[],'each item button name holds its visible words (label in name; the shared row names it "Open <words>", task #22405): '+JSON.stringify(bad.slice(0,6)));}
            const filters=await ev(`(async()=>{const p=window.__coralStatic||'/static/',a=await import(p+'inbox_activity.js'),f=await import(p+'operator_activity_filters.js');return f.ACTIONS.map(action=>[action,a.filtered({...f.EMPTY,action}).length]);})()`);
            assert.ok(filters.every(([action,count])=>count===(action==='run_seen'?4:action==='chat_send'?0:1)),'every action can be filtered individually (Sent words rows are not shown, #18466): '+JSON.stringify(filters.filter(([a,c])=>c!==(a==='run_seen'?4:a==='chat_send'?0:1))));
            // File opening resolves its target asynchronously; keep the mounted view alive through that callback.
            const routed=await ev(`(async()=>{const p=window.__coralStatic||'/static/',a=await import(p+'inbox_activity.js'),f=await import(p+'operator_activity_filters.js');const hit=[];for(const action of ['answer','task_complete','prompt_allow','wait_dismiss','file_keep','saved_update','chat_flag','goal_edit','task_create','goal_create','saved_add','run_seen']){const handlers=Object.fromEntries(['file','goal','question','task','agent','message','chat','workflow'].map(kind=>[kind,r=>hit.push([kind,r.action,r.item_id])]));const n=a.spec({...f.EMPTY,action},handlers).node();document.body.append(n);const selector=action==='run_seen'?'.al-row[data-key="'+window.__activityRows.find(r=>r.item_kind==='workflow_run').id+'"] button.ir-name':'button.ir-name';n.querySelector(selector)?.click();await Promise.resolve();n.remove();}return hit;})()`);
            assert.deepEqual(routed,[['question','answer','12'],['task','task_complete','12'],['agent','prompt_allow','claude-ada'],['agent','wait_dismiss','claude-ada'],['file','file_keep','a'.repeat(64)],['message','saved_update','12'],['chat','chat_flag','board:activity-team'],['goal','goal_edit','12'],['task','task_create','12'],['goal','goal_create','12'],['message','saved_add','12'],['workflow','run_seen','12']],'item controls route each new target type');
            assert.equal(await ev(`(async()=>{const p=window.__coralStatic||'/static/',a=await import(p+'inbox_activity.js'),f=await import(p+'operator_activity_filters.js');return ['agents_record','inbox_hide','goal_request_accept'].every(action=>{const n=a.spec({...f.EMPTY,action},{}).node();return !n.querySelector('button.ir-name');});})()`),true,'missing or unsafe targets have no fabricated link');
            assert.equal(await ev(`(async()=>{const p=window.__coralStatic||'/static/',a=await import(p+'inbox_activity.js'),f=await import(p+'operator_activity_filters.js');const n=a.spec({...f.EMPTY,action:'run_seen'},{}).node();return !n.querySelector('.al-row[data-key="0"] button.ir-name');})()`),true,'job run without its parent job has no guessed link');
            const jobTargets=await ev(`(async()=>{const p=window.__coralStatic||'/static/',a=await import(p+'inbox_activity.js'),f=await import(p+'operator_activity_filters.js');const hit=[],n=a.spec({...f.EMPTY,action:'run_seen'},{job:(r,target)=>hit.push([r.item_id,target])}).node();document.body.append(n);for(const id of ['-1','-2'])n.querySelector('.al-row[data-key="'+id+'"] button.ir-name').click();n.remove();return hit;})()`);
            assert.deepEqual(jobTargets,[['41:73',{jobId:41,runId:73}],['42:74',{jobId:42,runId:74}]],'encoded job targets retain distinct job and run ids');

            assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'no horizontal overflow');
        }
        assert.deepEqual(missing,[], 'recorded actions have plain words at both widths');
    } finally {await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
