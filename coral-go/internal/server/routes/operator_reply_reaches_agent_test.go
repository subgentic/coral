package routes

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #22931 (the Operator, v2.1.23: "replies don't seem to get to the agent after a limit and there is no indication"): the Operator's own word in a thread always reaches the agent (now, or held and then delivered)
// or says plainly why not, and the agent's reply limit never stands in its way.

// The limit is hit; the Operator writes again (even a comment nobody is told about): the agent has all its replies again.
func TestAfterTheLimitAnOperatorReplyGivesTheAgentItsRepliesWhateverBecomesOfTheDelivery(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBy(1, "team-a")
	cid := rig.quietRoot()
	code, out := rig.send(cid, "Dev")
	require.Equal(t, http.StatusOK, code, fmt.Sprint(out))
	for i := 1; i <= store.MaxAskReplies; i++ {
		c, rep := rig.reply(cid, asAgentSession(1), fmt.Sprintf("reply %d", i))
		require.Equal(t, http.StatusCreated, c, fmt.Sprint(rep))
	}
	c, rep := rig.reply(cid, asAgentSession(1), "one too many")
	require.Equal(t, http.StatusConflict, c, fmt.Sprint(rep))

	// the Operator's reply is not delivered to anyone (notify_agent false): the allowance still comes back
	c, rep = rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "Instead of ground, make it all coral", "parent_id": cid, "board": "team-a", "notify_agent": false})
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(rep))
	c, rep = rig.reply(cid, asAgentSession(1), "done")
	assert.Equal(t, http.StatusCreated, c, "the agent can answer the Operator's new message: %v", rep)
}

// The Operator answers the agent's own reply (a reply to a reply): it belongs to the thread's first comment and goes to the agent in it.
func TestAnOperatorReplyToAnAgentsReplyReachesTheAgentInTheThread(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	cid := rig.ownerComment("first question")
	rig.send(cid, "Dev")
	c, rep := rig.reply(cid, asAgentSession(1), "an answer")
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(rep))
	agentReply := int64(rep["id"].(float64))
	before := len(rig.operatorMessages())

	c, got := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "and make it bigger", "parent_id": agentReply, "board": "team-a"})
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(got))
	assert.Equal(t, float64(cid), got["parent_id"], "kept in the thread's first comment")
	assert.Equal(t, "Dev", got["sent_to"])
	msgs := rig.operatorMessages()
	require.Len(t, msgs, before+1)
	assert.Contains(t, msgs[before].Content, "and make it bigger")
}

// The agent is mid-turn: the Operator's reply is held and the answer says so; the thread's ask is marked queued even though the agent replied before; delivered when the turn ends.
func TestAnOperatorReplyForABusyAgentIsQueuedThenDelivered(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	cid := rig.ownerComment("first question")
	rig.send(cid, "Dev")
	c, rep := rig.reply(cid, asAgentSession(1), "an answer") // it has replied: replies > 0
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(rep))
	rig.turn(1, "Dev", "prompt_submit") // a long turn
	before := len(rig.operatorMessages())

	c, got := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "Instead of ground we should have the entire thing be coral", "parent_id": cid, "board": "team-a"})
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(got))
	assert.Equal(t, "Dev", got["queued_for"], "the answer says it is queued for the agent")
	assert.Empty(t, got["not_delivered"])
	assert.Len(t, rig.operatorMessages(), before, "nothing typed mid-turn")
	asks := rig.askViews(t, cid)
	require.Len(t, asks, 1)
	assert.Equal(t, true, asks[0]["queued"], "the thread says queued although the agent has replied before: %v", asks[0])
	assert.Equal(t, float64(0), asks[0]["replies"], "and it has its replies again")

	rig.turn(1, "Dev", "stop")
	rig.h.flushHeldComments(context.Background(), time.Now())
	msgs := rig.operatorMessages()
	require.Len(t, msgs, before+1, "delivered when the agent is free")
	assert.Contains(t, msgs[before].Content, "the entire thing be coral")
}

// A reply with nobody left in the thread to take it says so; it was silent.
func TestAnOperatorReplyWithNoAgentLeftInTheThreadSaysSo(t *testing.T) {
	rig := newCmtRig(t)
	cid := rig.quietRoot()
	c, got := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "anyone there?", "parent_id": cid, "board": "team-a"})
	require.Equal(t, http.StatusCreated, c, fmt.Sprint(got))
	assert.Equal(t, noAgentInThreadWords, got["not_delivered"])
	assert.Empty(t, got["sent_to"])
}
