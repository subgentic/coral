package routes

import (
	"context"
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
// GET /api/operator-asks read, with verified_operator false. The duplicate-answer contract is pinned here: every answer is accepted (200) and posted; the question stays resolved; the first answer is
// the one it names. An identical retry and a different second answer are not told apart.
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
		assert.Equal(t, 200, w.Code, "%s is accepted: %s", name, w.Body.String())
		assert.Empty(t, openFor(t, c), name)
	}
	q, err = c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.True(t, q.Ask.Answered)
	require.NotNil(t, first)
	assert.Equal(t, first.MessageID, q.Ask.Answer.MessageID, "the question still names its first answer")
}

func TestConcurrentCollaboratorAnswersLeaveTheQuestionResolvedOnce(t *testing.T) {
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
	for i, code := range codes {
		assert.Equal(t, 200, code, "answer %d", i)
	}
	assert.Empty(t, openFor(t, c), "resolved, listed nowhere")
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.True(t, q.Ask.Answered)
	assert.False(t, q.Ask.OperatorDecision.Verified)
}
