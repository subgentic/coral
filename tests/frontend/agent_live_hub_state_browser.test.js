// Task #26618: the agent's "Share a live view" page offers Live only through a Hub that has it. The Hub link list (/api/cloud/links) says per link whether its Hub has Live: live: true or false from the
// "live" capability in that link's tunnel Welcome (coral-hub's task #26620), no key when there is no tunnel now. Against a FAKE server answered in the page (never the real Hub, ~/.coral or :8420):
//   a Hub with Live: today's page (the link is made, Who can watch and the box);
//   no Hub linked: "Link a Coral Hub to share a live view." with Link a Coral Hub (44 px at 390), nothing else to set up;
//   a Hub with no Live: "Coral Live isn't available on your Coral Hub yet.", no paste box, no steps, no list, no box, nothing made;
//   a Hub not connected now, or a list that cannot be read: it says so, nothing made;
//   two Hubs, one with Live: the link is made through that one only;
//   a Hub with Live that cannot make the link (create_unavailable): today's paste step, unchanged;
//   a draft link left from before on a Hub with no Live: its list and box are hidden too; a link already live: its page and Stop as today, whatever the Hub says.
// At 1280 (dark) and 390 (light); nothing wider than the page. Screenshots with CORAL_SCREENSHOT_DIR (hub-<case>-<width>).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;

const FAKE = `(() => {
    const H = window.__lh = { links: [], hubs: [], hubFail: false, createRefuse: '', calls: [], seq: 0 };
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
    const err = (status, error) => json({ error }, status);
    const view = l => ({ ...l, agents: [{ key: 'Lead Developer', role: 'Lead Developer', status: 'working', chat: false, in_view: true, draft_chat: false }], viewers: l.state === 'live' ? { count: 1, read: true } : undefined });
    const prev = window.fetch;
    window.fetch = (u, o = {}) => {
        const p = new URL(String(u), location.origin).pathname; const m = (o.method || 'GET').toUpperCase();
        if (!p.startsWith('/api/live/') && p !== '/api/cloud/links') return prev(u, o);
        const body = o.body ? JSON.parse(o.body) : null; H.calls.push(m + ' ' + p);
        if (p === '/api/cloud/links') return H.hubFail ? err(500, 'internal') : json({ links: H.hubs, max_links: 3, adding: [] });
        if (p === '/api/live/links' && m === 'GET') return json({ links: H.links.map(view), team_open: false });
        if (p === '/api/live/links' && m === 'POST') {
            H.created = body;
            if (H.createRefuse && !body.hub_link) return err(409, H.createRefuse);
            const l = { id: 'lv' + (++H.seq), team: body.team, hub: 'srv-' + H.seq, state: 'draft', paused_reason: '', created_by: 'Operator', expires_in: 'none', delay_s: 30, period_days: 7,
                draft: { agent_key: body.agent_key, chat_key: '', period_days: 7, expires_in: 'none', delay_s: 30 }, via: { id: body.via || 'lnk-0123abcd', name: 'Coral Hub', active: true } };
            H.links.push(l); return json(view(l));
        }
        const mm = p.match(/^\\/api\\/live\\/links\\/([^/]+)(\\/.*)?$/); const l = mm && H.links.find(x => x.id === mm[1]); const tail = mm?.[2] || '';
        if (!l) return err(404, 'not_found');
        if (tail === '/viewers' && m === 'GET') return json({ viewers: [{ id: 'v1', email: 'ana@example.com', added_by: 'computer' }], count: 1, max: 25, kept: [] });
        if (tail === '/views') return json(view(l));
        return err(404, 'not_found');
    };
})()`;

