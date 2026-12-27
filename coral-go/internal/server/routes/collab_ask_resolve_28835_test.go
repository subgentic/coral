package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28835 (Hub #488): a server collaborator's answer to an ordinary question, through the dashboard answer route, resolves the question once, for the single read and the batched
// GET /api/operator-asks read, with verified_operator false. The duplicate-answer contract (task #29712, Hub #383929; it was "every answer is accepted" before): the first answer is taken once, any later typed
// answer, identical or different, is refused 409 already_answered with nothing written, and the question keeps naming the first.
func collabAnswerReq(t *testing.T, c *clickRig, ask int64, content string) *httptest.ResponseRecorder {
	t.Helper()
	path := fmt.Sprintf("/api/board/clk/asks/%d/answer", ask)
	r := collabReq(t, "POST", path, collabOne)
	r.Body = http.NoBody
	r2 := httptest.NewRequest("POST", path, strings.NewReader(fmt.Sprintf(`{"content":%q}`, content)))
	r2.Header = r.Header.Clone()
	r2 = r2.WithContext(context.WithValue(r2.Context(), callerKindKey{}, callerHub))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	rc.URLParams.Add("messageID", fmt.Sprint(ask))
	w := httptest.NewRecorder()
	c.h.AnswerOperatorAsk(w, r2.WithContext(context.WithValue(r2.Context(), chi.RouteCtxKey, rc)))
	return w
}

func openFor(t *testing.T, c *clickRig) []int64 {
	t.Helper()
	asks, err := c.bs.OpenAsksOf(context.Background(), "clk", "Operator", time.Now().UTC())
	require.NoError(t, err)
	var ids []int64
	for _, a := range asks {
		ids = append(ids, a.MessageID)
	}
	return ids
}

func TestACollaboratorAnswerResolvesAnOrdinaryQuestionThroughTheRoute(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	require.Equal(t, []int64{ask}, openFor(t, c))

	w := collabAnswerReq(t, c, ask, "Yes")
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Empty(t, openFor(t, c), "the batched read no longer lists it")
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	require.NotNil(t, q.Ask)
	assert.True(t, q.Ask.Answered, "the single read says answered")
	require.NotNil(t, q.Ask.OperatorDecision)
	assert.False(t, q.Ask.OperatorDecision.Verified, "never the verified Operator")
	assert.True(t, q.Ask.OperatorDecision.VerifiedCollaborator)
	first := q.Ask.Answer

	for name, content := range map[string]string{"an identical retry": "Yes", "a different second answer": "No, wait"} {
		w := collabAnswerReq(t, c, ask, content)
		assert.Equal(t, 409, w.Code, "%s is refused: %s", name, w.Body.String())
		assert.Contains(t, w.Body.String(), `"already_answered"`, name)
		assert.Empty(t, openFor(t, c), name)
	}
	assert.Equal(t, 1, repliesTo(t, c, ask), "exactly one reply is stored")
	assert.Equal(t, 1, decisionsOf(t, c, ask), "and one decision row")
	q, err = c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.True(t, q.Ask.Answered)
	require.NotNil(t, first)
	assert.Equal(t, first.MessageID, q.Ask.Answer.MessageID, "the question still names its first answer")
	assert.Equal(t, collabOne, q.Ask.OperatorDecision.DecidedBy, "and its attribution is untouched")
}

func repliesTo(t *testing.T, c *clickRig, ask int64) (n int) {
	t.Helper()
	require.NoError(t, c.bs.Reader().Get(&n, `SELECT COUNT(*) FROM board_replies WHERE project='clk' AND reply_to=?`, ask))
	return n
}

func decisionsOf(t *testing.T, c *clickRig, ask int64) (n int) {
	t.Helper()
	require.NoError(t, c.bs.Reader().Get(&n, `SELECT COUNT(*) FROM operator_decisions WHERE board_id='clk' AND kind='ask' AND subject=?`, fmt.Sprint(ask)))
	return n
}

func TestConcurrentCollaboratorAnswersTakeTheQuestionOnce(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	const n = 8
	codes := make([]int, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			content := "Yes" // half are identical, half differ
			if i%2 == 1 {
				content = fmt.Sprintf("Yes, but %d", i)
			}
			codes[i] = collabAnswerReq(t, c, ask, content).Code
		}(i)
	}
	close(start)
	wg.Wait()
	ok, conflict := 0, 0
	for i, code := range codes {
		switch code {
		case 200:
			ok++
		case 409:
			conflict++
		default:
			t.Errorf("answer %d: unexpected status %d", i, code)
		}
	}
	assert.Equal(t, 1, ok, "exactly one answer is taken")
	assert.Equal(t, n-1, conflict, "every other one is refused 409")
	assert.Empty(t, openFor(t, c), "resolved, listed nowhere")
	assert.Equal(t, 1, repliesTo(t, c, ask), "one reply stored")
	assert.Equal(t, 1, decisionsOf(t, c, ask))
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.True(t, q.Ask.Answered)
	assert.False(t, q.Ask.OperatorDecision.Verified)
	assert.Equal(t, collabOne, q.Ask.OperatorDecision.DecidedBy, "the winner's attribution is intact")
}

