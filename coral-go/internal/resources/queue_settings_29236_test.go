package resources

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

func str(s string) *string { return &s }
func num(n int) *int       { return &n }

// Task #29236, design-14170 area 4: the queue's timing is settings. The defaults are what the constants were, so a Coral with no settings file behaves as before.
func TestTheDefaultSettingsAreWhatTheConstantsWere(t *testing.T) {
	d := DefaultQueueSettings()
	assert.Equal(t, QueueSettings{DefaultLease: 30 * time.Minute, WaitStale: 30 * time.Second, ClaimWindow: 2 * time.Minute, IdleGrace: 3 * time.Minute, MaxPerAgent: 3, AgeStep: 3 * time.Minute, AgeCap: 30}, d)
	require.NoError(t, d.Validate())
	assert.Equal(t, resourcequeue.Timing{DefaultLease: 30 * time.Minute, WaitStale: 30 * time.Second, MaxPerAgent: 3, AgeStep: 3 * time.Minute, AgeCap: 30}, d.timing())
}

func TestAPatchChangesWhatItNamesAndEveryValueIsChecked(t *testing.T) {
	d := DefaultQueueSettings()
	got, err := QueueSettingsPatch{DefaultLease: str("45m"), MaxPerAgent: num(5), AgeStep: str("off")}.Apply(d)
	require.NoError(t, err)
	assert.Equal(t, 45*time.Minute, got.DefaultLease)
	assert.Equal(t, 5, got.MaxPerAgent)
	assert.Zero(t, got.AgeStep)
	assert.Equal(t, d.IdleGrace, got.IdleGrace, "what the patch leaves out is kept")
	assert.Equal(t, time.Duration(-1), got.timing().AgeStep, "no aging is the queue's negative step")

	for name, p := range map[string]QueueSettingsPatch{
		"a lease of 5 seconds":   {DefaultLease: str("5s")},
		"a lease of a week":      {DefaultLease: str("168h")},
		"words for a time":       {WaitStale: str("soon")},
		"no entries per agent":   {MaxPerAgent: num(0)},
		"a hundred per agent":    {MaxPerAgent: num(100)},
		"an idle grace of 1s":    {IdleGrace: str("1s")},
		"an aging cap of 0":      {AgeCap: num(0)},
		"an aging step of 1s":    {AgeStep: str("1s")},
		"a claim window of 24 h": {ClaimWindow: str("24h")},
	} {
		_, err := p.Apply(d)
		assert.ErrorIs(t, err, ErrBadSettings, name)
	}
}

func TestTheSettingsAreKeptAcrossARestartAndTheQueueUsesThem(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	m, err := Open(Options{SettingsPath: path})
	require.NoError(t, err)
	next, err := QueueSettingsPatch{DefaultLease: str("10m"), IdleGrace: str("30s")}.Apply(m.Settings())
	require.NoError(t, err)
	require.NoError(t, m.SetSettings(next))
	assert.Equal(t, 10*time.Minute, m.Queue().DefaultLease(), "applied to the running queue at once")
	m.Close()
	info, err := os.Stat(path)
	require.NoError(t, err)
	if runtime.GOOS != "windows" { // Windows has no permission bits to keep private
		assert.Equal(t, os.FileMode(0o600), info.Mode().Perm())
	}

	m2, err := Open(Options{SettingsPath: path})
	require.NoError(t, err)
	t.Cleanup(m2.Close)
	assert.Equal(t, next, m2.Settings())
	assert.Equal(t, 10*time.Minute, m2.Queue().DefaultLease())
}

func TestARefusedSettingChangesNothingAndABadFileNeverStopsTheQueue(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	m, err := Open(Options{SettingsPath: path})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	bad := DefaultQueueSettings()
	bad.MaxPerAgent = 0
	require.ErrorIs(t, m.SetSettings(bad), ErrBadSettings)
	assert.Equal(t, DefaultQueueSettings(), m.Settings())
	_, err = os.Stat(path)
	assert.True(t, os.IsNotExist(err), "nothing was written")

	for name, content := range map[string]string{"not json": "{", "an unknown key": `{"wrappers": 1}`, "a bad value": `{"default_lease": "5s"}`} {
		require.NoError(t, os.WriteFile(path, []byte(content), 0o600))
		m2, err := Open(Options{SettingsPath: path})
		require.NoError(t, err, name)
		assert.Equal(t, DefaultQueueSettings(), m2.Settings(), name+": the defaults, with a warning")
		m2.Close()
	}
}

