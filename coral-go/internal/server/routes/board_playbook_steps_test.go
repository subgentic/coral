package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/playbook"
)

const stepsWorkflow = "level: require\nsteps:\n  - { on: task.create, needs: { task.goal: set } }\n  - { on: task.complete, task.approvals: { count: 1 } }\n"

// A team's steps (task #25149): the Operator may always change them, the team's Orchestrator only when the playbook is open, a worker never; a refused or broken edit changes nothing.
func TestOnlyTheOperatorOrAnOpenTeamsOrchestratorEditsTheSteps(t *testing.T) {
	ctx := context.Background()
	for _, open := range []bool{true, false} {
		bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
		require.NoError(t, err)
		t.Cleanup(func() { bs.Close() })
		_, err = bs.Subscribe(ctx, "team", "Boss", "Orchestrator", "boss-session", nil, "all")
		require.NoError(t, err)
		_, err = bs.Subscribe(ctx, "team", "Dev", "Backend Dev", "dev-session", nil, "all")
		require.NoError(t, err)
		_, err = bs.Subscribe(ctx, "other", "Boss", "Orchestrator", "other-session", nil, "all")
		require.NoError(t, err)
		g, err := bs.CreateGoal(ctx, "team", board.GoalInput{Title: "an ask", Outcome: "o", DoneWhen: "d", CreatedBy: "intake:test"})
		require.NoError(t, err)
		rules, _ := json.Marshal(board.PlaybookRules{Level: "require", Reviewers: 1, Workflow: stepsWorkflow, WorkflowOpen: open})
		row, err := bs.ReserveIntake(ctx, board.Intake{Source: "test", ExtID: "1", Title: "an ask", Playbook: "wf", Rules: string(rules)})
		require.NoError(t, err)
		require.NoError(t, bs.FinishIntake(ctx, row.ID, "team", g.ID))

		h := NewBoardHandler(bs)
		serve := func(method, project string, actor Actor, body any) *httptest.ResponseRecorder {
			r := chi.NewRouter()
			r.Get("/api/board/{project}/playbook/steps", h.ListPlaybookSteps)
			r.Post("/api/board/{project}/playbook/steps", h.EditPlaybookSteps)
			raw, _ := json.Marshal(body)
			req := httptest.NewRequest(method, "/api/board/"+project+"/playbook/steps", bytes.NewReader(raw))
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, withActor(req, actor))
			return rec
		}
		boss := Actor{Kind: ActorToken, Name: "Boss"}
		dev := Actor{Kind: ActorToken, Name: "Dev"}
		operator := Actor{Kind: ActorOperator, Name: "Operator"}
		add := map[string]any{"op": "add", "step": "{ on: task.complete, ask: operator.approve }", "subscriber_id": "Boss"}
		steps := func() int {
			tw, err := bs.TeamWorkflow(ctx, "team")
			require.NoError(t, err)
			return len(tw.Rules.Workflow) // the stored text grows with each step
		}
		before := steps()

		rec := serve(http.MethodPost, "team", dev, map[string]any{"op": "add", "step": "{ on: task.complete, ask: operator.approve }", "subscriber_id": "Boss"})
		assert.Equal(t, http.StatusForbidden, rec.Code, "a worker, even naming the Orchestrator: "+rec.Body.String())
		rec = serve(http.MethodPost, "team", Actor{Kind: ActorClaimed}, add)
		assert.Equal(t, http.StatusForbidden, rec.Code, "a claimed name backed by nothing: "+rec.Body.String())
		rec = serve(http.MethodPost, "other", boss, add)
		assert.Equal(t, http.StatusNotFound, rec.Code, "another team's Orchestrator has no steps of this one, and a board with no playbook has none: "+rec.Body.String())
		assert.Equal(t, before, steps(), "a refused call changes nothing")

		rec = serve(http.MethodPost, "team", boss, add)
		if open {
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var out struct {
				Steps []struct{ Step string } `json:"steps"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
			require.Len(t, out.Steps, 3)
			assert.Contains(t, out.Steps[2].Step, "ask: operator.approve")
			tw, err := bs.TeamWorkflow(ctx, "team")
			require.NoError(t, err)
			require.NotNil(t, tw.Rules.AskOperator, "the new step is enforced from now on")
			assert.True(t, tw.Rules.WorkflowOpen, "the playbook stays open")
			msgs, err := bs.ListMessages(ctx, "team", 50, 0, 0)
			require.NoError(t, err)
			found := false
			for _, m := range msgs {
				found = found || (m.Content != "" && bytes.Contains([]byte(m.Content), []byte("Boss added the step")))
			}
			assert.True(t, found, "the change is posted to the team's board")

			rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "add", "step": "{ on: task.complete, run: rm }", "subscriber_id": "Boss"})
			assert.Equal(t, http.StatusBadRequest, rec.Code, "a step that does not parse: "+rec.Body.String())
			rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "remove", "at": 3, "subscriber_id": "Boss"})
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			tw, err = bs.TeamWorkflow(ctx, "team")
			require.NoError(t, err)
			assert.Nil(t, tw.Rules.AskOperator, "the removed step is gone")
			assert.Empty(t, tw.Rules.AddedSteps, "removing its own added step clears the record")

			// A step the playbook's author wrote is not the Orchestrator's to remove; the Operator may remove any.
			kept := steps()
			for _, n := range []int{1, 2} {
				rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "remove", "at": n, "subscriber_id": "Boss"})
				assert.Equal(t, http.StatusForbidden, rec.Code, "step %d: %s", n, rec.Body.String())
				assert.Contains(t, rec.Body.String(), "step_locked")
				assert.Equal(t, kept, steps(), "a refused removal changes nothing")
			}
			// An Orchestrator adding a copy of a step that is already there is refused, so it cannot then remove the original by its text.
			gate := mustStepTexts(t, tw.Rules.Workflow)[0]
			rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "add", "step": gate, "subscriber_id": "Boss"})
			assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
			assert.Equal(t, kept, steps(), "a refused add changes nothing")
			rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "remove", "at": 1, "subscriber_id": "Boss"})
			assert.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
			// A step the Operator added is the Operator's too.
			rec = serve(http.MethodPost, "team", operator, add)
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			kept = steps()
			tw, err = bs.TeamWorkflow(ctx, "team")
			require.NoError(t, err)
			assert.Empty(t, tw.Rules.AddedSteps, "the Operator's own step is not recorded as an Orchestrator's")
			last := len(mustStepTexts(t, tw.Rules.Workflow))
			rec = serve(http.MethodPost, "team", boss, map[string]any{"op": "remove", "at": last, "subscriber_id": "Boss"})
			assert.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), "step_locked")
			assert.Equal(t, kept, steps(), "a refused removal changes nothing")
			rec = serve(http.MethodPost, "team", operator, map[string]any{"op": "remove", "at": 1, "subscriber_id": "Operator"})
			require.Equal(t, http.StatusOK, rec.Code, "the Operator may remove any step: "+rec.Body.String())
			assert.Less(t, steps(), kept)
		} else {
			assert.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), "workflow_locked")
			assert.Equal(t, before, steps(), "a locked playbook is not changed by its Orchestrator")
			rec = serve(http.MethodPost, "team", operator, map[string]any{"op": "add", "step": "{ on: task.complete, ask: operator.approve }", "subscriber_id": "Operator"})
			require.Equal(t, http.StatusOK, rec.Code, "the Operator may always: "+rec.Body.String())
			tw, err := bs.TeamWorkflow(ctx, "team")
			require.NoError(t, err)
			assert.False(t, tw.Rules.WorkflowOpen, "and the playbook stays locked")
		}
		rec = serve(http.MethodGet, "team", dev, nil)
		require.Equal(t, http.StatusOK, rec.Code, "any member may read the steps")
		assert.Contains(t, rec.Body.String(), `"open":`+map[bool]string{true: "true", false: "false"}[open])
	}
}

func mustStepTexts(t *testing.T, workflow string) []string {
	t.Helper()
	texts, err := playbook.StepTexts(workflow)
	require.NoError(t, err)
	return texts
}
