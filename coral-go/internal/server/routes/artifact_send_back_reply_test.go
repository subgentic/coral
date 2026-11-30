package routes

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #22827: an agent's reply into a send-back's thread: plain ("On it") leaves the file waiting on the agent; with needs_you (the CLI's --needs-you) it is news for the Operator and they get it in Needs you.
func TestAPlainReplyToASendBackStaysWaitingAndANeedsYouReplyMovesIt(t *testing.T) {
	rig := newCmtRig(t)
	ctx := context.Background()
	rig.agent(1, "Dev", false)
	cid := rig.ownerComment(ChangeWordsPrefix + "three changes")
	_, out := rig.send(cid, "Dev")
	require.Equal(t, "sent", states(out)["Dev"])
	news := func() int {
		got, err := rig.ss.UnseenAgentReplies(ctx)
		require.NoError(t, err)
		return len(got)
	}

	code, rep := rig.reply(cid, asAgentSession(1), "On it")
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(rep))
	assert.Zero(t, news(), "a plain reply is not news: the file stays in Waiting on an agent")
	notes, err := rig.ss.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	require.Contains(t, notes, cmtDoc)
	assert.Equal(t, "On it", notes[cmtDoc].Body)
	assert.False(t, notes[cmtDoc].NeedsYou)

	code, rep = rig.do("POST", fmt.Sprintf("%s/%d/reply", cp(cmtDoc), cid), asAgentSession(1), map[string]any{"body": "Keep the guest path?", "needs_you": true})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(rep))
	assert.Equal(t, 1, news(), "a reply that asks for the Operator is news: the file moves to Needs you")
	notes, err = rig.ss.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	assert.True(t, notes[cmtDoc].NeedsYou)
}
