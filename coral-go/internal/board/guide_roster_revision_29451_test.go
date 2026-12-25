package board

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29451: the roster has a revision, and a write that names the revision it read is refused when the roster is no longer that one.

func TestTheRosterRevisionIsTheStoredRosterAndNothingElse(t *testing.T) {
	empty := GuideRosterRevision(nil)
	assert.Equal(t, empty, GuideRosterRevision(map[string]string{}), "the empty roster has one revision")
	assert.Regexp(t, `^[0-9a-f]{64}$`, empty)
	assert.Equal(t, "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", empty, "the SHA-256 of {}")
	a := GuideRosterRevision(map[string]string{"hub-user-aaaa1111": "Ada", "hub-user-bbbb2222": "Linus"})
	assert.Equal(t, a, GuideRosterRevision(map[string]string{"hub-user-bbbb2222": "Linus", "hub-user-aaaa1111": "Ada"}), "whatever the order")
	assert.NotEqual(t, a, empty)
	assert.NotEqual(t, a, GuideRosterRevision(map[string]string{"hub-user-aaaa1111": "Ada", "hub-user-bbbb2222": "Linux"}))
	assert.NotEqual(t, a, GuideRosterRevision(map[string]string{"hub-user-aaaa1111": "Linus", "hub-user-bbbb2222": "Ada"}))

	// the same on another board and after a write that changes nothing: it is made of the roster alone
	s, ctx := testStore(t), context.Background()
	for _, project := range []string{"one", "two"} {
		_, err := s.SetGuideRoster(ctx, project, map[string]string{"hub-user-aaaa1111": "Ada", "hub-user-bbbb2222": "Linus"})
		require.NoError(t, err)
		got, err := s.GetGuideRoster(ctx, project)
		require.NoError(t, err)
		assert.Equal(t, a, GuideRosterRevision(got), project)
	}
}

func TestAStaleRosterWriteIsRefusedAndWritesNothing(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	empty := GuideRosterRevision(nil)

	// no roster yet: the empty roster's revision matches, any other does not
	_, now, err := s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "Ada"}, []string{strings.Repeat("0", 64)})
	require.ErrorIs(t, err, ErrGuideRosterStale)
	assert.Empty(t, now)
	got, err := s.GetGuideRoster(ctx, "team")
	require.NoError(t, err)
	assert.Empty(t, got, "nothing was written")

	first, prior, err := s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "Ada"}, []string{empty})
	require.NoError(t, err)
	assert.Empty(t, prior)
	rev1 := GuideRosterRevision(first)
	require.NotEqual(t, empty, rev1, "a write advances the revision")

	// someone else saves; the first reader's revision is stale now
	second, prior, err := s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "Grace"}, []string{rev1})
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Ada"}, prior, "the roster the write replaced")
	rev2 := GuideRosterRevision(second)
	clean, now, err := s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "Mallory"}, []string{rev1})
	require.ErrorIs(t, err, ErrGuideRosterStale)
	assert.Nil(t, clean)
	assert.Equal(t, rev2, GuideRosterRevision(now), "the answer carries the roster as it is now")
	_, _, err = s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "Mallory"}, []string{empty})
	require.ErrorIs(t, err, ErrGuideRosterStale, "the empty roster's revision does not match a kept one")
	got, err = s.GetGuideRoster(ctx, "team")
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Grace"}, got, "the newer roster is not overwritten")

	// one of several named revisions is enough; a roster that is not valid is refused as such before the revision is looked at
	_, _, err = s.SetGuideRosterIf(ctx, "team", map[string]string{}, []string{rev1, rev2})
	require.NoError(t, err)
	_, _, err = s.SetGuideRosterIf(ctx, "team", map[string]string{"hub-user-aaaa1111": "@all"}, []string{"stale"})
	require.ErrorIs(t, err, ErrGuideRoster)
	assert.False(t, errors.Is(err, ErrGuideRosterStale))

	// with no revision the write is unconditional, as it always was
	_, err = s.SetGuideRoster(ctx, "team", map[string]string{"hub-user-aaaa1111": "Ada"})
	require.NoError(t, err)
}

// Many writers read the same roster and save at once: one wins, every other is told the roster changed, and what is stored is the winner's.
func TestOfManyWritersWhoReadTheSameRosterOneWins(t *testing.T) {
	s, ctx := testStore(t), context.Background()
	for round, kept := range []bool{false, true} { // from no row at all, then from a kept roster
		project := []string{"fresh", "kept"}[round]
		if kept {
			_, err := s.SetGuideRoster(ctx, project, map[string]string{"hub-user-aaaa1111": "Ada"})
			require.NoError(t, err)
		}
		cur, err := s.GetGuideRoster(ctx, project)
		require.NoError(t, err)
		rev := GuideRosterRevision(cur)
		names := []string{"Grace", "Linus", "Barbara", "Dennis", "Margaret", "Edsger", "Donald", "Frances"}
		var wg sync.WaitGroup
		var mu sync.Mutex
		var won []string
		stale := 0
		start := make(chan struct{})
		for _, name := range names {
			wg.Add(1)
			go func(name string) {
				defer wg.Done()
				<-start
				_, _, err := s.SetGuideRosterIf(ctx, project, map[string]string{"hub-user-aaaa1111": name}, []string{rev})
				mu.Lock()
				defer mu.Unlock()
				switch {
				case err == nil:
					won = append(won, name)
				case errors.Is(err, ErrGuideRosterStale):
					stale++
				default:
					t.Errorf("%s: %v", name, err)
				}
			}(name)
		}
		close(start)
		wg.Wait()
		require.Len(t, won, 1, project)
		assert.Equal(t, len(names)-1, stale, project)
		got, err := s.GetGuideRoster(ctx, project)
		require.NoError(t, err)
		assert.Equal(t, map[string]string{"hub-user-aaaa1111": won[0]}, got, project)
	}
}
