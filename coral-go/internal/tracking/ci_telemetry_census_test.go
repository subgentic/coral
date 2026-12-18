package tracking

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// Telemetry can only reach the real PostHog from a KEYED build: tracking.Enabled() is
// posthogKeyPresent(), and the key is baked only by -X .../internal/config.PostHogKey (release.yml, and
// installers/build-macos.sh by default). A from-source go build/go test binary carries no key and sends
// nothing. So every script or workflow that STARTS a Coral must have CORAL_TELEMETRY_DISABLED in scope,
// so CI (and a local run through it) can never send real events (#4937). This census DISCOVERS the
// Coral-starting runners under tests/ and tools/ rather than listing them, so a new one that forgets the
// opt-out fails here.

func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		if fi, err := os.Stat(filepath.Join(dir, ".github", "workflows")); err == nil && fi.IsDir() {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal(".github/workflows not found above the working directory")
		}
		dir = parent
	}
}

func truthy(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// startsCoral matches a command that runs a Coral executable or a Coral-starting runner. It is applied
// per non-comment line, so a reference in a comment or a string does not count.
var startsCoral = regexp.MustCompile(`coral-tray|coral-board|coral-agent|launch-coral|(\./|/|\$[A-Za-z_{][A-Za-z_}]*/)coral([ "']|$)|--encryption-self-test|run_cdp_suites|operator_cli_smoke|smoke_standard|smoke_windows|run_agent_tasks|go run \./cmd/coral`)

// notAStarter are files that match startsCoral but do not start a Coral that could send: each is here
// with the reason. The census checks every OTHER matching file; a new starter is not allowlisted, so it
// must carry the opt-out. If one of these starts sending, remove it here and it will be required to set
// the flag.
var notAStarter = map[string]string{
	"tests/ci/gate_flakes.py":                     "reads a gate's results JSON and files flake tasks with coral-board task add; the text names coral-board (it matches startsCoral); starts no Coral (#24960)",
	"tests/ci/test_gate_flakes.py":                "unit tests for gate_flakes.py with a stubbed run(); starts no Coral and calls no coral-board (#24960)",
	"tests/frontend/affected_suites.mjs":          "lists the suites a diff affects: it runs git and reads suite sources as text; the word coral is in the paths it matches; starts no Coral",
	"tests/frontend/agent_doc_map.test.mjs":       "checks the agent_doc_map.js pointers against agent_docs headings; the text names coral-agent (it matches startsCoral); starts no Coral",
	"tests/frontend/server_owner_secret.test.mjs": "a jsdom test of the hub-owner-secret panel: it checks the steps say coral hub-owner-secret (the text matches startsCoral); starts no Coral and no process (task #25984)",
	"tests/frontend/source_reads_lint.test.mjs":   "lists which source files each census suite reads, and checks source_readers.json; it reads files as text and starts no process; the text names coral-agent and coral-board paths (it matches startsCoral); starts no Coral (#25410)",
	"tests/release/availability_check.py":         "reads the smoke's availability list from a Coral that is already running (curl against its address); it starts no Coral",
	// The installed-Coral guard (#5293, #234): it lists the machine's processes with powershell and compares the lists; neither file runs a Coral.
	"tests/frontend/installed_tray_guard.mjs":      "lists the coral-tray.exe processes under Program Files before and after a run and compares them; it starts no Coral",
	"tests/frontend/installed_tray_guard.test.mjs": "feeds the guard's functions made-up process lists; it starts nothing",
	"tests/frontend/local_shards.test.mjs":         "checks the CDP runner's shard default with plain numbers and reads run_cdp_suites.mjs as text; it starts nothing",
	// The CDP runner's old-folder sweep (helpers/run_folders.mjs): the tests build made-up coral-cdp-* folders in a temporary directory and call the sweep on them; the word run_cdp_suites is in their comments and names only.
	"tests/frontend/run_folders.test.mjs":    "calls the sweep helper on made-up run folders in a temporary directory; it starts no Coral",
	"tests/frontend/run_folders_qa.test.mjs": "the sweep helper's QA probes (symlinks, old binaries) on made-up folders; it starts no Coral",
	// Build / generate / download tools: they build or fetch, they do not run Coral.
	"tools/build_windows.ps1":        "builds the Windows binaries",
	"tools/gen_route_queries.py":     "code generator",
	"tools/gen_windows_resources.sh": "resource generator",
	// The real-machine egress check for `coral machine` droplets: it matches startsCoral only through "install -d /etc/coral" (a folder), runs nftables and curl as a throwaway user, and starts no Coral at all.
	"tools/machine-egress-check.sh":           "checks a droplet's nftables egress block with curl as a non-root user; it creates /etc/coral as a folder and starts no Coral",
	"tools/make_windows_icon.py":              "icon generator",
	"tools/devops/notes-commit.sh":            "makes the release notes commit; it then runs file-flake-tasks.sh, which files flake tasks with coral-board task add (task #27573); the text names coral-board (it matches startsCoral); starts no Coral",
	"tools/devops/windows-suite-durations.py": "reads windows-tests run logs (saved with gh) and prints the median time of each CDP suite; the name run_cdp_suites is in its text; it runs no process and starts no Coral",

	// Reads run_cdp_suites.mjs as text to check that it takes each suite's limit from suite_timeout.mjs; runs no process at all.
	"tests/frontend/suite_timeout.test.mjs":    "reads the cdp runner's source for a string (the name run_cdp_suites matches startsCoral); starts no Coral",
	"tests/frontend/cdp_runner_guard.test.mjs": "runs plain node on browser suites against two dummy listeners to prove they exit 2 outside the runner; the text names run_cdp_suites (it matches startsCoral); starts no Coral (#25265)",

	// Checks the words of the goal page's "Copy for an agent" line; the line it asserts ("run coral-board goal brief 65") names the coral-board command and starts nothing.
	"tests/frontend/goal_words.test.mjs": "imports goal_words.js and compares strings, one of which names the coral-board command (it matches startsCoral); starts no Coral",

	// Pi's board-notice tests (#11107 slice 2): the notice they assert ("Run coral-board read to read them") names the coral-board command (it matches startsCoral); neither runs a Coral. One drives the extension with fake child processes, the other runs real Pi against a stand-in Coral (a bare HTTP server of its own) and the hook program: no Coral that could send.
	"tests/frontend/pi_extension.test.mjs": "drives the Pi extension with fake child processes and asserts the notice text, which names the coral-board command (it matches startsCoral); starts no Coral",
	"tests/pi/pi_delivery_e2e.mjs":         "runs real Pi with the hook program against a stand-in Coral (its own HTTP server); the notice it asserts names the coral-board command (it matches startsCoral); starts no Coral",

	// The release screenshot runner's board client (#11216): it runs the coral-board and coral-agent CLIs (which name a Coral in the match) against the run's own server, which run.sh starts with CORAL_TELEMETRY_DISABLED=1 (and seed.mjs puts in every child's environment); a CLI sends nothing itself.
	"tests/release/screens/publish.mjs": "runs coral-board and coral-agent against the run's own server (started with CORAL_TELEMETRY_DISABLED=1 by run.sh); a CLI call sends no telemetry",
	"tests/release/screens/stubs.mjs":   "the run's stand-in CLIs and the coral-board/coral-agent calls it makes against the run's own server (started with CORAL_TELEMETRY_DISABLED=1 by run.sh); starts no sender of its own",

	// Checks the words of the phone dialog; the text "/coral setup-code/" is a regular expression it asserts is absent, not a command.
	"tests/frontend/mobile_words.test.mjs": "imports mobile_words.js and checks its strings; '/coral setup-code/' is a regex pattern in an assertion (it matches startsCoral), starts no Coral",

	// The update rehearsal builds its two releases; it starts a Coral only through update_rehearsal_windows_route.ps1, which sets the flag.
	"tests/release/rehearsal_build.ps1": "builds the update rehearsal's two releases (go build, wix); starts no Coral",
	// Inspect the bundle's files; do not execute Coral (file/otool/readelf, or a self-test on a
	// from-source, keyless build so it cannot send).
	"tests/release/verify_standard_bundle.sh":    "inspects the package (file, lists expected binaries); does not run Coral",
	"tests/release/verify_encrypted_bundle.sh":   "runs the from-source (keyless) bundle's --encryption-self-test, which carries no PostHog key and sends nothing",
	"tests/release/verify_encrypted_bundle.ps1":  "Windows counterpart: runs the from-source (keyless) bundle's --encryption-self-test, which carries no PostHog key and sends nothing",
	"tests/release/resolve_release_test.sh":      "unit-tests resolve_release.sh; no Coral",
	"tests/release/pin_release_digests_test.sh":  "unit-tests tools/pin-release-digests.sh with stand-in gh and cosign programs; 'subgentic/coral' is only the repository name in its fixtures (it matches startsCoral), no Coral starts",
	"tests/release/gate_check_test.py":           "unit-tests the required-check logic with fake run lists; the repository name subgentic/coral is only a string, no Coral starts",
	"tests/release/release_provenance_test.py":   "unit-tests the release provenance record with fake run lists; the repository name subgentic/coral is only a string, no Coral starts",
	"tests/release/verify_buildinfo_test.py":     "unit-tests verify_buildinfo.sh with fake build-info texts; subgentic/coral and coral-board are only strings in them, no Coral starts",
	"tests/release/promote_workflow_test.py":     "reads promote.yml as text and runs the manifest builder; the repository name subgentic/coral is only a string, no Coral starts",
	"tools/promote_manifest.py":                  "the promote workflow's manifest builder: writes a JSON file from the environment; the repository name subgentic/coral is only a string, no Coral starts",
	"tests/release/windows_build_census_test.py": "reads windows-tests.yml and release.yml as text (their build lines name coral-tray); no Coral starts",
	// Sourced by run_agent_tasks.sh / run.sh (the parent exports the opt-out); not a top-level runner.
	"tests/stress/agent_task_assignment.sh":   "sourced by run_agent_tasks.sh",
	"tests/stress/agent_task_workflows.sh":    "sourced by run_agent_tasks.sh",
	"tests/stress/personal_task_workflows.sh": "sourced by run_agent_tasks.sh",
	// Load generators and node helpers that reference run_cdp_suites/coral in strings but do not start one.
	"tests/perf/load.py":                               "drives an already-running server; does not start Coral",
	"tests/frontend/remote_browse.test.mjs":            "a node unit test; does not start a server",
	"tests/frontend/shared_images.test.mjs":            "a node unit test of the page's pasted-image text; names coral-agent in a string, starts nothing",
	"tests/frontend/team_artifacts_copy_link.test.mjs": "a node unit test; does not start a server",
	"tests/frontend/run_runner_folder_loss.mjs":        "a node helper; names run_cdp_suites in text",
}

// runnerExts are the file types the runner census reads under tests/ and tools/.
var runnerExts = map[string]bool{".sh": true, ".mjs": true, ".py": true, ".ps1": true, ".bat": true, ".cmd": true}

// disableAssign is an assignment of CORAL_TELEMETRY_DISABLED to a true value in any of the forms the
// runners use: export X=1, X=1 cmd, $env:X = "1", process.env.X = '1', os.environ["X"] = "1", X: "1".
var disableAssign = regexp.MustCompile(`(?i)CORAL_TELEMETRY_DISABLED["'\]]*\s*[:=]\s*["']?(1|true|yes|on)\b`)

// codeLines is the file without its comment-only and blank lines, so a flag named in a comment (or
// assigned =0) does not satisfy the census.
func codeLines(content string) []string {
	var out []string
	for _, line := range strings.Split(content, "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "//") || strings.HasPrefix(t, "*") || strings.HasPrefix(t, "REM ") || strings.HasPrefix(strings.ToLower(t), "rem ") {
			continue
		}
		out = append(out, line)
	}
	return out
}

