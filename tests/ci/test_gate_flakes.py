#!/usr/bin/env python3
"""Tests of tests/ci/gate_flakes.py (task #24960). Run: python3 -m unittest discover -s tests/ci -v   (no network, no Coral: coral-board is a recording stand-in)."""
import json, os, shutil, subprocess, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gate_flakes as g

OUT = 'AssertionError: the first failure\n  at line 12'


def row(test, status, *attempt_statuses):
    r = {'test': test, 'status': status, 'attempts': [{'status': s, **({'output': OUT + ' #%d' % i} if s != 'pass' else {})} for i, s in enumerate(attempt_statuses)]}
    return r


class Flakes(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix='gf.')
        self.addCleanup(shutil.rmtree, self.d, True)

    def put(self, folder, rows):
        os.makedirs(os.path.join(self.d, folder), exist_ok=True)
        p = os.path.join(self.d, folder, 'results.json')
        with open(p, 'w') as f:
            json.dump(rows, f)
        return p

    def test_a_suite_that_passed_only_on_the_runners_retry_is_a_flake_with_its_first_failure(self):
        p = self.put('cdp-0-a1', [row('a.test.js', 'pass', 'pass'), row('b.test.js', 'flaky', 'fail', 'pass')])
        fl = g.flakes([p], 'abc123', '9')
        self.assertEqual([(f['test'], f['kind'], f['commit'], f['run_id']) for f in fl], [('b.test.js', 'runner-retry', 'abc123', '9')])
        self.assertIn('the first failure', fl[0]['first_failure'])
        self.assertTrue(fl[0]['first_failure'].endswith('#0'), 'the FIRST failing attempt, not a later one')

    def test_a_suite_that_failed_in_the_first_attempt_of_a_part_and_passed_in_the_rerun_is_a_flake(self):
        a1 = self.put('cdp-2-a1', [row('x.test.js', 'fail', 'fail', 'fail'), row('y.test.js', 'pass', 'pass')])
        a2 = self.put('cdp-2-a2', [row('x.test.js', 'pass', 'pass'), row('y.test.js', 'pass', 'pass')])
        fl = g.flakes([a1, a2], 'c', '1')
        self.assertEqual([(f['test'], f['kind']) for f in fl], [('x.test.js', 'job-rerun')])
        self.assertIn('the first failure', fl[0]['first_failure'])

    def test_a_suite_that_still_fails_in_the_newest_attempt_is_a_failure_not_a_flake(self):
        a1 = self.put('cdp-1-a1', [row('x.test.js', 'fail', 'fail', 'fail')])
        a2 = self.put('cdp-1-a2', [row('x.test.js', 'fail', 'fail', 'fail')])
        self.assertEqual(g.flakes([a1, a2]), [])

    def test_a_clean_run_has_none_and_a_file_that_cannot_be_read_is_skipped(self):
        p = self.put('cdp-0-a1', [row('a.test.js', 'pass', 'pass')])
        self.assertEqual(g.flakes([p, os.path.join(self.d, 'nope.json')]), [])

    def test_the_other_parts_attempts_do_not_mix(self):
        a1 = self.put('cdp-1-a1', [row('x.test.js', 'fail', 'fail')])
        other = self.put('cdp-3-a2', [row('x.test.js', 'pass', 'pass')])  # part 3's rerun does not clear part 1
        self.assertEqual(g.flakes([a1, other]), [])


class Filing(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix='gf.')
        self.addCleanup(shutil.rmtree, self.d, True)
        self.log = os.path.join(self.d, 'calls.log')
        self.listing = os.path.join(self.d, 'list.txt')
        self.wr(self.listing, '')
        stub = os.path.join(self.d, 'coral-board')
        self.wr(stub, '#!/bin/sh\nif [ "$2" = list ]; then cat "%s"; exit 0; fi\nprintf \'%%s\\n\' "$*" >> "%s"\n' % (self.listing, self.log))
        os.chmod(stub, 0o755)
        self.env = dict(os.environ, PATH=self.d + ':' + os.environ['PATH'])
        self.res = os.path.join(self.d, 'cdp-0-a1')
        os.makedirs(self.res)
        self.dump([row('b.test.js', 'flaky', 'fail', 'pass')])

    def wr(self, p, v):
        with open(p, 'w') as f:
            f.write(v)

    def dump(self, rows):
        with open(os.path.join(self.res, 'results.json'), 'w') as f:
            json.dump(rows, f)

    def run_cli(self, *extra):
        return subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gate_flakes.py'), '--commit', 'deadbeef', '--run', '77', *extra, os.path.join(self.res, 'results.json')], env=self.env, capture_output=True, text=True)

    def test_a_flake_exits_3_and_files_a_task_with_the_test_the_commit_and_the_first_failure(self):
        r = self.run_cli('--file-tasks')
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)
        with open(self.log) as f:
            call = f.read()
        self.assertIn('task add Flake: b.test.js', call)
        self.assertIn('deadbeef', call)
        self.assertIn('the first failure', call)
        self.assertIn('--assignee Orchestrator', call)

    def test_an_open_task_with_the_same_title_is_not_filed_again(self):
        self.wr(self.listing, '#9 in_progress high Someone  Flake: b.test.js\n')
        r = self.run_cli('--file-tasks')
        self.assertEqual(r.returncode, 3)
        self.assertFalse(os.path.exists(self.log), 'nothing filed twice')

    def test_dry_run_files_nothing(self):
        self.run_cli('--file-tasks', '--dry-run')
        self.assertFalse(os.path.exists(self.log))

    def test_no_flakes_exits_0_and_files_nothing(self):
        self.dump([row('a.test.js', 'pass', 'pass')])
        r = self.run_cli('--file-tasks')
        self.assertEqual(r.returncode, 0)
        self.assertFalse(os.path.exists(self.log))


if __name__ == '__main__':
    unittest.main()
