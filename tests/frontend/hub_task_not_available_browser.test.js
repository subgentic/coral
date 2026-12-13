// Task #26242 (coral-hub, message #334101): on the Hub with tasks_native absent, a grantee who opens /inbox/tasks/<board>/<id> for a task they cannot read
// saw "This task could not be read." and a Try again button: a 404 and a network failure looked the same. A 404 or a refused read (401/403) now says
// "This task isn't available to you." with a link to Needs you and no Try again, worded the same for both so the page never confirms the task exists.
// A real failure (5xx on both reads, or a dropped request) keeps "could not be read" and Try again. Local Coral is unchanged: a missing task there still
// says "could not be read" with Try again. Hub world stubs (a viewer grant on m1, native tasks off), at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
const NOT_AVAILABLE = "This task isn't available to you.";
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const problems = [];
    const read = () => ev(`(()=>{const b=document.querySelector('.inbox-item-body');if(!b)return null;const vis=e=>e&&e.getClientRects().length>0&&e.closest('[hidden]')===null;
        const btn=[...b.querySelectorAll('button')].filter(vis).map(x=>x.textContent.trim());const a=[...b.querySelectorAll('a')].filter(vis).map(x=>({text:x.textContent.trim(),href:x.getAttribute('href')}));
        const body=[...b.children].filter(c=>!c.classList.contains('goal-back-row')).map(c=>c.textContent).join(' ').replace(/\\s+/g,' ').trim();
        return {text:b.textContent.replace(/\\s+/g,' ').trim(),body,buttons:btn,links:a,loading:/Loading…/.test(b.textContent)};})()`);
    const open = (team, item) => ev(`import((window.__coralStatic||'/static/')+'nav.js').then(m=>{m.go({view:'inbox-tasks',sub:'tasks',id:${JSON.stringify(team)},item:${item}});return true})`);
    const settled = (label, ok) => waitFor(`(()=>{const b=document.querySelector('.inbox-item-body'),t=b?b.textContent:'';return !!b&&!/Loading…/.test(t)&&(${ok})})()`, label, 10000).catch(async e => problems.push(`${label}: did not settle (${String(e.message).slice(0,300)}): ${JSON.stringify(await read())} at ${await ev("location.pathname")}`));
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: false, hubPages: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: `(()=>{const real=window.fetch;window.__taskReads={};window.fetch=(u,o)=>{const p=new URL(String(u),location.href).pathname;
            if(p==='/api/account')return Promise.resolve(Response.json({saved_native:true,inbox_reply:true})); // tasks_native absent
            const m=p.match(/^\\/api\\/remote\\/m1\\/api\\/board\\/alpha\\/tasks\\/(\\d+)$/);
            if(m){const id=m[1];window.__taskReads[id]=(window.__taskReads[id]||0)+1;
                if(id==='7')return Promise.resolve(Response.json({error:'task not found'},{status:404}));
                if(id==='8')return Promise.resolve(Response.json({error:'forbidden'},{status:403}));
                if(id==='9')return Promise.resolve(Response.json({error:'boom'},{status:502}));
                if(id==='10')return Promise.reject(new TypeError('Failed to fetch'));}
            return real(u,o);};})()` });
        for (const [width, height] of [[1280, 900], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'settings');
            const native = await ev(`import((window.__coralStatic||'/static/')+'server_base.js').then(m=>[m.isCloud(),m.nativeTasks()])`);
            if (!native[0] || native[1]) { problems.push(`${width}: the world is not the Hub with native tasks off: ${JSON.stringify(native)}`); continue; }
            for (const [id, why] of [[7, '404'], [8, '403']]) {
                await open('@m1/alpha', id);
                await settled(`${width} #${id} (${why})`, "/isn't available|could not be read/.test(t)");
                const r = await read();
                if (!r?.text.includes(NOT_AVAILABLE)) problems.push(`${width} #${id} (${why}): the page does not say "${NOT_AVAILABLE}": ${r?.text}`);
                if (/could not be read|not found|forbidden|exists|shared/i.test(r?.text || '')) problems.push(`${width} #${id} (${why}): the words say more than "not available" (they must not tell a missing task from a refused one): ${r?.text}`);
                if (r?.buttons.includes('Try again')) problems.push(`${width} #${id} (${why}): Try again is shown for a task that is not available`);
                const needs = r?.links.find(l => /Needs you/.test(l.text));
                if (!needs || !/\/inbox\/needs$/.test(new URL(needs.href, BASE).pathname)) problems.push(`${width} #${id} (${why}): no link to Needs you (/inbox/needs): ${JSON.stringify(r?.links)}`);
            }
            await open('@m1/alpha', 7); await settled(`${width} #7 before the link`, "/isn't available/.test(t)");
            await ev(`[...document.querySelectorAll('.inbox-item-body a')].find(a=>/Needs you/.test(a.textContent))?.click()`);
            await waitFor(`location.pathname==='/inbox/needs'`, `${width}: the Needs you link opens Needs you`, 5000).catch(async () => problems.push(`${width}: the Needs you link did not open /inbox/needs (at ${await ev('location.pathname')})`));
            const text7 = (await (async () => { await open('@m1/alpha', 7); await settled(`${width} #7 again`, 'true'); return (await read())?.body; })());
            await open('@m1/alpha', 8); await settled(`${width} #8 again`, 'true'); const text8 = (await read())?.body;
            if (text7 !== text8) problems.push(`${width}: a missing task and a refused one read differently (the Back label aside): ${JSON.stringify([text7, text8])}`);
            for (const [id, why] of [[9, '502'], [10, 'network']]) {
                await open('@m1/alpha', id);
                await settled(`${width} #${id} (${why})`, "/could not be read|isn't available/.test(t)");
                const r = await read();
                if (!/could not be read/.test(r?.text || '')) problems.push(`${width} #${id} (${why}): a failed read does not say it could not be read: ${r?.text}`);
                if (r?.text.includes(NOT_AVAILABLE)) problems.push(`${width} #${id} (${why}): a failed read says the task is not available`);
                if (!r?.buttons.includes('Try again')) problems.push(`${width} #${id} (${why}): a failed read has no Try again`);
            }
        }
        // Local Coral (the isolated server itself, not the Hub): a task the team does not have keeps "could not be read" and Try again.
        await client.close();
        const local = await connect();
        try {
            await local.Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await local.Page.navigate({ url: BASE + '/' }); await local.Page.loadEventFired(); await coralReady(local.ev, 'startup', 'settings');
            await local.ev(`import((window.__coralStatic||'/static/')+'nav.js').then(m=>{m.go({view:'inbox-tasks',sub:'tasks',id:'no-such-team-26242',item:987654});return true})`);
            await local.waitFor(`(()=>{const b=document.querySelector('.inbox-item-body');return !!b&&!/Loading…/.test(b.textContent)&&/could not be read|isn't available/.test(b.textContent)})()`, 'local missing task', 10000)
                .catch(() => problems.push('local: the missing task page did not settle'));
            const r = await local.ev(`(()=>{const b=document.querySelector('.inbox-item-body');return b?{text:b.textContent.replace(/\\s+/g,' ').trim(),buttons:[...b.querySelectorAll('button')].map(x=>x.textContent.trim())}:null})()`);
            if (!/could not be read/.test(r?.text || '') || !r?.buttons.includes('Try again')) problems.push(`local: a missing task no longer says "could not be read" with Try again: ${JSON.stringify(r)}`);
            if (r?.text.includes(NOT_AVAILABLE)) problems.push('local: the Hub wording shows on local Coral');
        } finally { await local.client.close(); }
    } finally { await client.close().catch(() => {}); }
    assert.deepEqual(problems, [], 'Hub task not available:\n  ' + problems.join('\n  '));
    console.log("PASS on the Hub, a task the grantee cannot read (404 or 403) says it isn't available, links to Needs you and has no Try again; a failed read keeps Try again; local Coral is unchanged (1280 and 390)");
})().catch(e => { console.error(e); process.exit(1); });
