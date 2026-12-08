// What the New team dialog and its Edit member dialog (the team launch redesign, #7407; UI/UX's final v4 doc ad146b3a and mockup 25717f66) are looked up by in the new_team_* suites: role and accessible name, never an id or
// a class. Builds on helpers/new_agent.js (its __na has the name, text, vis and box functions); install(ev) adds window.__nt: dlg(rx) is the visible role=dialog whose name matches, find(dlg, selector, rx) the visible
// control in it, rows(dlg) the member rows (the one button of each, named "Edit <role>" and described by "<provider>, <model>"), roles(dlg) their role names in order.
const na = require('./new_agent');
const SOURCE = `(() => {
    const A = window.__na;
    const dlg = rx => [...document.querySelectorAll('[role=dialog]')].filter(A.vis).find(d => rx.test(A.name(d))) || null;
    const find = (d, sel, rx) => d ? [...d.querySelectorAll(sel)].filter(A.vis).find(e => rx.test(A.name(e))) || null : null;
    const rows = d => d ? [...d.querySelectorAll('.team-agent-row .team-agent-edit-btn')].filter(A.vis) : []; // a row's one button, "Edit <role>" (its provider and model are its description, #10836)
    const roles = d => rows(d).map(b => A.name(b).replace(/^Edit /, ''));
    const panel = d => { if (!d) return null; const r = d.getBoundingClientRect(); const full = r.width >= innerWidth - 1 && r.height >= innerHeight - 1; const c = full ? [...d.children].find(e => A.vis(e) && e.getBoundingClientRect().width > 100) : null; return c || d; };
    const buttons = d => d ? [...d.querySelectorAll('button')].filter(A.vis).map(b => ({ name: A.name(b), ...A.box(b), disabled: b.disabled, ariaDisabled: b.getAttribute('aria-disabled') })) : [];
    const tablist = d => d ? [...d.querySelectorAll('[role=tablist]')].filter(A.vis)[0] || null : null; // the visible one: the Launch dialog holds New agent's step 3 tablist too, hidden
    window.__nt = { dlg, find, rows, roles, panel, buttons, tablist };
    return true;
})()`;
// Only the made-up folders used by wizard fixtures exist here. Other paths keep
// their real responses, including explicit missing/unreadable-folder tests.
const stubFolders = ev => ev(`(() => { const real=window.fetch; window.fetch=(u,o)=>{const p=new URL(String(u),location.href);return p.pathname==='/api/filesystem/list'&&['/work/payments-app','/work/repo'].includes(p.searchParams.get('path'))?Promise.resolve(Response.json({path:p.searchParams.get('path'),entries:[]})):real(u,o);};return true;})()`);
const install = async ev => { await na.install(ev); await stubFolders(ev); return ev(SOURCE); };
const N = {
    team: /^New team$/i, member: /^(Edit|Add) member/i,
    teamName: /^Team name/i, folder: /^Folder/i, recents: /^Recent folders$/i, machine: /^Computer$/i, address: /^Another computer's address$/i,
    template: /template/i, bulk: /^Workers' model/i, orchBulk: /^Orchestrators' model/i, section: /section$/i,
    cancel: /^Cancel$/i, back: /^Back$/i, next: /^Next$/i, launch: /^Launch team$/i, save: /^Save member$/i, addMember: /^\+?\s*Add member$/i, addOrch: /^Add Orchestrator$/i,
    tabs: ['First task', 'How agents work', 'Check on agents', 'Share with other teams', 'Reusable instructions', 'Workers'], memberTabs: ['Agent', 'Permissions', 'Skills', 'Advanced'], // the sections of a member's settings page; its role and prompt are the persona page before it (#7861); Workers is step 3's team roles (task #25214)
};
// The step the dialog is on, said as the suites always read it ("Step 2 of 3: Members"): the step line shows names without numbers now (task #24302), so the number is the open step's place in it and the words are the old ones.
const STEP_WORDS = ['Your team', 'Members', 'Start and team settings'];
const STEP_JS = `(() => { const d = window.__nt.dlg(${N.team}); if (!d) return ''; const nav = d.querySelector('#team-step-nav'); const items = nav ? [...nav.querySelectorAll('span:not(.team-step-sep):not(.team-step-tick), strong')].filter(e => !e.closest('.team-step-tick')) : []; const at = items.findIndex(e => e.getAttribute('aria-current') === 'step'); return at < 0 ? '' : 'Step ' + (at + 1) + ' of 3: ' + ${JSON.stringify(STEP_WORDS)}[at]; })`;
const stepLine = ev => ev(`(${STEP_JS})()`);
// Open New team as a person does: the Launch dialog, then the Team choice.
async function openNewTeam(ev, waitFor) {
    await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="team"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
    await require('./new_agent').passComputerStep(ev, waitFor);
    await waitFor(`!!window.__nt.dlg(${N.team})`, 'the New team dialog (role=dialog named New team)', 6000);
}
// The steps of the flow, the same in every suite: T(ev, waitFor) gives click(sel, rx), type(sel, rx, value), pick(select, text) and to(step, opts) that fills what each step needs and presses Next.
const T = (ev, waitFor) => {
    const openMore = () => ev(`(() => { const b = document.getElementById('team-more-toggle'); if (b && b.getAttribute('aria-expanded') === 'false' && b.getClientRects().length) b.click(); return true; })()`);
    const t = {
        click: async (sel, rx, within = N.team) => { assert_(await ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${within}), ${JSON.stringify(sel)}, ${rx}); if (!e) return false; e.click(); return true; })()`), `no visible ${sel} named ${rx} in the dialog`); },
        type: (sel, rx, v, within = N.team) => ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${within}), ${JSON.stringify(sel)}, ${rx}); if (!e) return false; e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
        has: (sel, rx, within = N.team) => ev(`!!window.__nt.find(window.__nt.dlg(${within}), ${JSON.stringify(sel)}, ${rx})`),
        pick: async (rx, text, within = N.team) => { if (rx === N.template) await openMore(); return ev(`(() => { const s = window.__nt.find(window.__nt.dlg(${within}), 'select', ${rx}); if (!s) return false; const o = [...s.options].find(o => ${text}.test(o.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`) },
        step: n => waitFor(`/^Step ${n} of 3/.test((${STEP_JS})())`, `step ${n} of 3`, 5000),
        // to(n): fills what each step needs and presses Next; a step that does not come up says which one, so a setup that fails is not swallowed (#7511: new_team_members had 4 of 9 scenarios red on Windows with an empty log).
        to: async (n, { name = 'alpha', folder = '/work/payments-app', template, task = 'Build a small invoice calculator with tests and a README' } = {}) => { // task: step 3's first-task box opens empty and Launch team is off until it has words (task #22821); '' leaves it empty
            const need = async (ok, what) => assert_(await ok, `the setup to step ${n} did not come up: ${what}`);
            const pickTemplate = async tpl => { const names = await ev(`(() => { const s = window.__nt.find(window.__nt.dlg(${N.team}), 'select', ${N.template}); return s ? [...s.options].map(o => o.textContent.trim()) : null; })()`); await need(t.pick(N.template, tpl), `no template named ${tpl} among ${JSON.stringify(names)}`); };
            await need(t.type('input', N.teamName, name), 'no Team name field'); await need(t.type('input', N.folder, folder), 'no Folder field');
            if (n >= 2) { await t.click('button', N.next); await t.step(2); if (n === 2 && template) await pickTemplate(template); }
            if (n >= 3) { const tpl = template === undefined ? /Coding/ : template; if (tpl) await pickTemplate(tpl); await t.click('button', N.next); await t.step(3); if (task) await ev(`(() => { const box = document.getElementById('team-goal'); if (!box) return false; box.value = ${JSON.stringify(task)}; box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); }
        },
        rect: () => ev(`(() => { const p = window.__nt.panel(window.__nt.dlg(${N.team})); return p ? window.__na.box(p) : null; })()`),
    };
    return t;
};
// The member dialog is the Launch dialog's agent step in a second mode (#7861): the same element as New team, so while it is open the team's own rows are hidden (dlg(N.team) is null). Add member opens on the persona page (the Role),
// Edit member on the settings page (sections Agent, Permissions, Advanced); Next and Back move between the two, and Save member is on the settings page.
const M = (ev, waitFor) => {
    const click = async (rx, what) => assert_(await ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${N.member}), 'button', ${rx}); if (!e) return false; e.click(); return true; })()`), what);
    const m = {
        onPersona: () => ev(`!!window.__nt.find(window.__nt.dlg(${N.member}), 'input', /^Role$/i)`),
        open: () => ev(`!!window.__nt.dlg(${N.member})`),
        toPersona: async () => { if (!(await m.onPersona())) await click(N.back, 'no Back button to reach the persona page'); await waitFor(`!!window.__nt.find(window.__nt.dlg(${N.member}), 'input', /^Role$/i)`, 'the persona page (Role)', 4000); },
        toSettings: async () => { if (await m.onPersona()) await click(N.next, 'no Next button to reach the settings page'); await waitFor(`!!window.__nt.find(window.__nt.dlg(${N.member}), 'button', ${N.save})`, 'the settings page (Save member)', 4000); },
        setRole: async v => { await m.toPersona(); assert_(await ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${N.member}), 'input', /^Role$/i); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`), 'no Role field'); },
        // a section of the settings page: a tab, or the Section select on a phone
        section: async name => { await m.toSettings(); await ev(`(() => { const d = window.__nt.dlg(${N.member}); const tab = [...d.querySelectorAll('[role=tab]')].filter(window.__na.vis).find(x => window.__na.name(x) === ${JSON.stringify(name)}); if (tab) { tab.click(); return true; } const s = window.__nt.find(d, 'select', ${N.section}); if (!s) return false; const o = [...s.options].find(o => o.textContent.trim() === ${JSON.stringify(name)}); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); },
        save: async () => { await m.toSettings(); await click(N.save, 'no Save member button'); await waitFor(`!window.__nt.dlg(${N.member}) && !!window.__nt.dlg(${N.team})`, 'Save member returns to New team', 4000); },
        cancel: async () => { await click(N.cancel, 'no Cancel button'); await waitFor(`!window.__nt.dlg(${N.member}) && !!window.__nt.dlg(${N.team})`, 'Cancel returns to New team', 4000); },
    };
    return m;
};
function assert_(ok, msg) { if (!ok) throw new Error(msg); }
module.exports = { stubFolders, T, M, SOURCE, install, N, stepLine, openNewTeam, scenarios: na.scenarios, stubModels: na.stubModels };
