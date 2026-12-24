// Task #28947: runRenderSignature detects real run/step/job changes and stays equal when a poll returns unchanged data.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

globalThis.location = { protocol: 'http:', host: 'x', search: '' };
const here = path.dirname(fileURLToPath(import.meta.url));
const { runRenderSignature, updateRunElapsedInPlace } = await import(pathToFileURL(path.resolve(here, '../../coral-go/pkg/frontend/static/workflow_run_html.js')).href);

const baseRun = () => ({
    id: 77,
    workflow_id: 9,
    workflow_name: 'Nightly',
    status: 'running',
    trigger_type: 'ui',
    started_at: '2026-12-24T08:00:00Z',
    finished_at: null,
    error_msg: '',
    error_code: '',
    agent_type: '',
    steps: [
        { name: 'Checkout', type: 'shell', status: 'completed', started_at: '2026-12-24T08:00:00Z', finished_at: '2026-12-24T08:00:03Z', exit_code: 0, output_tail: 'ok', error_tail: '', files: ['stdout.txt'], session_id: '', session_name: '' },
        { name: 'Build', type: 'shell', status: 'running', started_at: '2026-12-24T08:00:03Z', finished_at: null, exit_code: null, output_tail: 'step 1\nstep 2', error_tail: '', files: [], session_id: '', session_name: '' },
    ],
});

const s0 = runRenderSignature(baseRun(), null);
assert.equal(runRenderSignature(baseRun(), null), s0, 'identical run objects produce the same signature');

// Run-level changes
for (const [label, mutate] of [
    ['run status', r => { r.status = 'completed'; }],
    ['finished_at', r => { r.finished_at = '2026-12-24T08:01:00Z'; }],
    ['error_msg', r => { r.error_msg = 'step 2 failed'; }],
    ['error_code', r => { r.error_code = 'not_signed_in'; }],
    ['agent_type', r => { r.agent_type = 'claude'; }],
    ['workflow_name', r => { r.workflow_name = 'Renamed'; }],
    ['step status', r => { r.steps[1].status = 'completed'; }],
    ['step finished_at', r => { r.steps[1].finished_at = '2026-12-24T08:00:40Z'; }],
    ['step exit_code', r => { r.steps[1].exit_code = 0; }],
    ['step output_tail new line', r => { r.steps[1].output_tail = 'step 1\nstep 2\nstep 3'; }],
    ['step output_tail same-length scroll', r => { r.steps[1].output_tail = 'step 2\nstep 3'; }],
    ['step error_tail', r => { r.steps[1].error_tail = 'boom'; }],
    ['step files', r => { r.steps[1].files = ['stderr.txt']; }],
    ['step session_id', r => { r.steps[1].session_id = 'sess-1'; }],
    ['step session_name', r => { r.steps[1].session_name = 'builder-1'; }],
]) {
    const r = baseRun();
    mutate(r);
    assert.notEqual(runRenderSignature(r, null), s0, `${label} change must alter signature`);
}

assert.notEqual(runRenderSignature(baseRun(), { id: 4, name: 'Nightly job' }), s0, 'job attribution change must alter signature');
assert.notEqual(
    runRenderSignature(baseRun(), { id: 4, name: 'Nightly job' }),
    runRenderSignature(baseRun(), { id: 4, name: 'Renamed job' }),
    'job rename must alter signature',
);

// updateRunElapsedInPlace refreshes meta elapsed text and active step timings in place without replacing nodes.
{
    const mkSpan = (text, cls = '') => ({
        textContent: text,
        classList: { contains: c => cls.split(/\s+/).includes(c) },
    });
    const startedSpan = mkSpan('Started Dec 24, 12:00 AM, running 5 s');
    const step1Timing = mkSpan('3 s');
    const step2Timing = mkSpan('2 s...', 'wf-run-step-timing wf-timing-active');
    const container = {
        querySelector: sel => sel === '.wf-run-meta'
            ? { children: [mkSpan('running'), mkSpan('Run by you'), startedSpan] }
            : null,
        querySelectorAll: sel => sel === '.wf-run-step'
            ? [
                { querySelector: () => null },
                { querySelector: s => s === '.wf-timing-active' ? step2Timing : null },
            ]
            : [],
    };
    const run = baseRun();
    updateRunElapsedInPlace(container, run, new Date('2026-12-24T08:00:15Z'));
    assert.match(startedSpan.textContent, /, running 15 s$/, 'meta elapsed span updates in place');
    assert.equal(step2Timing.textContent, '12 s...', 'active step timing updates in place');
    assert.equal(step1Timing.textContent, '3 s', 'completed step timing untouched');

    // Finished run does not overwrite meta elapsed span
    const finished = { ...baseRun(), status: 'completed', finished_at: '2026-12-24T08:00:20Z' };
    startedSpan.textContent = 'Started Dec 24, 12:00 AM, took 20 s';
    updateRunElapsedInPlace(container, finished, new Date('2026-12-24T08:05:00Z'));
    assert.equal(startedSpan.textContent, 'Started Dec 24, 12:00 AM, took 20 s', 'finished run meta span left unchanged');

    // Error span in child[2] (when started_at is missing or unexpected) is never overwritten
    const errSpan = mkSpan('Error!', 'wf-run-error');
    const errContainer = {
        querySelector: sel => sel === '.wf-run-meta'
            ? { children: [mkSpan('failed'), mkSpan('Run by you'), errSpan] }
            : null,
        querySelectorAll: () => [],
    };
    updateRunElapsedInPlace(errContainer, run, new Date('2026-12-24T08:00:15Z'));
    assert.equal(errSpan.textContent, 'Error!', 'error span is never overwritten');
}

console.log('workflow_run_sig: ok');
