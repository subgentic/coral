package queueroutes

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
)

// Task #26297: what the Merges read gives a Hub reader. The folder, git's and a probe's error text and an unchecked agent line stay on this computer.
func TestTheMergesViewForTheHubDropsTheFolderErrorTextAndUncheckedLines(t *testing.T) {
	secret := "s3cr3t" + "Value99AbCdEf1234" // built at runtime: no token-shaped string sits in the source
	h := &MergesHandler{}
	q := mergesQueue{
		MergeQueue: board.MergeQueue{ID: 1, Name: "Web", Repo: "/Users/someone/work/web", Branch: "main"},
		Repository: mergesRepo{Name: "web", Branch: "main", Available: true},
		Batches:    []board.MergeBatch{{Number: 1, Note: "ran with api_key=" + secret, Run: "https://ci.example.invalid/run/7"}},
		URLChecks: []*mergesURLCheck{
			{Stage: "live", URL: "https://app.example.invalid/version", Error: "the address could not be read: dial tcp 10.0.0.7:443: connect: connection refused"},
			{Stage: "beta", URL: "https://beta.example.invalid/version", Error: "the address's answer names no commit"},
		},
	}
	rows := []mergesRow{{
		TaskID: 9, Title: "Fix login api_key=" + secret, Goal: &mergesGoal{ID: 3, Title: "Goal api_key=" + secret},
		Landed:     mergesLanded{State: "unknown", Error: "fatal: not a git repository: '/Users/someone/work/web/.git'"},
		StageError: "exit status 128: cannot lock ref in /Users/someone/work/web",
		Batch:      &mergesBatchRef{Number: 1, Note: "batch note api_key=" + secret, Run: "run 7"},
		SentBack:   &mergesSentBack{Reason: "sent back api_key=" + secret, By: "Operator"},
		Hold:       &board.MergeHold{TaskID: 9, Reason: "hold api_key=" + secret, By: "Operator"},
		Waiting:    &mergesWaiting{Kind: "x", Text: "waits api_key=" + secret, Detail: "detail api_key=" + secret},
		StageNote:  "branch release/v2 does not exist yet",
	}, {
		TaskID: 10, Title: "Plain", Landed: mergesLanded{State: "unknown", Error: landedcommits.ErrNoCommit.Error()}, StageError: landedcommits.CheckingText,
	}}
	asks := []mergesOKAsk{{Stage: "live", Batch: 1, AskBoard: "alpha", AskID: 5, Approve: 11, Deny: 12}}
	cached := q.URLChecks[0]
	q.URLChecks = cloneChecks(q.URLChecks) // what the handler does before it cleans: the probe's cached answers stay as they were

	h.forHub(&q, rows, asks)
	b, err := json.Marshal(map[string]any{"queue": q, "rows": rows, "asks": asks})
	require.NoError(t, err)
	body := string(b)
	for _, leak := range []string{"/Users/someone", secret, "10.0.0.7", "not a git repository", "cannot lock ref"} {
		assert.NotContains(t, body, leak)
	}
	assert.Equal(t, "", q.Repo)
	assert.Equal(t, "web", q.Repository.Name, "the repository's name and branch stay")
	assert.Equal(t, "the address could not be read", q.URLChecks[0].Error)
	assert.Equal(t, "the address's answer names no commit", q.URLChecks[1].Error, "the view's own sentence stays")
	assert.Equal(t, hubGitError, rows[0].Landed.Error)
	assert.Equal(t, hubGitError, rows[0].StageError)
	assert.Equal(t, landedcommits.ErrNoCommit.Error(), rows[1].Landed.Error, "a sentence the view knows stays")
	assert.Equal(t, landedcommits.CheckingText, rows[1].StageError)
	assert.Contains(t, rows[0].Title, "Fix login", "the rest of a title is kept")
	assert.Equal(t, "branch release/v2 does not exist yet", rows[0].StageNote)
	assert.Zero(t, asks[0].Approve+asks[0].Deny, "the buttons are claimed on this computer's board")
	assert.Equal(t, int64(5), asks[0].AskID)
	assert.Contains(t, cached.Error, "dial tcp", "the cached check is untouched")
}

func TestTheMergesViewForTheHubDropsALineTheRedactorCannotCheck(t *testing.T) {
	old := hooks.RedactComment
	hooks.RedactComment = func(string) (string, bool) { return "", false }
	t.Cleanup(func() { hooks.RedactComment = old })
	rows := []mergesRow{{TaskID: 1, Title: "A title", Hold: &board.MergeHold{Reason: "why"}}}
	(&MergesHandler{}).forHub(&mergesQueue{}, rows, nil)
	assert.Empty(t, rows[0].Title)
	assert.Empty(t, rows[0].Hold.Reason)
}
