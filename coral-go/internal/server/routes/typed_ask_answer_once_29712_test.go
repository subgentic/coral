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

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #29712 (Hub #383929): a typed answer to a board question is taken once, for the Operator as for a collaborator.

func operatorAnswerReq(t *testing.T, c *clickRig, ask int64, content string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", fmt.Sprintf("/api/board/clk/asks/%d/answer", ask), strings.NewReader(fmt.Sprintf(`{"content":%q}`, content)))
	r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	rc.URLParams.Add("messageID", fmt.Sprint(ask))
	w := httptest.NewRecorder()
	c.h.AnswerOperatorAsk(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc)))
	return w
}

func TestTheOperatorsTypedAnswerIsTakenOnceAndARetryIsRefused(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	require.Equal(t, 200, operatorAnswerReq(t, c, ask, "Yes").Code)
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	first := q.Ask.Answer
	require.NotNil(t, first)
	require.True(t, q.Ask.OperatorDecision.Verified)

	for name, content := range map[string]string{"identical": "Yes", "different": "No, wait"} {
		w := operatorAnswerReq(t, c, ask, content)
		assert.Equal(t, 409, w.Code, name)
		assert.Contains(t, w.Body.String(), `"already_answered"`, name)
	}
	assert.Equal(t, 1, repliesTo(t, c, ask))
	assert.Equal(t, 1, decisionsOf(t, c, ask))
	q, err = c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.Equal(t, first.MessageID, q.Ask.Answer.MessageID)
	assert.True(t, q.Ask.OperatorDecision.Verified, "the Operator's attribution is untouched")
	assert.Equal(t, "local_unauthenticated", q.Ask.OperatorDecision.Provenance)
}

func TestConcurrentTypedAnswersOfTheOperatorTakeTheQuestionOnce(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	const n = 10
	codes := make([]int, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			codes[i] = operatorAnswerReq(t, c, ask, fmt.Sprintf("Yes %d", i)).Code
		}(i)
	}
	close(start)
	wg.Wait()
	ok, conflict := 0, 0
	for _, code := range codes {
		switch code {
		case 200:
			ok++
		case 409:
			conflict++
		}
	}
	assert.Equal(t, 1, ok)
	assert.Equal(t, n-1, conflict)
	assert.Equal(t, 1, repliesTo(t, c, ask))
	assert.Equal(t, 1, decisionsOf(t, c, ask))
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.True(t, q.Ask.OperatorDecision.Verified)
}

func TestATypedAnswerToAClosedQuestionIsRefusedAndWritesNothing(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	require.NoError(t, c.bs.CloseAsk(context.Background(), "clk", ask, "Operator", "by hand"))
	for name, w := range map[string]*httptest.ResponseRecorder{"operator": operatorAnswerReq(t, c, ask, "Yes"), "collaborator": collabAnswerReq(t, c, ask, "Yes")} {
		assert.Equal(t, 409, w.Code, name)
		assert.Contains(t, w.Body.String(), `"ask_closed"`, name)
	}
	assert.Zero(t, repliesTo(t, c, ask))
	assert.Zero(t, decisionsOf(t, c, ask))
}

func TestATypedAnswerAfterAnAnswerByHandIsRefused(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	resp := postJSON(t, c.base+"/messages", map[string]any{"subscriber_id": "Operator", "content": "@Lead yes, by hand", "reply_to": ask})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	w := operatorAnswerReq(t, c, ask, "Yes")
	assert.Equal(t, 409, w.Code, w.Body.String())
	assert.Equal(t, 1, repliesTo(t, c, ask), "only the hand-written reply")
	assert.Zero(t, decisionsOf(t, c, ask))
}

