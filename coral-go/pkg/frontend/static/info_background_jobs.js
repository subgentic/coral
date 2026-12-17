/* Background jobs in the lazy Info tab (#26351). Only discovered job ids reach the output route;
 * commands and output are text nodes. One opened tail, bounded to 4 KB, on the visible tab's slow beat. */
import { state } from './state.js';
import { serverFetch, currentServer, isCloud, isLocalServer } from './server_base.js';
import { pollEvery } from './overload.js';
import { copyText } from './utils.js';
import { importOnce } from './import_once.js';
const { keepPlace } = await importOnce('./keep_place.js');

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, ...(text === undefined ? {} : { textContent: text }) });
const running = j => ['running', 'starting'].includes(j.status);
const seconds = (a, b) => Math.max(0, Math.floor((b - Date.parse(a)) / 1000));
const duration = s => s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
let generation = 0, view = null, timer = null, busy = false, opened = null, expanded = true, all = false, jobs = [], lastRead = 0;
let section, body, count, toggle, drawn = '';
function ensure() {
    if (section) return;
    section = el('section', 'info-sec info-bg'); section.id = 'info-background-jobs'; section.hidden = true;
    const head = el('div', 'info-sec-head'), title = el('h3', 'info-sec-title');
    toggle = el('button', 'info-sec-toggle'); toggle.type = 'button'; toggle.setAttribute('aria-expanded', 'true'); toggle.setAttribute('aria-controls', 'info-background-body');
    const chev = document.querySelector('#info-sec-reminders-toggle .info-chev').cloneNode(true);
    count = el('span', 'info-count'); toggle.append(chev, el('span', '', 'Background jobs'), count); title.append(toggle); head.append(title);
    body = el('div', 'info-sec-body info-bg-body'); body.id = 'info-background-body'; section.append(head, body);
    document.getElementById('info-sec-reminders').before(section);
    toggle.addEventListener('click', () => { expanded = !expanded; toggle.setAttribute('aria-expanded', String(expanded)); body.hidden = !expanded; }); // listener-ok: one lazy section header, kept for the page's life
}
function visible() {
    return view && view.current() && state.currentSession?.session_id === view.sid && currentServer() === view.server && !document.hidden && document.getElementById('agentic-panel-info')?.classList.contains('active') && document.body.dataset.dockOpen !== '0';
}
export function clearBackgroundJobs() {
    drawn = ''; generation++; view = null; opened = null; jobs = []; all = false; busy = false; lastRead = 0;
    clearInterval(timer); timer = null;
    if (section) { section.hidden = true; body.replaceChildren(); }
}
function rowState(j) {
    if (j.status === 'starting') return 'Starting';
    if (running(j)) return 'Running';
    if (j.exit_code === 0) return 'Ended ok';
    if (j.exit_code != null) return `Ended, exit ${j.exit_code}`;
    return j.status === 'stopped' ? 'Stopped' : 'Ended, exit unknown';
}
function draw() {
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    const focusId = focused?.id, scrollLeft = focused?.scrollLeft;
    const now = Date.now();
    jobs = jobs.filter(j => running(j) || j.ended_at && seconds(j.ended_at, now) < 300);
    jobs.sort((a, b) => Number(running(b)) - Number(running(a)) || Date.parse(b.started_at) - Date.parse(a.started_at));
    section.hidden = jobs.length === 0;
    count.textContent = jobs.some(running) ? `${jobs.filter(running).length} running` : view.quality === 'end_only' ? '' : 'none running';
    const signature = JSON.stringify([jobs.map(j => [j.id, j.command, j.description, j.status, j.exit_code, j.started_at, j.ended_at, j.kind, j.has_output]), opened, all, view.type]);
    if (signature === drawn) {
        for (const j of jobs) {
            const row = document.getElementById(`info-bg-row-${j.id}`); if (!row) continue;
            row.querySelector('.info-bg-duration').textContent = `${running(j) ? '' : 'ran '}${duration(seconds(j.started_at, running(j) ? now : Date.parse(j.ended_at) || now))}`;
            if (!running(j)) row.querySelector('.info-bg-meta').lastChild.textContent = ` · ${view.type === 'codex' ? 'Background terminal' : ['agy', 'antigravity'].includes(view.type) ? 'Job' : /^monitor$/i.test(j.kind) ? 'Monitor' : 'Shell'} · ended ${duration(seconds(j.ended_at, now))} ago`;
        }
        return;
    }
    drawn = signature;
    body.replaceChildren();
    for (const j of (all ? jobs : jobs.slice(0, 10))) {
        const active = opened === j.id, row = el('div', 'info-bg-job'); row.dataset.job = String(j.id); row.dataset.placeKey = String(j.id);
        const button = el('button', 'list-row info-bg-row'); button.id = `info-bg-row-${j.id}`; button.type = 'button'; button.title = j.command || j.description;
        button.setAttribute('aria-expanded', String(active)); button.setAttribute('aria-controls', `info-bg-detail-${j.id}`);
        const top = el('span', 'info-bg-top'), chev = document.querySelector('#info-sec-reminders-toggle .info-chev').cloneNode(true);
        const dot = el('span', `info-bg-dot ${running(j) ? 'info-bg-running' : j.exit_code != null && j.exit_code !== 0 ? 'info-bg-ended info-bg-failed-dot' : 'info-bg-ended'}`); dot.setAttribute('aria-hidden', 'true');
        top.append(chev, dot, el('span', 'info-bg-command', j.command || j.description || 'Background job'), el('span', 'info-bg-duration', `${running(j) ? '' : 'ran '}${duration(seconds(j.started_at, running(j) ? now : Date.parse(j.ended_at) || now))}`));
        const meta = el('span', 'info-bg-meta'), status = el('span', j.exit_code != null && j.exit_code !== 0 ? 'info-bg-failed' : '', rowState(j));
        const kind = view.type === 'codex' ? 'Background terminal' : ['agy', 'antigravity'].includes(view.type) ? 'Job' : /^monitor$/i.test(j.kind) ? 'Monitor' : 'Shell';
        const when = running(j) ? `started ${new Date(j.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `ended ${duration(seconds(j.ended_at, now))} ago`;
        meta.append(status, document.createTextNode(` · ${kind} · ${when}`)); button.append(top, meta);
        button.addEventListener('click', () => { opened = active ? null : j.id; draw(); if (opened !== null) readTail(); }); // listener-ok: each job's row is replaced when its list is drawn
        row.append(button);
        const detail = el('div', 'info-bg-detail'); detail.id = `info-bg-detail-${j.id}`; detail.hidden = !active;
        if (active) {
            detail.append(el('div', 'info-lab', 'Command'));
            const full = el('div', 'info-bg-full', j.command || j.description || ''), copy = el('button', 'info-ico-act'); copy.id = `info-bg-copy-${j.id}`; copy.type = 'button';
            const icon = el('span', 'material-icons', 'content_copy'); icon.setAttribute('aria-hidden', 'true'); copy.append(icon); copy.setAttribute('aria-label', 'Copy job command');
            copy.addEventListener('click', () => copyText(j.command || j.description || '')); // listener-ok: the opened command's Copy button, replaced with its row
            full.append(copy); detail.append(full);
            if (j.has_output) {
                const tail = el('pre', 'info-bg-tail', j._tail ?? 'Reading output…'); tail.id = `info-bg-tail-${j.id}`; tail.tabIndex = 0;
                tail.setAttribute('role', 'region'); tail.setAttribute('aria-label', `Last lines of ${j.command || j.description || 'Background job'}`);
                detail.append(el('div', 'info-lab', 'Last lines'), tail, el('p', 'info-bg-note', 'Tail only.'));
            }
            else detail.append(el('p', 'info-bg-note', 'No output to show for this job.'));
        }
        row.append(detail); body.append(row);
    }
    if (jobs.length > 10) {
        const more = el('button', 'info-act', all ? 'Show fewer' : `Show all ${jobs.length}`); more.id = 'info-bg-more'; more.type = 'button';
        more.addEventListener('click', () => { all = !all; draw(); }); // listener-ok: the current list's Show all control
        body.append(more);
    }
    if (jobs.some(j => !running(j))) body.append(el('p', 'info-bg-note info-bg-retention', 'Ended jobs stay here for 5 minutes.'));
    if (focusId) { const target = document.getElementById(focusId); target?.focus({ preventScroll: true }); if (target) target.scrollLeft = scrollLeft; }
}
let tailBusy = false;
async function readTail() {
    const v = view, gen = generation, id = opened, j = jobs.find(x => x.id === id);
    if (!v || !j?.has_output || tailBusy || !visible() || !expanded) return;
    tailBusy = true;
    try {
        const r = await serverFetch(v.server, `${v.base}/${encodeURIComponent(id)}/output?session_id=${encodeURIComponent(v.sid)}&tail=4096`);
        const answer = r.ok ? await r.json() : null;
        if (gen !== generation || opened !== id || !visible()) return;
        j._tail = answer ? String(answer.output ?? '') : 'The output could not be read.';
        const pre = document.querySelector(`#info-bg-detail-${id} .info-bg-tail`); if (pre && pre.textContent !== j._tail) pre.textContent = j._tail;
    } catch { if (gen === generation && opened === id) { const pre = document.querySelector(`#info-bg-detail-${id} .info-bg-tail`); if (pre) pre.textContent = 'The output could not be read.'; } }
    finally { tailBusy = false; }
}
async function refresh() {
    if (!visible() || busy || Date.now() - lastRead < 5000) return;
    const v = view, gen = generation; busy = true; lastRead = Date.now();
    try {
        const r = await serverFetch(v.server, `${v.base}?session_id=${encodeURIComponent(v.sid)}`), answer = r.ok ? await r.json() : null;
        if (gen !== generation || !visible()) return;
        if (!answer || !Array.isArray(answer.jobs)) { drawn = ''; section.hidden = false; body.replaceChildren(el('p', 'info-bg-note', 'Background jobs could not be read.')); count.textContent = ''; return; }
        view.quality = answer.quality;
        jobs = answer.jobs.filter(j => Number.isSafeInteger(j.id) && j.id > 0).map(j => ({ ...j, _tail: jobs.find(old => old.id === j.id)?._tail }));
        keepPlace(body, draw); await readTail();
    } catch { if (gen === generation && visible()) { drawn = ''; section.hidden = false; body.replaceChildren(el('p', 'info-bg-note', 'Background jobs could not be read.')); } }
    finally { if (gen === generation) busy = false; }
}
export async function showBackgroundJobs({ name, sid, server, current, type }) {
    clearBackgroundJobs();
    if (isCloud() || !isLocalServer(server)) return;
    if (!sid || !['claude', 'codex', 'agy', 'antigravity'].includes(type)) return;
    ensure(); view = { sid, server, current, type, base: `/api/sessions/live/${encodeURIComponent(name)}/background-jobs` };
    await refresh();
    if (!view || !current()) return;
    timer = pollEvery(() => { if (!view?.current()) { clearBackgroundJobs(); return; } refresh(); }, 5000, { machine: () => server, agentView: true });
}
