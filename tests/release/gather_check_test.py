#!/usr/bin/env python3
"""Tests for tools/devops/gather_check.py (task #27279): no network, no Coral, a throwaway repository, a fake runner and a fake coral-board."""
import os, stat, subprocess, sys, tempfile, unittest, io, contextlib, json

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "tools", "devops")
sys.path.insert(0, HERE)
import gather_check as g

CDP_RED = "FAIL    a_browser.test.js  (3.0s, 1 attempts)  [shard 1]  exit=1\n      [FAIL] the strip says {} on port http://127.0.0.1:41735/x - got 12345\n      1 of 3 failed\nPASS    b_browser.test.js  (1.0s)  [shard 2]\n"


class Parsing(unittest.TestCase):
    def test_cdp_text_is_the_first_failing_check_without_ports_and_numbers(self):
        r = g.parse_cdp(CDP_RED)
        self.assertEqual(list(r), ["cdp:a_browser"])
        self.assertIn("PORT", r["cdp:a_browser"]); self.assertNotIn("12345", r["cdp:a_browser"])

    def test_go_failures(self):
        log = "--- FAIL: TestOne (0.01s)\n    one_test.go:12: want 3, got 4\nFAIL\nFAIL\tx/pkg [build failed]\n--- FAIL: TestOne/sub (0s)\n"
        r = g.parse_go(log)
        self.assertEqual(r["go:TestOne"], "one_test.go:12: want 3, got 4"); self.assertEqual(r["go:x/pkg"], "build failed"); self.assertNotIn("go:TestOne/sub", r)

    def test_a_red_that_says_something_else_is_new_and_an_inherited_red_is_not(self):
        before = {"cdp:a": "old words", "cdp:b": "same"}
        now = {"cdp:a": "new words", "cdp:b": "same", "cdp:c": "fresh"}
        self.assertEqual(g.new_failures(before, now), {"cdp:a": "new words", "cdp:c": "fresh"})


class Bisecting(unittest.TestCase):
    def test_finds_the_first_bad_commit_in_log_steps(self):
        for first in range(7):
            commits = list(range(7)); calls = []
            def bad(c): calls.append(c); return c >= first
            self.assertEqual(g.bisect(commits, bad), first); self.assertLessEqual(len(calls), 4)

    def test_none_when_the_head_is_not_bad(self):
        self.assertIsNone(g.bisect([1, 2, 3], lambda c: False))


