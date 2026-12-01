/* The Launch Agent Team dialog's three steps (#6397, #7407): 1 Name and where it launches, 2 Members, 3 Start and team settings. Pure DOM: `data-stage` on the step says which page shows (css), and the buttons and the line under the title follow it. */
export const TEAM_STEPS = ['team', 'members', 'start'];
const STEP_NAMES = { team: 'Your team', members: 'Members', start: 'Start and team settings' };

export function currentTeamStep() {
    return document.getElementById('launch-step-team')?.dataset.stage || 'team';
}

/** The folder in the step line, as the end of its path ("…/Coral/first-team"): a whole path wrapped over four lines on a phone. A tap shows all of it and another shortens it (#11401). Text only: a path is the person's. */
function folderButton(dir) {
    const short = dir.length <= 34 ? dir : '…/' + dir.split(/[\\/]+/).filter(Boolean).slice(-2).join('/');
    if (short === dir) { const t = document.createElement('span'); t.className = 'team-sub-path'; t.textContent = dir; return t; } // a path that is all there is nothing to open: text, not a disabled button (a 47 x 17 target nobody can press)
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'team-sub-path'; b.textContent = short; b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', `Folder ${dir}`);
    b.addEventListener('click', () => { const open = b.getAttribute('aria-expanded') !== 'true'; b.setAttribute('aria-expanded', String(open)); b.textContent = open ? dir : short; });
    return b;
}

const NAV_NAMES = { team: 'Name & folder', members: 'Members', start: 'Launch options' };

export function showTeamStep(step, { focus = false } = {}) {
    const i = TEAM_STEPS.indexOf(step);
    if (i < 0) return;
    const root = document.getElementById('launch-step-team');
    if (!root) return;
    root.dataset.stage = step;
    document.getElementById('launch-modal')?.setAttribute('data-team-stage', step); // the Machine row above belongs to step 1 only (css)
    for (const name of TEAM_STEPS) {
        const panel = document.getElementById(`team-panel-${name}`);
        if (panel) panel.hidden = name !== step;
    }
    const back = document.getElementById('launch-team-back');
    const next = document.getElementById('launch-team-next');
    const go = document.getElementById('launch-team-go');
    if (back) back.hidden = i === 0;
    if (next) next.hidden = i === TEAM_STEPS.length - 1;
    if (go) go.hidden = i !== TEAM_STEPS.length - 1;
    const name = (document.getElementById('team-board-name')?.value || '').trim(), dir = (document.getElementById('launch-team-dir')?.value || '').trim();
    const sub = document.getElementById('team-stage-sub');
    if (sub) {
        sub.textContent = '';
        sub.append(`Step ${i + 1} of ${TEAM_STEPS.length}: ${STEP_NAMES[step]}`);
        if (step !== 'team' && (name || dir)) { // the recap line of the title: the team and where (text only: a name and a path are the person's)
            sub.append('. ');
            if (name) { const b = document.createElement('b'); b.textContent = name; sub.append(b); }
            if (name && dir) sub.append(' in ');
            if (dir) sub.append(folderButton(dir));
        }
    }
    const nav = document.getElementById('team-step-nav'); // the step line of the mock (v5, task #23238): done steps ticked, the open one bold, the rest numbered
    if (nav) {
        nav.textContent = '';
        TEAM_STEPS.forEach((n, k) => {
            const item = document.createElement(k === i ? 'strong' : 'span');
            item.textContent = `${k < i ? '\u2713' : k + 1} ${NAV_NAMES[n]}`;
            if (k === i) item.setAttribute('aria-current', 'step');
            nav.append(item);
        });
    }
    const tn = document.getElementById('team-title-name');
    if (tn) tn.textContent = step !== 'team' && name ? ` / ${name}` : '';
    const live = document.getElementById('team-step-live');
    if (live) live.textContent = `Step ${i + 1} of ${TEAM_STEPS.length}: ${STEP_NAMES[step]}`;
    document.dispatchEvent(new CustomEvent('team-step-shown', { detail: { step } }));
    if (focus) {
        const first = { team: '#team-board-name', members: '.team-card' }[step];
        (step === 'start' ? document.getElementById('team-goal') : document.querySelector(first))?.focus();
    }
}
