package testguard

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// A shared test harness that starts a test Coral server must use the mock-agent sandbox (#4354): an
// isolated HOME and a stub for every CLI-backed agent type first on PATH, so a run can never reach the
// operator's real CLI or write to the real ~/.claude. Two leaks happened before the sandbox existed (a
// perf harness started real Claude CLIs; a mock run wrote transcripts into the real ~/.claude/projects).
//
// This lint is INVERTED from the first version (#4354, Security's SHOULD): it flags ANY script under
// tests/ or tools/ that STARTS THE CORAL SERVER but does not reference the sandbox -- regardless of
// whether it names a mock agent -- unless the script is on the allowlist below, each with a one-line
// reason. The old form only checked a script that both launched coral AND named mock-agent/cli_path,
// so a harness that started coral and agents without naming a mock slipped through; and its "coral"
// match was case-sensitive, so a launch through $CORAL_BIN was invisible. A new harness now fails this
// lint until its author either wires the sandbox or adds an allowlist entry with a reason.
//
// "Uses the sandbox" = it references coral_test_sandbox (bash) or REAL_CLI_WAS_CALLED (the node stub
// marker in run_cdp_suites.mjs).
//
// Caching note: this reads scripts under tests/ and tools/, outside this Go module, so `go test` may
// serve a cached pass after a harness is edited without touching any .go file. Run it fresh (go test
// -count=1 ./internal/testguard) to be sure; a failure is never cached. A touch of this file busts it.

var (
	// A reference to the coral SERVER executable, anywhere in the file (case-insensitive): building or
	// running ./cmd/coral, $CORAL_BIN / $BIN/coral, a path that ends in /coral used as a binary, or a
	// bare "coral" argv entry. A server run through a variable (BINARY="$DIR/coral"; "$BINARY" --port)
	// is caught because the assignment matches the /coral path here.
	reCoralExe = regexp.MustCompile(`(?i)(?:\$\{?coral_bin\}?|\$\{?bin\}?/coral\b|go\s+(?:build|run)\b[^\n]*\./cmd/coral\b|[="'\x60]\S*/coral["'\x60\s]|[/"' \x60]coral["' \x60])`)
	// A coral server-run flag on a line (these flags belong to the coral server, not to other commands).
	reServerFlags = regexp.MustCompile(`--host\b|--port\b|--home\b|--backend\b|--cloud-url\b|--no-browser\b`)
	// coral-<subtool> tokens are not the server; they are stripped from a line before the flag match.
	reCoralSubIsh = regexp.MustCompile(`(?i)coral-(?:board|agent|hook[a-z-]*|tray|coordination|shadow|app|command)`)
	reSandbox     = regexp.MustCompile(`coral_test_sandbox|REAL_CLI_WAS_CALLED`)
)

