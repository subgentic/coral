"""Integration contracts for package-list sharding, using disposable Go packages."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("test_pkg_sharded.sh").resolve()
FIXTURE = '''package fixture
import ("fmt"; "os"; "testing")
func record(name string) { f, e := os.OpenFile(os.Getenv("SHARD_RECORD"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600); if e != nil { panic(e) }; defer f.Close(); f.WriteString("PACKAGE:"+name+"\\n") }
func TestRegular(t *testing.T) { record("TestRegular") }
// shard: alone
func TestAlone(t *testing.T) { record("TestAlone") }
func FuzzSeed(f *testing.F) { f.Add("seed"); f.Fuzz(func(t *testing.T, s string) { record("FuzzSeed") }) }
func Example() { record("Example"); fmt.Println("hello")
// Output: hello
}
'''

class PackageListContracts(unittest.TestCase):
    def test_packages_run_all_kinds_once_with_tags_and_package_workdirs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "go.mod").write_text("module shardfixture\n\ngo 1.23\n")
            for name in ("first", "second"):
                pkg = root / name
                pkg.mkdir()
                (pkg / "fixture_test.go").write_text(FIXTURE.replace("PACKAGE", name))
                (pkg / "tag_test.go").write_text('//go:build fixture && other\n\npackage fixture\nimport ("os"; "testing")\nfunc TestTagged(t *testing.T) { if _, err := os.Stat("fixture_test.go"); err != nil { t.Fatal(err) }; record("TestTagged") }\n')
            (root / "empty").mkdir()
            (root / "empty" / "empty.go").write_text("package empty\n")
            record = root / "ran.txt"
            env = dict(os.environ, SHARD_RECORD=str(record), SHARD_TIMES="3")
            result = subprocess.run(["sh", str(SCRIPT), "./first ./second ./empty", "2", "-tags", "fixture other"], cwd=root, env=env, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertCountEqual(record.read_text().splitlines(), [f"{pkg}:{kind}" for pkg in ("first", "second") for kind in ("TestRegular", "TestAlone", "FuzzSeed", "Example", "TestTagged")])
            self.assertIn("package shardfixture/first: exit 0", result.stdout)
            self.assertIn("package shardfixture/second: exit 0", result.stdout)
            (root / "second" / "fail_test.go").write_text('package fixture\nimport "testing"\nfunc TestFailure(t *testing.T) { t.Fatal("fixture failure") }\n')
            failed = subprocess.run(["sh", str(SCRIPT), "./first ./second", "2"], cwd=root, env=env, text=True, capture_output=True)
            self.assertEqual(failed.returncode, 1, failed.stdout + failed.stderr)
            self.assertIn("fixture failure", failed.stdout)

    def test_invalid_shard_count_refuses_before_building(self):
        result = subprocess.run(["sh", str(SCRIPT), "./missing", "0"], text=True, capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn("positive integer", result.stderr)

if __name__ == "__main__":
    unittest.main()
