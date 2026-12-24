package resourcequeue

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestHostLabelAndRefuseAreValidatedKeptAndCleared(t *testing.T) {
	q, err := New(Config{})
	require.NoError(t, err)
	base := Resource{Key: "build-box", Slots: 1, Machine: "box9", Host: "buildbox", Label: "Build server", Refuse: []string{"/var/prod"}, Where: WhereRemote}
	require.NoError(t, q.Define(base))

	// a redefine that names only slots keeps them (#27841's rule)
	require.NoError(t, q.Define(Resource{Key: "build-box", Slots: 2}))
	st, err := q.Status("build-box")
	require.NoError(t, err)
	assert.Equal(t, "buildbox", st.Resource.Host)
	assert.Equal(t, "Build server", st.Resource.Label)
	assert.Equal(t, []string{"/var/prod"}, st.Resource.Refuse)

	// "none" clears each
	require.NoError(t, q.Define(Resource{Key: "build-box", Slots: 2, Host: ClearWord, Label: ClearWord, Refuse: []string{ClearWord}}))
	st, _ = q.Status("build-box")
	assert.Empty(t, st.Resource.Host)
	assert.Empty(t, st.Resource.Label)
	assert.Empty(t, st.Resource.Refuse)
	assert.Equal(t, "box9", st.Resource.SSHHost(), "with no host the machine is used, as before")

	for name, bad := range map[string]Resource{
		"a host that starts with a dash":     {Key: "x", Slots: 1, Host: "-oProxyCommand=evil"},
		"a host with a space":                {Key: "x", Slots: 1, Host: "a b"},
		"a host with a user and colon":       {Key: "x", Slots: 1, Host: "me@host:22"},
		"a label with a control character":   {Key: "x", Slots: 1, Label: "a\x00b"},
		"a refuse piece that is empty":       {Key: "x", Slots: 1, Refuse: []string{""}},
		"a refuse piece over 100 characters": {Key: "x", Slots: 1, Refuse: []string{string(make([]byte, 101))}},
	} {
		assert.Error(t, q.Define(bad), name)
	}
	tooMany := make([]string, 21)
	for i := range tooMany {
		tooMany[i] = "p"
	}
	assert.ErrorIs(t, q.Define(Resource{Key: "x", Slots: 1, Refuse: tooMany}), ErrBadRefuse)
}
