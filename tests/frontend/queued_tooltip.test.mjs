// #30713: Sidebar 'queued' pill hover/focus tooltip explains what the agent is queued on
// (waiting_resource, blocked_by, start_after, parked, queued_count, legacy fallback, XSS safety).
import assert from 'node:assert/strict';
import { installDom } from './helpers/jsdom_env.mjs';

const dom = installDom();
const { window } = dom;
const { document } = window;
window.innerWidth = 1280;
window.innerHeight = 800;

const { withTaskLine } = await import('../../coral-go/pkg/frontend/static/status_groups.js');
const { state } = await import('../../coral-go/pkg/frontend/static/state.js');
state.settings = { ...(state.settings || {}), show_task_line: true };

const baseRow = (id, name = 'Frontend Dev 8') =>
    `<li class="session-group-item" data-session-id="${id}" data-server="local">`
    + `<div class="session-info">`
    + `<div class="session-name-row"><span class="session-label">${name}</span><span class="session-name-spacer"></span><span class="session-time">1m</span></div>`
    + `</div>`
    + `<div class="session-tooltip"></div>`
    + `</li>`;

const renderRow = (id, boardTask) => {
    const html = withTaskLine(baseRow(id), {
        session_id: id,
        name: id,
        display_name: 'Frontend Dev 8',
        board_project: 'coral-go-team',
        working: false,
        waiting_for_input: false,
        board_task: boardTask,
    });
    const ul = document.createElement('ul');
    ul.innerHTML = html;
    document.body.append(ul);
    const li = ul.firstElementChild;
    for (const pill of li.querySelectorAll('.status-queued')) {
        pill.getBoundingClientRect = () => ({ left: 180, right: 232, top: 120, bottom: 138, width: 52, height: 18 });
    }
    return { ul, li, pill: li.querySelector('.session-name-row > .status-queued'), linePill: li.querySelector('.task-line-queued') };
};

const hoverOpen = pill => {
    pill.dispatchEvent(new window.Event('pointerover', { bubbles: true }));
    return document.getElementById('queued-reason-tooltip');
};

const hoverLeave = pill => {
    pill.dispatchEvent(new window.Event('pointerout', { bubbles: true }));
};