class Whole(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="gct.")
        self.env = dict(os.environ, GIT_AUTHOR_NAME="Ann", GIT_AUTHOR_EMAIL="a@example.invalid", GIT_COMMITTER_NAME="Ann", GIT_COMMITTER_EMAIL="a@example.invalid", CORAL_TELEMETRY_DISABLED="1")
        os.environ.update(self.env)
        self.repo = os.path.join(self.d, "repo"); os.mkdir(self.repo)
        self.git("init", "-q", "-b", "gather"); self.commit("base", "f0")
        self.base = self.head()
        self.bindir = os.path.join(self.d, "bin"); os.mkdir(self.bindir)
        self.calls = os.path.join(self.d, "calls.txt")
        self.script(os.path.join(self.bindir, "coral-board"), f'#!/bin/sh\necho "$@" >> {self.calls}\ncat >/dev/null\nif [ "$1 $2" = "task detail" ]; then echo \'worked_by: "Frontend Dev"\'; fi\nexit ${{BOARD_RC:-0}}\n')
        self.script(os.path.join(self.d, "runner"), '#!/bin/sh\n# red when the checked-out tree has the file "bad"; the text says what the file holds\nprintf "ok  \\tpkg\\t1s\\n"\nif [ -f "$1/bad" ]; then printf "FAIL    a_browser.test.js  (1.0s, 1 attempts)  [shard 1]  exit=1\\n      [FAIL] %s\\n0/1 suites passed in 1s, 1 FAILED\\n" "$(cat $1/bad)"; else echo "1/1 suites passed in 1s"; fi\n')
        os.environ["GATHER_CHECK_RUNNER"] = os.path.join(self.d, "runner")
        os.environ["PATH"] = self.bindir + os.pathsep + os.environ["PATH"]
        os.environ["GATHER_CHECK_STATE"] = os.path.join(self.d, "state")

    def script(self, p, text):
        with open(p, "w") as fh:
            fh.write(text)
        os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)

    def git(self, *a): return subprocess.run(["git", *a], cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()
    def read(self, p):
        with open(p) as fh:
            return fh.read()

    def head(self): return self.git("rev-parse", "HEAD")
    def commit(self, subject, name, content="x"):
        subprocess.run(["git", "checkout", "-q", "gather"], cwd=self.repo, capture_output=True)  # the tool leaves the worktree detached
        with open(os.path.join(self.repo, name), "w") as fh:
            fh.write(content)
        self.git("add", "-A"); self.git("commit", "-q", "-m", subject)

    def run_check(self, *extra):
        out = io.StringIO(); cwd = os.getcwd(); os.chdir(self.repo)
        try:
            with contextlib.redirect_stdout(out):
                rc = g.main(["--branch", "gather", "--task", "27084", "--no-fetch", "--base", self.base, *extra])
        finally:
            os.chdir(cwd)
        return rc, out.getvalue()

    def test_names_the_first_bad_pick_files_the_task_and_remembers_the_head(self):
        self.commit("Pick one (task #11111)", "p1"); self.commit("Pick two (task #22222)", "bad", "the strip is wrong")
        bad = self.head(); self.commit("Pick three (task #33333)", "p3")
        rc, out = self.run_check("--file-tasks")
        self.assertEqual(rc, 1); self.assertIn(bad[:10], out)
        calls = self.read(self.calls)
        self.assertIn("task add Fix: a_browser red on gather since " + bad[:10], calls); self.assertIn("--follow-up 22222", calls); self.assertIn("--assignee Frontend Dev", calls)
        self.assertIn("post --task 27084", calls)
        self.assertEqual(json.loads(self.read(os.path.join(os.environ["GATHER_CHECK_STATE"], "gather.json")))["head"], self.head())
        rc2, out2 = self.run_check()  # nothing new since
        self.assertEqual(rc2, 0); self.assertIn("no new pick", out2)

    def test_an_inherited_red_is_not_blamed_on_the_next_pick_but_a_changed_text_is(self):
        self.commit("Old break (task #1111)", "bad", "old words"); old = self.head()
        os.makedirs(os.environ["GATHER_CHECK_STATE"], exist_ok=True)
        # the previous head was checked, and was red with 'old words'
        with open(os.path.join(os.environ["GATHER_CHECK_STATE"], "gather.json"), "w") as fh:
            fh.write(json.dumps({"head": old, "failing": {"cdp:a_browser": "old words"}}))
        self.commit("Innocent (task #2222)", "p2")
        rc, out = self.run_check()
        self.assertEqual(rc, 0); self.assertIn("new (not red with that text before): 0", out)
        self.commit("Changes the words (task #3333)", "bad", "other words"); culprit = self.head()
        rc, out = self.run_check()
        self.assertEqual(rc, 1); self.assertIn(culprit[:10], out)

    def test_without_file_tasks_it_prints_the_command_and_files_nothing(self):
        self.commit("Break (task #4444)", "bad", "words")
        rc, out = self.run_check()
        self.assertEqual(rc, 1); self.assertIn("To file the fix task: coral-board task add", out)
        self.assertFalse(os.path.exists(self.calls) and "task add" in self.read(self.calls))

    def test_a_run_that_did_not_run_stops_with_an_error_and_is_never_green(self):
        self.script(os.path.join(self.d, "runner"), "#!/bin/sh\necho 'claim refused' >&2\nexit 125\n")
        self.commit("Pick (task #6666)", "p1")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc, out = self.run_check()
        self.assertEqual(rc, 2); self.assertIn("did not run", err.getvalue()); self.assertNotIn("red now: 0", out)
        self.assertFalse(os.path.exists(os.path.join(os.environ["GATHER_CHECK_STATE"], "gather.json")))

    def test_a_runner_that_exits_0_with_a_usage_error_stops_and_writes_no_state(self):
        self.script(os.path.join(self.d, "runner"), "#!/bin/sh\necho 'usage error' >&2\nexit 0\n")
        self.commit("Pick (task #7777)", "p1")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc, out = self.run_check()
        self.assertEqual(rc, 2); self.assertIn("did not run", err.getvalue())
        self.assertFalse(os.path.exists(os.path.join(os.environ["GATHER_CHECK_STATE"], "gather.json")))

    def test_a_red_run_that_exits_non_zero_still_counts_as_ran(self):
        self.assertTrue(g.ran(1, "FAIL a_browser.test.js\n3/4 suites passed in 9s", [], ["a_browser"]))
        self.assertTrue(g.ran(1, "--- FAIL: TestX (0.1s)\nFAIL\tpkg\t1s", ["./pkg"], []))
        self.assertFalse(g.ran(125, "", [], ["a_browser"]))
        self.assertFalse(g.ran(125, "no output", ["./pkg"], []))
        self.assertFalse(g.ran(0, "", [], ["a_browser"]))
        self.assertFalse(g.ran(0, "usage error", ["./pkg"], []))
        self.assertTrue(g.ran(0, "ok  \tpkg\t1s", ["./pkg"], []))

    def test_the_claim_command_stays_under_8kb_for_hundreds_of_suites_and_shards_routes(self):
        names = ["suite_number_%03d_with_a_long_descriptive_browser_name_browser" % i for i in range(400)]
        sc = g.script(["./internal/server/routes", "./internal/testguard"], names)
        self.assertLess(len(sc), 8000); self.assertIn("--only-file", sc); self.assertNotIn("--only ", sc)
        self.assertIn("test_pkg_sharded.sh ./internal/server/routes 2", sc); self.assertIn("go test -count=1 -timeout 45m ./internal/testguard)", sc)
        blob = sc.split("echo ")[1].split(" |")[0]
        import base64, gzip
        self.assertEqual(gzip.decompress(base64.b64decode(blob)).decode().split("\n"), names)

    def test_the_author_cannot_take_it_so_it_falls_back(self):
        self.commit("Break (task #5555)", "bad", "words")
        # fails only the first add (with --assignee Frontend Dev)
        self.script(os.path.join(self.bindir, "coral-board"), f'#!/bin/sh\necho "$@" >> {self.calls}\ncat >/dev/null\nif [ "$1 $2" = "task detail" ]; then echo \'worked_by: "Frontend Dev"\'; fi\ncase "$*" in *"--assignee Frontend Dev"*) exit 1;; esac\nexit 0\n')
        rc, out = self.run_check("--file-tasks")
        self.assertIn("--assignee Orchestrator", self.read(self.calls)); self.assertIn("assigned to Orchestrator", out)


if __name__ == "__main__":
    unittest.main()
