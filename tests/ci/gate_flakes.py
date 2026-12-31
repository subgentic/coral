#!/usr/bin/env python3
"""gate_flakes.py: a gate test that fails and then passes on a second try is a flake task (task #24960, the Operator's test audit). Whether it also fails the gate
(task #27573, the Operator's goal #460 approval of 2026-12-17: "a retry pass needs no new gate"):
  blocking False  the runner's in-job retry passed it (runner-retry), or a part re-run passed a suite that had already passed on its retry there: the gate stays
                  green, the suite is reported FLAKY and gets a flake task. A suite that failed once and passed once is not proof of a product break, and a new
                  40-minute gate for it cost v2.1.48 four gates (goal #460 audit).
  blocking True   a suite that failed BOTH attempts in a part (status fail or timeout) and passed only when the part was re-run (job-rerun): it stays a failed gate,
                  as before. Nothing that fails twice in a row turns green.

Two second tries exist in the CDP gate and both count here:
  runner-retry  run_cdp_suites.mjs ran a failed suite again and it passed (results.json status "flaky");
  job-rerun     a part was re-run (GitHub "re-run failed jobs": results land in cdp-<part>-a<attempt>) and a suite that failed or timed out in an earlier attempt passed in the newest one.
A suite that is not green in its part's newest attempt is a plain failure, not a flake: it is not listed here.

Library: flakes(paths, commit, run_id) -> [{test, kind, blocking, part, commit, run_id, first_failure}], paths being results.json files (a file under a folder named cdp-<part>-a<attempt> is that part's attempt; any other is attempt 1 of its own part).
CLI:  gate_flakes.py [--commit SHA] [--run ID] [--out flakes.json] [--file-tasks [--dry-run] [--goal N]] results.json...
      --file-tasks files one task per flake with `coral-board task add` (assignee $FLAKE_ASSIGNEE, default Orchestrator; goal --goal, else $FLAKE_GOAL,
      else 386, the test audit goal: a board that requires a goal refuses a task without one, task #30210), unless an open task of the same title exists. Exit 0 with none, 3 when flakes were found (so a caller can fail on it)."""
import json, os, re, subprocess, sys

_ATTEMPT = re.compile(r'cdp-(\d+)-a(\d+)$')
_FIRST_FAIL_MAX = 3000


def _part_attempt(path):
    folder = os.path.basename(os.path.dirname(os.path.abspath(path)))
    m = _ATTEMPT.search(folder)
    return (m.group(1), int(m.group(2))) if m else (os.path.abspath(path), 1)


def _first_failure(row):
    outs = [a.get('output', '') for a in row.get('attempts', []) if a.get('status') != 'pass' and a.get('output')]
    text = outs[0] if outs else (row.get('output') or '')
    return text[:_FIRST_FAIL_MAX]


def flakes(paths, commit='', run_id=''):
    parts = {}  # part -> {attempt: rows}
    for p in paths:
        try:
            with open(p) as fh:
                rows = json.load(fh)
        except (OSError, ValueError):
            continue
        if not isinstance(rows, list):
            continue
        part, attempt = _part_attempt(p)
        parts.setdefault(part, {})[attempt] = rows
    found = {}
    for part, by_attempt in parts.items():
        latest = max(by_attempt)
        newest = {r['test']: r for r in by_attempt[latest] if isinstance(r, dict) and 'test' in r}
        for attempt in sorted(by_attempt):
            for r in by_attempt[attempt]:
                if not isinstance(r, dict) or 'test' not in r:
                    continue
                t = r['test']
                if attempt == latest and r.get('status') == 'flaky':
                    kind, blocking = 'runner-retry', False
                elif attempt < latest and r.get('status') in ('fail', 'timeout', 'flaky') and newest.get(t, {}).get('status') in ('pass', 'flaky'):
                    kind, blocking = 'job-rerun', r.get('status') != 'flaky'  # failed both attempts in that part: still a failed gate
                else:
                    continue
                if t in found and found[t]['kind'] == 'job-rerun':
                    found[t]['blocking'] = found[t]['blocking'] or blocking  # any attempt that failed twice keeps it blocking
                    continue  # the first attempt's failure is the one to show
                found[t] = {'test': t, 'kind': kind, 'blocking': blocking, 'part': part, 'commit': commit, 'run_id': str(run_id), 'first_failure': _first_failure(r)}
    return [found[t] for t in sorted(found)]


def title_of(f):
    return 'Flake: ' + f['test']


def body_of(f):
    how = {'runner-retry': 'failed, then passed on the runner\'s retry in the same run', 'job-rerun': 'failed in a gate part, then passed when the part was re-run'}[f['kind']]
    return '\n'.join([
        f"The gate test {f['test']} {how}. " + ("It failed both attempts in a part, so the gate failed." if f.get('blocking') else "The gate stayed green (task #27573: a retry pass needs no new gate), so this task is how the flake gets fixed.") + " Fix the cause, not the retry.",
        f"Commit: {f['commit'] or 'unknown'}" + (f"   Run: {f['run_id']}" if f['run_id'] else ''),
        "A flake is fixed in the product when the product is wrong, otherwise in the test's measure (never a retry, skip or raised timeout). Stating a cause and attaching the first failure below is the rule of task #24957 (3).",
        '', 'First failure output:', f['first_failure'] or '(none was recorded)'])


DEFAULT_GOAL = '386'


def file_tasks(fl, dry_run=False, run=subprocess.run, goal=DEFAULT_GOAL):
    """Files a task per flake unless an open one with the title exists; returns the titles filed (or that would be)."""
    existing = run(['coral-board', 'task', 'list'], capture_output=True, text=True).stdout if not dry_run else ''
    filed = []
    for f in fl:
        t = title_of(f)
        if t in existing and not re.search(re.escape(t) + r'.*(completed|cancelled)', existing):
            continue
        cmd = ['coral-board', 'task', 'add', t, '--assignee', os.environ.get('FLAKE_ASSIGNEE', 'Orchestrator'), '--priority', 'high', '--goal', goal, '--body', body_of(f)]
        if dry_run:
            print('would run:', ' '.join(cmd[:4]), '--goal', goal, '...')
        else:
            run(cmd, check=True)
        filed.append(t)
    return filed


def main(argv):
    commit, run_id, out, do_file, dry, paths = os.environ.get('GITHUB_SHA', ''), os.environ.get('GITHUB_RUN_ID', ''), '', False, False, []
    goal = os.environ.get('FLAKE_GOAL') or DEFAULT_GOAL
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ('--commit', '--run', '--out', '--goal') and i + 1 < len(argv):
            v = argv[i + 1]
            if a == '--commit': commit = v
            elif a == '--run': run_id = v
            elif a == '--goal': goal = v
            else: out = v
            i += 2
            continue
        if a == '--file-tasks': do_file = True
        elif a == '--dry-run': dry = True
        else: paths.append(a)
        i += 1
    if not goal.isdigit():
        print(f'gate_flakes.py: --goal (or FLAKE_GOAL) must be a goal number, got {goal!r}', file=sys.stderr)
        return 2
    fl = flakes(paths, commit, run_id)
    if out:
        with open(out, 'w') as o:
            json.dump(fl, o, indent=1)
    for f in fl:
        print(f"FLAKE ({f['kind']}): {f['test']}")
    if do_file and fl:
        for t in file_tasks(fl, dry, goal=goal):
            print('filed:' if not dry else 'would file:', t)
    return 3 if fl else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
