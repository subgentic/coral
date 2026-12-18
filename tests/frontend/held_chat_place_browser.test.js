// #27230: queued bars must not resize the transcript or flash a pending bubble.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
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
    const frame=()=>${framesJs(2)};
    await frame(); window.__qaState.autoScroll=false;pane.scrollTop=900; input.value='draft stays';input.focus();input.setSelectionRange(3,3);await frame();
    let anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
    const read=()=>({pane:pane.getBoundingClientRect().top,height:pane.clientHeight,composer:input.getBoundingClientRect().top,anchor:anchor.getBoundingClientRect().top,scroll:pane.scrollTop,focus:document.activeElement===input,caret:input.selectionStart});
    let before=read(); const samples=[];
    // Drive the real send path; hold its response for two painted frames.
    window.__qaState.currentSession.waiting_for_input=true;
    // Keep the mock server's waiting state consistent with each card scenario;
    // background resolve/list reads must not erase a locally injected question.
    const baseFetch=window.fetch;
    window.__placeWaiting=true;
    window.fetch=async(url,opts)=>{
        const response=await baseFetch(url,opts), path=String(url);
        if(path.includes('/place/chat')){
            const data=await response.clone().json();
            if(window.__placeWaiting)data.prompt_options={question:'Allow this operation?',options:[{n:1,label:'Yes',action:'select'},{n:2,label:'No',action:'select'}]};
            return new Response(JSON.stringify(data),{status:response.status,headers:{'content-type':'application/json'}});
        }
        if(path.split('?')[0]==='/api/sessions/place/resolve'||path.split('?')[0]==='/api/sessions/live'){
            const data=await response.clone().json();
            const update=r=>{if(r.session_id==='place-id')Object.assign(r,{waiting_for_input:window.__placeWaiting,waiting_kind:'permission',waiting_summary:'Allow the test action?'});};
            if(Array.isArray(data))data.forEach(update);else update(data);
            return new Response(JSON.stringify(data),{status:response.status,headers:{'content-type':'application/json'}});
        }
        return response;
    };
    const fetch=window.fetch;
    let release;
    window.fetch=(url,opts)=>String(url).includes('/place/send')?new Promise(r=>{release=()=>r(new Response(JSON.stringify({held:true,held_id:999}),{headers:{'content-type':'application/json'}}));}):fetch(url,opts);
    input.value=Array.from({length:6},(_,i)=>'Held draft line '+i).join(String.fromCharCode(10));input.dispatchEvent(new Event('input',{bubbles:true}));
    const heldDraft=input.value;
    const sending=c.sendCommand();
    for(let i=0;i<100&&!release;i++)await frame();
    if(!release)throw Error('composer did not reach held-send endpoint');
    await frame();
    const slowSamples=[];
    for(let i=0;i<40;i++){
        slowSamples.push({gap:pane.scrollHeight-pane.clientHeight-pane.scrollTop,following:window.__qaState.autoScroll,draft:input.value});
        await new Promise(r=>setTimeout(r,50));
    }
    const flashed=!!pane.querySelector('.pending-sending'); let movedOnSend=false;
    release();await sending;await frame();movedOnSend=Math.abs(pane.scrollHeight-pane.clientHeight-pane.scrollTop)<=1&&window.__qaState.autoScroll;
    h.syncQueuedFromRow({session_id:'place-id',held_messages:null});
    window.fetch=fetch; input.value='draft stays';input.focus();input.setSelectionRange(3,3);
    // Queue changes preserve a reader's place; the earlier send deliberately enabled following.
    window.__qaState.autoScroll=false;pane.scrollTop=900;
    await frame(); anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40); before=read();

    for(let id=1;id<=3;id++){h.noteHeld('place-id',id,'held note '+id,100+id);await frame();samples.push(read());}
    const drainCounts=[];
    for(let id=1;id<=3;id++){h.noteDone('place-id',id,'sent');await frame();samples.push(read());drainCounts.push(document.querySelectorAll('.composer-queued-item').length);}
    const cardModule=await import(S+'needs_input_card.js'), content=await import(S+'chat_content.js');
    let row=window.__qaState.liveSessions.find(s=>s.session_id==='place-id');
    Object.assign(row,{waiting_for_input:true,waiting_summary:'Allow the test action?'});
    cardModule.syncNeedsInputCard(pane,window.__qaState.currentSession);
    const card=pane.querySelector('.chat-needs-input'); if(!card)throw Error('prompt card missing');card._wantsKeyboard=false;
    await frame();window.__qaState.autoScroll=false;pane.scrollTop=900;input.focus();await frame();
    anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
    const cardBefore=read();
    window.fetch=(url,opts)=>String(url).includes('/answer-prompt')?Promise.resolve().then(()=>{window.__placeWaiting=false;row.waiting_for_input=false;window.__qaState.currentSession.waiting_for_input=false;return new Response('{}',{headers:{'content-type':'application/json'}});}):fetch(url,opts);
    const answer=await import(S+'prompt_answer.js');
    await answer.sendPromptAnswer(card,1,'Allow','select','');
    const atomicAnswer=!card.isConnected&&!!pane.querySelector('.chat-answer-receipt');
    await frame(); const cardAfter=read();
    const next=document.createElement('div');next.className='chat-bubble assistant';next.textContent='The action is running.';content.appendContent(pane,next);
    const atomicNext=!pane.querySelector('.chat-answer-receipt')&&next.isConnected;
    await frame();window.fetch=fetch;
    const clickCards=[];
    const header=await import(S+'session_header_updates.js');
    for(const pinned of [false,true]){
        window.__placeWaiting=true;
        row=window.__qaState.liveSessions.find(s=>s.session_id==='place-id');
        Object.assign(row,{waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Allow the test action?'});
        Object.assign(window.__qaState.currentSession,{waiting_for_input:true,waiting_kind:'permission'});
        cardModule.setPrompt('place-id',{question:'Allow this operation?',options:[{n:1,label:'Yes',action:'select'},{n:2,label:'No',action:'select'}]});
        cardModule.syncNeedsInputCard(pane,window.__qaState.currentSession);header.updateWaitingIndicator(row);await frame();
        const permission=pane.querySelector('.chat-needs-input'), yes=permission?.querySelector('.cni-answer[data-n="1"]');
        if(!yes)throw Error('actual Yes permission control missing');permission._wantsKeyboard=false;
        yes.focus({preventScroll:true});window.__qaState.autoScroll=pinned;pane.scrollTop=pinned?pane.scrollHeight:900;await frame();
        anchor=[...pane.children].find(r=>r.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+40);
        const initial=read(), timeline=[];let answered=false;
        window.fetch=(url,opts)=>String(url).includes('/answer-prompt')?new Promise(resolve=>setTimeout(()=>{
            window.__placeWaiting=false;row.waiting_for_input=false;window.__qaState.currentSession.waiting_for_input=false;answered=true;
            setTimeout(()=>header.updateWaitingIndicator(row),40);
            resolve(new Response('{}',{headers:{'content-type':'application/json'}}));
        },30)):fetch(url,opts);
        yes.click();
        for(let i=0;i<24;i++){await frame();timeline.push({...read(),gap:pane.scrollHeight-pane.clientHeight-pane.scrollTop});}
        clickCards.push({pinned,initial,timeline,answered,removed:!permission.isConnected});window.fetch=fetch;
    }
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
            measurements.push({...read(),gap:pane.scrollHeight-pane.clientHeight-pane.scrollTop,tall:bubble.offsetHeight>pane.clientHeight,top:bubble.getBoundingClientRect().top-pane.getBoundingClientRect().top});
        }
        stream.push({pinned,initial,measurements});
    }

    // A refusal restores a tall draft after the provisional row goes away (#27438).
    input.value=Array.from({length:18},(_,i)=>'Draft line '+i).join(String.fromCharCode(10));input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();await frame();
    const refusedText=input.value, refusedBefore=input.offsetHeight;let refuse;
    window.fetch=(url,opts)=>String(url).includes('/place/send')?new Promise(r=>{refuse=()=>r(new Response(JSON.stringify({code:'agent_busy',not_sent:true,error:'Other messages to this agent are still being sent: yours was not sent. Try again in a moment.'}),{status:409,headers:{'content-type':'application/json'}}));}):fetch(url,opts);
    const refusing=c.sendCommand();for(let i=0;i<100&&!refuse;i++)await frame();
    if(!refuse)throw Error('refused send did not reach endpoint');await frame();
    const whileRefusing={...read(),text:input.value,bubble:!!pane.querySelector('.pending-sending')};
    refuse();await refusing;await frame();window.fetch=fetch;
    const afterRefusal={boxHeight:input.offsetHeight,text:input.value,bubble:!!pane.querySelector('.pending-sending')};
    const RealWS=window.WebSocket;
    window.disconnectTerminalWs();
    let socket;
    class FakeWS {
        static OPEN=1;static CONNECTING=0;static CLOSING=2;static CLOSED=3;
        constructor(url){this.url=String(url);this.readyState=1;socket=this;this.frames=[];}
        send(raw){
            const frame=JSON.parse(raw);
            if(frame.type==='composer_send')this.draftAtSend=input.value;
            this.frames.push(frame);
        }
        close(){this.readyState=3;}
    }
    window.WebSocket=FakeWS;window.connectTerminalWs('place','claude','place-id','local');
    const wsChecks=[];
    for(const outcome of ['refused','held','ack']){
        input.value='Socket draft '+outcome;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();await frame();
        const text=input.value, start=socket.frames.length;
        const promise=c.sendCommand();let sent;
        for(let i=0;i<100&&!sent;i++){await frame();sent=socket.frames.slice(start).find(f=>f.type==='composer_send');}
        if(!sent)throw Error('no composer socket frame');
        if(socket.draftAtSend!==text)throw Error('composer cleared before socket dispatch');
        const provisional=input.value===''&&!!pane.querySelector('.pending-sending');
        const reply=type=>socket.onmessage({data:JSON.stringify({type,id:sent.id,session_id:'place-id',sessionId:'place-id',held_id:700+sent.id,heldId:700+sent.id,error:'Other messages are still being sent.',code:'agent_busy',not_sent:true})});
        reply(outcome==='refused'?'terminal_input_failed':outcome==='held'?'terminal_input_held':'terminal_input_ack');
        const timely=await Promise.race([promise.then(()=>true),new Promise(r=>setTimeout(()=>r(false),1000))]);
        if(!timely)throw Error('socket '+outcome+' was not settled by its frame');await frame();
        const settled=outcome==='refused'?input.value===text:input.value==='';
        if(outcome==='held')reply('terminal_input_ack');
        wsChecks.push({outcome,provisional,settled:settled&&!pane.querySelector('.pending-sending')});
    }
    window.disconnectTerminalWs();window.WebSocket=RealWS;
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
    return {before,samples,heldDraft,slowSamples,flashed,movedOnSend,drainCounts,atomicAnswer,atomicNext,cardBefore,cardAfter,clickCards,stream,phoneCounts,refusedText,refusedBefore,whileRefusing,afterRefusal,wsChecks,overflow:pane.scrollHeight-pane.clientHeight};
   })()`);
   console.log(JSON.stringify({width,before:result.before,samples:result.samples,drainCounts:result.drainCounts,atomicAnswer:result.atomicAnswer,atomicNext:result.atomicNext,slowStart:result.slowSamples.slice(0,3)}));
   assert.ok(result.before.scroll>0 && result.overflow>900,`${width}: fixture must scroll`);
   for(const sample of result.slowSamples)assert.ok(Math.abs(sample.gap)<=1&&sample.following&&sample.draft===result.heldDraft,`${width}: Send pins immediately throughout slow acceptance without clearing draft`);
   assert.equal(result.flashed,false,`${width}: held send never paints a transcript bubble`);
   assert.equal(result.movedOnSend,true,`${width}: own held send takes the reader to bottom`);
   assert.deepEqual(result.drainCounts,[3,3,0],`${width}: held batch clears in one step`);
   assert.ok(result.atomicAnswer&&result.atomicNext,`${width}: prompt and acknowledgement replace in the same frame`);
   assert.equal(result.cardAfter.anchor,result.cardBefore.anchor,`${width}: answered card preserves scrolled reader`);
   assert.equal(result.whileRefusing.text,'',`${width}: composer clears while sending`);
   assert.equal(result.afterRefusal.boxHeight,result.refusedBefore,`${width}: restoring the draft restores composer height`);
   assert.equal(result.whileRefusing.bubble,true,`${width}: provisional bubble before refusal`);
   assert.equal(result.afterRefusal.bubble,false,`${width}: refused bubble disappears`);
   assert.equal(result.afterRefusal.text,result.refusedText,`${width}: refused draft remains`);
   for(const check of result.wsChecks)assert.ok(check.provisional&&check.settled,`${width}: socket ${check.outcome} settles provisional bubble and draft`);
   for(const sample of result.phoneCounts){
    assert.ok(sample.inHeader,`${width}: Needs-you count belongs to header row`);
    assert.equal(sample.pane,result.phoneCounts[0].pane,`${width}: count does not shift pane`);
    assert.equal(sample.composer,result.phoneCounts[0].composer,`${width}: count does not shift composer`);
    assert.equal(sample.header,result.phoneCounts[0].header,`${width}: count does not grow header`);
   }
   for(const run of result.clickCards){
    assert.ok(run.answered&&run.removed,`${width}: Yes action completed`);
    for(const sample of run.timeline){
     assert.equal(sample.composer,run.initial.composer,`${width}: no transient composer jump after Yes`);
     assert.equal(sample.pane,run.initial.pane,`${width}: Yes keeps pane top`);
     if(!run.pinned)assert.equal(sample.anchor,run.initial.anchor,`${width}: Yes keeps scrolled-up anchor`);
     else assert.ok(Math.abs(sample.gap)<=1,`${width}: Yes keeps bottom pinned`);
    }
   }
   for(const run of result.stream)for(const sample of run.measurements){
    assert.equal(sample.pane,run.initial.pane,`${width}: streaming pane top`);
    assert.equal(sample.composer,run.initial.composer,`${width}: streaming composer top`);
    if(run.pinned&&sample.tall)assert.ok(Math.abs(sample.top)<=1,`${width}: a streaming reply taller than the pane stops at its first line (task #27265)`);
    else if(run.pinned)assert.ok(Math.abs(sample.gap)<=1,`${width}: streaming follows at bottom`);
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