// allowlistReasons: a script that starts the coral server but legitimately must NOT use the sandbox.
// The key is the path relative to the repo root; the value is the reason (shown if the entry is stale).
var allowlistReasons = map[string]string{
	"tests/latency/analytics/run.sh":                 "an opt-in latency measurement (task #24599): it starts only a dev-tag Coral build on 127.0.0.1 with a fresh CORAL_DATA_DIR, --cloud-url off and telemetry off, launches no agent at all (seeded data, no sessions), so no agent CLI can start",
	"tests/frontend/installed_tray_guard.test.mjs":   "feeds the installed-Coral guard's functions made-up process lists (#5293, #234); it starts no server and no agent, so there is nothing to sandbox",
	"tests/release/install_sh_test.sh":               "starts no server: it runs install.sh against a stub tarball whose coral is a one-line script that prints coral-amd64, and only checks that the closing text names `coral --no-browser`, `coral cloud connect` and `--cloud-url` (task #23352); the lint reads those quoted words as a server launch",
	"tests/release/operator_cli_smoke.sh":            "an env -i smoke of the CLI with no agents; the stub PATH and isolated HOME would defeat its clean-environment purpose",
	"tests/release/smoke_linux.sh":                   "runs the release tarball's server in an env -i with only system dirs on PATH and cli_path_claude set to the stand-in CLI (smoke_macos/standin_cli.py) before any launch; no real agent CLI can start, and the sandbox's stub PATH would defeat the point of testing the shipped binaries",
	"tests/release/update_rehearsal.sh":              "starts the real server of a release it built in an env -i with only system dirs on PATH, an isolated HOME and data folder, and launches no agent at all (it only posts a board message), so no agent CLI can start; a stub PATH would defeat running the programs a release ships",
	"tests/release/update_real.sh":                   "runs the released app's server (a real release from GitHub) in an env -i with only system dirs on PATH, an isolated HOME and data folder, telemetry off and cli_path_claude set to the stand-in CLI (smoke_macos/standin_cli.py) before the one launch; no real agent",
	"tests/release/update_real_linux.sh":             "runs the released tarball's server (a real release from GitHub) in an env -i with only system dirs on PATH, an isolated HOME and data folder, telemetry off and cli_path_claude set to the stand-in CLI (smoke_macos/standin_cli.py) before any launch; no real agent CLI can start, and the sandbox would stub the very CLI the stand-in replaces",
	"tests/release/smoke_macos.sh":                   "runs the released app's server in an env -i with only system dirs on PATH and cli_path_claude set to its own stand-in CLI (smoke_macos/standin_cli.py) before any launch; no real agent CLI can start, and the sandbox's stub PATH would defeat the point of testing the released binaries",
	"tests/release/smoke_macos_server.sh":            "the release smoke of the Mac server tarball (#23910): it runs the shipped server in an env -i with only system dirs on PATH, an isolated HOME and data folder, telemetry off and the cloud off, and launches no agent at all (it checks health, the credential, the loopback listen, the updater and the stop), so no agent CLI can start and there is nothing for a stub CLI to guard",
	"tools/test-macos-app.sh":                        "launches the built macOS app (coral-tray) on purpose, in a data folder and HOME of its own (#4960); no agents, so nothing for a stub CLI to guard",
	"tests/integration/agent_permissions/harness.sh": "launches REAL agent CLIs on purpose to exercise a real CLI; a stub that exits 1 would break it",
	"tests/release/screens/seed.mjs":                 "only drives the private server that run.sh starts under coral_test_sandbox (an isolated HOME and a stub for every agent CLI first on PATH); it launches mock agents (cli_path_claude is the mock) and never starts a server itself (#11216)",
}

// launchesCoralServer reports whether the content starts the coral server binary: it must both
// reference the coral server executable and run something with a coral server flag (after stripping
// any coral-* subtool tokens from that line, which take flags of their own).
func launchesCoralServer(content string) bool {
	if !reCoralExe.MatchString(content) {
		return false
	}
	for _, line := range strings.Split(content, "\n") {
		stripped := reCoralSubIsh.ReplaceAllString(line, "")
		if reServerFlags.MatchString(stripped) {
			return true
		}
	}
	return false
}

// scanHarnessScripts walks tests/ and tools/ under root and returns the scripts that start the coral server without the sandbox and are not allowlisted, and the allowlisted ones it saw. A node_modules folder is
// skipped whole, but ONLY when it is a folder: in a worktree tests/frontend/node_modules is a symlink (a link is not a directory to WalkDir), and returning SkipDir for it skips the rest of the folder it sits in,
// which let this lint pass without reading the other scripts there (#13028).
func scanHarnessScripts(t *testing.T, root string) (offenders []string, seenAllowed map[string]bool) {
	seenAllowed = map[string]bool{}
	for _, sub := range []string{"tests", "tools"} {
		base := filepath.Join(root, sub)
		if _, err := os.Stat(base); err != nil {
			continue
		}
		err := filepath.WalkDir(base, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.Name() == "node_modules" {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil // a link to it (or a file of that name): skip only this entry, and keep walking the folder
			}
			if d.IsDir() {
				return nil
			}
			switch filepath.Ext(p) {
			case ".sh", ".mjs":
			default:
				return nil
			}
			b, err := os.ReadFile(p)
			if err != nil {
				return nil
			}
			if !launchesCoralServer(string(b)) {
				return nil
			}
			rel, _ := filepath.Rel(root, p)
			rel = filepath.ToSlash(rel)
			if _, ok := allowlistReasons[rel]; ok {
				seenAllowed[rel] = true
				return nil // allowlisted: a reason is recorded above
			}
			if !reSandbox.MatchString(string(b)) {
				offenders = append(offenders, rel)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("walking %s: %v", base, err)
		}
	}
	return offenders, seenAllowed
}

func TestHarnessScriptsUseTheMockAgentSandbox(t *testing.T) {
	root := repoRootForLint(t)
	offenders, seenAllowed := scanHarnessScripts(t, root)
	sort.Strings(offenders)
	if len(offenders) > 0 {
		t.Fatalf("these scripts start a test Coral server but do not use the #4354 sandbox and are not "+
			"allowlisted. Either wire the sandbox (source tests/lib/agent_env.sh or mock_sandbox.sh and call "+
			"coral_test_sandbox / coral_test_sandbox_check, or the node stub as in run_cdp_suites.mjs), or add "+
			"the script to allowlistReasons in this test with a one-line reason:\n  %s", strings.Join(offenders, "\n  "))
	}
	// A stale allowlist entry (the file is gone, or no longer launches a server) should be removed so the
	// list keeps meaning. Only flag entries whose file exists but was not seen as a launcher; a missing
	// file (e.g. the agent_permissions scripts may be named differently) is not failed here.
	for rel := range allowlistReasons {
		if seenAllowed[rel] {
			continue
		}
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(rel))); err == nil {
			t.Errorf("allowlist entry %q exists but no longer looks like a coral-server launch; remove it from allowlistReasons", rel)
		}
	}
}

