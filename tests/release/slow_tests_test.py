"""slow_tests.py: every use of -short is found, anything it cannot run nightly is refused, and the workflows are wired to it (#27572)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's folder off the path
from slow_tests import ROOT, slow_tests, test_files

SKIP = 'func TestA(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("slow")\n\t}\n}\n'


class SlowTests(unittest.TestCase):
    def test_a_skip_is_found(self):
        self.assertEqual(slow_tests({'internal/a/a_test.go': SKIP}), ({'internal/a': ['TestA']}, []))

    def test_a_shortened_test_runs_nightly_too(self):
        source = 'func TestA(t *testing.T) {\n\tn := 100\n\tif testing.Short() {\n\t\tn = 1\n\t}\n}\n'
        self.assertEqual(slow_tests({'internal/a/a_test.go': source}), ({'internal/a': ['TestA']}, []))

    def test_a_go_list_guard_is_a_guard_not_a_slow_test(self):
        guard = SKIP.replace('"slow"', '"runs go list over every program"')
        files = {'internal/a/a_test.go': guard, 'internal/b/b_test.go': SKIP}
        self.assertEqual(slow_tests(files), ({'internal/b': ['TestA']}, []))
        self.assertEqual(slow_tests(files, guards=True), ({'internal/a': ['TestA']}, []))

    def test_the_release_safety_guards_are_all_found(self):
        found, _ = slow_tests(test_files(), guards=True)
        self.assertEqual({p: sorted(n) for p, n in found.items()}, {
            'internal/linktest': ['TestNoProgramImportsTheTestHelpers'],
            'internal/testguard': ['TestEveryTestPackageThatCanNameACoralAddressLinksTestguard', 'TestNoLibraryCoralUpdateLinksLoadsADLLByABareName', 'TestNoProductionFileImportsHttptest', 'TestShippedBinariesDoNotLinkTesting'],
            'internal/updater/testrig': ['TestNoReleasedProgramLinksTheRehearsalOrAFakeSigstore']})

    def test_the_gate_runs_the_guards_without_short_on_both_tag_sets(self):
        gate = (ROOT / '.github/workflows/go-tests.yml').read_text()
        self.assertEqual(gate.count('tests/release/slow_tests.py --guards'), 1)
        loop = gate.split('for TAGS in "" relaunchfixture')[1].split('tests/release/slow_tests.py --guards')[0]
        self.assertIn('${TAGS:+-tags "$TAGS"}', loop)
        self.assertNotIn('-short', loop.split('while read')[1])
        self.assertIn('for TAGS in "" relaunchfixture', gate)

    def test_a_use_outside_a_test_is_refused(self):
        source = SKIP.replace('TestA', 'helper')
        found, problems = slow_tests({'internal/a/a_test.go': source})
        self.assertEqual(found, {})
        self.assertEqual(len(problems), 1)

    def test_the_tree_has_only_what_the_nightly_run_can_run(self):
        found, problems = slow_tests(test_files())
        self.assertEqual(problems, [])
        self.assertTrue(found)

    def test_the_gate_runs_short_and_the_nightly_run_does_not(self):
        gate = (ROOT / '.github/workflows/go-tests.yml').read_text()
        self.assertIn('SHARD_SHORT=1 SHARD_TIMEOUT=45m sh tools/test_pkg_sharded.sh', gate)
        self.assertIn('go test -count=1 -short -p 4 -timeout 45m', gate)
        nightly = (ROOT / '.github/workflows/go-slow.yml').read_text()
        self.assertIn('schedule:', nightly)
        self.assertIn('tests/release/slow_tests.py', nightly)
        self.assertIn('go test -count=1 -timeout 30m ${TAGS:+-tags "$TAGS"} -run "$run" "$pkg"', nightly)


if __name__ == '__main__':
    unittest.main()