// setsDisable reports whether a non-comment line assigns CORAL_TELEMETRY_DISABLED a true value.
func setsDisable(content string) bool {
	for _, line := range codeLines(content) {
		if disableAssign.MatchString(line) {
			return true
		}
	}
	return false
}

func TestCIRunnersThatStartCoralDisableTelemetry(t *testing.T) {
	root := repoRoot(t)
	var offenders, starters []string
	matchedNotAStarter := map[string]bool{}
	for _, base := range []string{"tests", "tools"} {
		_ = filepath.WalkDir(filepath.Join(root, base), func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !runnerExts[filepath.Ext(p)] {
				return nil
			}
			rel := filepath.ToSlash(mustRel(root, p))
			b, err := os.ReadFile(p)
			if err != nil {
				t.Errorf("%s: %v", rel, err)
				return nil
			}
			if !startsCoralLine(string(b)) {
				return nil
			}
			if _, ok := notAStarter[rel]; ok {
				matchedNotAStarter[rel] = true
				return nil
			}
			starters = append(starters, rel)
			if !setsDisable(string(b)) {
				offenders = append(offenders, rel)
			}
			return nil
		})
	}
	for _, o := range offenders {
		t.Errorf("%s starts a Coral but does not assign CORAL_TELEMETRY_DISABLED a true value on a non-comment line (add it, or if it does not start a sender, add it to notAStarter with a reason)", o)
	}

	// A floor, so a changed regex or moved directory cannot make discovery find nothing and pass.
	under := func(prefix string) (n int) {
		for _, s := range starters {
			if strings.HasPrefix(s, prefix) {
				n++
			}
		}
		return n
	}
	if len(starters) < minStarters || under("tests/stress/") < minStressStarters || under("tests/release/") < minReleaseStarters {
		t.Errorf("discovery found %d Coral-starting runners (%d in tests/stress, %d in tests/release); expected at least %d, %d, %d: the census may have gone blind (a changed regex or a moved directory)",
			len(starters), under("tests/stress/"), under("tests/release/"), minStarters, minStressStarters, minReleaseStarters)
	}

	// notAStarter must not rot into a blanket allowlist: every entry still exists and still matches.
	for rel := range notAStarter {
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(rel))); err != nil {
			t.Errorf("notAStarter lists %s, which no longer exists: remove the entry", rel)
		} else if !matchedNotAStarter[rel] {
			t.Errorf("notAStarter lists %s, which no longer matches startsCoral: remove the entry", rel)
		}
	}
}