try {
    // 1. waiting_resource + queued_count
    {
        const { ul, li, pill, linePill } = renderRow('s-res', {
            id: 30713,
            title: 'Run frontend checks',
            status: 'pending',
            waiting_resource: 'mini',
            queued_count: 3,
        });
        assert.ok(pill && linePill, 'both .status-queued and .task-line-queued render');
        assert.equal(pill.textContent, 'queued', 'pill visible text stays queued');
        assert.equal(linePill.textContent, 'queued', 'task-line pill visible text stays queued');
        assert.ok(pill.getAttribute('title')?.includes('Queued on resource: mini'), `name pill title mentions resource: ${pill.getAttribute('title')}`);
        assert.ok(linePill.getAttribute('title')?.includes('Queued on resource: mini'), `task-line pill title mentions resource: ${linePill.getAttribute('title')}`);
        assert.ok(pill.getAttribute('aria-label')?.includes('Queued on resource: mini'), 'aria-label mentions resource');
        assert.equal(pill.getAttribute('tabindex'), '0', 'pill is keyboard focusable');
        assert.equal(linePill.getAttribute('tabindex'), '0', 'task-line pill is keyboard focusable');

        const tip = hoverOpen(pill);
        assert.ok(tip, 'hover opens #queued-reason-tooltip');
        assert.equal(tip.getAttribute('role'), 'tooltip');
        assert.equal(pill.getAttribute('aria-describedby'), tip.id);
        assert.equal(pill.hasAttribute('title'), false, 'native title stashed while custom tooltip is open');
        assert.equal(li.classList.contains('queued-tip-open'), true, 'row suppresses .session-tooltip while queued tooltip is open');
        assert.ok(tip.textContent.includes('Queued on resource: mini'), `tooltip shows resource: ${tip.textContent}`);
        assert.ok(tip.textContent.includes('Task #30713: Run frontend checks'), `tooltip shows task: ${tip.textContent}`);
        assert.ok(tip.textContent.includes('+2 more queued'), `tooltip shows queued_count: ${tip.textContent}`);

        hoverLeave(pill);
        assert.equal(document.getElementById('queued-reason-tooltip'), null, 'pointerout closes tooltip');
        assert.equal(li.classList.contains('queued-tip-open'), false, 'row releases .session-tooltip suppression');
        assert.ok(pill.getAttribute('title')?.includes('Queued on resource: mini'), 'native title restored after close');
        ul.remove();
    }

    // 2. blocked_by (6 blockers -> caps at 5 + "+1 more blockers")
    {
        const blockers = Array.from({ length: 6 }, (_, i) => ({ id: 500 + i, title: `Prerequisite ${i + 1}` }));
        const { ul, pill } = renderRow('s-block', {
            id: 600,
            title: 'Land release batch',
            status: 'pending',
            blocked_by: blockers,
        });
        const tip = hoverOpen(pill);
        assert.ok(tip, 'blocked_by tooltip opens');
        for (let i = 0; i < 5; i++) {
            assert.ok(tip.textContent.includes(`Blocked by #${500 + i} Prerequisite ${i + 1}`), `lists blocker ${i + 1}: ${tip.textContent}`);
        }
        assert.equal(tip.textContent.includes('Prerequisite 6'), false, 'caps listed blockers at 5');
        assert.ok(tip.textContent.includes('+1 more blockers'), `shows overflow blocker count: ${tip.textContent}`);
        assert.ok(tip.textContent.includes('Task #600: Land release batch'), 'includes queued task');
        hoverLeave(pill);
        ul.remove();
    }

    // 3. start_after (RFC3339 -> local time)
    {
        const { ul, pill } = renderRow('s-sched', {
            id: 601,
            title: 'Nightly rollup',
            status: 'pending',
            start_after: '2027-01-02T15:30:00Z',
        });
        const tip = hoverOpen(pill);
        assert.ok(tip, 'start_after tooltip opens');
        assert.match(tip.textContent, /Scheduled for .+/i, `shows Scheduled for local time: ${tip.textContent}`);
        assert.equal(tip.textContent.includes('2027-01-02T15:30:00Z'), false, 'formats RFC3339 into human local time');
        assert.ok(tip.textContent.includes('Task #601: Nightly rollup'), 'includes queued task');
        hoverLeave(pill);
        ul.remove();
    }

    // 4. parked (--later)
    {
        const { ul, pill } = renderRow('s-park', {
            id: 602,
            title: 'Deferred cleanup',
            status: 'pending',
            parked: true,
        });
        const tip = hoverOpen(pill);
        assert.ok(tip, 'parked tooltip opens');
        assert.ok(tip.textContent.includes('Parked in backlog (--later)'), `shows parked reason: ${tip.textContent}`);
        assert.ok(tip.textContent.includes('Task #602: Deferred cleanup'), 'includes queued task');
        hoverLeave(pill);
        ul.remove();
    }

    // 5. Legacy fallback ({ id, title, status } only) + keyboard focus + Escape dismiss
    {
        const { ul, pill, linePill } = renderRow('s-legacy', {
            id: 42,
            title: 'Legacy queued item',
            status: 'pending',
        });
        assert.equal(pill.getAttribute('title'), 'Task #42: Legacy queued item — waiting to be claimed');
        assert.equal(linePill.getAttribute('title'), 'Task #42: Legacy queued item — waiting to be claimed');
        pill.focus();
        pill.dispatchEvent(new window.Event('focusin', { bubbles: true }));
        const tip = document.getElementById('queued-reason-tooltip');
        assert.ok(tip, 'keyboard focus opens tooltip');
        assert.ok(tip.textContent.includes('Task #42: Legacy queued item'), `fallback shows task: ${tip.textContent}`);
        assert.match(tip.textContent, /waiting to be claimed/i, `fallback shows waiting reason: ${tip.textContent}`);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(document.getElementById('queued-reason-tooltip'), null, 'Escape closes focused tooltip');
        ul.remove();
    }

    // 6. XSS safety: raw HTML/attributes in resource, blocker title, and task title never execute or inject nodes
    {
        const xss = '<img src=x onerror=alert(1)>" onmouseover="alert(2)';
        const { ul, pill } = renderRow('s-xss', {
            id: 777,
            title: `Fix ${xss}`,
            status: 'pending',
            waiting_resource: xss,
            blocked_by: [{ id: 776, title: xss }],
        });
        assert.equal(ul.querySelectorAll('img, script').length, 0, 'rendered row contains zero injected HTML elements');
        const tip = hoverOpen(pill);
        assert.ok(tip, 'XSS payload tooltip opens safely');
        assert.equal(tip.querySelectorAll('img, script').length, 0, 'tooltip contains zero injected HTML elements');
        assert.ok(tip.textContent.includes('<img src=x onerror=alert(1)>'), 'HTML payload rendered strictly as plain text');
        hoverLeave(pill);
        ul.remove();
    }

    console.log('PASS queued_tooltip: all queued reasons (waiting_resource, blocked_by, start_after, parked, queued_count, legacy fallback), keyboard focus/Escape, and XSS safety verified');
} finally {
    dom.window.close();
}
