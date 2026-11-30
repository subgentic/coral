package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #22935: the Reef's read of one board's events: tasks, posts (who names whom, never the text), only the window, capped.
func TestReefEventsAreTheBoardsWindowWithNoPostText(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	task, err := s.CreateTaskWithOpts(ctx, "team", "Build the reef", "the secret body", "high", "Orchestrator", nil, "Dev")
	require.NoError(t, err)
	_, err = s.CreateTaskWithOpts(ctx, "other", "Another team's task", "", "high", "Orchestrator", nil, "Dev")
	require.NoError(t, err)
	_, err = s.PostMessage(ctx, "team", "Orchestrator", "@Dev please start; the key is hunter2", nil)
	require.NoError(t, err)

	now := time.Now().UTC()
	evs, err := s.ReefEvents(ctx, "team", []string{"Orchestrator", "Dev", "QA"}, now.Add(-time.Hour), now.Add(time.Hour), 50)
	require.NoError(t, err)
	kinds := map[string]ReefEvent{}
	for _, e := range evs {
		kinds[e.Kind] = e
		assert.NotContains(t, e.Title+e.Actor+e.Target+e.Board, "hunter2", "a post's text is never an event's")
	}
	require.Contains(t, kinds, "task.added")
	assert.Equal(t, task.ID, kinds["task.added"].Task)
	assert.Equal(t, "Orchestrator", kinds["task.added"].Actor)
	assert.Equal(t, "Dev", kinds["task.added"].Target)
	require.Contains(t, kinds, "post")
	assert.Equal(t, []string{"Dev"}, kinds["post"].To, "who the post names; the writer and the unnamed are not")
	for _, e := range evs {
		assert.NotEqual(t, "Another team's task", e.Title, "another team's task is not on this board")
	}

	later, err := s.ReefEvents(ctx, "team", nil, now.Add(2*time.Hour), now.Add(3*time.Hour), 50)
	require.NoError(t, err)
	assert.Empty(t, later, "a window that has not happened has no events")

	capped, err := s.ReefEvents(ctx, "team", nil, now.Add(-time.Hour), now.Add(time.Hour), 1)
	require.NoError(t, err)
	assert.Len(t, capped, 2, "the cap, plus one so the caller sees there is more")
}

func TestReefNamedFindsWholeNamesOnly(t *testing.T) {
	members := []string{"QA", "Dev", "Orchestrator"}
	assert.Equal(t, []string{"QA", "Dev"}, reefNamed("@qa and @DEV, thanks", members, "Orchestrator"))
	assert.Empty(t, reefNamed("@Developer is not @Dev", []string{"QA"}, "x"), "no @QA in it")
	assert.Equal(t, []string{"Dev"}, reefNamed("@Developers and @Dev", members, "x"), "@Developers is not @Dev, the later @Dev is")
	assert.Empty(t, reefNamed("@Orchestrator hi", members, "orchestrator"), "the writer is not named")
}