// TestMockSandboxStubsEveryAgentCLI keeps CORAL_TEST_STUB_CLIS in tests/lib/mock_sandbox.sh in step
// with the agent types Coral can launch (#4354 INFO 2): every agenttypes constant except "terminal"
// (a shell, not a CLI) and every binary agentCLIs resolves them to must be stubbed, so a new agent
// type or a changed launch binary fails this test until the stub list is updated.
func TestMockSandboxStubsEveryAgentCLI(t *testing.T) {
	root := repoRootForLint(t)
	stub := readStubCLIs(t, root)   // CORAL_TEST_STUB_CLIS in tests/lib/mock_sandbox.sh
	cdp := readCDPCLITypes(t, root) // CLI_TYPES in tests/frontend/helpers/test_server.mjs

	want := map[string]string{} // name -> where it came from, for the failure message
	for _, v := range constValues(t, filepath.Join(root, "coral-go/internal/agenttypes/types.go")) {
		if v == "terminal" {
			continue // a plain shell, not a CLI binary looked up on PATH
		}
		want[v] = "agenttypes type"
	}
	for _, v := range binaryValues(t, filepath.Join(root, "coral-go/internal/agent/agent_cli.go")) {
		want[v] = "agentCLIs binary"
	}

	// Both harness lists must cover every agent CLI, so a seventh agent type can't be missed in one of
	// the three lists (mock_sandbox.sh, run_cdp_suites.mjs, agenttypes/agentCLIs). #4354.
	for _, l := range []struct {
		name string
		set  map[string]bool
	}{
		{"CORAL_TEST_STUB_CLIS in tests/lib/mock_sandbox.sh", stub},
		{"CLI_TYPES in tests/frontend/helpers/test_server.mjs", cdp},
	} {
		var missing []string
		for name, from := range want {
			if !l.set[name] {
				missing = append(missing, name+" ("+from+")")
			}
		}
		sort.Strings(missing)
		if len(missing) > 0 {
			t.Errorf("%s does not include every agent CLI; add:\n  %s\n(current list: %s)",
				l.name, strings.Join(missing, "\n  "), stubKeys(l.set))
		}
	}
	// And the two harness lists must match each other exactly, so one never quietly drifts from the other.
	if a, b := stubKeys(stub), stubKeys(cdp); a != b {
		t.Errorf("the two harness CLI lists differ (keep them identical):\n"+
			"  mock_sandbox.sh CORAL_TEST_STUB_CLIS: %s\n  test_server.mjs CLI_TYPES:            %s", a, b)
	}
}

var (
	// The defaults are the literal names before any ${...} expansion in the assignment.
	reStubList    = regexp.MustCompile(`CORAL_TEST_STUB_CLIS="([^"$]*)`)
	reConstString = regexp.MustCompile(`^\s*[A-Za-z0-9_]+\s*=\s*"([a-z0-9]+)"`)
	reBinaryField = regexp.MustCompile(`Binary:\s*"([a-z0-9]+)"`)
	reCDPCLIList  = regexp.MustCompile(`CLI_TYPES\s*=\s*\[([^\]]*)\]`)
	reCDPName     = regexp.MustCompile(`'([a-z0-9]+)'`)
)

