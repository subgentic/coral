// #27230: queued bars must not resize the transcript or flash a pending bubble.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for (const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
   await ev(`window.__m.add('place', 'A', 80, {sleeping:false,agent_type:'claude',session_id:'place-id'}); true`);
   await waitFor(`window.__qaState.liveSessions.some(s=>s.session_id==='place-id')`,'agent row',8000);
   await ev(`window.selectLiveSession('place','claude','place-id','local'); true`);
   await waitFor(`!!document.getElementById('composer-queued') && window.__qaState.currentSession?.session_id==='place-id'`,'chat',8000);
   await waitFor(`window.__rendered().length > 20`,'transcript rows',8000);
   const result=await ev(`(async()=>{
    const S=window.__coralStatic||'/static/', h=await import(S+'held_sends.js');
    const c=await import(S+'controls.js');
    const pane=document.getElementById('live-history-messages'), input=document.getElementById('command-input');
    const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    await frame(); window.__qaState.autoScroll=false;pane.scrollTop=900; input.value='draft stays';input.focus();input.setSelectionRange(3,3);await frame();
    let anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
    const read=()=>({pane:pane.getBoundingClientRect().top,height:pane.clientHeight,composer:input.getBoundingClientRect().top,anchor:anchor.getBoundingClientRect().top,scroll:pane.scrollTop,focus:document.activeElement===input,caret:input.selectionStart});
    let before=read(); const samples=[];
    // Drive the real send path; hold its response for two painted frames.
    window.__qaState.currentSession.waiting_for_input=true;
    const fetch=window.fetch;
    let release;
    window.fetch=(url,opts)=>String(url).includes('/place/send')?new Promise(r=>{release=()=>r(new Response(JSON.stringify({held:true,held_id:999}),{headers:{'content-type':'application/json'}}));}):fetch(url,opts);
    input.value='held through real composer';
    const sending=c.sendCommand();
    for(let i=0;i<100&&!release;i++)await frame();
    if(!release)throw Error('composer did not reach held-send endpoint');
    await frame();
    const flashed=!!pane.querySelector('.pending-sending'), movedOnSend=pane.scrollTop!==before.scroll;
    release();await sending;await frame();
    h.syncQueuedFromRow({session_id:'place-id',held_messages:null});
    window.fetch=fetch; input.value='draft stays';input.focus();input.setSelectionRange(3,3);
    await frame(); anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40); before=read();

    for(let id=1;id<=3;id++){h.noteHeld('place-id',id,'held note '+id,100+id);await frame();samples.push(read());}
    const drainCounts=[];
    for(let id=1;id<=3;id++){h.noteDone('place-id',id,'sent');await frame();samples.push(read());drainCounts.push(document.querySelectorAll('.composer-queued-item').length);}
    const cardModule=await import(S+'needs_input_card.js'), content=await import(S+'chat_content.js');
    const row=window.__qaState.liveSessions.find(s=>s.session_id==='place-id');
    Object.assign(row,{waiting_for_input:true,waiting_summary:'Allow the test action?'});
    cardModule.syncNeedsInputCard(pane,window.__qaState.currentSession);
    const card=pane.querySelector('.chat-needs-input'); if(!card)throw Error('prompt card missing');card._wantsKeyboard=false;
    await frame();window.__qaState.autoScroll=false;pane.scrollTop=900;input.focus();await frame();
    anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
    const cardBefore=read();
    window.fetch=(url,opts)=>String(url).includes('/answer-prompt')?Promise.resolve().then(()=>{row.waiting_for_input=false;window.__qaState.currentSession.waiting_for_input=false;return new Response('{}',{headers:{'content-type':'application/json'}});}):fetch(url,opts);
    const answer=await import(S+'prompt_answer.js');
    await answer.sendPromptAnswer(card,1,'Allow','select','');
    const atomicAnswer=!card.isConnected&&!!pane.querySelector('.chat-answer-receipt');
    await frame(); const cardAfter=read();
    const next=document.createElement('div');next.className='chat-bubble assistant';next.textContent='The action is running.';content.appendContent(pane,next);
    const atomicNext=!pane.querySelector('.chat-answer-receipt')&&next.isConnected;
    await frame();window.fetch=fetch;
    const stream=[];
    const {renderMarkdown}=await import(S+'utils.js'), {CHAT_MARKDOWN}=await import(S+'markdown.js');
    for(const pinned of [false,true]){
        window.__qaState.autoScroll=pinned;pane.scrollTop=pinned?pane.scrollHeight:900;input.value='typing throughout';input.focus();await frame();
        anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
        const initial=read(), bubble=document.createElement('div');bubble.className='chat-bubble assistant';content.appendContent(pane,bubble);
        let words='';const measurements=[];
        for(let chunk=0;chunk<12;chunk++){
            words+='Long assistant text with **markdown** and detail. '.repeat(80)+'\\n\\n';
            bubble.innerHTML=renderMarkdown(words,CHAT_MARKDOWN,'chat');
            await new Promise(r=>setTimeout(r,50));
            measurements.push({...read(),gap:pane.scrollHeight-pane.clientHeight-pane.scrollTop});
        }
        stream.push({pinned,initial,measurements});
    }

    const phoneCounts=[];
    if(innerWidth===390){
        Object.assign(row,{board_project:'place-team',board_is_orchestrator:true});
        Object.assign(window.__qaState.currentSession,{board_project:'place-team',board_is_orchestrator:true});
        const phone=await import(S+'phone_teams.js'), asks=await import(S+'operator_asks.js');
        let count=0;
        window.fetch=(url,opts)=>String(url).includes('/operator-asks')?Promise.resolve(new Response(JSON.stringify(Array.from({length:count},(_,i)=>({board:'place-team',kind:'ask',id:500+i,asker:'Dev',text:'Review question '+i,at:new Date().toISOString()}))),{headers:{'content-type':'application/json'}})):fetch(url,opts);
        for(const value of [0,3,0,5]){
            count=value;await asks.refreshOperatorAsks(true);phone.syncPhoneTeams();phone.syncPhoneTeamHeader(window.__qaState.currentSession);await frame();
            phoneCounts.push({count:value,pane:pane.getBoundingClientRect().top,composer:input.getBoundingClientRect().top,header:document.querySelector('#live-session-view .terminal-header').getBoundingClientRect().height,inHeader:!value||document.querySelector('#live-session-view .terminal-header #phone-team-needs')!==null});
        }
        window.fetch=fetch;
    }
    return {before,samples,flashed,movedOnSend,drainCounts,atomicAnswer,atomicNext,cardBefore,cardAfter,stream,phoneCounts,overflow:pane.scrollHeight-pane.clientHeight};
   })()`);
   console.log(JSON.stringify({width,before:result.before,samples:result.samples,drainCounts:result.drainCounts,atomicAnswer:result.atomicAnswer,atomicNext:result.atomicNext}));
   assert.ok(result.before.scroll>0 && result.overflow>900,`${width}: fixture must scroll`);
   assert.equal(result.flashed,false,`${width}: held send never paints a transcript bubble`);
   assert.equal(result.movedOnSend,true,`${width}: own held send takes the reader to bottom`);
   assert.deepEqual(result.drainCounts,[3,3,0],`${width}: held batch clears in one step`);
   assert.ok(result.atomicAnswer&&result.atomicNext,`${width}: prompt and acknowledgement replace in the same frame`);
   assert.equal(result.cardAfter.anchor,result.cardBefore.anchor,`${width}: answered card preserves scrolled reader`);
   for(const sample of result.phoneCounts){
    assert.ok(sample.inHeader,`${width}: Needs-you count belongs to header row`);
    assert.equal(sample.pane,result.phoneCounts[0].pane,`${width}: count does not shift pane`);
    assert.equal(sample.composer,result.phoneCounts[0].composer,`${width}: count does not shift composer`);
    assert.equal(sample.header,result.phoneCounts[0].header,`${width}: count does not grow header`);
   }
   for(const run of result.stream)for(const sample of run.measurements){
    assert.equal(sample.pane,run.initial.pane,`${width}: streaming pane top`);
    assert.equal(sample.composer,run.initial.composer,`${width}: streaming composer top`);
    if(run.pinned)assert.ok(Math.abs(sample.gap)<=1,`${width}: streaming follows at bottom`);
    else assert.equal(sample.anchor,run.initial.anchor,`${width}: streaming leaves scrolled-up anchor`);
    assert.ok(sample.focus,`${width}: streaming keeps composer focus`);
   }
   for(const sample of result.samples){
    assert.equal(sample.pane,result.before.pane,`${width}: pane top`);
    assert.equal(sample.composer,result.before.composer,`${width}: composer top`);
    assert.equal(sample.height,result.before.height,`${width}: queue changes must not resize transcript`);
    assert.equal(sample.anchor,result.before.anchor,`${width}: anchored message`);
    assert.ok(sample.focus && sample.caret===3,`${width}: focus and caret`);
   }
  }
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
