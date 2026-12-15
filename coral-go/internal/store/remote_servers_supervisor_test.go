package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26611: what keeps Coral up on a computer is kept on its row. Every older row reads "" (the page then says nothing), only a short lowercase word is kept, and it reaches the list.
func TestSupervisorIsEmptyOnAnOldRowKeptWhenSetAndListed(t *testing.T) {
	s, _, _, _ := newRemoteStore(t)
	ctx := context.Background()
	_, err := s.AddSSH(ctx, "ssh-box", "Build box", "user@box.example.com:22", 8420, "0123456789abcdef0123456789abcdef", "coral_0123456789abcdef0123456789abcdef")
	require.NoError(t, err)
	rs, err := s.Get(ctx, "ssh-box")
	require.NoError(t, err)
	assert.Equal(t, "", rs.Supervisor, "a row that was never read has none")

	require.NoError(t, s.SetSupervisor(ctx, "ssh-box", "systemd"))
	rs, err = s.Get(ctx, "ssh-box")
	require.NoError(t, err)
	assert.Equal(t, "systemd", rs.Supervisor)
	list, err := s.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	assert.Equal(t, "systemd", list[0].Supervisor)

	for _, bad := range []string{"", "Systemd", "evil; rm -rf /", "nohup\n", "a-very-long-supervisor-kind-name"} {
		assert.Error(t, s.SetSupervisor(ctx, "ssh-box", bad), "%q is not kept", bad)
	}
	rs, _ = s.Get(ctx, "ssh-box")
	assert.Equal(t, "systemd", rs.Supervisor, "a refused value changes nothing")
	assert.ErrorIs(t, s.SetSupervisor(ctx, "no-such-box", "nohup"), ErrRemoteNotFound)
}
