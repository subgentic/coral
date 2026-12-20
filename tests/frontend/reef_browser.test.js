// Reef fixtures use the Backend Dev's #22935 contract. No real agent is woken or mutated.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
(async () => {
  const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
  const stub = `(()=>{const real=fetch,now=Date.now(),members=[{name:'Orchestrator',role:'Orchestrator',state:'working',context_pct:12},{name:'Builder',role:'Frontend Dev',state:'idle',context_pct:20,state_at_from:{state:'unknown'}},{name:'Watcher',role:'QA Engineer',state:'waiting',state_at_from:{state:'waiting'}},{name:'Sleeper',role:'Developer',state:'asleep'},...Array.from({length:9},(_,i)=>({name:'Reef agent '+i,role:'Developer',state:i===2?'working':'idle'}))];window.__reefPoll=0;window.__reefFrom=[];window.fetch=(u,o)=>{const p=new URL(String(u),location.href);const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));if(p.pathname==='/api/board/projects'&&location.pathname.includes('/reef/'))return json(['reef-test']);if(p.pathname==='/api/board/reef-test/reef/now')return json({board:'reef-test',now:new Date(now).toISOString(),members});if(p.pathname==='/api/board/reef-test/reef'){window.__reefPoll++;window.__reefFrom.push(p.searchParams.get('from'));const from=Date.parse(p.searchParams.get('from')),live=Date.now()-from<10000;return json({board:'reef-test',from:new Date(from).toISOString(),to:p.searchParams.get('to'),now:new Date().toISOString(),members,truncated:false,events:live?[{id:'wait',t:new Date().toISOString(),kind:'agent.waiting',agent:'Builder'},{id:'new',t:new Date().toISOString(),kind:'agent.launched',agent:'New worker'}]:[{id:'start',t:new Date(from+60000).toISOString(),kind:'agent.working',agent:'Builder'},{id:'sleep',t:new Date(from+120000).toISOString(),kind:'agent.slept',agent:'Builder'},{id:'post',t:new Date(from+180000).toISOString(),kind:'post',agent:'Builder',body:'SECRET MESSAGE MUST NEVER APPEAR'},...Array.from({length:10},(_,i)=>({id:'task'+i,t:new Date(from+100000).toISOString(),kind:'task.added',task:{id:100+i}})),...Array.from({length:6},(_,i)=>({id:'done'+i,t:new Date(from+110000).toISOString(),kind:'task.completed',agent:'Builder',task:{id:100+i}}))]});}return real(u,o);};})();`;
  // Observe the scheduler in the isolated frame, including visibility changes.
  const trace = `(()=>{
 if(!location.pathname.includes('/reef/'))return;
 // Count paints of the visible tank only. The iframe can schedule unrelated callbacks.
 const proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
 window.__reefFrames=0;
 proto.drawImage=function(...args){
 if(this.canvas.id==='tank'){
   const [image,x,y,w,h]=args;
   if(image.width===this.canvas.width && ++window.__planes===1) window.__view={fish:[],chips:[],fonts:[]};
   if(image.width===this.canvas.width && window.__planes===4){
     window.__view.rim=window.__view.fish.length;
     window.__planes=0;
   }
   // The manta uses the same mesh buffer but is wider than the agent sprites.
   if(image.width===280 && w<(this.canvas.width===390?180:375))
     window.__view.fish.push({x:x+w/2,y:y+h/2,w,alpha:this.globalAlpha,facing:this.getTransform().a});
   if(this.canvas.isConnected) window.__reefFrames++;
 }
 return draw.apply(this,args)
 };
 window.__planes=0;
 const rect=proto.roundRect,fill=proto.fillText;
 proto.roundRect=function(x,y,w,h,...rest){
   if(this.canvas.id==='tank') window.__view.chips.push({x,y,w,h});
   return rect.call(this,x,y,w,h,...rest);
 };
 proto.fillText=function(...args){
   if(this.canvas.id==='tank' && window.__view.chips.length) window.__view.chips.at(-1).text=args[0];
   if(this.canvas.id==='tank') window.__view.fonts.push(parseFloat(this.font.match(/[0-9.]+px/)[0])*this.canvas.clientWidth/this.canvas.width);
   return fill.apply(this,args);
 };
 const cancel=window.cancelAnimationFrame.bind(window); // raf-ok: record cancellation by the page under test
 window.__cancelled=0;
 window.cancelAnimationFrame=id=>{if(id)window.__cancelled++;cancel(id)}; // raf-ok: count cancellations without scheduling any waits
 window.__setHidden=hidden=>{
 Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
 document.dispatchEvent(new Event('visibilitychange'));
 };
 })();`;
  function checkDepth({ fish, chips, fonts, rim }, width) {
    assert.equal(fish.length, 12, 'all agents visible');
    assert.ok(
      new Set(fish.map((f) => Math.round(f.alpha * 10))).size >= 3,
      'at least three depths by water haze',
    );
    assert.ok(new Set(fish.map((f) => Math.round(f.y / 10))).size >= 7, 'spread vertically');
    assert.ok(fish.at(-1).w > fish[0].w * 1.4, 'nearer agents look larger');
    assert.ok(
      fish.every((f, i) => !i || (f.alpha >= fish[i - 1].alpha && f.w >= fish[i - 1].w)),
      'ordered from small and hazy to large and clear',
    );
    assert.ok(rim > 0 && rim < fish.length, 'foreground coral splits far and near agents');
    assert.equal(chips.length, fish.length);
    assert.equal(fonts.length, fish.length);
    assert.ok(
      fonts.every((size) => size >= 11),
      'legible in CSS pixels',
    );
    checkChips(chips, width);
  }
  function checkChips(chips, width) {
    for (const [i, a] of chips.entries()) {
      assert.ok(
        a.x >= 0 && a.x + a.w <= width && a.y >= 0 && a.y + a.h <= (width === 390 ? 650 : 676),
        'chip in bounds',
      );
      for (const b of chips.slice(0, i))
        assert.ok(
          a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
          'chips do not overlap',
        );
    }
  }
  const D = "(document.querySelector('#reef-view iframe')?.contentDocument)";
  const W = "(document.querySelector('#reef-view iframe')?.contentWindow)";
  try {
    await Page.enable();
    await Emulation.setTimezoneOverride({ timezoneId: 'America/Los_Angeles' });
    await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    await Page.addScriptToEvaluateOnNewDocument({ source: stub });
    await Page.addScriptToEvaluateOnNewDocument({ source: trace });
    for (const [width, theme] of [
      [1280, 'dark'],
      [1280, 'light'],
      [390, 'dark'],
      [390, 'light'],
    ]) {
      await Emulation.setDeviceMetricsOverride({
        width,
        height: 844,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      await Page.navigate({ url: BASE + '/#/reef' });
      await Page.loadEventFired();
      await install();
      await coralReady(ev, 'startup', 'liveList', 'settings');
      await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};true`);
      await waitFor(
        `!!${D}?.querySelector('[data-agent-name="Builder"]')`,
        `${width}: Reef snapshot loaded`,
        8000,
      );
      assert.equal(
        await ev(
          `${D}.getElementById('play').hidden&&${D}.getElementById('window-control').hidden&&${D}.getElementById('speed-control').hidden`,
        ),
        true,
        'Live hides playback controls',
      );
      assert.equal(
        await ev(`${D}.querySelector('[data-agent-name="Builder"]').dataset.rolePattern`),
        'Builder',
        'Frontend Dev uses builder pattern',
      );
      assert.equal(await ev(`${D}.querySelector('#tank').width`), width, 'responsive canvas');
      assert.ok(
        await ev(
          `${W}.__view.chips.every(c=>!c.text.startsWith('Sleeper')) && ${D}.getElementById('pages').hidden`,
        ),
        'sleeping agents draw no fish and consume no page slots',
      );
      checkDepth(await ev(`${W}.__view`), width);
      assert.equal(
        await ev(`${D}.documentElement.scrollWidth<=${D}.documentElement.clientWidth`),
        true,
        'no horizontal scrolling',
      );
      assert.equal(
        await ev(
          `[...${D}.querySelectorAll('button,select:not(.team-picker-native),input,summary')].every(el=>{const b=el.getBoundingClientRect();return !b.width||b.width>=44&&b.height>=44})`,
        ),
        true,
        '44px controls',
      );
      assert.equal(await ev(`${D}.querySelector('[data-agent-name="Builder"]').dataset.state`), 'idle');
      const initialPaint = await ev(`${W}.__reefFrames`);
      await waitFor(`${W}.__reefFrames>${initialPaint}`, 'visible tank animates', 5000);
      if (width === 390 && theme === 'dark') {
        const frozen = await ev(
          `(()=>{const w=${W};w.__cancelled=0;w.__setHidden(true);return w.__reefFrames})()`,
        );
        assert.ok(
          await ev(`${D}.hidden && ${W}.__cancelled>0`),
          'visibility handler cancelled a scheduled frame',
        );
        await ev(framesJs(8, 1000));
        assert.equal(await ev(`${W}.__reefFrames`), frozen, 'hidden frame cancels animation');
        await ev(`${W}.__setHidden(false);true`);
        await waitFor(`${W}.__reefFrames>${frozen}`, 'visible frame restarts', 5000);
      }
      await waitFor(
        `${D}.querySelector('#log').textContent.includes('Builder is waiting for you')`,
        `${width}: live event arrives`,
        7000,
      );
      await waitFor(
        `${D}.querySelector('[data-agent-name="Builder"]').dataset.state==='waiting'`,
        `${width}: live event changes creature state`,
        3000,
      );
      assert.equal(
        await ev(`!!${D}.querySelector('[data-agent-name="New worker"]')`),
        true,
        'new live agent joins the scene',
      );
      assert.equal(
        await ev(`${D}.querySelector('#log .bad')?.textContent.includes('Builder is waiting for you')`),
        true,
        'waiting sentence uses trouble color',
      );
      assert.equal(
        await ev(`${D}.getElementById('log').textContent.includes('agent.waiting')`),
        false,
        'feed names stay out of event copy',
      );
      await waitFor(`${W}.__reefFrom.length>=2`, 'second live poll', 7000);
      assert.ok(
        await ev(`Date.parse(${W}.__reefFrom[1])>Date.parse(${W}.__reefFrom[0])`),
        'quiet polling advances its window rather than rereading history',
      );
      await ev(`${D}.getElementById('mReplay').click();true`);
      await waitFor(
        `${D}.getElementById('reef-status').textContent.startsWith('Names')`,
        `${width}: Replay ready`,
        5000,
      );
      await ev(`${D}.querySelector('#chips button[data-id="a1"]').click();true`);
      assert.ok(
        (await ev(`${D}.getElementById('info').textContent`)).includes('unknown'),
        'historical gap stays unknown',
      );
      await ev(
        `(()=>{const d=${D},s=d.getElementById('seek');s.value=3;s.dispatchEvent(new Event('input',{bubbles:true}));d.querySelector('#chips button[data-id="a1"]').click();return true;})()`,
      );
      assert.ok(
        (await ev(`${D}.getElementById('info').textContent`)).includes('asleep'),
        `${width}: seek applies recorded state`,
      );
      assert.ok(
        await ev(`${W}.__view.chips.length>0 && ${W}.__view.chips.every(c=>!c.text.startsWith('Builder'))`),
        'a sleeping Replay agent stays in the roster without taking over the camera',
      );
      assert.equal(
        await ev(`${D}.getElementById('sail').position`),
        0.6,
        'six of ten tasks fills 60% of progress',
      );
      assert.ok(
        await ev(
          `${D}.getElementById('goalText').textContent.includes('6 of 10 tasks landed in this window')`,
        ),
        'coral names observed window total',
      );
      assert.ok(
        await ev(`${D}.getElementById('health').textContent.includes('At the glass for you:')`),
        'health restores glass line',
      );
      assert.equal(
        await ev(`(${D}.getElementById('health').textContent.match(/Watcher/g)||[]).length`),
        1,
        'waiting agent named once',
      );
      assert.equal(
        await ev(`${D}.getElementById('clock').textContent`),
        await ev(
          `new Date(Date.parse(${W}.__reefFrom.at(-1))+180000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'})`,
        ),
        'clock uses same local zone as Today',
      );
      assert.equal(await ev(`${D}.body.textContent.includes('SECRET MESSAGE')`), false, 'no message text');
      await ev(
        `${D}.getElementById('kopts').open=true;${D}.querySelectorAll('#kSkin button')[3].click();true`,
      );
      assert.equal(
        await ev(`${D}.querySelectorAll('#kSkin button')[3].getAttribute('aria-pressed')`),
        'true',
      );
      assert.equal(await ev(`${D}.documentElement.dataset.theme`), theme, 'embedded page follows app theme');
      if (width === 1280)
        assert.equal(
          await ev(
            `(()=>{const b=${D}.querySelectorAll('.sp');return Math.abs(b[0].getBoundingClientRect().top-b[2].getBoundingClientRect().top)<2})()`,
          ),
          true,
          'speed buttons stay together',
        );
      const dir = process.env.CORAL_SCREENSHOT_DIR;
      if (dir) {
        require('node:fs').mkdirSync(dir, { recursive: true });
        require('node:fs').writeFileSync(
          require('node:path').join(dir, 'reef-' + width + '-' + theme + '.png'),
          Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'),
        );
        await ev(`${D}.getElementById('health').scrollIntoView();true`);
        require('node:fs').writeFileSync(
          require('node:path').join(dir, 'reef-health-' + width + '-' + theme + '.png'),
          Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'),
        );
      }
      await ev(
        `${D}.getElementById('reef-window').value='today';${D}.getElementById('reef-window').dispatchEvent(new Event('change'));true`,
      );
      await waitFor(
        `Date.parse(${W}.__reefFrom.at(-1))===new Date().setHours(0,0,0,0)`,
        'Today uses local midnight',
        5000,
      );
      await ev(`window.__reefPrevious=${D};${W}.location.reload();true`);
      await waitFor(
        `${D}!==window.__reefPrevious && ${D}?.querySelectorAll('#kSkin button')[3]?.getAttribute('aria-pressed')==='true'`,
        `${width}: keeper persists after reload`,
        5000,
      );
    }
    await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await ev(`window.__reefPrevious=${D};${W}.location.reload();true`);
    await waitFor(
      `${D}!==window.__reefPrevious && !!${D}?.querySelector('[data-agent-name="Builder"]') && !!${D}?.getElementById('play')`,
      'reduced motion snapshot',
      5000,
    );
    const still = await ev(`${W}.__reefFrames`);
    assert.ok(still > 0, 'still scene painted');
    checkDepth(await ev(`${W}.__view`), 390);
    await ev(framesJs(8, 1000));
    assert.equal(await ev(`${W}.__reefFrames`), still, 'reduced motion has no continuous paints');
    assert.equal(await ev(`${D}.getElementById('motion').hidden`), true);
    // Pick by the painted label, independently of roster and depth order.
    assert.ok(
      await ev(`(()=>{
      const d=${D}, w=${W}, canvas=d.getElementById('tank'), rect=canvas.getBoundingClientRect();
      const chip=w.__view.chips.find(c=>c.text.startsWith('Builder'));
      const pos={clientX:rect.left+(chip.x+chip.w/2)*rect.width/canvas.width,
        clientY:rect.top+(chip.y+chip.h/2)*rect.height/canvas.height};
      canvas.dispatchEvent(new w.PointerEvent('pointermove',pos));
      if(!canvas.title.startsWith('Builder ·')) return false;
      canvas.dispatchEvent(new w.MouseEvent('click',pos));
      const picked=d.querySelector('[data-agent-name="Builder"]').getAttribute('aria-pressed');
      canvas.dispatchEvent(new w.MouseEvent('click',pos));
      return picked==='true' && w.__view.chips.length===12;
    })()`),
      'hover and click select the labeled agent, then return to the tank',
    );
    assert.ok(
      await ev(
        `(()=>{const d=${D},c=d.getElementById('tank'),before=c.toDataURL();d.getElementById('night').click();return before!==c.toDataURL()})()`,
      ),
      'still scene repaints on explicit lighting changes',
    );
    assert.equal(
      await ev(`${D}.getElementById('play').disabled`),
      true,
      'reduced motion does not animate playback',
    );
    // Advance a separate tank's clock without waiting through a complete swim.
    // Follow one named fish by matching its label to the depth-sorted draw.
    const route = await ev(`(async()=>{
      const w=${W}, {reef}=await import(new URL('scene.js',w.location.href));
      const canvas=w.document.createElement('canvas');
      canvas.id='tank';
      const saved=w.__view, tank=reef(canvas,true,()=>{});
      tank.setTeam(Array.from({length:12},(_,i)=>({id:i,name:'Fish '+i,state:'idle'})));
      const points=[];
      for(let t=0;t<=72;t+=2){
        tank.render(t,false,false);
        const {chips,fish}=w.__view;
        points.push({fish:fish[chips.findIndex(c=>c.text.startsWith('Fish 0 '))],chips});
      }
      w.__view=saved;
      return points;
    })()`);
    for (const { fish, chips } of route) {
      assert.ok(fish.facing > 0, 'turns without flipping the sprite across its vertical axis');
      const chip = chips.find((c) => c.text.startsWith('Fish 0 '));
      assert.ok(
        Math.abs(chip.y - fish.y - (30 * fish.w) / 138) < 0.01,
        'name stays attached through crossings',
      );
      checkChips(chips, 390);
    }
    const span = (key) => {
      const values = route.map(({ fish }) => fish[key]);
      return Math.max(...values) - Math.min(...values);
    };
    assert.ok(span('x') > 390 * 0.68, 'crosses most of a full phone tank');
    assert.ok(span('y') > 650 * 0.6, 'visits surface and deep water');
    assert.ok(span('w') > 100, 'moves between distant and close planes');
    // Recreate the reported crossing with the eight awake agents in the comparison.
    // Check the silhouette at draw time and again after the last paint. The
    // octopus's tall head reaches this pixel, the reviewer's blue tang does not.
    for (const width of [390, 1280]) {
      const passes = await ev(`(async()=>{
        const w=${W}, {reef}=await import(new URL('scene.js',w.location.href));
        const canvas=w.document.createElement('canvas');
        canvas.id='tank';
        const saved=w.__view, tank=reef(canvas,${width}===390,()=>{});
        const names=['QA Engineer','Orchestrator','Security Reviewer','DevOps Engineer','Frontend Dev','Code Reviewer','Operator','Go Backend'];
        tank.setTeam(names.map((name,i)=>({name,id:i,pattern:['Tester','Orchestrator','Reviewer'][i]||'Builder',
          state:i===1||i===7?'working':'idle',load:([1,2,4,5,6,9,11,19][i]*73+23)%100})));
        const ctx=canvas.getContext('2d'),draw=ctx.drawImage.bind(ctx);
        const tall=image=>image.getContext('2d').getImageData(140,65,1,1).data[3]>0;
        const sources=[];
        const head=body=>ctx.getImageData(Math.round(body.x),Math.round(body.y-33*body.w/138),1,1).data.join(',');
        ctx.drawImage=(image,...args)=>{
          const count=w.__view.fish.length;
          draw(image,...args);
          if(w.__view.fish.length>count){
            sources.push(image);
            const body=w.__view.fish.at(-1);
            body.tall=tall(image);
            if(body.tall) body.head=head(body);
          }
        };
        const samples=[];
        const times=Array.from({length:61},(_,i)=>i*2);
        // Include consecutive frames as the depth order changes.
        times.push(...Array.from({length:39},(_,i)=>2+(i+1)/20));
        // A second close pass at 10.8s previously put another name over the octopus.
        times.push(...Array.from({length:19},(_,i)=>10+(i+1)/20));
        for(const t of times.sort((a,b)=>a-b)){
          sources.length=0;
          tank.render(t,false,false);
          const {fish,chips}=w.__view;
          samples.push(['Or','Se'].map(prefix=>{
            const i=chips.findIndex(c=>c.text.startsWith(prefix));
            return {body:fish[i],label:chips[i],finalTall:tall(sources[i]),finalHead:head(fish[i]),time:t,slot:i};
          }));
        }
        w.__view=saved;
        return samples;
      })()`);
      assert.ok(
        new Set(passes.filter(([o]) => o.time >= 2 && o.time <= 4).map(([o]) => o.slot)).size > 1,
        'consecutive samples include a depth-order change',
      );
      let previous;
      for (const [octopus, reviewer] of passes) {
        assert.ok(
          octopus.finalTall && !reviewer.finalTall,
          'later draws preserve both sprite silhouettes until frame completion',
        );
        if (previous && octopus.time - previous.time < 0.06) {
          assert.ok(
            Math.hypot(octopus.body.x - previous.body.x, octopus.body.y - previous.body.y) < 30,
            'no teleport on consecutive frames',
          );
        }
        if (octopus.time >= 10 && octopus.time <= 11) {
          assert.equal(
            octopus.finalHead,
            octopus.body.head,
            'foreground octopus head remains visible in the final frame',
          );
        }
        previous = octopus;
        assert.ok(
          octopus.body.tall && !reviewer.body.tall,
          'painted silhouettes match Orchestrator and Security Reviewer',
        );
        for (const [a, b] of [
          [octopus, reviewer],
          [reviewer, octopus],
        ]) {
          const dx = Math.abs(a.label.x + a.label.w / 2 - b.body.x);
          const dy = Math.abs(a.label.y + a.label.h / 2 - b.body.y);
          assert.ok(
            dx > a.label.w / 2 || dy > a.label.h / 2 + (16 * b.body.w) / 138,
            'label clears the passing body',
          );
        }
      }
    }
    assert.equal(
      await ev(
        `[...document.querySelectorAll('nav a,nav button,.nav-tab')].some(e=>e.textContent.trim()==='Reef')`,
      ),
      false,
      'no permanent Reef nav entry',
    );
    await ev(
      `import((window.__coralStatic||'/static/')+'jump_to.js').then(m=>m.openJumpTo('commands'));true`,
    );
    await waitFor(`!!document.getElementById('jump-input')`, 'palette ready', 5000);
    await ev(
      `(()=>{const i=document.getElementById('jump-input');i.value='reef';i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`,
    );
    await waitFor(
      `[...document.querySelectorAll('#jump-list li')].some(e=>e.textContent==='Reef')`,
      'Reef palette result',
      5000,
    );
    await ev(`[...document.querySelectorAll('#jump-list li')].find(e=>e.textContent==='Reef').click();true`);
    await waitFor(`!!${D}?.getElementById('reef-team')`, 'Reef palette result opens its page', 5000);
    console.log(
      'PASS Reef polish and Reef: Live movement, Replay seek, no message text, keeper persistence, reduced motion, palette at 1280 and 390',
    );
  } finally {
    await client.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
