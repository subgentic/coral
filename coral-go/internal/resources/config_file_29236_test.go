package resources

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #29236, design-14170 area 10: a resources.yml a repository carries, imported into the resource configuration. With no file nothing changes; a file is one more way to make what
// `resource define` makes.

func readFixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	require.NoError(t, err)
	return b
}

func importRig(t *testing.T) *Manager {
	t.Helper()
	m, err := Open(Options{SettingsPath: filepath.Join(t.TempDir(), "settings.json")})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	return m
}

func TestAFileWithNamesThatAreNotCoralsImportsWholeSettingsIncluded(t *testing.T) {
	cf, err := ParseConfigFile(readFixture(t, "generic.resources.yml"))
	require.NoError(t, err)
	m := importRig(t)
	res, err := m.Import(cf, false)
	require.NoError(t, err)
	assert.Equal(t, []ImportItem{{"box9", "created"}, {"box10", "created"}, {"ci-farm", "created"}}, res.Resources, "a pool is made after the boxes it names, whatever the file's order")
	assert.True(t, res.SettingsChanged)

	st, err := m.Queue().Status("box9")
	require.NoError(t, err)
	assert.Equal(t, 2, st.Resource.Slots)
	assert.Equal(t, resourcequeue.WhereRemote, st.Resource.Where)
	assert.Equal(t, 20*time.Minute, st.Resource.MaxLease)
	assert.Equal(t, 5*time.Minute, st.Resource.IdleGrace)
	assert.Equal(t, []string{"cargo test", "gradle test"}, st.Resource.Match)
	assert.Contains(t, st.Resource.Description, "ssh box9", "how_to is the description")
	pool, err := m.Queue().Status("ci-farm")
	require.NoError(t, err)
	assert.Equal(t, []string{"box9", "box10"}, pool.Resource.Members)
	assert.Equal(t, []string{"os=linux"}, pool.Resource.Needs)
	assert.Equal(t, "linux", mustStatus(t, m, "box10").Resource.Facts["os"])

	s := m.Settings()
	assert.Equal(t, 45*time.Minute, s.DefaultLease)
	assert.Equal(t, 5, s.MaxPerAgent)
	assert.Zero(t, s.AgeStep, "off")
	assert.Equal(t, DefaultQueueSettings().WaitStale, s.WaitStale, "a setting the file leaves out keeps its value")
}

func mustStatus(t *testing.T, m *Manager, name string) resourcequeue.Status {
	t.Helper()
	st, err := m.Queue().Status(name)
	require.NoError(t, err)
	return st
}

func TestCoralsOwnSetupIsAnExampleFileThatPassesTheSameChecks(t *testing.T) {
	cf, err := ParseConfigFile(readFixture(t, "coral-own.resources.yml"))
	require.NoError(t, err)
	m := importRig(t)
	_, err = m.Import(cf, false)
	require.NoError(t, err)
	assert.Equal(t, []string{"go test ./...", "npm --prefix tests/frontend run test:cloud"}, mustStatus(t, m, "mac-heavy").Resource.Match)
	assert.Equal(t, "4096", mustStatus(t, m, "cdp-pool").Resource.Facts[resourcequeue.MinMemFact], "the browser pool's 4 GB is the pool's own fact, not code (task #29271)")
}

func TestADryRunChangesNothingAndSaysWhatWouldHappen(t *testing.T) {
	cf, err := ParseConfigFile(readFixture(t, "generic.resources.yml"))
	require.NoError(t, err)
	m := importRig(t)
	res, err := m.Import(cf, true)
	require.NoError(t, err)
	assert.True(t, res.DryRun)
	assert.Len(t, res.Resources, 3)
	assert.True(t, res.SettingsChanged)
	assert.Empty(t, m.Queue().All(), "no resource was made")
	assert.Equal(t, DefaultQueueSettings(), m.Settings(), "and the settings are as they were")
}

func TestAnImportThatRefusesOneResourceAppliesNothing(t *testing.T) {
	m := importRig(t)
	cf, err := ParseConfigFile([]byte(`
resources:
  - {name: good, slots: 1, description: "fine"}
  - {name: pool1, members: [good, nowhere], description: "names a resource that does not exist"}
settings: {queue: {default_lease: 10m}}
`))
	require.NoError(t, err, "the file reads; the queue is what refuses the pool")
	_, err = m.Import(cf, false)
	require.ErrorIs(t, err, ErrBadConfigFile)
	assert.Contains(t, err.Error(), `"pool1"`)
	assert.Empty(t, m.Queue().All(), "good was not made either")
	assert.Equal(t, DefaultQueueSettings(), m.Settings(), "nor was the lease changed")
}

func TestAnUpdateChangesWhatTheFileNamesAndKeepsTheRest(t *testing.T) {
	m := importRig(t)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "box9", Slots: 1, Description: "by hand", Machine: "rack 4", MaxLease: 10 * time.Minute, Match: []string{"make test"}}))
	cf, err := ParseConfigFile([]byte("resources:\n  - {name: box9, slots: 3}\n"))
	require.NoError(t, err)
	res, err := m.Import(cf, false)
	require.NoError(t, err)
	assert.Equal(t, []ImportItem{{"box9", "updated"}}, res.Resources)
	st := mustStatus(t, m, "box9")
	assert.Equal(t, 3, st.Resource.Slots)
	assert.Equal(t, "by hand", st.Resource.Description)
	assert.Equal(t, "rack 4", st.Resource.Machine)
	assert.Equal(t, 10*time.Minute, st.Resource.MaxLease)
	assert.Equal(t, []string{"make test"}, st.Resource.Match)
}