func readStubCLIs(t *testing.T, root string) map[string]bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, "tests/lib/mock_sandbox.sh"))
	if err != nil {
		t.Fatalf("reading mock_sandbox.sh: %v", err)
	}
	m := reStubList.FindSubmatch(b)
	if m == nil {
		t.Fatalf("could not find the CORAL_TEST_STUB_CLIS default list in mock_sandbox.sh")
	}
	out := map[string]bool{}
	for _, f := range strings.Fields(string(m[1])) {
		out[f] = true
	}
	return out
}

// readCDPCLITypes reads the CLI_TYPES array in tests/frontend/helpers/test_server.mjs (the agent types each
// CDP test server stubs and points cli_path at).
func readCDPCLITypes(t *testing.T, root string) map[string]bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, "tests/frontend/helpers/test_server.mjs"))
	if err != nil {
		t.Fatalf("reading test_server.mjs: %v", err)
	}
	m := reCDPCLIList.FindSubmatch(b)
	if m == nil {
		t.Fatalf("could not find the CLI_TYPES array in test_server.mjs")
	}
	out := map[string]bool{}
	for _, q := range reCDPName.FindAllSubmatch(m[1], -1) {
		out[string(q[1])] = true
	}
	if len(out) == 0 {
		t.Fatalf("CLI_TYPES in test_server.mjs is empty")
	}
	return out
}

func constValues(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	var out []string
	for _, line := range strings.Split(string(b), "\n") {
		if m := reConstString.FindStringSubmatch(line); m != nil {
			out = append(out, m[1])
		}
	}
	if len(out) == 0 {
		t.Fatalf("found no agent-type constants in %s", path)
	}
	return out
}

func binaryValues(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	var out []string
	for _, m := range reBinaryField.FindAllStringSubmatch(string(b), -1) {
		out = append(out, m[1])
	}
	if len(out) == 0 {
		t.Fatalf("found no agentCLIs Binary values in %s", path)
	}
	return out
}

func stubKeys(m map[string]bool) string {
	var ks []string
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return strings.Join(ks, " ")
}

// repoRootForLint walks up from the test's working directory (coral-go/internal/testguard) to the
// repo root (the dir holding both coral-go/ and tests/).
func repoRootForLint(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	for dir := wd; ; {
		if fi, err := os.Stat(filepath.Join(dir, "tests")); err == nil && fi.IsDir() {
			if _, err := os.Stat(filepath.Join(dir, "coral-go")); err == nil {
				return dir
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Skip("repo root (with tests/ and coral-go/) not found from " + wd + "; skipping harness lint")
		}
		dir = parent
	}
}

// #13028: a node_modules symlink in tests/frontend (every worktree has one) must not end the scan of its folder: a bad script that sorts after it is still found; a real node_modules folder is skipped whole.
func TestTheHarnessLintKeepsWalkingPastANodeModulesLink(t *testing.T) {
	root := t.TempDir()
	front := filepath.Join(root, "tests", "frontend")
	elsewhere := filepath.Join(root, "elsewhere", "node_modules")
	for _, d := range []string{front, elsewhere, filepath.Join(root, "tests", "other", "node_modules", "pkg")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	bad := "#!/bin/sh\n./coral --port 1234\n"
	for _, f := range []string{
		filepath.Join(front, "a_bad.sh"),                                     // sorts before the link
		filepath.Join(front, "z_bad.sh"),                                     // sorts after it: the one the old walk never read
		filepath.Join(root, "tests", "other", "node_modules", "pkg", "x.sh"), // inside a real node_modules folder: not read
	} {
		if err := os.WriteFile(f, []byte(bad), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(elsewhere, filepath.Join(front, "node_modules")); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	offenders, _ := scanHarnessScripts(t, root)
	sort.Strings(offenders)
	want := []string{"tests/frontend/a_bad.sh", "tests/frontend/z_bad.sh"}
	if strings.Join(offenders, ",") != strings.Join(want, ",") {
		t.Fatalf("offenders = %v, want %v", offenders, want)
	}
}
