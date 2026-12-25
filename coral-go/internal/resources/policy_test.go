package resources

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Design-14170 Areas 8 and 9: the hook's enforce list and the veto floors are a policy, and with nothing configured they are what the queue did before.

func TestTheDefaultPolicyIsWhatTheQueueAlwaysDid(t *testing.T) {
	p := mustNormalize(DefaultPolicy())
	assert.Equal(t, []string{"claude", "codex", "pi"}, p.Enforce, "the hook already held Claude, Codex (#13647) and Pi")
	assert.True(t, p.Enforces("pi"))
	assert.False(t, p.Enforces("gemini"), "an agent type with no hook adapter is not held")
	v := p.Veto
	assert.Equal(t, 1024, v.MemFloor("any-pool", 0, nil))
	assert.Equal(t, 1024, v.MemFloor("cdp-pool", 0, nil), "no pool has a floor of its own by default: Coral's browser pool says 4 GB in the example resources.yml (task #29271)")
	assert.Equal(t, 6000, v.MemFloor("any-pool", 6000, nil), "a claim's --min-mem raises it")
	assert.Equal(t, 2000, v.MemFloor("cdp-pool", 2000, nil), "and nothing else holds it up")
	assert.Equal(t, 65536, v.MemFloor("any-pool", 1<<30, nil), "an absurd ask is capped")
	assert.Equal(t, 2, v.DiskFloor(nil))
	assert.Equal(t, MinMemFloor("cdp-pool", 0), v.MemFloor("cdp-pool", 0, nil), "the old entry point is the default policy")
	assert.Equal(t, DefaultPolicy().Enforce, (*PolicyStore)(nil).Get().Enforce, "no store at all is the default")
}

func TestAPolicyLeftOutFieldsTakeTheDefaultAndBadOnesAreRefused(t *testing.T) {
	p, err := Policy{}.Normalize()
	require.NoError(t, err)
	assert.Equal(t, mustNormalize(DefaultPolicy()), p, "an empty policy is the default")
	p, err = Policy{Enforce: []string{" Claude ", "claude", "PI"}, Veto: VetoRules{MinDiskGB: 10}}.Normalize()
	require.NoError(t, err)
	assert.Equal(t, []string{"claude", "pi"}, p.Enforce, "trimmed, lower-cased, once each")
	assert.Equal(t, 10, p.Veto.MinDiskGB)
	assert.Equal(t, 1024, p.Veto.MinMemMB, "what it leaves out is the default")
	p, err = Policy{Enforce: []string{}}.Normalize()
	require.NoError(t, err)
	assert.Empty(t, p.Enforce, "an explicit empty list holds nobody: it is not 'unset'")

	for _, bad := range []Policy{
		{Enforce: []string{"emacs"}},
		{Veto: VetoRules{MinMemMB: -1}},
		{Veto: VetoRules{MinDiskGB: -5}},
		{Veto: VetoRules{MinMemMB: maxPolicyMemMB + 1}},
		{Veto: VetoRules{PoolMinMemMB: map[string]int{"": 5}}},
		{Veto: VetoRules{PoolMinMemMB: map[string]int{"p": -1}}},
	} {
		_, err := bad.Normalize()
		assert.Error(t, err, "%+v", bad)
	}
}

// A member's own facts set its floors, and a pool named in the rules gets its own: a team whose machines are called nothing like Coral's own configures them with no code change.
func TestFloorsComeFromTheMembersFactsThenThePoolThenTheRules(t *testing.T) {
	v := VetoRules{MinMemMB: 2000, MinDiskGB: 7, MaxAskMB: 9000, PoolMinMemMB: map[string]int{"gradle-pool": 5000}}
	assert.Equal(t, 2000, v.MemFloor("other", 0, nil))
	assert.Equal(t, 5000, v.MemFloor("gradle-pool", 0, nil))
	assert.Equal(t, 3000, v.MemFloor("gradle-pool", 0, map[string]string{FactMinMemMB: "3000"}), "the member's fact wins over the pool's floor")
	assert.Equal(t, 2000, v.MemFloor("other", 0, map[string]string{FactMinMemMB: "banana"}), "a fact that is no number is ignored")
	assert.Equal(t, 8000, v.MemFloor("gradle-pool", 8000, nil))
	assert.Equal(t, 9000, v.MemFloor("gradle-pool", 1<<30, nil), "the cap is the rules'")
	assert.Equal(t, 7, v.DiskFloor(nil))
	assert.Equal(t, 40, v.DiskFloor(map[string]string{FactMinDiskGB: "40"}))
}

