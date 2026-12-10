package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #25483 (Windows QA on v2.1.35): a question withdrawn with 'coral-board ask withdraw' showed Answered on the board. A withdrawn ask is closed and owed by nobody, but it was not answered: the ask the board
// sends says withdrawn, and answered is false. An answered ask and an ask closed as answered elsewhere still say answered.
func TestAWithdrawnAskIsNotAnswered(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Lead", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	ask := func(text string) int64 {
		q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator "+text, nil)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
		return q.ID
	}
	closeAsk := func(id int64, who string, body map[string]any) {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/asks/x/close", strings.NewReader(string(raw)))
		if who == "Operator" {
			req = asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"}))
		} else {
			req = withActor(req, Actor{Kind: ActorToken, Name: who, Session: "claude-" + who})
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(id))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	}
	sent := func(id int64) map[string]any { // the ask as the board's message list sends it
		m, err := bs.GetMessageByID(ctx, "team", id)
		require.NoError(t, err)
		require.NotNil(t, m.Ask)
		raw, err := json.Marshal(m.Ask)
		require.NoError(t, err)
		var out map[string]any
		require.NoError(t, json.Unmarshal(raw, &out))
		return out
	}

	answered := ask("may I proceed?")
	reply, err := bs.PostMessage(ctx, "team", "Operator", "yes", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", reply.ID, answered))

	withdrawn := ask("which port?")
	closeAsk(withdrawn, "Lead", map[string]any{"withdraw": true, "note": "found it in the docs"})

	elsewhere := ask("ship it?")
	closeAsk(elsewhere, "Operator", map[string]any{"note": "answered in chat"})

	a := sent(answered)
	assert.Equal(t, true, a["answered"], "%v", a)
	assert.Nil(t, a["withdrawn"], "%v", a)

	w := sent(withdrawn)
	assert.Equal(t, false, w["answered"], "a withdrawn ask was not answered: %v", w)
	assert.Equal(t, true, w["withdrawn"], "%v", w)
	assert.Equal(t, true, w["closed"], "%v", w)
	assert.Equal(t, []any{}, w["open"], "nobody owes an answer: %v", w)
	assert.Equal(t, "withdrawn by Lead: found it in the docs", w["closed_note"])

	e := sent(elsewhere)
	assert.Equal(t, true, e["answered"], "closed as answered elsewhere still reads answered: %v", e)
	assert.Nil(t, e["withdrawn"], "%v", e)

	// Needs you treats it the same way: the withdrawn ask is not there; neither is the answered one nor the one closed elsewhere.
	_, rows, _ := readOperatorAsks(t, h, asPerson)
	assert.Empty(t, rows)
	open, err := bs.OpenAsks(ctx, "team", time.Now())
	require.NoError(t, err)
	assert.Empty(t, open, "and nothing is owed")
}

// A closing is a withdraw only when its note is the one the server wrote for that closer: another member's close whose note happens to start "withdrawn by" someone else is not.
func TestIsWithdrawnNoteMatchesOnlyTheCloser(t *testing.T) {
	assert.True(t, board.IsWithdrawnNote("Lead", board.WithdrawnNote("Lead", "")))
	assert.True(t, board.IsWithdrawnNote("Lead", board.WithdrawnNote("Lead", "asked again")))
	assert.False(t, board.IsWithdrawnNote("Operator", "withdrawn by Lead"))
	assert.False(t, board.IsWithdrawnNote("Lead", "withdrawn by Leader"))
	assert.False(t, board.IsWithdrawnNote("Lead", "answered in chat"))
	assert.False(t, board.IsWithdrawnNote("", "withdrawn by "))
}
