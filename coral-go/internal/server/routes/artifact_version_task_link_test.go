package routes

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"testing"

	"github.com/jmoiron/sqlx"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #15156 (walk 5 L16): the newest version of a file lost its Goal link, because the Goal link goes through the version's task and a revision uploaded with no task had none. A new version of a file keeps the
// task link of the version it continues.
func TestANewVersionThatNamesNoTaskKeepsTheTaskLinkOfItsFile(t *testing.T) {
	k := newKindRig(t)
	task, err := k.h.bs.CreateTask(context.Background(), "alpha", "OPERATOR the plan", "", "medium", "lead", "Backend")
	require.NoError(t, err)
	_, err = k.h.bs.CreateTask(context.Background(), "alpha", "OPERATOR another job", "", "medium", "lead", "Backend") // two open tasks: an upload that names none has no one task to link to
	require.NoError(t, err)
	code, out := k.upTask("s1", task.ID, "plan, version one", "")
	require.Equal(t, 201, code, out)
	sid := fmt.Sprint(out["file_id"])

	code, out = k.post("s1&tag=for+review&question=Does+it+work%3F", "plan, version two", map[string]string{"X-Artifact-New-Version-Of": sid})
	require.Equal(t, 201, code, out)
	assert.EqualValues(t, 2, out["version"])
	assert.EqualValues(t, task.ID, out["task_id"], "the revision is still linked to the task of its file")
	v2 := strings.TrimPrefix(fmt.Sprint(out["uri"]), "coral://artifacts/")
	rec, ok := readUploadRecord(k.coralDir, "s1", v2)
	require.True(t, ok)
	assert.Equal(t, task.ID, rec.TaskID, "and so is its upload record, which the Goal link reads (%s)", strconv.FormatInt(task.ID, 10))
}

// Task #24932: a new version stays with its file's task even when the uploader has ANOTHER task in progress now (the Inbox review file of a task that was sent back landed under the Glossary goal).
func newVersionRigWithTwoTasks(t *testing.T) (l *linkRig, pending, inProgress int64, fileID string) {
	t.Helper()
	l = newLinkRig(t)
	pending = l.task("alpha", "Backend", false) // sent back: pending again
	inProgress = l.task("alpha", "Backend", true)
	code, out := l.post("s1", "review, version one", map[string]string{"X-Artifact-Task": strconv.FormatInt(pending, 10)})
	require.Equal(t, 201, code, out)
	require.EqualValues(t, pending, out["task_id"])
	return l, pending, inProgress, fmt.Sprint(out["uri"])
}

func TestANewVersionKeepsTheTaskOfItsFileWhileAnotherTaskIsInProgress(t *testing.T) {
	l, pending, inProgress, fid := newVersionRigWithTwoTasks(t)
	code, out := l.post("s1", "review, version two", map[string]string{"X-Artifact-New-Version-Of": fid})
	require.Equal(t, 201, code, out)
	assert.EqualValues(t, pending, out["task_id"], "kept from the earlier version, not the task %d in progress", inProgress)
	assert.EqualValues(t, 1, out["task_kept_from"], "and the reply says which version it was kept from")
}

func TestANewVersionThatNamesATaskOrNoTaskGoesWhereItWasTold(t *testing.T) {
	l, _, inProgress, fid := newVersionRigWithTwoTasks(t)
	code, out := l.post("s1", "review, version two", map[string]string{"X-Artifact-New-Version-Of": fid, "X-Artifact-Task": strconv.FormatInt(inProgress, 10)})
	require.Equal(t, 201, code, out)
	assert.EqualValues(t, inProgress, out["task_id"], "--task N wins")
	assert.NotContains(t, out, "task_kept_from")
	code, out = l.post("s1", "review, version three", map[string]string{"X-Artifact-New-Version-Of": fmt.Sprint(out["uri"]), "X-Artifact-Task": "none"})
	require.Equal(t, 201, code, out)
	assert.NotContains(t, out, "task_id", "--no-task wins")
}

func TestANewVersionWhoseTaskIsNoLongerTheUploadersUsesTheUsualRuleAndSaysSo(t *testing.T) {
	l, pending, inProgress, fid := newVersionRigWithTwoTasks(t)
	db, err := sqlx.Open("sqlite", l.boardDB)
	require.NoError(t, err)
	defer db.Close()
	_, err = db.Exec(`UPDATE board_tasks SET status = 'completed' WHERE id = ?`, pending)
	require.NoError(t, err)
	code, out := l.post("s1", "review, version two", map[string]string{"X-Artifact-New-Version-Of": fid})
	require.Equal(t, 201, code, out)
	assert.EqualValues(t, inProgress, out["task_id"], "a finished task takes no more files: today's rule")
	assert.Contains(t, fmt.Sprint(out["task_note"]), fmt.Sprintf("#%d is no longer yours", pending))
}
