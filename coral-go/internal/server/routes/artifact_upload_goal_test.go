package routes

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// uploadGoalOf is the goal number the upload's own record says it is tied to (0 for none).
func (k *kindRig) uploadGoalOf(out map[string]any) int64 {
	k.t.Helper()
	digest := strings.TrimPrefix(out["uri"].(string), "coral://artifacts/")
	rec, ok := readUploadRecord(k.h.cfg.CoralDir(), "s1", digest)
	require.True(k.t, ok, "the upload's record")
	return rec.GoalID
}

func (k *kindRig) goal(title, driver, state string) int64 {
	k.t.Helper()
	g, err := k.h.bs.CreateGoal(context.Background(), "alpha", board.GoalInput{Title: title, CreatedBy: "Lead", Driver: driver, State: state})
	require.NoError(k.t, err)
	return g.ID
}

// task #22824: a file is tied to the goal named with --goal N, whatever the agent's tasks are.
func TestAnUploadNamingAGoalIsTiedToIt(t *testing.T) {
	k := newKindRig(t)
	named := k.goal("The plan", "Lead", board.GoalActive)
	code, out := k.up("s1", "&goal="+strconv.FormatInt(named, 10), nil)
	require.Equal(t, 201, code, out)
	assert.Equal(t, named, k.uploadGoalOf(out), "--goal N ties a plain file to that goal")

	code, out = k.up("s1", "&goal=9999", nil)
	assert.Equal(t, 400, code, "a goal that is not on this board is refused in words: %v", out)
	assert.Contains(t, out["error"], "not on this board")
	code, out = k.up("s1", "&goal=abc", nil)
	assert.Equal(t, 400, code, "a goal that is no number: %v", out)
}

// task #22824: with no --goal and no task that carries one, the one active goal the agent drives takes the file.
func TestAnUploadWithNoGoalTakesTheOneActiveGoalTheAgentDrives(t *testing.T) {
	k := newKindRig(t)
	only := k.goal("Mine", "Backend", board.GoalActive)
	k.goal("Not mine", "Frontend", board.GoalActive)
	k.goal("Proposed, mine", "Backend", board.GoalProposed)
	code, out := k.up("s1", "", nil)
	require.Equal(t, 201, code, out)
	assert.Equal(t, only, k.uploadGoalOf(out), "the only active goal Backend drives (another's goal and a proposed one do not count)")
}

// task #22824: two driven goals, or none, are no goal: nothing is guessed and nothing is refused.
func TestAnUploadWithSeveralOrNoDrivenGoalsIsTiedToNone(t *testing.T) {
	k := newKindRig(t)
	code, out := k.up("s1", "", nil)
	require.Equal(t, 201, code, out)
	assert.Zero(t, k.uploadGoalOf(out), "no goal driven: tied to none")

	k.goal("One", "Backend", board.GoalActive)
	k.goal("Two", "Backend", board.GoalActive)
	code, out = k.up("s1", "", nil)
	require.Equal(t, 201, code, out)
	assert.Zero(t, k.uploadGoalOf(out), "two driven goals: tied to none, no guess")
}

// task #22824: a task that carries a goal already groups its file; the driven goal is not added over it, and --no-task still lets the driven goal in.
func TestATaskWithAGoalKeepsItsFileAndNoTaskFallsBackToTheDrivenGoal(t *testing.T) {
	k := newKindRig(t)
	ctx := context.Background()
	driven := k.goal("Driven", "Backend", board.GoalActive)
	other := k.goal("The task's goal", "Lead", board.GoalActive)
	tk, err := k.h.bs.CreateTask(ctx, "alpha", "work", "", "medium", "lead", "Backend")
	require.NoError(t, err)
	require.NoError(t, k.h.bs.SetTaskGoal(ctx, "alpha", tk.ID, &other))
	_, err = k.h.bs.ClaimTask(ctx, "alpha", "Backend", tk.ID)
	require.NoError(t, err)

	code, out := k.up("s1", "", taskHeader12144(strconv.FormatInt(tk.ID, 10)))
	require.Equal(t, 201, code, out)
	assert.Zero(t, k.uploadGoalOf(out), "the task's goal is what groups it: the driven goal is not written over it")

	code, out = k.up("s1", "", map[string]string{"X-Artifact-Task": "none"})
	require.Equal(t, 201, code, out)
	assert.Equal(t, driven, k.uploadGoalOf(out), "no task: the driven goal")
}
