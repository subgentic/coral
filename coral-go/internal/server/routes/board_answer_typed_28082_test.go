package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
)

// Task #28082: the Operator's answer to an agent's own board question, from Needs you, is typed into that agent so its chat shows it (it got only
// "You have unread messages"). Only the asker's own question is typed, only into the asker.
func TestTheOperatorsAnswerFromNeedsYouIsTypedIntoTheAskerAndNoOneElse(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	term := newFGTerminal(newMockTerminal())
	h.terminal = term
	live := map[string]string{}
	h.SetLiveSessionLookup(func(_ context.Context, sid string) (string, bool, error) {
		agentType, ok := live[sid]
		return agentType, ok, nil
	})
	join := func(role, sid string) string {
		t.Helper()
		name := naming.SessionName("claude", sid)
		term.addSession(name, "/tmp/team")
		term.setFG(name, "node")
		live[sid] = "claude"
		_, err := h.bs.Subscribe(ctx, "team", role, role, name, nil, "all")
		require.NoError(t, err)
		return name
	}
	asker := join("Video Producer", "5e7d0000-1111-4222-8333-000000000091")
	other := join("Dev", "5e7d0000-1111-4222-8333-000000000092")

	ask, err := h.bs.PostMessage(ctx, "team", "Video Producer", "Which cut do you want? @Operator", nil)
	require.NoError(t, err)
	require.NoError(t, h.bs.RecordAsk(ctx, "team", ask, []string{"Operator"}))
	plain, err := h.bs.PostMessage(ctx, "team", "Video Producer", "An update", nil)
	require.NoError(t, err)

	post := func(replyTo int64) {
		body := `{"subscriber_id":"Operator","content":"the shorter one"`
		if replyTo != 0 {
			body += `,"reply_to":` + itoa(replyTo)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/messages", strings.NewReader(body+`}`))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "team")
		req = req.WithContext(context.WithValue(context.WithValue(req.Context(), chi.RouteCtxKey, rctx), callerKindKey{}, callerDashCookie))
		rec := httptest.NewRecorder()
		h.PostMessage(rec, req)
		require.Less(t, rec.Code, 300, rec.Body.String())
	}
	post(plain.ID) // a reply to a message that is no question: nothing typed
	post(0)        // a plain post: nothing typed
	post(ask.ID)
	require.Eventually(t, func() bool { return len(term.sentTo(asker)) == 1 }, 5*time.Second, 20*time.Millisecond, "the answer was typed into the asker")
	assert.Len(t, term.sentTo(asker), 1, "the two earlier posts typed nothing: only the answer to the question did") // they ran first, in order, so any text they typed would be here
	got := term.sentTo(asker)[0]
	assert.True(t, strings.HasPrefix(got, "[Coral] The Operator answered your question"), got)
	assert.Contains(t, got, "Which cut do you want")
	assert.Contains(t, got, "from Needs you")
	assert.Contains(t, got, "the shorter one")
	assert.Empty(t, term.sentTo(other), "no one else is told")
}

// Task #28141: the typed line reads as clean sentences: no space before a full stop, and no doubled stop when the answer ends with one.
func TestTheTypedAnswerLineHasNoStraySpaceBeforeAFullStop(t *testing.T) {
	for _, answer := range []string{"Postgres", "Postgres."} {
		got := typedBoardAskAnswer("Which database?", answer)
		assert.NotContains(t, got, " .", answer)
		assert.NotContains(t, got, "..", answer)
		assert.Contains(t, got, "Their answer: Postgres", answer)
	}
}
