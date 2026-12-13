/* The Launch Agent Team dialog's three steps (#6397, #7407): 1 Name and where it launches, 2 Members, 3 Start and team settings. Pure DOM: `data-stage` on the step says which page shows (css), and the buttons and the line under the title follow it. */
import { isPhoneBar } from './phone_layout.js';
export const TEAM_STEPS = ['team', 'members', 'start'];
const STEP_NAMES = { team: 'Name & folder', members: 'Members', start: 'Launch options' };

/** Under 640 px (the phone bar's width, and a phone turned sideways) a wizard's header arrow goes back one step and closes on the first (task #26287): its name says which. A wider window keeps "Back to the choices". */
export function phoneArrowLabel(root, label) {
    const arrow = root?.querySelector('.launch-back-btn');
    if (arrow) arrow.setAttribute('aria-label', isPhoneBar() ? label : 'Back to the choices');
}

export function currentTeamStep() {
    return document.getElementById('launch-step-team')?.dataset.stage || 'team';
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
    const name = (document.getElementById('team-board-name')?.value || '').trim();
    const sub = document.getElementById('team-stage-sub'); // read by screen readers only (task #24302: the step paragraph and the recap line are gone; the title carries the team's name)
    if (sub) sub.textContent = STEP_NAMES[step];
    const nav = document.getElementById('team-step-nav'); // the step line of the mock (v6, task #24302): names without numbers, a tick on a finished step, the open one bold
    if (nav) {
        nav.textContent = '';
        TEAM_STEPS.forEach((n, k) => {
            if (k) { const sep = document.createElement('span'); sep.className = 'team-step-sep'; sep.setAttribute('aria-hidden', 'true'); sep.textContent = '\u203a'; nav.append(sep); }
            const item = document.createElement(k === i ? 'strong' : 'span');
            if (k < i) { const tick = document.createElement('span'); tick.className = 'team-step-tick'; tick.setAttribute('aria-hidden', 'true'); tick.textContent = '\u2713'; item.append(tick, ' '); item.setAttribute('aria-label', `${NAV_NAMES[n]}, done`); }
            item.append(NAV_NAMES[n]);
            if (k === i) item.setAttribute('aria-current', 'step');
            nav.append(item);
        });
    }
    const count = document.getElementById('team-step-count'); // a phone's one line under the title, in place of the step line (task #26287); a screen reader hears the live line below
    if (count) count.textContent = `Step ${i + 1} of ${TEAM_STEPS.length} · ${NAV_NAMES[step]}`;
    phoneArrowLabel(root, i > 0 ? `Back to ${NAV_NAMES[TEAM_STEPS[i - 1]]}` : 'Close New team'); // not just Close: the header's ✕ is Close
    const tn = document.getElementById('team-title-name');
    if (tn) tn.textContent = step !== 'team' && name ? ` / ${name}` : '';
    const live = document.getElementById('team-step-live');
    if (live) live.textContent = `Step ${i + 1} of ${TEAM_STEPS.length}: ${STEP_NAMES[step]}`; // for a screen reader only: the visible line has no numbers (task #24302)
    document.dispatchEvent(new CustomEvent('team-step-shown', { detail: { step } }));
    if (focus) {
        const first = { team: '#team-board-name', members: '.team-card' }[step];
        (step === 'start' ? document.getElementById('team-goal') : document.querySelector(first))?.focus();
    }
}