func TestAnotherOpenQuestionStaysAnswerableAndChatIsUnchanged(t *testing.T) {
	c := newClickRig(t)
	first, _ := c.ask()
	resp := postJSON(t, c.base+"/messages", map[string]any{"subscriber_id": "Dev", "content": "@Operator Which colour for the banner?", "ask": true})
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode, out)
	second := int64(out["id"].(float64))
	require.Equal(t, 200, operatorAnswerReq(t, c, first, "Yes").Code)
	assert.Equal(t, 409, operatorAnswerReq(t, c, first, "Again").Code)
	assert.Equal(t, []int64{second}, openFor(t, c), "the newer question is still open")
	require.Equal(t, 200, operatorAnswerReq(t, c, second, "Yes too").Code)
	assert.Equal(t, 1, repliesTo(t, c, second))
	// Ordinary chat on the board is not an answer route: repeated posts stay accepted.
	for i := 0; i < 3; i++ {
		resp := postJSON(t, c.base+"/messages", map[string]any{"subscriber_id": "Lead", "content": fmt.Sprintf("chat %d", i)})
		resp.Body.Close()
		assert.Equal(t, http.StatusOK, resp.StatusCode)
	}
}

// answerWith is operatorAnswerReq with a submission id, answering as the Operator (collab false) or as the collaborator collabOne (collab true), through the handler h.
func answerWith(t *testing.T, h *BoardHandler, ask int64, content, sid string, collab bool) *httptest.ResponseRecorder {
	t.Helper()
	path := fmt.Sprintf("/api/board/clk/asks/%d/answer", ask)
	payload := fmt.Sprintf(`{"content":%q,"submission_id":%q}`, content, sid)
	var r *http.Request
	if collab {
		r0 := collabReq(t, "POST", path, collabOne)
		r = httptest.NewRequest("POST", path, strings.NewReader(payload))
		r.Header = r0.Header.Clone()
		r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerHub))
	} else {
		r = httptest.NewRequest("POST", path, strings.NewReader(payload))
		r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
	}
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	rc.URLParams.Add("messageID", fmt.Sprint(ask))
	w := httptest.NewRecorder()
	h.AnswerOperatorAsk(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc)))
	return w
}

func messageID(t *testing.T, w *httptest.ResponseRecorder) float64 {
	t.Helper()
	var out map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out), w.Body.String())
	id, _ := out["id"].(float64)
	require.NotZero(t, id, w.Body.String())
	return id
}

func TestARetryWithTheSameSubmissionIdGetsTheOriginalReplyAndWritesNothing(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	w1 := answerWith(t, c.h, ask, "Yes", "draft-0001", false)
	require.Equal(t, 200, w1.Code, w1.Body.String())
	orig := messageID(t, w1)
	before := len(c.messages())
	for i := 0; i < 3; i++ {
		w := answerWith(t, c.h, ask, "Yes", "draft-0001", false)
		require.Equal(t, 200, w.Code, w.Body.String())
		assert.Equal(t, orig, messageID(t, w), "the original receipt")
	}
	assert.Equal(t, before, len(c.messages()), "no message was added")
	assert.Equal(t, 1, repliesTo(t, c, ask))
	assert.Equal(t, 1, decisionsOf(t, c, ask))
	// a different id, or none, is a second answer
	assert.Equal(t, 409, answerWith(t, c.h, ask, "Yes", "draft-0002", false).Code)
	assert.Equal(t, 409, operatorAnswerReq(t, c, ask, "Yes").Code)
}