func TestTheDefaultLeaseSettingIsTheLeaseOfAResourceThatSetsNone(t *testing.T) {
	g := newHookRig(t, func(o *Options) { o.SettingsPath = filepath.Join(t.TempDir(), "s.json") })
	require.NoError(t, g.m.Queue().Define(resourcequeue.Resource{Key: "box9", Slots: 1}))
	next, _ := QueueSettingsPatch{DefaultLease: str("12m")}.Apply(g.m.Settings())
	require.NoError(t, g.m.SetSettings(next))
	_, err := g.m.Claim(context.Background(), "box9", "Agent A", "")
	require.NoError(t, err)
	st := mustStatus(t, g.m, "box9")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, 12*time.Minute, st.Holders[0].Lease.Sub(st.Holders[0].Granted))
}

// The idle grace: the hook's option (an override for every resource), else the resource's own, else the settings'.
func TestTheIdleGraceIsTheResourcesOwnElseTheSettingsAndAnOptionOverridesBoth(t *testing.T) {
	g, told := idleRig(t, proctree.Proc{PID: 502, PPID: 500, Command: "sleep 600", CPU: 0})
	g.add(15 * time.Second)
	assert.Equal(t, 3*time.Minute, g.h.idleGrace(resourcequeue.Resource{}), "today's value with no setting")
	assert.Equal(t, 40*time.Second, g.h.idleGrace(resourcequeue.Resource{IdleGrace: 40 * time.Second}), "the resource's own")
	g.h.o.IdleGrace = time.Minute
	assert.Equal(t, time.Minute, g.h.idleGrace(resourcequeue.Resource{IdleGrace: 40 * time.Second}), "an option is an override for every resource")
	g.h.o.IdleGrace = 0

	// the settings' value is the one a resource without its own is judged by
	next, _ := QueueSettingsPatch{IdleGrace: str("5m")}.Apply(g.m.Settings())
	require.NoError(t, g.m.SetSettings(next))
	g.add(4 * time.Minute)
	assert.Equal(t, []string{"Agent A"}, g.holders(), "past the old 3 minutes, inside the configured 5")
	g.add(2 * time.Minute)
	assert.Empty(t, g.holders(), "past 5 minutes idle: taken back")
	require.Len(t, *told, 1)
	assert.Contains(t, (*told)[0], "5 minutes", "and the notice says the grace it was judged by")
}

func TestAResourceWithItsOwnIdleGraceIsJudgedByItNotTheSettings(t *testing.T) {
	g, told := idleRig(t, proctree.Proc{PID: 502, PPID: 500, Command: "sleep 600", CPU: 0})
	require.NoError(t, g.m.Queue().Define(resourcequeue.Resource{Key: "mac-heavy", Slots: 1, IdleGrace: 30 * time.Second}))
	g.add(15 * time.Second) // idle since now
	assert.Equal(t, []string{"Agent A"}, g.holders())
	g.add(31 * time.Second)
	assert.Empty(t, g.holders(), "30 seconds idle is enough for this resource, though the settings say 3 minutes")
	require.Len(t, *told, 1)
	assert.Contains(t, (*told)[0], "30 seconds")
}

func TestTheClaimWindowIsTheOptionElseTheSettings(t *testing.T) {
	g := newHookRig(t)
	assert.Equal(t, 2*time.Minute, g.h.claimWindow(), "today's value")
	next, _ := QueueSettingsPatch{ClaimWindow: str("45s")}.Apply(g.m.Settings())
	require.NoError(t, g.m.SetSettings(next))
	assert.Equal(t, 45*time.Second, g.h.claimWindow())
	g.h.o.ClaimWindow = 20 * time.Second
	assert.Equal(t, 20*time.Second, g.h.claimWindow(), "an option wins")
}