// Floors for the discovery census, set below today's counts so ordinary churn does not trip them.
const (
	minStarters        = 15
	minStressStarters  = 5
	minReleaseStarters = 3
)

// startsCoralLine reports whether any non-comment line runs a Coral.
func startsCoralLine(content string) bool {
	for _, line := range codeLines(content) {
		if startsCoral.MatchString(line) {
			return true
		}
	}
	return false
}

func mustRel(root, p string) string { r, _ := filepath.Rel(root, p); return r }

// noCoralWorkflows are the workflows that run no Coral binary and bake no key (docs, formatting, vulnerability
// and audit scans, the SQLCipher amalgamation, the hub impact check, and the keyless from-source encryption
// verify). Every OTHER workflow must set the opt-out, so a new workflow that runs a published or keyed Coral
// is caught without being listed. Add a workflow here only when it runs no Coral.
var noCoralWorkflows = map[string]string{
	"docs.yml":                   "docs only",
	"gofmt.yml":                  "formatting check",
	"govulncheck.yml":            "vulnerability scan",
	"frontend-audit.yml":         "npm audit",
	"sqlcipher-amalgamation.yml": "builds the SQLCipher amalgamation",
	"hub-impact.yml":             "reports hub impact; runs no Coral",
	"encryption-verify.yml":      "verifies a from-source (keyless) bundle",
}

