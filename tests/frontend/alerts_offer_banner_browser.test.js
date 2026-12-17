// #25228: a late alerts strip must leave the page geometry unchanged at 390 and 1280, with readable words and navigation clearance.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady, waitStable } = require('./helpers/wait').bind(ev);
    const failures = [];
    const shot = require('./helpers/scene_shots')(Page,'alerts-offer-stability');
    const MOD = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(`(() => { function N() {} Object.defineProperty(N, 'permission', { get: () => 'default' }); N.requestPermission = async () => 'granted'; window.Notification = N; localStorage.clear(); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${MOD} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.getElementById('group-table-view') && document.getElementById('group-table-view').getClientRects().length > 0`, 'the Inbox', { timeout: 8000 });
            await ev(`document.fonts.ready.then(()=>true)`);
            await waitStable(`JSON.stringify(document.querySelector('.layout').getBoundingClientRect().toJSON())`, 'the loaded Inbox geometry', 400);
            await ev(`window.__offerLayoutBefore = document.querySelector('.layout').getBoundingClientRect().toJSON(); true`);
            await shot(w+'-before');
            // the strip's height when it is added, before the page paints it (a MutationObserver runs before the frame): drawn only once its rules apply, it lands at its final height and does not shrink after (task #23993: it was drawn before alerts_offer.css and showed about 61 px, then 45)
            await ev(`window.__firstH = null; new MutationObserver((ms, mo) => { const b = document.getElementById('alerts-offer-banner'); if (b) { window.__firstH = Math.round(b.getBoundingClientRect().height); mo.disconnect(); } }).observe(document.body, { childList: true, subtree: true }); true`);
            await ev(`window.__offerDraws=0; new MutationObserver(ms=>{for(const m of ms)for(const n of m.addedNodes)if(n.id==='alerts-offer-banner')window.__offerDraws++;}).observe(document.body,{childList:true}); true`);
            const offered = await ev(`import(${MOD} + 'alerts_offer.js').then(m => { const first=m.offerAlertsAfterLaunch(); const again=m.offerAlertsAgain(Date.now()-10*60000); return {first,again}; })`);
            assert.equal(offered.again,false,`${w}: an old question does not schedule a second strip while the first offer waits`);
            await waitFor(`[...document.querySelectorAll('#alerts-offer-banner, .toast')].some(e => /Get an alert when an agent/.test(e.textContent))`, 'the offer', { timeout: 8000 });
            await settle(800); // the offer may slide in; its place is read once it has stopped
            assert.equal(await ev('window.__offerDraws'),1,`${w}: one offer is drawn`);
            await ev(`window.__offerRootWrites=0; window.__offerRootObserver=new MutationObserver(ms=>window.__offerRootWrites+=ms.length); window.__offerRootObserver.observe(document.documentElement,{attributes:true,attributeFilter:['style']}); true`);
            await ev(`import(${MOD}+'attention.js').then(m=>{for(let i=0;i<5;i++)m.setAttentionTotal(3,Date.now()-10*60000);return true;})`);
            await settle(1500);
            assert.equal(await ev('window.__offerDraws'),1,`${w}: Needs you updates keep the same offer`);
            assert.equal(await ev('window.__offerRootWrites'),0,`${w}: Needs you updates do not invalidate root styles for the offer`);
            await ev('window.__offerRootObserver.disconnect(); true');
            const r = await ev(`(() => {
                const offer = [...document.querySelectorAll('#alerts-offer-banner, .toast')].find(e => /Get an alert when an agent/.test(e.textContent));
                const box = offer.getBoundingClientRect(), text = [...offer.querySelectorAll('*')].find(e => e.children.length === 0 && /Get an alert when an agent/.test(e.textContent));
                const bar = document.querySelector('header.top-bar');
                const covered = [...document.querySelectorAll('button, input, select, textarea, a[href], [role=button], h1, h2')].filter(e => e.getClientRects().length && !offer.contains(e) && !(bar && bar.contains(e)))
                    .map(e => { const b = e.getBoundingClientRect(); return { b, name: (e.id || e.className || e.tagName) + '' }; }).filter(x => x.b.width > 0 && x.b.height > 0 && x.b.left < box.right && box.left < x.b.right && x.b.top < box.bottom && box.top < x.b.bottom).map(x => x.name);
                const cs = text ? getComputedStyle(text) : null;
                return { inFlow: getComputedStyle(offer).position !== 'fixed' && getComputedStyle(offer).position !== 'absolute', covered, cut: !!text && (text.scrollWidth > text.clientWidth + 1 || cs.textOverflow === 'ellipsis' || cs.whiteSpace === 'nowrap'), lines: text ? Math.round(text.getBoundingClientRect().height / (parseFloat(cs.lineHeight) || 20)) : 0, off: box.right > innerWidth + 1, h: Math.round(box.height), xw: Math.round((offer.querySelector('.btn-icon') || { getBoundingClientRect: () => ({ width: 0, height: 0 }) }).getBoundingClientRect().width), xh: Math.round((offer.querySelector('.btn-icon') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height) };
            })()`);
            { const first = await ev('window.__firstH'), now = await ev(`Math.round(document.getElementById('alerts-offer-banner').getBoundingClientRect().height)`); assert.ok(first !== null && Math.abs(first - now) <= 1, `${w}: the strip is first drawn at its final height (${now} px), not ${first} px and then shrunk`); }
            assert.deepEqual(r.covered, [], `${w}: the offer covers nothing on the page: ${JSON.stringify(r)}`);
            if(r.inFlow) failures.push(`${w}: offer takes layout space`);
            assert.equal(r.cut, false, `${w}: its sentence is not cut: ${JSON.stringify(r)}`);
            await waitFor(`/Get an alert when an agent/.test((document.getElementById('notice-live') || {}).textContent || '')`, 'the offer said once through the notices live region', { timeout: 4000 }); // a strip drawn with its words is not reliably read out: the notices' own region says it (Security Reviewer, #10248)
            assert.equal(r.off, false, `${w}: it fits the width`);
            if (!mobile) assert.ok(r.h <= 45 && r.xh >= 44, `${w}: one desktop row has 44 px controls plus the shared 1 px notice border (#16367): ${JSON.stringify(r)}`);
            if (mobile) assert.ok(r.h <= 72 && r.xw >= 44 && r.xh >= 44, `${w}: at 390 px the offer is one short row (not a quarter of the screen) with a 44 px x (#15164): ${JSON.stringify(r)}`);
            if (process.env.CORAL_SCREENSHOT_DIR) { require('node:fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('node:fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/alerts-offer-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            await shot(w+'-shown');
            const layout = () => ev(`(()=>{const r=document.querySelector('.layout').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width};})()`);
            if(JSON.stringify(await layout())!==JSON.stringify(await ev('(()=>{const {x,y,width}=window.__offerLayoutBefore;return {x,y,width};})()')))failures.push(`${w}: showing offer moves/resizes layout`);
            const navClear = await ev(`(()=>{const b=document.getElementById('alerts-offer-banner').getBoundingClientRect(),n=document.getElementById('phone-nav'),r=n?.getBoundingClientRect();return !r||!r.height||getComputedStyle(n).display==='none'||b.bottom<=r.top+1;})()`);
            assert.ok(navClear, `${w}: the offer clears the phone navigation`);
            for (const tab of ['agents','automations','docs','skills']) {
                await ev(`window.switchNavTab('${tab}');true`);
                await settle(500);
                const covered = await ev(`(()=>{const offer=document.getElementById('alerts-offer-banner'),box=offer.getBoundingClientRect();return [...document.querySelectorAll('button,input,select,textarea,a[href],[role=button]')].filter(e=>e.getClientRects().length&&!offer.contains(e)).filter(e=>{const r=e.getBoundingClientRect();let top=r.top,bottom=r.bottom,left=r.left,right=r.right;for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const c=getComputedStyle(p),b=p.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(c.overflowY)){top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom);}if(/auto|scroll|hidden|clip/.test(c.overflowX)){left=Math.max(left,b.left);right=Math.min(right,b.right);}}return right>left&&bottom>top&&left<box.right&&box.left<right&&top<box.bottom&&box.top<bottom;}).map(e=>e.id||e.className||e.tagName);})()`);
                if(covered.length)failures.push(`${w} ${tab}: covered controls ${JSON.stringify(covered)}`);
                await shot(w+'-'+tab+'-shown');
            }
            await ev(`window.switchNavTab('hub-inbox');true`);
            await settle(500);
            await ev(`document.querySelector('#alerts-offer-banner [aria-label="Not now"]').click();true`);
            if(JSON.stringify(await layout())!==JSON.stringify(await ev('(()=>{const {x,y,width}=window.__offerLayoutBefore;return {x,y,width};})()')))failures.push(`${w}: dismissing offer moves/resizes layout`);
            await shot(w+'-dismissed');
            console.log(`ok ${w}`);
        }
        assert.deepEqual(failures,[]);
        console.log('PASS the late alerts offer leaves page geometry unchanged and clears navigation');
    } finally { await client.close(); }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
