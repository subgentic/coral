// #27130: reading older messages must not turn quiet background updates into long tasks.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { BASE } = require('./test_base');
(async () => {
    const {client, Page, Emulation, ev, waitFor} = await connect();
    const board = 'idle-chat-'+Date.now().toString(36);
    const failures = [];
    try {
        await Page.enable();
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await coralReady(ev);
        assert.equal(await ev(`fetch('/api/board/${board}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'idle-reader',job_title:'Reader'})}).then(r=>r.status)`),200);
        await Page.addScriptToEvaluateOnNewDocument({source:`(() => {
            localStorage.setItem('coral.board.view','chat');
            const all = Array.from({length:101}, (_,i)=>({id:i+1,subscriber_id:'writer-'+(i%4),job_title:'Writer '+(i%4),content:'Post '+i+' '+ 'A sample line of chat history. '.repeat(6),created_at:new Date(Date.now()-(200-i)*60000).toISOString()}));
            const real = window.fetch;
            window.fetch = (u,o) => {
                const url = new URL(String(u),location.href);
                if (url.pathname === '/api/board/${board}/glossary') return Promise.resolve(Response.json({words:[{id:1,term:'history',meaning:'Earlier messages'}]}));
                if (url.pathname !== '/api/board/${board}/messages/all') return real(u,o);
                const q=url.searchParams, limit=Number(q.get('limit'))||50;
                const messages=q.has('after_id') ? all.filter(m=>m.id>Number(q.get('after_id'))).slice(0,limit) : all.filter(m=>!q.has('before_id')||m.id<Number(q.get('before_id'))).slice(-limit);
                return Promise.resolve(Response.json({messages,total:all.length,before_count:messages.length?messages[0].id-1:0}));
            };
        })()`});
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:width===390?844:800,deviceScaleFactor:1,mobile:width===390});
            await Emulation.setTouchEmulationEnabled({enabled:width===390});
            await Page.navigate({url:BASE+'/board/'+board}); await Page.loadEventFired(); await coralReady(ev);
            await waitFor(`window.__coral?.boardCounts?.().shown===50 && document.querySelector('#mb-messages').scrollTop>100`, 'latest page',15000);
            for (const n of [100,101]) {
                await ev(`document.querySelector('#mb-messages').scrollTop=0`);
                await waitFor(`window.__coral.boardCounts().shown===${n}`, 'loaded '+n,15000);
            }
            await ev(`(() => {const box=document.querySelector('#mb-messages'); box.scrollTop=box.scrollHeight/2;return true;})()`);
            await client.Network.enable();
            await client.Network.emulateNetworkConditions({offline:false,latency:80,downloadThroughput:-1,uploadThroughput:-1});
            await Emulation.setCPUThrottlingRate({rate:4});
            await waitFor(`document.querySelector('#mb-messages .mb-message .glossary-word')`, 'glossary marks');
            await ev(framesJs(3));
            // Observe real idle traffic separately from the repeatable server-list updates below.
            const result = await ev(`new Promise(resolve => {
                const box = document.querySelector('#mb-messages');
                const rows = [...box.querySelectorAll('.mb-message')];
                const y = box.getBoundingClientRect().top + 50;
                const row = rows.find(r => r.getBoundingClientRect().bottom > y);
                const top = row.getBoundingClientRect().top, start = performance.now(), tasks = [];
                const collect = entries => {
                    for (const t of entries) if (t.startTime >= start) tasks.push(Math.round(t.duration));
                };
                const observer = new PerformanceObserver(list => collect(list.getEntries()));
                observer.observe({type:'longtask'});
                setTimeout(() => { // sleep-ok: measure 30 seconds of idle Board Chat
                    collect(observer.takeRecords());
                    observer.disconnect();
                    resolve({rows: rows.length, kept: rows.every(r => r.isConnected),
                        shift: Math.round(row.getBoundingClientRect().top - top), tasks});
                }, 30000);
            })`);
            // A quiet websocket can omit unchanged frames. Replay the same notification
            // to check the glossary path even on a server with no active agents.
            const refresh = await ev(`(async () => {
                const box = document.querySelector('#mb-messages');
                const marks = [...box.querySelectorAll('.glossary-word')];
                const rects = Element.prototype.getClientRects;
                let reads = 0;
                Element.prototype.getClientRects = function() {
                    if (this.closest('.mb-message')) reads++;
                    return rects.call(this);
                };
                const times = [];
                try {
                    for (let i = 0; i < 5; i++) {
                        const start = performance.now();
                        document.dispatchEvent(new Event('coral:servers-updated'));
                        await new Promise(r => setTimeout(r, 0)); // sleep-ok: include the cached glossary read's microtasks
                        times.push(Math.round(performance.now()-start));
                    }
                    return {reads, times, kept: marks.length > 0 && marks.every(m => m.isConnected)};
                } finally { Element.prototype.getClientRects = rects; }
            })()`);
            console.log('IDLE '+width+' '+JSON.stringify({result, refresh}));
            await Emulation.setCPUThrottlingRate({rate:1});
            await client.Network.emulateNetworkConditions({offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
            if (result.rows < 100 || !result.kept || Math.abs(result.shift) > 1 || result.tasks.some(t => t > 200) ||
                refresh.reads || !refresh.kept) failures.push({width, result, refresh});
        }
        assert.deepEqual(failures,[]);
    } finally { await removeBoards(ev,[board]).catch(()=>{}); await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