const HUB = (id, label, live) => ({ link_id: id, hub_origin: 'https://' + label.toLowerCase().replace(/\s+/g, '-') + '.example', label, state: 'active', max_mode: 'view', created_at: '2026-12-01T00:00:00Z', last_seen: null, last_error: null, ...(live === undefined ? {} : { live }) });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    const shot = async name => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', captureBeyondViewport: false })).data, 'base64')); };
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const page = `(() => { const d = document.querySelector('dialog.alp'); if (!d) return null; const n = d.querySelector('.alp-nolive'); const go = n && n.querySelector('button');
        return { nolive: n ? { hub: n.dataset.hub, text: n.textContent.replace(/\\s+/g, ' ').trim(), role: n.getAttribute('role'), go: go ? { text: go.textContent.trim(), h: Math.round(go.getBoundingClientRect().height) } : null } : null,
            paste: !!d.querySelector('.alp-linkstep, #alp-hub-link'), who: !!d.querySelector('.alp-who'), box: !!d.querySelector('.alp-read'), live: /Live since/.test(d.textContent), stop: [...d.querySelectorAll('button')].some(b => /^Stop/.test(b.textContent.trim())),
            steps: /paste its id|open Live|Go live needs/i.test(d.textContent), fits: document.documentElement.scrollWidth <= innerWidth + 1 && d.scrollWidth <= d.clientWidth + 1 }; })()`;
    const openWith = async (setup) => {
        await ev(`(() => { document.querySelector('dialog.alp')?.close(); const H = window.__lh; H.links = []; H.hubs = []; H.hubFail = false; H.createRefuse = ''; H.calls = []; H.created = null; ${setup}; return true; })()`);
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'agent_live_page.js'); window.__alp = await m.openLivePage({ team: 'billing-team', key: 'Lead Developer', local: true }); return true; })()`);
        await waitFor(`!!document.querySelector('dialog.alp') && !document.querySelector('dialog.alp').textContent.includes('Reading the list')`, 'the page', 8000);
        return ev(page);
    };
    const made = () => ev(`window.__lh.calls.filter(c => c === 'POST /api/live/links').length`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            const theme = width === 1280 ? 'dark' : 'light'; const mobile = width === 390; const t = String(width);
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await setTheme(ev, theme);
            await ev(FAKE);

            let p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub', true))}]`);
            check(`${t}: a Hub with Live: today's page, the link made, Who can watch and the box`, !p.nolive && p.who && p.box && !p.paste && (await made()) === 1, JSON.stringify(p));
            check(`${t}: a Hub with Live: the page fits`, p.fits);
            await shot(`hub-live-${width}`);

            p = await openWith(``);
            check(`${t}: no Hub linked: one line and Link a Coral Hub${mobile ? ', 44 px tall' : ''}`, p.nolive?.hub === 'none' && p.nolive.text.startsWith('Link a Coral Hub to share a live view.') && p.nolive.role === 'status' && p.nolive.go?.text === 'Link a Coral Hub' && (!mobile || p.nolive.go.h >= 44), JSON.stringify(p.nolive));
            check(`${t}: no Hub linked: nothing else to set up, nothing made`, !p.paste && !p.who && !p.box && !p.steps && (await made()) === 0, JSON.stringify(p));
            check(`${t}: no Hub linked: the page fits`, p.fits);
            await shot(`hub-none-${width}`);

            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub', false))}]`);
            check(`${t}: a Hub with no Live: "Coral Live isn't available on your Coral Hub yet."`, p.nolive?.hub === 'no_live' && p.nolive.text === "Coral Live isn't available on your Coral Hub yet." && !p.nolive.go, JSON.stringify(p.nolive));
            check(`${t}: a Hub with no Live: no paste box, no steps, no list, no box, nothing made`, !p.paste && !p.who && !p.box && !p.steps && (await made()) === 0, JSON.stringify(p));
            check(`${t}: a Hub with no Live: the page fits`, p.fits);
            await shot(`hub-no-live-${width}`);

            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub'))}]`);
            check(`${t}: a Hub not connected now (no live key): it says so, nothing made`, p.nolive?.hub === 'unknown' && /isn't connected right now/.test(p.nolive.text) && !p.paste && !p.who && (await made()) === 0, JSON.stringify(p));
            p = await openWith(`H.hubFail = true`);
            check(`${t}: a Hub list that cannot be read: the same, nothing made`, p.nolive?.hub === 'unknown' && !p.paste && !p.who && (await made()) === 0, JSON.stringify(p));

            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-aaaa1111', 'Self hosted', false))}, ${JSON.stringify(HUB('lnk-bbbb2222', 'Coral Hub', true))}]`);
            const via = await ev(`window.__lh.created && window.__lh.created.via`);
            check(`${t}: two Hubs, one with Live: the link is made through that one only`, !p.nolive && p.who && via === 'lnk-bbbb2222', JSON.stringify({ via, p }));

            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub', true))}]; H.createRefuse = 'create_unavailable'`);
            check(`${t}: a Hub with Live that cannot make the link: today's paste step`, !p.nolive && p.paste, JSON.stringify(p));

            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub', false))}]; H.links = [{ id: 'lv-old', team: 'billing-team', hub: 'srv-old', state: 'draft', paused_reason: '', created_by: 'Operator', expires_in: 'none', delay_s: 30, period_days: 7, draft: { agent_key: 'Lead Developer', chat_key: '', period_days: 7, expires_in: 'none', delay_s: 30 }, via: { id: 'lnk-0123abcd', name: 'Coral Hub', active: true } }]`);
            check(`${t}: a draft link left on a Hub with no Live: its list and box are hidden too`, p.nolive?.hub === 'no_live' && !p.who && !p.box && !p.paste && (await made()) === 0, JSON.stringify(p));

            const t0 = new Date(Date.now() - 60000).toISOString();
            p = await openWith(`H.hubs = [${JSON.stringify(HUB('lnk-0123abcd', 'Coral Hub', false))}]; H.links = [{ id: 'lv-live', team: 'billing-team', hub: 'srv-live', state: 'live', paused_reason: '', created_by: 'Operator', expires_in: 'none', delay_s: 30, period_days: 7, live_since: '${t0}', confirmed_at: '${t0}', reconfirm_due: '${new Date(Date.now() + 6 * 86400000).toISOString()}', draft: { agent_key: 'Lead Developer', chat_key: '', period_days: 7, expires_in: 'none', delay_s: 30 }, via: { id: 'lnk-0123abcd', name: 'Coral Hub', active: true } }]`);
            check(`${t}: a link already live: its page and Stop as today, whatever the Hub says`, !p.nolive && p.live && p.stop, JSON.stringify(p));
            await ev(`document.querySelector('dialog.alp')?.close(); true`);
        }
    } catch (e) { console.error('FAIL', e && e.stack || e); results.push(false); }
    await client.close().catch(() => {});
    const failed = results.filter(r => !r).length;
    console.log(`${results.length - failed} of ${results.length} checks passed`);
    process.exit(failed || !results.length ? 1 : 0);
})();