var keyRef = regexp.MustCompile(`POSTHOG_PROJECT_KEY|config\.PostHogKey`)

type ciWorkflow struct {
	Env  map[string]string `yaml:"env"`
	Jobs map[string]struct {
		Env map[string]string `yaml:"env"`
	} `yaml:"jobs"`
}

func TestCIWorkflowsDisableTelemetry(t *testing.T) {
	root := repoRoot(t)
	dir := filepath.Join(root, ".github", "workflows")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	checked := 0
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !(strings.HasSuffix(name, ".yml") || strings.HasSuffix(name, ".yaml")) {
			continue
		}
		seen[name] = true
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if _, ok := noCoralWorkflows[name]; ok {
			if keyRef.Match(raw) {
				t.Errorf("%s is in noCoralWorkflows but bakes the PostHog key: remove it from the list and set CORAL_TELEMETRY_DISABLED", name)
			}
			continue
		}
		checked++
		var wf ciWorkflow
		if err := yaml.Unmarshal(raw, &wf); err != nil {
			t.Errorf("%s: parse: %v", name, err)
			continue
		}
		ok := truthy(wf.Env["CORAL_TELEMETRY_DISABLED"])
		if !ok && len(wf.Jobs) > 0 {
			ok = true
			for _, j := range wf.Jobs {
				if !truthy(j.Env["CORAL_TELEMETRY_DISABLED"]) {
					ok = false
					break
				}
			}
		}
		if !ok {
			t.Errorf("%s is not in noCoralWorkflows and does not set CORAL_TELEMETRY_DISABLED=1 at its top-level env (nor in every job); CI could send real events", name)
		}
	}
	for name := range noCoralWorkflows {
		if !seen[name] {
			t.Errorf("noCoralWorkflows lists %s, which no longer exists: remove the entry", name)
		}
	}
	if checked < 8 {
		t.Errorf("only %d workflows were checked; expected at least 8: the census may have gone blind", checked)
	}
}
