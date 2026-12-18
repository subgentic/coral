package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27841: `resource define epoch-go --slots 2 --description D` reset the machine and where of a resource that had them, and the pools then sent runs to a box that did not say where it runs.

func fullDefinition() Resource {
	return Resource{Key: "epoch-go", Slots: 6, Machine: "epoch", Where: WhereRemote, MaxLease: 45 * time.Minute, Allowed: []string{"QA Engineer"}, Match: []string{"go test ./..."},
		Facts: map[string]string{"os": "linux"}, Weight: 4, Needs: []string{"go>=1.26"}, Prelude: "export PATH=/x", Description: "epoch: Linux box"}
}

func TestARedefineWithOnlySlotsKeepsEveryOtherField(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(fullDefinition()))
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 2}))
	st, err := q.Status("epoch-go")
	require.NoError(t, err)
	r := st.Resource
	assert.Equal(t, 2, r.Slots, "the flag given changed")
	assert.Equal(t, "epoch", r.Machine)
	assert.Equal(t, WhereRemote, r.Where)
	assert.Equal(t, 45*time.Minute, r.MaxLease)
	assert.Equal(t, []string{"QA Engineer"}, r.Allowed)
	assert.Equal(t, []string{"go test ./..."}, r.Match)
	assert.Equal(t, map[string]string{"os": "linux"}, r.Facts)
	assert.Equal(t, 4, r.Weight)
	assert.Equal(t, []string{"go>=1.26"}, r.Needs)
	assert.Equal(t, "export PATH=/x", r.Prelude)
	assert.Equal(t, "epoch: Linux box", r.Description)
}

func TestARedefineChangesOnlyTheFieldsGiven(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(fullDefinition()))
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 6, Where: WhereHere, MaxLease: time.Hour, Machine: "epoch2", Allowed: []string{"A", "B"}, Match: []string{"node x"}}))
	st, _ := q.Status("epoch-go")
	r := st.Resource
	assert.Equal(t, WhereHere, r.Where)
	assert.Equal(t, time.Hour, r.MaxLease)
	assert.Equal(t, "epoch2", r.Machine)
	assert.Equal(t, []string{"A", "B"}, r.Allowed)
	assert.Equal(t, []string{"node x"}, r.Match)
	assert.Equal(t, 4, r.Weight, "what was not given is still kept")
}

func TestNoneClearsMachineAllowAndMatch(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(fullDefinition()))
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 6, Machine: ClearWord, Allowed: []string{ClearWord}, Match: []string{ClearWord}}))
	st, _ := q.Status("epoch-go")
	r := st.Resource
	assert.Empty(t, r.Machine)
	assert.Empty(t, r.Allowed)
	assert.Empty(t, r.Match)
	assert.Equal(t, WhereRemote, r.Where, "and the rest is kept")
	assert.Equal(t, 45*time.Minute, r.MaxLease)
}

func TestAPoolRedefineKeepsItsMembersFieldsToo(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(fullDefinition()))
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 2, Machine: "mini", Where: WhereRemote}))
	require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go", "mini"}, Description: "pool", Match: []string{"go test ./..."}}))
	require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go", "mini"}}))
	st, _ := q.Status("go-pool")
	assert.Equal(t, []string{"go test ./..."}, st.Resource.Match, "a pool keeps its match too")
	assert.Equal(t, "pool", st.Resource.Description)
	e, _ := q.Status("epoch-go")
	assert.Equal(t, WhereRemote, e.Resource.Where, "a member is untouched by a redefine of its pool")
}
