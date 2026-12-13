// Task #22445 (goal #347, mock v4 b4064c6b): the team page's Knowledge and Board tabs drawn from the mock's own records, at 1280 and 390. Knowledge: five entries (the index, a hand note, three agents' notes) with
// their tags, From, Kind and per-entry Updated times (the bundle is stubbed in the shape of GET /api/teams/detail/<team>/knowledge). Board: the mock's question, post with a reply and waiting post, posted through the real
// board API of the isolated server, in the Table view. With CORAL_SCREENSHOT_DIR set it saves one picture of each; the checks are the shape the mock asks for. Isolated dev server; drives Chrome over CDP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, post, openTeam, goTab } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-kbb-${Date.now() % 100000}`;
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const fm = (title, tags) => `---\ntype: Agent Knowledge\ntitle: ${title}\ntags: [${tags.join(', ')}]\n---\n\n# ${title}\n\nNotes.\n`;
const BUNDLE = { exists: true, team_name: TEAM, created_at: '', index: `---\ntype: Team Knowledge Bundle\ntitle: ${TEAM}\ntags: [team index, overview]\n---\n\n# Index\n`, index_updated_at: ago(12), agents: [
    { name: 'note-promo-retry', content: fm('Promo validation & retry rules', ['checkout', 'conventions']), updated_at: ago(130) },
    { name: 'UI Designer', content: fm('UI Designer', ['tokens', 'mobile-390']), updated_at: ago(1320) },
    { name: 'API Builder', content: fm('API Builder', ['webhooks', 'idempotency']), updated_at: ago(2880) },
    { name: 'QA Scout', content: fm('QA Scout', ['a11y', 'smoke-tests']), updated_at: ago(5760) }] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = []; let scenario = "";
    const check = (name, ok, detail = '') => { if (ok) console.log(`  ok  ${name}`); else { failures.push(name); console.log(`  FAIL ${name} ${detail}`); } };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await settle(250); fs.writeFileSync(`${d}/${scenario}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { window.__bundle = ${JSON.stringify(BUNDLE)}; const R = window.fetch.bind(window);
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = String((o && o.method) || 'GET').toUpperCase();
            if (m === 'GET' && /\\/api\\/teams\\/detail\\/[^/]+\\/knowledge$/.test(url.pathname)) return Promise.resolve(new Response(JSON.stringify(window.__bundle), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            return R(u, o); }; return true; })()`);
    let seeded = false;
    const seedBoard = async () => {
        if (seeded) return; seeded = true;
        const B = `/api/board/${TEAM}`;
        for (const id of ['API Builder', 'UI Designer', 'QA Scout', 'Release Pilot']) await post(ev, `${B}/subscribe`, { subscriber_id: id, job_title: id }); // a team's board names each agent by its job title, the name the mock shows
        await post(ev, `${B}/messages`, { subscriber_id: 'Release Pilot', content: 'Staging email smoke test for #419 is ready to run as soon as the staging SMTP permission is approved. @Operator\n\nDry run targets only the synthetic sandbox sink (zero customer addresses).' });
        const up = await post(ev, `${B}/messages`, { subscriber_id: 'UI Designer', content: 'Uploaded checkout-mock-v3.html for review — sticky summary footer and promo states verified at 1280 + 390.\n\n#412 @Orchestrator @QA Scout\n1. Promo error Banner and empty-cart illustration updated in Dark and Light.\n2. All phone checks passed at 390x844 with 0px horizontal overflow.' });
        await post(ev, `${B}/messages`, { subscriber_id: 'QA Scout', content: 'Confirmed zero layout shift on hover and tab-focus across promo inputs.', reply_to: up.id });
        await post(ev, `${B}/messages`, { subscriber_id: 'API Builder', ask: true, content: '@Operator Should expired promo codes on #412 stay visible as strikethrough or clear on submit?\n\nBoth options pass the accessibility check.' });
    };
    const open = async (w, mobile, theme, font) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev); await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)}; document.documentElement.style.fontSize=${JSON.stringify(font ? "16px" : "")}; true`);
        await seed(ev, TEAM); await stub(); await seedBoard();
        if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
        await openTeam(ev, waitFor, TEAM).catch(() => {});
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile, theme, font] of [[1280,false,"dark",false],[1280,false,"light",false],[390,true,"dark",false],[390,true,"light",false],[390,true,"dark",true],[390,true,"light",true]]) {
            scenario = `${w}-${theme}${font ? "-16px" : ""}`;
            await open(w, mobile, theme, font);
            await goTab(ev, settle, 'Knowledge');
            await waitFor(`document.querySelectorAll('#team-panel-knowledge .ir-row').length >= 5`, 'the knowledge rows', 10000);
            const k = await ev(`(() => { const rows = [...document.querySelectorAll('#team-panel-knowledge .ir-row')]; return { n: rows.length, kinds: rows.map(r => r.querySelector('.chip[class*="ir-tone-"]')?.textContent), times: rows.map(r => r.querySelector('.ir-time')?.textContent || ''), tags: rows.map(r => [...r.querySelectorAll('.kn-row-tag')].map(t => t.textContent).join(',')), head: [...document.querySelectorAll('#team-panel-knowledge .ir-head [data-col]')].map(h => h.textContent.trim()), wide: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
            check(`${w}: five entries, Kind chips Index · Hand note · Distilled`, k.n === 5 && k.kinds[0] === 'Index' && k.kinds.includes('Hand note') && k.kinds.filter(x => x === 'Distilled').length === 3, JSON.stringify(k.kinds));
            check(`${w}: each entry has its own Updated time`, new Set(k.times).size === 5 && k.times.every(Boolean), JSON.stringify(k.times));
            check(`${w}: the tags are drawn`, k.tags[0] === 'team index,overview', JSON.stringify(k.tags));
            if (!mobile) check('1280: the header is Entry · Tags · From · Kind · Updated', k.head.map(h => h.replace(/[↑↓↕]$/, '')).join('|') === 'Entry|Tags|From|Kind|Updated', JSON.stringify(k.head));
            check(`${w}: no sideways scroll (Knowledge)`, k.wide);
            const geometry = await ev(`(() => { const panel=document.querySelector('#team-panel-knowledge'), rows=[...panel.querySelectorAll('.ir-row')], tags=[...panel.querySelectorAll('.kn-row-tag')], head=[...panel.querySelectorAll('[role=columnheader]')].find(n=>n.textContent.startsWith('From')), box=n=>n.getBoundingClientRect(), search=panel.querySelector('.list-bar-search-wrap'), source=panel.querySelector('.kn-source-btn'), add=panel.querySelector('.team-add-note'), distill=panel.querySelector('.team-distill'); return {width:box(rows[0]).width,gutter:(()=>{const s=document.getElementById('team-page-scroll');return s?s.offsetWidth-s.clientWidth:0})(),from:head?rows.filter(r=>r.querySelector('.knowledge-from')).map(r=>box(r.querySelector('.knowledge-from')).left-box(head).left):[],tags:tags.map(t=>({height:box(t).height,radius:getComputedStyle(t).borderRadius})),gaps:[box(source).left-box(search).right,box(distill).left-box(add).right]}; })()`);
            check(`${scenario}: outlined tag rectangles match the mock`, geometry.tags.every(t=>Math.abs(t.height-21)<1&&t.radius==='5px'), JSON.stringify(geometry));
            if(!mobile){ check(`${scenario}: passive From groups align with their header`,geometry.from.every(x=>Math.abs(x)<1),JSON.stringify(geometry)); check(`${scenario}: adjacent toolbar controls have 8px gaps`,geometry.gaps.every(x=>Math.abs(x-8)<1),JSON.stringify(geometry)); }
            await shot(`kb-knowledge-${w}`);
            await goTab(ev, settle, 'Board');
            await ev(`(() => { const t = document.querySelector('.mb-view-btn[data-view="table"]'); if (t && t.getAttribute('aria-pressed') !== 'true') t.click(); return true; })()`);
            await waitFor(`document.querySelectorAll('.mb-table > .mb-message[data-message-id]').length >= 4`, 'the board rows', 10000);
            const b = await ev(`(() => { const rows = [...document.querySelectorAll('.mb-table > .mb-message[data-message-id]')].filter(r => r.getClientRects().length); const r = rows.find(x => /expired promo/.test(x.textContent)); const h = r.querySelector('.mb-row-toggle');
                return { kind: !!h.querySelector('.mb-row-kind svg'), ctx: h.querySelector('.mb-row-tags')?.textContent.trim() || '', who: h.querySelector('.mb-row-who')?.textContent || '', status: h.querySelector('.mb-row-status')?.textContent.trim() || '', replies: rows.find(x => /checkout-mock-v3/.test(x.textContent))?.querySelector('.mb-row-status')?.textContent.trim() || '', chev: !!h.querySelector('.mb-row-chev'), wide: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
            check(`${w}: a board row has the kind glyph, the sender and a chevron`, b.kind && b.who === 'API Builder' && b.chev, JSON.stringify(b));
            check(`${w}: the context line names the task and the mention`, /#412/.test(b.ctx) && /@Operator/.test(b.ctx), JSON.stringify(b.ctx));
            check(`${w}: the question's status is Question; the post with a reply says 1 reply`, /Question/.test(b.status) && b.replies === '1 reply', JSON.stringify([b.status, b.replies]));
            check(`${w}: no sideways scroll (Board)`, b.wide);
            const fit = await ev(`(() => { const rows = [...document.querySelectorAll('.mb-table > .mb-message[data-message-id]')].filter(r => r.getClientRects().length && r.getBoundingClientRect().height); return rows.map(r => { const h = r.querySelector(':scope > .mb-row-toggle'), hb = h.getBoundingClientRect(), c = h.querySelector('.mb-row-chev').getBoundingClientRect(), who = h.querySelector('.mb-row-sender').getBoundingClientRect(), te = h.querySelector('.message-time'), t = te.getBoundingClientRect(); return { tfit: te.scrollWidth <= te.clientWidth + 1, gap: Math.round(hb.right - c.right), overlap: who.right > t.left + 1, cols: getComputedStyle(h).gridTemplateColumns, kids: [...h.children].map(k => k.className + ':' + Math.round(k.getBoundingClientRect().left) + '-' + Math.round(k.getBoundingClientRect().right)).join(' '), row: Math.round(r.getBoundingClientRect().width), head: Math.round(hb.width) }; }); })()`);
            check(`${w}: a row's head is as wide as the row (no room kept for a hidden Reply), the chevron at the right edge, the time whole and clear of the sender`, fit.every(f => (mobile || f.gap <= 32) && !f.overlap && f.tfit && f.head >= f.row - 4), JSON.stringify(fit));
            const boardGeometry=await ev(`(() => { const row=[...document.querySelectorAll('.mb-table > .mb-message')].find(r=>r.getClientRects().length),card=document.querySelector('.mb-post-card'),container=document.querySelector('#mb-messages.mb-table'),input=document.querySelector('.mb-post-input'),post=[...document.querySelectorAll('.mb-row-snippet')].find(n=>n.textContent.includes('Uploaded checkout')),r=document.createRange();if(post?.firstChild){const i=post.textContent.indexOf('390');r.setStart(post.firstChild,i);r.setEnd(post.firstChild,i+3);}const text=r.getBoundingClientRect(),b=post?.getBoundingClientRect();return {textHeight:input.clientHeight,line:parseFloat(getComputedStyle(input).lineHeight),width:row.getBoundingClientRect().width,fill:getComputedStyle(innerWidth < 640 ? row : container).backgroundColor,composer:card.getBoundingClientRect().height,gutter:(()=>{const s=document.getElementById('team-page-scroll');return s?s.offsetWidth-s.clientWidth:0})(),lastVisible:!!b&&text.bottom<=b.bottom+1&&text.left>=b.left-1&&text.right<=b.right+1,main:b?.width};})()`);
            check(`${scenario}: Board and Knowledge card rows have matching widths`,(mobile ? boardGeometry.width >= w - 26 && boardGeometry.width <= w - 22 : Math.abs((boardGeometry.width+boardGeometry.gutter)-(geometry.width+geometry.gutter))<=1),JSON.stringify(boardGeometry));
            check(`${scenario}: Board has a card fill`,boardGeometry.fill!=='rgba(0, 0, 0, 0)',JSON.stringify(boardGeometry));
            const controls = await ev(`(() => { const send=document.querySelector('.mb-post-send-btn'),image=document.querySelector('.mb-post-form .ac-add-image'),input=document.querySelector('.mb-post-input'),r=image.getBoundingClientRect(),style=getComputedStyle(send);return {label:send.innerText.trim(),sendHeight:send.getBoundingClientRect().height,background:style.backgroundColor,expected:getComputedStyle(document.documentElement).getPropertyValue('--accent-dim').trim(),imageText:image.innerText.trim(),before:getComputedStyle(image,'::before').content,iconX:image.querySelector('svg').getBoundingClientRect().x+image.querySelector('svg').getBoundingClientRect().width/2-r.x-r.width/2,iconY:image.querySelector('svg').getBoundingClientRect().y+image.querySelector('svg').getBoundingClientRect().height/2-r.y-r.height/2,imageLabel:image.getAttribute('aria-label'),tooltip:image.title,imageWidth:r.width,imageHeight:r.height,font:parseFloat(getComputedStyle(input).fontSize),picker:!!image.parentElement.querySelector('input[type=file]')};})()`);
            check(`${scenario}: labeled Send matches mock size`,controls.label==='Send'&&Math.abs(controls.sendHeight-(mobile?44:32))<=1,JSON.stringify(controls));
            check(`${scenario}: Send uses the mock primary colour`,controls.background===(scenario.includes('light')?'rgb(5, 80, 174)':'rgb(31, 111, 235)'),JSON.stringify(controls));
            check(`${scenario}: image is one accessible 44px icon`,controls.imageText===''&&controls.before==='none'&&Math.abs(controls.iconX)<1&&Math.abs(controls.iconY)<1&&controls.imageLabel==='Add image'&&!!controls.tooltip&&controls.picker&&Math.abs(controls.imageWidth-44)<=1&&Math.abs(controls.imageHeight-44)<=1,JSON.stringify(controls));
            if(mobile) check(`${scenario}: phone input remains 16px`,controls.font>=16,JSON.stringify(controls));
            check(`${scenario}: Table composer is compact`,Math.abs(boardGeometry.composer-(mobile?44:50))<=1,JSON.stringify(boardGeometry));
            check(`${scenario}: the composer keeps a readable text line`,boardGeometry.textHeight>=boardGeometry.line-1,JSON.stringify(boardGeometry));
            if(mobile)check(`${scenario}: the full mock headline fits its three lines`,boardGeometry.lastVisible,JSON.stringify(boardGeometry));
            await shot(`kb-board-${w}`);
            if (!mobile) {
                await ev(`(() => { const r = [...document.querySelectorAll('.mb-table > .mb-message[data-message-id]')].find(x => /checkout-mock-v3/.test(x.textContent)); r.querySelector('.mb-row-toggle').click(); return true; })()`);
                await settle(300); await shot(`kb-board-${w}-open`);
            }
        }
    } catch (e) { failures.push(String(e && e.stack || e)); console.log(e); }
    await removeBoards(ev, [TEAM]).catch(() => {});
    await client.close();
    if (failures.length) { console.log(`team_kb_board_shots: ${failures.length} failed`); process.exit(1); }
    console.log('team_kb_board_shots: all checks passed'); process.exit(0);
})();