// Task #28860: a server collaborator's answer to a task's operator.approve question signs the task off, recorded as the collaborator and never as the Operator; a revoked or unstamped caller
// is refused before the handler (identifyCollab and the tunnel's guard), so this test is the sign-off only.
func TestACollaboratorAnswerSignsOffAPlaybookQuestionAsThemselves(t *testing.T) {
	c := newClickRig(t)
	ctx := context.Background()
	task, err := c.bs.CreateTask(ctx, "clk", "Ship the app", "", "medium", "Lead", "Dev")
	require.NoError(t, err)
	c.bs.AskOperatorSignOff(ctx, "clk", task.ID)
	open := openFor(t, c)
	require.Len(t, open, 1, "the sign-off question is listed")
	q := open[0]
	require.Equal(t, "waiting", c.bs.OperatorSignOffAnswer(ctx, "clk", task.ID))

	w := collabAnswerReq(t, c, q, "Yes")
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, "approved", c.bs.OperatorSignOffAnswer(ctx, "clk", task.ID), "the collaborator's Yes signs it off")
	m, err := c.bs.GetMessageByID(ctx, "clk", q)
	require.NoError(t, err)
	require.NotNil(t, m.Ask.OperatorDecision)
	assert.False(t, m.Ask.OperatorDecision.Verified, "verified_operator stays false: push, deploy and spend still need the Operator")
	assert.Equal(t, collabOne, m.Ask.OperatorDecision.DecidedBy, "the decision names the collaborator, never the owner")
	// What an agent reads before a push, deploy, release or spend (coral-board ask show --json): the answer is a collaborator's, never verified_operator, so those actions stay waiting for the Operator.
	raw, err := json.Marshal(m.Ask.OperatorDecision)
	require.NoError(t, err)
	var wire map[string]any
	require.NoError(t, json.Unmarshal(raw, &wire))
	assert.Equal(t, "collaborator", wire["answered_by"])
	assert.Equal(t, false, wire["verified_operator"])
	assert.Equal(t, true, wire["verified_collaborator"])
}

// Task #28860: an actorless board write of a collaborator (pause, a task's approval...) is served with the Operator's authority by TunnelIdentityGuard and its Operator-actions row names the
// collaborator (collab:<id>), never the owner's account.
func TestACollaboratorsOperatorWriteIsRecordedAsTheCollaborator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	c := newClickRig(t)
	served := false
	handler := TunnelIdentityGuard(c.bs, func(*http.Request) bool { return true })(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		served = hubOperatorUser(r) != ""
		w.WriteHeader(http.StatusOK)
	}))
	r := collabReq(t, "POST", "/api/board/clk/pause", collabOne)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.True(t, served, "served with the Operator's authority")
	rows, err := c.bs.RecentHubOperatorActions(context.Background(), 10)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].HubUserID, "the row names the collaborator")
	assert.NotContains(t, rows[0].HubUserID, "hub-user-1234abcd", "never the owner's account")
}
