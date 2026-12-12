package board

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The one scan answers as UnreadTags does for each member (task #26151): names and titles in any case, a word boundary after ("@Agent 1" is not "@Agent 12"), after the
// member's last read, not its own posts or Coral's lines; and it is read again when a post or a delete moves the board or a member reads.
func TestAutoAsleepTaggedMatchesUnreadTags(t *testing.T) {
	s, ctx := sleepersRig(t, 12, 0)
	post := func(who, text string) int64 {
		m, err := s.PostMessage(ctx, "proj", who, text, nil)
		require.NoError(t, err)
		return m.ID
	}
	post("Lead", "@agent 3 lower case name")
	post("Lead", "@ROLE 4 upper case title")
	post("Lead", "@Agent 12 only twelve, not one")
	post("Agent 5", "@Agent 5 its own post is no tag")
	post("Coral", "@Agent 6 Coral's own line is no tag")
	post("Lead", "mail me at x@Agent 7 is no word boundary before")
	post("Lead", "(@Agent 8) in brackets")
	read := post("Lead", "@Agent 9 read already")
	_, _, _, err := s.MarkReadThrough(ctx, "proj", "Agent 9", read, 0)
	require.NoError(t, err)
	post("Agent 10", "@Agent 11, and @Role 2 at the end")

	members := make([]string, 0, 12)
	for i := 1; i <= 12; i++ {
		members = append(members, fmt.Sprintf("Agent %d", i))
	}
	check := func(why string) map[string]bool {
		t.Helper()
		got, err := s.autoAsleepTagged(ctx, "proj", members)
		require.NoError(t, err)
		for _, m := range members {
			u, err := s.UnreadTags(ctx, "proj", m)
			require.NoError(t, err)
			assert.Equal(t, u.Total > 0, got[m], "%s: %s as UnreadTags counts it", why, m)
		}
		return got
	}
	got := check("first read")
	for _, m := range []string{"Agent 2", "Agent 3", "Agent 4", "Agent 8", "Agent 11", "Agent 12"} {
		assert.True(t, got[m], m)
	}
	for _, m := range []string{"Agent 1", "Agent 5", "Agent 6", "Agent 7", "Agent 9", "Agent 10"} {
		assert.False(t, got[m], m)
	}

	scans := autoAsleepTagScans.Load()
	check("unchanged")
	assert.Equal(t, scans, autoAsleepTagScans.Load(), "an unchanged board is not scanned again")

	late := post("Lead", "@Agent 1 a new post")
	got = check("after a post")
	assert.True(t, got["Agent 1"])
	assert.Equal(t, scans+1, autoAsleepTagScans.Load(), "a post: one scan for all of them")

	_, _, _, err = s.MarkReadThrough(ctx, "proj", "Agent 1", late, 0)
	require.NoError(t, err)
	assert.False(t, check("after a read")["Agent 1"], "a member's read is seen")

	only := post("Lead", "@Agent 7 the only tag")
	post("Lead", "a later note")
	assert.True(t, check("before the delete")["Agent 7"])
	_, err = s.DeleteMessage(ctx, "proj", only) // under the highest id: the count moves, not the highest id
	require.NoError(t, err)
	assert.False(t, check("after a delete")["Agent 7"])
}
