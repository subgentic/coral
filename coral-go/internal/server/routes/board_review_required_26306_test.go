package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #26306: the review.required team setting. On, `task complete` of a task whose result names commits or patches is refused (409 review_required) and says to use submit-review; the Operator or an
// Orchestrator completes anyway with skip_review and a reason, which is added to the note; a worker cannot. Review tasks, results with no code, failed outcomes and cancellations are not touched.

type reviewReqRig struct {
	t    *testing.T
	base string
	h    *BoardHandler
	next int
}

func newReviewReqRig(t *testing.T, required bool) *reviewReqRig {
	t.Helper()
	server, h := setupBoardTestServer(t)
	registerTaskPlanner(t, h, "rr", "Orchestrator")
	_, err := h.bs.Subscribe(context.Background(), "rr", "Dev", "Developer", "", nil, "")
	require.NoError(t, err)
	hs := board.DefaultHealthSettings()
	hs.Review.Required = required
	require.NoError(t, h.bs.SetHealthSettings(context.Background(), "rr", hs))
	return &reviewReqRig{t: t, base: server.URL + "/api/board/rr", h: h}
}

// task makes a task assigned to Dev, in progress, and gives back its number.
func (g *reviewReqRig) task() int {
	g.t.Helper()
	g.next++
	resp := postJSON(g.t, g.base+"/tasks", map[string]string{"title": fmt.Sprintf("task %d", g.next), "created_by": "Orchestrator", "assigned_to": "Dev"})
	resp.Body.Close()
	resp = postJSON(g.t, g.base+"/tasks/claim", map[string]string{"subscriber_id": "Dev"})
	resp.Body.Close()
	return g.next
}

func (g *reviewReqRig) complete(id int, who string, extra map[string]any) (int, string) {
	g.t.Helper()
	body := map[string]any{"subscriber_id": who}
	for k, v := range extra {
		body[k] = v
	}
	resp := postJSON(g.t, fmt.Sprintf("%s/tasks/%d/complete", g.base, id), body)
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

const codeNote = "fixed in 3f2a9c1d7e"

func TestReviewRequiredRefusesCodeCompletionsAndNothingElse(t *testing.T) {
	t.Run("off: code completes as before", func(t *testing.T) {
		g := newReviewReqRig(t, false)
		code, _ := g.complete(g.task(), "Dev", map[string]any{"message": codeNote})
		assert.Equal(t, http.StatusOK, code)
	})
	t.Run("on: a worker's code is refused in three shapes", func(t *testing.T) {
		g := newReviewReqRig(t, true)
		for name, extra := range map[string]map[string]any{
			"a sha in the message": {"message": codeNote},
			"a commit artifact":    {"artifacts": []map[string]any{{"name": "change", "kind": "commit", "revision": "3f2a9c1d7e5b"}}},
			"a patch file":         {"artifacts": []map[string]any{{"name": "fix.patch", "content": "diff --git a/x b/x"}}},
		} {
			code, body := g.complete(g.task(), "Dev", extra)
			assert.Equal(t, http.StatusConflict, code, name)
			assert.Contains(t, body, "review_required", name)
			assert.Contains(t, body, "submit-review", name)
		}
	})
	t.Run("on: results with no code, failed outcomes and review tasks are not touched", func(t *testing.T) {
		g := newReviewReqRig(t, true)
		code, _ := g.complete(g.task(), "Dev", map[string]any{"message": "the answer is in the doc"})
		assert.Equal(t, http.StatusOK, code, "no code")
		code, _ = g.complete(g.task(), "Dev", map[string]any{"message": "tried " + codeNote, "outcome": "failed"})
		assert.Equal(t, http.StatusOK, code, "a failed outcome closes nothing to land")
		code, _ = g.complete(g.task(), "Dev", map[string]any{"message": "session 7a1b2c3d4e is the id, task 12345678"})
		assert.Equal(t, http.StatusOK, code, "an id or a number is not a commit")
	})
	t.Run("on: only the Operator or an Orchestrator skips, with a reason, and the reason is kept", func(t *testing.T) {
		g := newReviewReqRig(t, true)
		code, body := g.complete(g.task(), "Dev", map[string]any{"message": codeNote, "skip_review": "tiny typo"})
		assert.Equal(t, http.StatusForbidden, code, "a worker cannot")
		assert.Contains(t, body, "--skip-review")
		code, body = g.complete(g.task(), "Dev", map[string]any{"message": "no code here", "skip_review": "x"})
		assert.Equal(t, http.StatusForbidden, code, "a worker cannot say it even when the result has no code")

		id := g.task()
		code, _ = g.complete(id, "Orchestrator", map[string]any{"message": codeNote})
		assert.Equal(t, http.StatusConflict, code, "an Orchestrator needs the flag too")
		code, body = g.complete(id, "Orchestrator", map[string]any{"message": codeNote, "skip_review": "release blocker, reviewed on the call"})
		require.Equal(t, http.StatusOK, code, body)
		var task struct {
			Workflow struct {
				Message string `json:"message"`
			} `json:"workflow"`
		}
		require.NoError(t, json.Unmarshal([]byte(body), &task))
		assert.Contains(t, body, "Review skipped by Orchestrator: release blocker, reviewed on the call")

		code, _ = g.complete(g.task(), "Operator", map[string]any{"message": codeNote, "skip_review": "my call"})
		assert.Equal(t, http.StatusOK, code, "the Operator")
	})
	t.Run("on: a cancellation is not affected", func(t *testing.T) {
		g := newReviewReqRig(t, true)
		resp := postJSON(t, fmt.Sprintf("%s/tasks/%d/cancel", g.base, g.task()), map[string]any{"subscriber_id": "Orchestrator", "message": "superseded by " + codeNote})
		defer resp.Body.Close()
		assert.Equal(t, http.StatusOK, resp.StatusCode)
	})
}

func TestResultNamesCodeIsTheOffBooksCheckPlusCommitAndPatchArtifacts(t *testing.T) {
	for _, c := range []struct {
		msg  string
		arts []board.TaskArtifact
		want bool
	}{
		{"fixed in 3f2a9c1d7e", nil, true},
		{"see 12345678", nil, false},
		{"the colour #a1b2c3d4", nil, false},
		{"", []board.TaskArtifact{{Name: "c", Kind: "commit"}}, true},
		{"", []board.TaskArtifact{{Name: "c", Revision: "3f2a9c1"}}, true},
		{"", []board.TaskArtifact{{Name: "c", Revision: "v2.1"}}, false},
		{"", []board.TaskArtifact{{Name: "fix.DIFF"}}, true},
		{"", []board.TaskArtifact{{Name: "notes", MediaType: "text/x-diff"}}, true},
		{"", []board.TaskArtifact{{Name: "report.md", Content: "text"}}, false},
	} {
		_, got := resultNamesCode(c.msg, c.arts)
		assert.Equal(t, c.want, got, "%q %v", c.msg, c.arts)
	}
}
