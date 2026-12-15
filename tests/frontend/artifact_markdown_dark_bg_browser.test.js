// Task #26877 (the Operator, with a photo): a Markdown document's rendered preview sat on the dialog's mid surface (--bg-secondary) in the dark theme and its white text read poorly.
// In the dark theme the viewer now fills a Markdown document with the app's darkest surface, the chat's own --bg-primary, in view and in edit; the light theme is unchanged.
// It also checks that the text and the quote keep AA contrast on it, and that code, inline code and table headers still stand apart from it.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const hexOf = d => String(d.digest || d.hex || d.id || '').replace(/^sha256:/, '');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'mdbg-' + Date.now().toString(36); let a;
    const httpJson = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        a = await launchStandIn(httpJson, { displayName: 'MD Writer' }); assert.ok(a.sid && a.token, 'real stand-in agent token');
        const liveReply = await (await fetch(BASE + '/api/sessions/live')).json(), live = (Array.isArray(liveReply) ? liveReply : liveReply.sessions || []).find(s => s.session_id === a.sid); assert.ok(live, 'the stand-in agent is live');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'MD Writer', job_title: 'Writer', session_name: `${live.agent_type}-${a.sid}` })).status < 300, 'the writer joins the board, so the person may edit its file');
        const src = `# Verdict (5 lines) ${B}\n\n1. The goal is right: a **bold** claim and \`inline code\`.\n2. The inventory is incomplete.\n\n> A quoted line.\n\n| A | B |\n|---|---|\n| one | two |\n\n\`\`\`\ncode block\n\`\`\`\n\n## Cost vs. gain\n\nPlain text.\n`;
        const r = await fetch(BASE + `/api/agent/artifacts?session_id=${a.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': a.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'verdict.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(src) });
        const data = await r.json(); assert.equal(r.status, 201, JSON.stringify(data)); const hex = hexOf(data);
        // The colour that fills the document: the first painted background from the rendered Markdown up; the contrast of a colour on it (WCAG 2 relative luminance)
        const look = sel => ev(`(()=>{const rgb=s=>s.match(/[\\d.]+/g).map(Number),lum=c=>{const [r,g,b]=c.slice(0,3).map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b},ratio=(x,y)=>{const [h,l]=[lum(x),lum(y)].sort((p,q)=>q-p);return +((h+0.05)/(l+0.05)).toFixed(2)};
            let e=document.querySelector(${JSON.stringify(sel)}),bg='';while(e){const c=getComputedStyle(e).backgroundColor;if(c!=='rgba(0, 0, 0, 0)'&&rgb(c)[3]!==0){bg=c;break;}e=e.parentElement;}
            const probe=document.createElement('i');const tok=n=>{probe.style.color='var('+n+')';document.body.append(probe);const v=getComputedStyle(probe).color;probe.remove();return v;};
            const p=document.querySelector('#artifact-viewer .artifact-viewer-markdown'),of=s=>p&&p.querySelector(s);
            return {bg,primary:tok('--bg-primary'),secondary:tok('--bg-secondary'),
              text:p?ratio(rgb(getComputedStyle(p).color),rgb(bg)):null,quote:p?ratio(rgb(getComputedStyle(of('blockquote')).color),rgb(bg)):null,
              apart:p?['pre','code','th'].map(s=>s+':'+(getComputedStyle(of(s)).backgroundColor!==bg)).join(' '):null};})()`);
        const open = async () => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:'verdict.md',mediaType:'text/markdown'}))`); await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown h1')`, 'the rendered Markdown document', 10000); };
        const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        for (const [w, theme] of [[1280, 'dark'], [390, 'dark'], [1280, 'light'], [390, 'light']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w === 390 });
            await ev(`document.documentElement.dataset.theme='${theme}';true`);
            await open(); await shot(`md-${theme}-${w}`);
            const v = await look('#artifact-viewer .artifact-viewer-markdown');
            assert.equal(v.bg, theme === 'dark' ? v.primary : v.secondary, `${theme} ${w}px: the Markdown document sits on ${theme === 'dark' ? 'the darkest surface, --bg-primary (the chat\'s)' : 'the dialog surface, unchanged'}`);
            assert.ok(v.text >= 4.5 && v.quote >= 4.5, `${theme} ${w}px: text ${v.text}:1 and quote ${v.quote}:1 keep AA on it`);
            assert.equal(v.apart, 'pre:true code:true th:true', `${theme} ${w}px: code blocks, inline code and table headers stand apart from it`);
            if (theme === 'dark' && w === 1280) {
                // The Live editor keeps the same dark fill, so Edit does not flip the document back to the mid surface
                await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`, 'owner edit ready', 10000);
                await ev(`document.querySelector('.artifact-viewer-edit').click();true`); await waitFor(`!!document.querySelector('.amd-pm')`, 'the Live editor', 8000);
                const e = await look('.amd-pm'); assert.equal(e.bg, e.primary, 'dark: the Live editor sits on --bg-primary too');
                await ev(`document.querySelector('.amd-cancel').click();true`); await waitFor(`!document.querySelector('.amd-editor')`, 'editor closed', 5000);
            }
            await ev(`document.querySelector('.artifact-viewer-close').click();true`); await waitFor(`!document.querySelector('#artifact-viewer .artifact-viewer-markdown')||document.querySelector('#artifact-viewer').hidden||!document.querySelector('#artifact-viewer').classList.contains('active')`, 'viewer closed', 5000).catch(() => {});
            console.log(`PASS ${theme} ${w}px`);
        }
    } catch (e) { console.error(e); process.exitCode = 1; } finally { if (a) await a.stop().catch(() => {}); await removeBoards(ev, [B]); await client.close(); }
})();
