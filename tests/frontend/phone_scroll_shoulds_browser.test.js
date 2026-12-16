// Task #26994: phone scroll anchors stay under the reader at 390px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BOARD = 'scroll-26994-' + Date.now().toString(36);
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
        await Emulation.setTouchEmulationEnabled({enabled:true});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`window.__m.add('scroll-reader', 'Anchor', 40, {sleeping:false,session_id:'scroll-reader-id'}); true`);
        await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'scroll-reader')`, 'seeded agent');
        await ev(`window.selectLiveSession('scroll-reader','claude','scroll-reader-id','local'); true`);
        await waitFor(`document.querySelector('#live-history-messages .chat-bubble:last-child')?.textContent.includes('Anchor39')`, 'full chat');
        await ev(`document.getElementById('command-input').value = 'draft'; true`);
        await waitFor(`!!document.getElementById('live-history-messages')._keepGap`, 'chat resize observer');
        await ev(`(() => { const s = document.getElementById('live-history-messages'); s.style.overflowAnchor = 'none'; s.scrollTop = s.scrollHeight / 2; return true; })()`);
        await ev(`window.__draftResize = null; window.__draftObserver = new ResizeObserver(() => { if(window.__anchorBubble) window.__draftResize = {h:document.getElementById('command-input').offsetHeight,y:window.__anchorBubble.getBoundingClientRect().top}; }); window.__draftObserver.observe(document.getElementById('command-input')); true`);
        await ev(framesJs(3)); // settle the scroll event and initial ResizeObserver deliveries before changing the draft
        const before = await ev(`(() => { const s = document.getElementById('live-history-messages'); const r = s.getBoundingClientRect(); window.__anchorBubble = [...s.querySelectorAll('.chat-bubble')].find(b => b.getBoundingClientRect().top >= r.top + 20); return {y:window.__anchorBubble.getBoundingClientRect().top, h:document.getElementById('command-input').offsetHeight}; })()`);
        await ev(`document.getElementById('command-input').value = ${JSON.stringify('one\ntwo\nthree\nfour\nfive\nsix')}; true`);
        await waitFor(`document.getElementById('command-input').offsetHeight > ${before.h}`, 'draft grows');
        // ResizeObserver runs after layout. Its recorded pane height identifies the settled pass.
        await waitFor(`window.__draftResize?.h > ${before.h}`, 'draft resize observer settled');
        assert.ok(await ev(`Math.abs(window.__draftResize.y - ${before.y}) < 2`), 'reading anchor survives a growing draft: ' + JSON.stringify(await ev(`window.__draftResize`))); 
        assert.ok(await ev(`document.getElementById('live-history-messages').scrollTop > 0`), 'reader stays scrolled back');
        await ev(`fetch('/api/board/${BOARD}/subscribe', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Boss',job_title:'Orchestrator'})}).then(r=>r.status)`);
        await ev(`(async () => { for(let i=0;i<35;i++) await fetch('/api/board/${BOARD}/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Boss',content:'Reading row '+i+' with enough words to wrap onto several lines on this phone.'})}); localStorage.setItem('coral.board.view','chat'); await window.openTeamPage('${BOARD}',{tab:'messages'}); return true; })()`);
        await waitFor(`document.querySelectorAll('#mb-messages .mb-message').length >= 30`, 'long Board');
        await ev(`document.getElementById('mb-messages').style.overflowAnchor='none'; document.getElementById('mb-messages').scrollTop=500; true`);
        await ev(framesJs(3));
        const boardY = await ev(`(() => { const s=document.getElementById('mb-messages'), r=s.getBoundingClientRect(); window.__boardAnchor=[...s.querySelectorAll('.mb-message')].find(m=>m.getBoundingClientRect().top>=r.top+15); return window.__boardAnchor.getBoundingClientRect().top; })()`);
        await Emulation.setDeviceMetricsOverride({width:390,height:508,deviceScaleFactor:1,mobile:true});
        await ev(`document.getElementById('mb-post-input').focus(); true`);
        await ev(framesJs(3));
        const keyboardY = await ev(`window.__boardAnchor.getBoundingClientRect().top`);
        assert.ok(Math.abs(keyboardY-boardY)<2, 'Board keyboard keeps the reading anchor: '+JSON.stringify({before:boardY,after:keyboardY}));
        await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
        // a Board read at scrollTop 500 is there again after a switch to Tasks and back (task #27137: the hidden list measured its top as 0 and came back 223 px off)
        await ev(`document.activeElement?.blur(); true`); await ev(framesJs(3));
        await ev(`document.getElementById('mb-messages').scrollTop=500; true`); await ev(framesJs(3));
        const readAt = await ev(`document.getElementById('mb-messages').scrollTop`);
        await ev(`window.openTeamPage('${BOARD}',{tab:'tasks'}).then(()=>true)`); await ev(framesJs(3));
        await waitFor(`!document.getElementById('mb-messages')?.clientHeight`, 'Tasks hides the Board');
        await ev(`window.openTeamPage('${BOARD}',{tab:'messages'}).then(()=>true)`);
        await waitFor(`document.getElementById('mb-messages')?.clientHeight > 0`, 'the Board again'); await ev(framesJs(4));
        const backAt = await ev(`document.getElementById('mb-messages').scrollTop`);
        assert.ok(Math.abs(backAt-readAt)<2, 'Board back from Tasks is where it was read: '+JSON.stringify({readAt,backAt}));
        await ev(`(async () => { const root=window.__coralStatic||'/static/'; await (await import(root+'vendor_loader.js')).loadXterm();
            const host=document.createElement('div'); host.id='flick-terminal'; host.style.cssText='position:fixed;inset:0;background:black;z-index:99999'; document.body.append(host);
            const t=new window.Terminal({cols:35,rows:30,scrollback:500}); t.open(host); window.__flickTerm=t;
            await new Promise(resolve=>t.write(Array.from({length:300},(_,i)=>'Line '+i+'\\r\\n').join(''),resolve));
            window.__stopFlick=(await import(root+'terminal_keep_bottom.js')).keepBottom(t); t.element.dispatchEvent(new WheelEvent('wheel')); t.scrollToLine(150); return true; })()`);
        await ev(framesJs(4));
        let inputTime=Date.now()/1000;
        const touch = async (type,y,x=180) => client.send('Input.dispatchTouchEvent',{type,timestamp:(inputTime+=0.016),touchPoints:type==='touchEnd'?[]:[{x,y,radiusX:2,radiusY:2,force:1}]});
        await Emulation.setEmulatedMedia({features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        const initial=await ev(`window.__flickTerm.element.querySelector('.xterm-viewport').scrollTop`);
        await touch('touchStart',350);
        for(const y of [320,290,260,230]) { await ev(framesJs(1)); await touch('touchMove',y); }
        await touch('touchEnd');
        const released = await ev(`window.__flickTerm.element.querySelector('.xterm-viewport').scrollTop`);
        assert.ok(released>initial+40,'gesture scrolls the real terminal viewport: '+JSON.stringify({initial,released,geometry:await ev(`({term:window.__flickTerm.element.getBoundingClientRect().toJSON(),hit:document.elementFromPoint(180,350)?.outerHTML.slice(0,180),viewport:window.__flickTerm.element.querySelector('.xterm-viewport').getBoundingClientRect().toJSON()})`)}));
        await ev(framesJs(12));
        const coasted = await ev(`window.__flickTerm.element.querySelector('.xterm-viewport').scrollTop`);
        assert.ok(coasted>released+20,'terminal continues after a flick: '+JSON.stringify({released,coasted}));
        await touch('touchStart',230); await ev(framesJs(2));
        const stopped=await ev(`window.__flickTerm.element.querySelector('.xterm-viewport').scrollTop`);
        await ev(framesJs(8));
        assert.equal(await ev(`window.__flickTerm.element.querySelector('.xterm-viewport').scrollTop`),stopped,'new touch stops momentum');
        await touch('touchEnd');
        // jump to latest or Send in the coast wins: the next momentum frame does not take the view back up (task #27137)
        await ev(`(() => { const b=document.createElement('button'); b.id='flick-latest'; b.textContent='Latest'; b.style.cssText='position:fixed;left:150px;top:760px;width:80px;height:44px;z-index:100000'; b.addEventListener('click',()=>{ window.__latest=(window.__latest||0)+1; window.__flickTerm.scrollToBottom(); });
            const box=document.createElement('textarea'); box.id='flick-send'; box.style.cssText='position:fixed;left:10px;top:700px;width:100px;height:40px;z-index:100000'; box.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); window.__sent=(window.__sent||0)+1; window.__flickTerm.scrollToBottom(); } }); document.body.append(b,box); return true; })()`);
        const vpEnd = `(() => { const v=window.__flickTerm.element.querySelector('.xterm-viewport'); return v.scrollHeight-v.clientHeight-v.scrollTop; })()`;
        const flickUp = async () => { await ev(`window.__flickTerm.scrollToLine(150); true`); await ev(framesJs(3)); await touch('touchStart',230); for(const y of [260,290,320,350]) { await ev(framesJs(1)); await touch('touchMove',y); } await touch('touchEnd'); await ev(framesJs(1)); };
        for (const how of ['jump to latest','Send']) {
            await flickUp();
            if (how==='Send') { await ev(`document.getElementById('flick-send').focus(); true`); assert.equal(await ev(`document.activeElement?.id||document.activeElement?.className`),'flick-send','the message box has the keyboard'); await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); }
            else { const n=await ev(`window.__latest||0`); await touch('touchStart',782,190); await touch('touchEnd'); await ev(framesJs(1)); if (await ev(`(window.__latest||0)===${n}`)) await ev(`document.getElementById('flick-latest').click(); true`); }
            await ev(framesJs(12));
            if (how==='Send') assert.equal(await ev(`window.__sent||0`),1,'Enter sent');
            assert.ok(await ev(vpEnd)<2, how+' during a flick\u2019s coast leaves the terminal at its end: '+await ev(vpEnd)+' px above it');
        }
        await ev(`document.getElementById('flick-latest').remove(); document.getElementById('flick-send').remove(); true`);
        await ev(`window.__stopFlick(); window.__flickTerm.dispose(); document.getElementById('flick-terminal').remove(); true`);
        // Phone reading anchors coexist with the older bottom-pin contract, at both widths.
        for (const width of [390,1280]) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
            await ev(`import((window.__coralStatic||'/static/')+'keep_gap.js').then(m=>{
                const wrap=document.createElement('div'); wrap.id='kg-check'; wrap.style.cssText='position:fixed;inset:0 auto auto 0;width:300px;height:400px;display:flex;flex-direction:column;z-index:99999';
                const sc=document.createElement('div'); sc.style.cssText='flex:1;min-height:0;overflow:auto;overflow-anchor:none'; sc.innerHTML='<div style="height:2000px"></div>';
                const box=document.createElement('textarea'); box.style.cssText='height:120px;flex:none;box-sizing:border-box'; wrap.append(sc,box); document.body.append(wrap); window.__kg={sc,box}; m.keepGap(sc,box); sc.scrollTop=sc.scrollHeight; return true; })`);
            await ev(framesJs(3));
            await ev(`window.__kg.box.style.height='40px'; void window.__kg.sc.scrollTop; window.__kg.sc.dispatchEvent(new Event('scroll')); true`); await ev(framesJs(4));
            assert.ok(await ev(`Math.abs(window.__kg.sc.scrollHeight-window.__kg.sc.scrollTop-window.__kg.sc.clientHeight)<2`),width+' bottom pin survives box shrink');
            await ev(`window.__kg.box.style.height='120px'; true`); await ev(framesJs(4));
            assert.ok(await ev(`Math.abs(window.__kg.sc.scrollHeight-window.__kg.sc.scrollTop-window.__kg.sc.clientHeight)<2`),width+' bottom pin survives box growth');
            await ev(`window.__kg.sc.scrollTop=600; true`); await ev(framesJs(3));
            const point=await ev(`window.__kg.sc.scrollTop+(${width}===390?0:window.__kg.sc.clientHeight)`);
            await ev(`window.__kg.box.style.height='200px'; true`); await ev(framesJs(4));
            assert.ok(Math.abs(await ev(`window.__kg.sc.scrollTop+(${width}===390?0:window.__kg.sc.clientHeight)`)-point)<2,width+' preserves reading point');
            await ev(`window.__kg.box.style.height='40px'; window.__kg.sc.scrollTop=window.__kg.sc.scrollHeight; window.__kg.sc.dispatchEvent(new Event('scroll')); true`); await ev(framesJs(4));
            assert.ok(await ev(`Math.abs(window.__kg.sc.scrollHeight-window.__kg.sc.scrollTop-window.__kg.sc.clientHeight)<2`),width+' Send returns to bottom');
            await ev(`window.__kg.sc._keepGap.disconnect(); document.getElementById('kg-check').remove(); true`);
        }
        console.log('PASS phone scroll SHOULDs at 390 and bottom-pin contracts at 390/1280');
    } finally { await removeBoards(ev,[BOARD]); await client.close(); }
})().catch(e => {console.error(e);process.exit(1);});
