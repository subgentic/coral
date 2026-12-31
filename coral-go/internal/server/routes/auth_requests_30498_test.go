package routes

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #30498 (Beta walk #30486, P1): a request that was replaced, expired or withdrawn must not stay in Needs you or in the unread count after its card is gone.

func (a *arRig) askOpen(t *testing.T, id int64) bool {
	req, err := a.bs.GetAuthRequest(context.Background(), arTeam, id, time.Now())
	require.NoError(t, err)
	require.NotZero(t, req.MessageID)
	closed, err := a.bs.AskIsClosed(context.Background(), arTeam, req.MessageID)
	require.NoError(t, err)
	return !closed
}

func (a *arRig) openAuthAsks(t *testing.T) int {
	_, rows, _ := readOperatorAsks(t, a.h, asPerson)
	n := 0
	for _, r := range rows {
		if r["board"] == arTeam && r["kind"] == "ask" {
			n++
		}
	}
	return n
}

func TestAReplacedAuthRequestLeavesNeedsYouWithItsCard(t *testing.T) {
	a := newARRig(t)
	first, _ := a.made(t)
	require.True(t, a.askOpen(t, first))
	second, _ := a.made(t) // the same scope again replaces the first
	assert.False(t, a.askOpen(t, first), "the replaced request's question is closed")
	assert.True(t, a.askOpen(t, second))
	assert.Equal(t, 1, a.openAuthAsks(t), "Needs you shows the one pending card, not the replaced one too")
}

func TestAWithdrawnAuthRequestLeavesNeedsYou(t *testing.T) {
	a := newARRig(t)
	id, _ := a.made(t)
	require.Equal(t, 1, a.openAuthAsks(t))
	w := a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", strconv.FormatInt(id, 10), arAgent("Worker", "s1"))
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.False(t, a.askOpen(t, id))
	assert.Equal(t, 0, a.openAuthAsks(t))
}

func TestAnExpiredAuthRequestLeavesNeedsYouWhenNeedsYouIsRead(t *testing.T) {
	a := newARRig(t)
	id, _ := a.made(t)
	require.True(t, a.askOpen(t, id))
	_, err := a.bs.OpenAsksOf(context.Background(), arTeam, "Operator", time.Now().Add(3*time.Hour)) // past the 1 h wait for a decision
	require.NoError(t, err)
	assert.False(t, a.askOpen(t, id), "an expired request's question is closed by the read itself")
}

func TestWithdrawingAnUnknownOrForeignRequestIsANotFoundNotASuccess(t *testing.T) {
	a := newARRig(t)
	w := a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", "99", arAgent("Worker", "s1"))
	assert.Equal(t, 404, w.Code, w.Body.String())
	id, _ := a.made(t)
	w = a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", strconv.FormatInt(id, 10), arAgent("Other", "s2"))
	assert.Equal(t, 404, w.Code, "another worker's request looks like no request")
	w = a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", strconv.FormatInt(id, 10), arAgent("Worker", "s1"))
	require.Equal(t, 200, w.Code)
	w = a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", strconv.FormatInt(id, 10), arAgent("Worker", "s1"))
	assert.Equal(t, 200, w.Code, "its own request that already ended is not an error")
	assert.Equal(t, false, arMap(t, w)["withdrawn"])
}