func TestAFileIsRefusedForWhatItWouldHideOrWhatOnlyTheOperatorSets(t *testing.T) {
	for name, c := range map[string]struct{ yaml, says string }{
		"a key this version does not know": {"resources:\n  - {name: a, slots: 1, host: buildbox}\n", "host"},
		"a runner fact":                    {"resources:\n  - {name: a, slots: 1, facts: {runner: \"yes\"}}\n", "only the Operator"},
		"a name twice":                     {"resources:\n  - {name: a, slots: 1}\n  - {name: a, slots: 2}\n", "twice"},
		"a bad name":                       {"resources:\n  - {name: \"a b\", slots: 1}\n", "name"},
		"no slots":                         {"resources:\n  - {name: a}\n", "slots"},
		"slots on a pool":                  {"resources:\n  - {name: a, slots: 1, members: [b]}\n", "pool"},
		"a lease that is not a time":       {"resources:\n  - {name: a, slots: 1, lease: soon}\n", "lease"},
		"a lease out of bounds":            {"resources:\n  - {name: a, slots: 1, lease: 40h}\n", "lease"},
		"an idle grace out of bounds":      {"resources:\n  - {name: a, slots: 1, idle_grace: 1s}\n", "idle_grace"},
		"two descriptions":                 {"resources:\n  - {name: a, slots: 1, description: x, how_to: y}\n", "same field"},
		"a control character":              {"resources:\n  - {name: a, slots: 1, description: \"x\\u001b[31m\"}\n", "control character"},
		"a description too long":           {"resources:\n  - {name: a, slots: 1, description: \"" + strings.Repeat("x", 601) + "\"}\n", "longer than"},
		"a second document":                {"resources: []\n---\nresources: []\n", "second"},
		"a bad setting":                    {"settings: {queue: {default_lease: 5s}}\n", "default_lease"},
		"an unknown setting":               {"settings: {queue: {wrappers: [x]}}\n", "wrappers"},
		"not yaml":                         {"resources: [\n", "bad resources file"},
	} {
		_, err := ParseConfigFile([]byte(c.yaml))
		require.Error(t, err, name)
		assert.ErrorIs(t, err, ErrBadConfigFile, name)
		assert.Contains(t, err.Error(), c.says, name)
	}
	_, err := ParseConfigFile([]byte(strings.Repeat("#", MaxConfigFile+1)))
	assert.ErrorIs(t, err, ErrBadConfigFile, "a file past the size limit")
}

func TestANewResourceInAFileNeedsADescriptionAsItDoesOnTheCommandLine(t *testing.T) {
	m := importRig(t)
	cf, err := ParseConfigFile([]byte("resources:\n  - {name: a, slots: 1}\n"))
	require.NoError(t, err)
	_, err = m.Import(cf, false)
	require.ErrorIs(t, err, ErrBadConfigFile)
	assert.Contains(t, err.Error(), "description")
}

func TestAnEmptyFileChangesNothing(t *testing.T) {
	m := importRig(t)
	cf, err := ParseConfigFile(nil)
	require.NoError(t, err)
	res, err := m.Import(cf, false)
	require.NoError(t, err)
	assert.Empty(t, res.Resources)
	assert.False(t, res.SettingsChanged)
}

// Design-14170, "How it is checked" 2: the configuration code names no machine, program or path of Coral's own. These files hold the new configuration; the check stays outside comments and tests.
func TestTheConfigurationCodeNamesNothingOfCoralsOwn(t *testing.T) {
	for _, f := range []string{"queue_settings.go", "config_file.go"} {
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		for i, line := range strings.Split(string(b), "\n") {
			code := line
			if c := strings.Index(code, "//"); c >= 0 {
				code = code[:c]
			}
			for _, name := range []string{"mac-heavy", "mini", "epoch", ".coral", "8420"} {
				assert.NotContains(t, code, name, "%s:%d names %q in code", f, i+1, name)
			}
		}
	}
}

// QA's MUST on #29236: `resource define` keeps a drained box drained and a runner fact; a file that names the box must not undo either.
func TestAnImportKeepsADrainedResourceDrained(t *testing.T) {
	m := importRig(t)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "box9", Slots: 1, Description: "by hand", Drained: true}))
	cf, err := ParseConfigFile([]byte("resources:\n  - {name: box9, slots: 2}\n"))
	require.NoError(t, err)
	_, err = m.Import(cf, false)
	require.NoError(t, err)
	st := mustStatus(t, m, "box9")
	assert.Equal(t, 2, st.Resource.Slots, "the file's slots were applied")
	assert.True(t, st.Resource.Drained, "a box drained for maintenance is not reopened by a file")
}

func TestAnImportThatGivesFactsKeepsTheRunnerFactTheFileCannotSet(t *testing.T) {
	m := importRig(t)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "box9", Slots: 1, Description: "by hand", Facts: map[string]string{resourcequeue.RunnerFact: "ssh", "os": "linux"}}))
	cf, err := ParseConfigFile([]byte("resources:\n  - {name: box9, slots: 1, facts: {os: darwin}}\n"))
	require.NoError(t, err)
	_, err = m.Import(cf, false)
	require.NoError(t, err)
	f := mustStatus(t, m, "box9").Resource.Facts
	assert.Equal(t, "darwin", f["os"], "the file's fact replaced the old one")
	assert.Equal(t, "ssh", f[resourcequeue.RunnerFact], "the runner fact stays")
}