func TestThePolicySurvivesARestartAndABrokenFileIsAnErrorNotAnEmptyPolicy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resource_policy.json")
	s, err := OpenPolicy(path)
	require.NoError(t, err)
	_, err = s.Set(Policy{Enforce: []string{"claude"}, Veto: VetoRules{MinMemMB: 3000}})
	require.NoError(t, err)
	again, err := OpenPolicy(path)
	require.NoError(t, err)
	assert.Equal(t, []string{"claude"}, again.Get().Enforce)
	assert.Equal(t, 3000, again.Get().Veto.MinMemMB)
	info, err := os.Stat(path)
	require.NoError(t, err)
	if runtime.GOOS != "windows" { // Windows has no permission bits to keep private
		assert.Equal(t, os.FileMode(0o600), info.Mode().Perm())
	}

	_, err = s.Set(Policy{Enforce: []string{"emacs"}})
	assert.Error(t, err)
	assert.Equal(t, []string{"claude"}, s.Get().Enforce, "a refused policy changes nothing")

	require.NoError(t, os.WriteFile(path, []byte("{not json"), 0o600))
	_, err = OpenPolicy(path)
	assert.Error(t, err, "a file that cannot be read is an error: it must not turn into 'hold nobody'")
	require.NoError(t, os.WriteFile(path, []byte(`{"enforce":["emacs"]}`), 0o600))
	_, err = OpenPolicy(path)
	assert.Error(t, err)
}

// The veto the queue calls: a machine is closed to a pool's new runs by the policy now, with names that are nobody's own (box9, a gradle pool), and a change is seen by the next claim.
func TestTheVetoClosesAMachineByTheCurrentPolicyForAnyNames(t *testing.T) {
	stats := &StatsBoard{cache: map[string]Stats{"remote:box9": {State: "ok", MemoryKnown: true, MemAvailMB: 3000, DiskFreeGB: 5}}}
	s, err := OpenPolicy("")
	require.NoError(t, err)
	veto := s.Veto(stats)
	member := resourcequeue.Resource{Key: "box9-a", Machine: "box9", Where: "remote"}
	claim := resourcequeue.Entry{Resource: "gradle-pool"}
	assert.False(t, veto(member, claim), "3 GB free and 5 GB of disk: open by the defaults")

	_, err = s.Set(Policy{Veto: VetoRules{PoolMinMemMB: map[string]int{"gradle-pool": 4096}}})
	require.NoError(t, err)
	assert.True(t, veto(member, claim), "the pool's floor now says 4 GB: closed, with no restart")
	assert.False(t, veto(member, resourcequeue.Entry{Resource: "other-pool"}), "another pool keeps the default")

	_, err = s.Set(Policy{Veto: VetoRules{MinDiskGB: 8}})
	require.NoError(t, err)
	assert.True(t, veto(member, resourcequeue.Entry{Resource: "other-pool"}), "5 GB of disk is under the rules' 8")
	member.Facts = map[string]string{FactMinDiskGB: "3"}
	assert.False(t, veto(member, resourcequeue.Entry{Resource: "other-pool"}), "the member's own fact says 3")
	claim.MinMemMB = 3500
	assert.True(t, veto(member, claim), "a claim that asks for more memory than the machine has")

	stats.cache["remote:box9"] = Stats{State: "unreachable"}
	assert.True(t, veto(member, resourcequeue.Entry{Resource: "other-pool"}), "an unreachable machine is always closed")
}
