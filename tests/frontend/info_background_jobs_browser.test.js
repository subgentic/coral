// #26351: the lazy Info tab's background jobs at 1280 and 390. Running/ended/failed,
// five-minute expiry, empty/errors, bounded plain-text output and a stale agent response.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({source:`(() => {localStorage.setItem('coral-taskbar-width','400');localStorage.setItem('coral.info-sections',JSON.stringify({reminders:false,instr:false,tools:false,tech:false}));const old=window.fetch;window.fetch=(u,o)=>String(u).includes('/api/system/auth-status')?Promise.resolve(new Response(JSON.stringify({authenticated:true,method:'session',password_set:true,local:true,strict_local_auth:true}),{status:200})):old(u,o);})()`});
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`window.__m.add('QA Engineer','Q',8,{sleeping:false,session_id:'jobs-fixture'});T.render.renderLiveSessions(T.state.liveSessions);true`);
        await select('QA Engineer');
        await ev(`(async () => {
            const root = window.__coralStatic || '/static/';
            window.__jobsState = (await import(root + 'state.js')).state;
            window.__infoJobs = await import(root + 'info_tab.js');
            const now = Date.now(), at = s => new Date(now - s * 1000).toISOString();
            window.__jobsFixture = [
                {id:1,command:'coral-agent run --on epoch -- go test ./internal/server/... ./pkg/tunnel/... -count=1 -timeout 30m',kind:'shell',status:'running',started_at:at(720),has_output:true},
                {id:2,command:'npm --prefix tests/frontend run test:cloud',kind:'shell',status:'exited',exit_code:0,started_at:at(240),ended_at:at(60),has_output:true},
                {id:3,command:'go vet ./... && go build -tags dev -o /tmp/coral-dev ./cmd/coral',kind:'shell',status:'failed',exit_code:1,started_at:at(288),ended_at:at(240),has_output:false},
                {id:11,command:'node run_cdp_suites.mjs --only calendar_chats,calendar_activity,calendar_artifacts --stress 20 --retries 0',kind:'shell',status:'running',started_at:at(780),has_output:false},
                {id:12,command:'gh run view 48829549262 --json status,conclusion',kind:'monitor',status:'running',started_at:at(1260),has_output:false},
                {id:4,command:'expired job',kind:'shell',status:'exited',exit_code:0,started_at:at(400),ended_at:at(301),has_output:false}];
            window.__jobReads = []; window.__jobOutput = '<img src=x onerror="window.__jobXss=true">\\n=== RUN TestBackground';
            const prev = window.fetch;
            window.fetch = (u,o) => { const url=String(u); const reply = body => Promise.resolve(new Response(JSON.stringify(body), {status:200}));
                if (/\\/background-jobs/.test(url)) { window.__jobReads.push(url); if(window.__jobError) return Promise.resolve(new Response('{}',{status:503})); if (/\\/output\\?/.test(url)) return reply({output:window.__jobOutput,tail_only:true}); const answer={jobs:window.__jobsFixture,running:3,quality:'structured'};if(window.__jobGate)window.__jobHeld=true;return (window.__jobGate||Promise.resolve()).then(()=>reply(answer)); }
                if (/\\/info\\?/.test(url)) return reply({agent_name:'QA Engineer',agent_type:window.__jobsState.currentSession.agent_type,model:'sonnet',working_directory:'/Users/test/Software/coral',git_branch:'qa-25898',board_name:'coral-go-team'});
                if (/loaded-skills|mcp-servers|\\/memory\\?/.test(url)) return reply({skills:[],servers:[],files:[]});
                return prev(u,o);
            };
            window.__jobsState.currentSession={type:'live',name:'QA Engineer',session_id:'jobs-fixture',agent_type:'claude',server:'local'};
            window.__jobsState.liveSessions=[{...window.__jobsState.currentSession,live_permission_mode:'bypassPermissions',working:true,model_display:'Sonnet 5.5',board_task:{id:25898,title:'Flaky: needs_remove_wait_browser times out on frontier'}}];
            window.__infoJobs.openInfoTab();
            await window.__infoJobs.showInfoTab(); return true;
        })()`);
        await waitFor(`!document.getElementById('info-background-jobs')?.hidden && document.querySelectorAll('.info-bg-row').length === 5`, 'five current jobs');
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:1000,deviceScaleFactor:1,mobile:false});
            await ev(`window.__infoJobs.openInfoTab(); true`);
            await waitFor(`document.querySelector('.info-bg-row')?.getBoundingClientRect().width > 100`, 'jobs are laid out');
            const txt=await ev(`document.getElementById('info-background-jobs').textContent`);
            assert.match(txt,/3 running/); assert.match(txt,/Ended ok/); assert.match(txt,/Ended, exit 1/); assert.doesNotMatch(txt,/expired job/);
            if(width===390) assert.ok(await ev(`[...document.querySelectorAll('.info-bg-row')].every(x=>x.getBoundingClientRect().height>=44)`),'44px phone rows');
            if(process.env.BG_JOBS_SHOTS) {
                fs.mkdirSync(process.env.BG_JOBS_SHOTS,{recursive:true});
                await ev(`Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>document.fonts.ready).then(()=>true)`);
                const shot=await Page.captureScreenshot({format:'png'});fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-list.png',Buffer.from(shot.data,'base64'));
                const sectionClip=await ev(`(() => {const r=document.getElementById('info-background-jobs').getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
                const sectionShot=await Page.captureScreenshot({format:'png',clip:sectionClip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-section-list.png',Buffer.from(sectionShot.data,'base64'));
                await ev(`document.documentElement.dataset.theme='light';Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
                const lightFull=await Page.captureScreenshot({format:'png'});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-light-list.png',Buffer.from(lightFull.data,'base64'));
                const lightSection=await Page.captureScreenshot({format:'png',clip:sectionClip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-light-section-list.png',Buffer.from(lightSection.data,'base64'));
                await ev(`document.documentElement.dataset.theme='dark';Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
            }
            await ev(`document.querySelector('.info-bg-row').click(); true`);
            await waitFor(`document.querySelector('.info-bg-tail')?.textContent.includes('TestBackground')`, 'output tail loaded');
            if(width===1280) {
                await ev(`window.__jobCopy = document.querySelector('.info-bg-full button'); window.__jobCopy.focus(); window.__jobOutput += '\\nnext output line'; true`);
                await waitFor(`document.querySelector('.info-bg-tail')?.textContent.includes('next output line')`, 'the running output refreshes', 12000);
                assert.equal(await ev(`document.activeElement === window.__jobCopy && window.__jobCopy.isConnected`),true,'unchanged polling retains the same focused Copy control');
                await ev(`window.__jobTail=document.querySelector('.info-bg-tail');window.__jobTail.focus();window.__jobOutput='long output '+ 'x'.repeat(2000);window.__jobsFixture[1].status='stopped';true`);
                await waitFor(`document.querySelector('.info-bg-tail')?.textContent.startsWith('long output')`, 'changed job list and long tail arrive', 12000);
                assert.equal(await ev(`document.activeElement === document.querySelector('.info-bg-tail')`),true,'a changed list restores focus to the tail');
                assert.deepEqual(await ev(`(() => {const p=document.querySelector('.info-bg-tail');return [p.tabIndex,p.getAttribute('role'),p.getAttribute('aria-label')];})()`),[0,'region','Last lines of coral-agent run --on epoch -- go test ./internal/server/... ./pkg/tunnel/... -count=1 -timeout 30m']);
                await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
                await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
                await waitFor(`document.querySelector('.info-bg-tail').scrollLeft > 0`, 'the focused tail scrolls with the keyboard');
                assert.ok(await ev(`parseFloat(getComputedStyle(document.querySelector('.info-bg-tail')).outlineWidth)>0`),'tail has a visible keyboard focus ring');
                await ev(`window.__jobsFixture[1].status='exited';window.__jobOutput='<img src=x onerror="window.__jobXss=true">\\nTestBackground';true`);
            }
            if(process.env.BG_JOBS_SHOTS) await waitFor(`document.querySelector('.info-bg-tail')?.textContent.includes('TestBackground')`, 'the comparison output fixture is restored', 12000);
            assert.equal(await ev(`document.querySelectorAll('.info-bg-tail img').length`),0,'output is text, never HTML');
            assert.equal(await ev(`!!window.__jobXss`),false);
            assert.ok(await ev(`window.__jobReads.filter(u=>u.includes('/output?')).every(u=>u.endsWith('tail=4096'))`),'bounded tail');
            assert.equal(await ev(`document.querySelectorAll('.info-bg-row[aria-expanded="true"]').length`),1);
            assert.ok(await ev(`document.querySelector('.info-bg-full').textContent.includes('coral-agent run')`));
            if(process.env.BG_JOBS_SHOTS) {
                fs.mkdirSync(process.env.BG_JOBS_SHOTS,{recursive:true});
                await ev(`Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
                const shot=await Page.captureScreenshot({format:'png'});fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-opened.png',Buffer.from(shot.data,'base64'));
                const sectionClip=await ev(`(() => {const r=document.getElementById('info-background-jobs').getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
                const sectionShot=await Page.captureScreenshot({format:'png',clip:sectionClip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-section-opened.png',Buffer.from(sectionShot.data,'base64'));
                await ev(`document.documentElement.dataset.theme='light';Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
                const lightFull=await Page.captureScreenshot({format:'png'});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-light-opened.png',Buffer.from(lightFull.data,'base64'));
                const lightSection=await Page.captureScreenshot({format:'png',clip:sectionClip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-light-section-opened.png',Buffer.from(lightSection.data,'base64'));
                await ev(`document.documentElement.dataset.theme='dark';Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
            }
            await ev(`document.querySelectorAll('.info-bg-row')[4].click(); true`);
            assert.match(await ev(`document.querySelector('.info-bg-detail:not([hidden])').textContent`),/No output to show/);
            await ev(`document.querySelectorAll('.info-bg-row')[4].click(); true`);
        }
        for(const type of ['codex','agy']) {
            await ev(`window.__jobsState.currentSession.agent_type=${JSON.stringify(type)}; window.__infoJobs.showInfoTab().then(()=>true)`);
            await waitFor(`document.querySelector('.info-bg-meta')?.textContent.includes(${JSON.stringify(type==='codex'?'Background terminal':'Job')})`,'agent kind');
        }
        await ev(`window.__jobsFixture.push(...Array.from({length:7},(_,i)=>({...window.__jobsFixture[0],id:30+i,command:'extra '+i})));true`);
        await waitFor(`!!document.getElementById('info-bg-more')`, 'Show all arrives on the next refresh', 12000);
        await ev(`window.__jobMore=document.getElementById('info-bg-more');window.__jobMore.focus();window.__jobReadsBefore=window.__jobReads.length;true`);
        await waitFor(`window.__jobReads.length > window.__jobReadsBefore`, 'unchanged list refresh', 12000);
        assert.equal(await ev(`document.activeElement === window.__jobMore && window.__jobMore.isConnected`),true,'unchanged refresh preserves Show all');
        await ev(`window.__jobsFixture[0].command += ' changed';window.__jobReadsBefore=window.__jobReads.length;true`);
        await waitFor(`[...document.querySelectorAll('.info-bg-command')].some(x=>x.textContent.includes('changed'))`, 'changed list refresh', 12000);
        assert.equal(await ev(`document.activeElement === document.getElementById('info-bg-more')`),true,'changed refresh restores Show all');
        assert.ok(await ev(`[...document.querySelectorAll('.info-bg-job')].every(r=>getComputedStyle(r).opacity==='1')`),'ended rows retain full text contrast');
        await ev(`window.__jobsFixture=[];window.__infoJobs.showInfoTab().then(()=>true)`);
        assert.equal(await ev(`document.getElementById('info-background-jobs').hidden`),true,'no jobs means no section');
        await ev(`window.__jobError=true;window.__infoJobs.showInfoTab().then(()=>true)`);
        assert.match(await ev(`document.getElementById('info-background-jobs').textContent`),/could not be read/,'a failed read is not an empty list');
        await ev(`window.__jobError=false;window.__infoJobs.showInfoTab().then(()=>true)`);
        assert.equal(await ev(`document.getElementById('info-background-jobs').hidden`),true,'the next successful empty list recovers');
        await ev(`window.__jobHeld=false;window.__jobGate=new Promise(r=>window.__releaseJobs=r);window.__lateJobLook=window.__infoJobs.showInfoTab();true`);
        await waitFor(`window.__jobHeld === true`, 'the earlier request is held');
        await ev(`window.__jobsState.currentSession={type:'live',name:'Next',session_id:'next',agent_type:'terminal',server:'local'};window.__infoJobs.onAgentSelected();true`);
        await ev(`window.__releaseJobs();window.__lateJobLook.then(()=>true)`);
        assert.equal(await ev(`document.getElementById('info-background-jobs').hidden`),true,'a stale response cannot restore the earlier jobs');
        if (process.env.BG_JOBS_SHOTS && process.env.BG_JOBS_MOCK) {
            await Page.navigate({url:'about:blank'}); await Page.loadEventFired();
            const tree=await Page.getFrameTree();
            await Page.setDocumentContent({frameId:tree.frameTree.frame.id,html:fs.readFileSync(process.env.BG_JOBS_MOCK,'utf8')});
            await ev(`document.fonts.ready.then(()=>true)`);
            for(const width of [1280,390]) {
                await Emulation.setDeviceMetricsOverride({width:1400,height:1100,deviceScaleFactor:1,mobile:false});
                const clip=await ev(`(() => {const p=document.querySelector(${JSON.stringify(width===1280?'.page:not(.ph)':'.page.ph')});const r=p.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
                const shot=await Page.captureScreenshot({format:'png',clip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-mock.png',Buffer.from(shot.data,'base64'));
                const openedClip=await ev(`(() => {const sec=document.querySelectorAll('main>section')[1];const p=sec.querySelector(${JSON.stringify(width===1280?'.page:not(.ph)':'.page.ph')});const r=p.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
                const openedShot=await Page.captureScreenshot({format:'png',clip:openedClip,captureBeyondViewport:true});
                fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-mock-opened.png',Buffer.from(openedShot.data,'base64'));
                for(const mode of ['list','opened']) {
                    const sectionClip=await ev(`(() => {const p=document.querySelectorAll('main>section')[${mode==='list'?0:1}].querySelector(${JSON.stringify(width===1280?'.page:not(.ph)':'.page.ph')});const section=[...p.querySelectorAll('.isec')].find(x=>x.querySelector('.ihead b')?.textContent==='Background jobs');const r=section.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1};})()`);
                    const sectionShot=await Page.captureScreenshot({format:'png',clip:sectionClip,captureBeyondViewport:true});
                    fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-mock-section-'+mode+'.png',Buffer.from(sectionShot.data,'base64'));
                    const lightRects=await ev(`(() => {const p=document.querySelectorAll('main>section')[${mode==='list'?0:1}].querySelector(${JSON.stringify(width===1280?'.page.t-light:not(.ph)':'.page.ph.t-light')});const section=[...p.querySelectorAll('.isec')].find(x=>x.querySelector('.ihead b')?.textContent==='Background jobs');const rect=x=>{const r=x.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1}};return {full:rect(p),section:rect(section)};})()`);
                    for(const part of ['full','section']) {const light=await Page.captureScreenshot({format:'png',clip:lightRects[part],captureBeyondViewport:true});fs.writeFileSync(process.env.BG_JOBS_SHOTS+'/'+width+'-light-mock-'+(part==='section'?'section-':'')+mode+'.png',Buffer.from(light.data,'base64'));}
                }
            }
        }
        console.log('PASS Background jobs 1280/390, states, expiry, text-only bounded output, one open, Codex/agy and empty state');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
