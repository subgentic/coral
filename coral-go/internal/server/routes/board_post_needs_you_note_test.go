package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #15304 (walk 18 H2): "Done, please check" in a plain @Operator post is no row in Needs you; the sender is told in the post's own answer, not ten minutes later by the board's check.
func TestAPostThatWaitsOnTheOperatorWithoutAskTellsItsSender(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Lead", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	post := func(from, content string, ask bool) map[string]any {
		b, _ := json.Marshal(map[string]any{"subscriber_id": from, "content": content, "ask": ask})
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/messages", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "team")
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		rec := httptest.NewRecorder()
		h.PostMessage(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}
	out := post("Lead", "@Operator goal 1 is done, please check index.html", false)
	assert.Contains(t, out["not_in_needs_you"], "--ask", "a plain @Operator post is told it is not in Needs you")
	assert.Nil(t, post("Lead", "@Operator is goal 1 done?", true)["not_in_needs_you"], "an --ask is a row: nothing to say")
	assert.Nil(t, post("Lead", "status: tests green, nothing for anyone", false)["not_in_needs_you"], "a post that waits on no one is not told")
	assert.Nil(t, post("Lead", "@Operator report is coral://artifacts/"+strings.Repeat("a", 64), false)["not_in_needs_you"], "a post that links a file (maybe tagged for review) is left to the board's check")
	assert.Nil(t, post("Operator", "@Lead go ahead, your call", false)["not_in_needs_you"], "the Operator's own post is never told")
}

// Task #25914: a status post on a task whose owner's question to the Operator is already open (linked to the task) is not told "not in their Needs you".
func TestAStatusPostOnATaskWithItsOwnersOpenAskIsNotToldItIsNotInNeedsYou(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Lead", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	task, err := bs.CreateTask(ctx, "team", "push release", "", "high", "Operator", "Lead")
	require.NoError(t, err)
	_, err = bs.ClaimTask(ctx, "team", "Lead", task.ID)
	require.NoError(t, err)
	post := func(content string, ask bool, taskID int64) map[string]any {
		m := map[string]any{"subscriber_id": "Lead", "content": content, "ask": ask}
		if taskID > 0 {
			m["task_id"] = taskID
		} else if taskID < 0 {
			m["ask_task"] = -taskID
		}
		b, _ := json.Marshal(m)
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/messages", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "team")
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		rec := httptest.NewRecorder()
		h.PostMessage(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}
	status := "@Operator still waiting for your push approval, please check"
	assert.NotNil(t, post(status, false, task.ID)["not_in_needs_you"], "no open ask yet: told")
	post("@Operator may I push the release?", true, -task.ID) // an ask names its task with ask_task (post --ask --task N), a status post with task_id
	assert.Nil(t, post(status, false, task.ID)["not_in_needs_you"], "its own open ask on this task is in Needs you: not told")
	assert.NotNil(t, post(status, false, 0)["not_in_needs_you"], "a post on no task is still told")
}