func TestTheSameSubmissionIdIsReplayedAfterARestartAndAfterAReopen(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	w1 := answerWith(t, c.h, ask, "Yes", "draft-restart", false)
	require.Equal(t, 200, w1.Code)
	orig := messageID(t, w1)

	var path string
	var seq int
	var name string
	rows, err := c.bs.Reader().Query(`PRAGMA database_list`)
	require.NoError(t, err)
	for rows.Next() {
		var file string
		require.NoError(t, rows.Scan(&seq, &name, &file))
		if name == "main" {
			path = file
		}
	}
	rows.Close()
	require.NotEmpty(t, path)
	require.NoError(t, c.bs.Close())
	bs2, err := boardtest.Open(path)
	require.NoError(t, err)
	t.Cleanup(func() { bs2.Close() })
	h2 := NewBoardHandler(bs2)
	t.Cleanup(h2.WaitBackground)
	c2 := &clickRig{t: t, h: h2, bs: bs2}

	w := answerWith(t, h2, ask, "Yes", "draft-restart", false)
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, orig, messageID(t, w), "after a restart: the original receipt")
	assert.Equal(t, 1, repliesTo(t, c2, ask))

	require.NoError(t, bs2.ReopenAskAnswer(context.Background(), "clk", ask))
	w = answerWith(t, h2, ask, "Yes", "draft-restart", false)
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, orig, messageID(t, w), "after a reopen: still the original receipt, nothing written")
	assert.Equal(t, 1, repliesTo(t, c2, ask))
	// but a new id on the reopened question is a new answer
	w = answerWith(t, h2, ask, "Now no", "draft-new-round", false)
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.NotEqual(t, orig, messageID(t, w))
	assert.Equal(t, 2, repliesTo(t, c2, ask))
}

func TestASubmissionIdBelongsToItsCallerAndItsAnswer(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	w1 := answerWith(t, c.h, ask, "Yes, secret words", "draft-shared", true)
	require.Equal(t, 200, w1.Code, w1.Body.String())

	// another caller with the same id: the same 409 as any late answer, no reply id, none of the first answer's words
	w := answerWith(t, c.h, ask, "Yes, secret words", "draft-shared", false)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"already_answered"`)
	assert.NotContains(t, w.Body.String(), "secret")
	assert.NotContains(t, w.Body.String(), fmt.Sprint(int64(messageID(t, w1))))
	// the same caller and id with another answer is a reuse, never a replay
	w = answerWith(t, c.h, ask, "Something else", "draft-shared", true)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"key_reuse"`)
	assert.NotContains(t, w.Body.String(), "secret")
	assert.Equal(t, 1, repliesTo(t, c, ask))
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	assert.Equal(t, collabOne, q.Ask.OperatorDecision.DecidedBy, "the first caller's attribution stands")
}

func TestASubmissionIdIsBoundedAscii(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	for _, bad := range []string{strings.Repeat("a", 65), "has space", "semi;colon", "caf\u00e9", "a/b"} {
		w := answerWith(t, c.h, ask, "Yes", bad, false)
		assert.Equal(t, 400, w.Code, "%q: %s", bad, w.Body.String())
	}
	assert.Zero(t, repliesTo(t, c, ask), "nothing was written")
	assert.Equal(t, 200, answerWith(t, c.h, ask, "Yes", strings.Repeat("a", 64), false).Code)
}

func TestConcurrentRetriesOfOneSubmissionWriteOneReply(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	const n = 10
	codes := make([]int, n)
	ids := make([]float64, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			w := answerWith(t, c.h, ask, "Yes", "draft-race", false)
			codes[i] = w.Code
			var out map[string]any
			_ = json.Unmarshal(w.Body.Bytes(), &out)
			ids[i], _ = out["id"].(float64)
		}(i)
	}
	close(start)
	wg.Wait()
	for i := range codes {
		assert.Equal(t, 200, codes[i], "retry %d", i)
		assert.Equal(t, ids[0], ids[i], "every retry names the one reply")
	}
	assert.Equal(t, 1, repliesTo(t, c, ask))
	assert.Equal(t, 1, decisionsOf(t, c, ask))
}

func TestConcurrentAnswersWithDifferentSubmissionIdsTakeTheQuestionOnce(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	const n = 10
	codes := make([]int, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			codes[i] = answerWith(t, c.h, ask, fmt.Sprintf("Yes %d", i), fmt.Sprintf("draft-%d", i), i%2 == 1).Code
		}(i)
	}
	close(start)
	wg.Wait()
	ok, conflict := 0, 0
	for _, code := range codes {
		switch code {
		case 200:
			ok++
		case 409:
			conflict++
		}
	}
	assert.Equal(t, 1, ok)
	assert.Equal(t, n-1, conflict)
	assert.Equal(t, 1, repliesTo(t, c, ask))
}
