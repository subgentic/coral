package routes

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28198 (Operator, 2026-12-19): a file opened with no team in its view (a coral:// link) greyed out Send with "This file has no team available to receive the review", though an agent
// of this Coral uploaded it on a board. With no board named, the drafts list offers Send to that uploader, and the send goes to that board as one message.
func TestAReviewOfAFileOpenedWithNoTeamGoesToTheBoardOfTheAgentThatUploadedIt(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBy(1, "team-a")
	rig.forgetWrites()
	code, out := rig.do(http.MethodPost, draftsPath(cmtDoc), cmtAsOwner, map[string]any{"body": "where is the live page", "anchor": map[string]any{"whole": true}, "board": ""})
	require.Equal(t, http.StatusCreated, code, "%v", out)

	code, list := rig.do(http.MethodGet, draftsPath(cmtDoc), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, "%v", list)
	assert.Equal(t, true, list["can_send"], "Send is offered: %v", list)
	assert.Equal(t, "", list["reason"], "no 'no team' reason: %v", list)
	assert.Equal(t, []any{"Dev"}, list["targets"], "the uploader is named")

	code, sent := rig.do(http.MethodPost, draftsPath(cmtDoc)+"/send", cmtAsOwner, map[string]any{"board": "", "request_id": "noboard-0001", "revision": list["revision"]})
	require.Equal(t, http.StatusOK, code, "%v", sent)
	assert.Equal(t, "sent", sent["status"])
	msgs := rig.operatorMessages()
	require.Len(t, msgs, 1, "one message on the uploader's board")
	assert.True(t, strings.HasPrefix(msgs[0].Content, "@Dev "), msgs[0].Content)
	assert.Contains(t, msgs[0].Content, "where is the live page")
}

// The same file uploaded on two boards names no one board: Send stays off and says so (no guess).
func TestAFileUploadedOnTwoBoardsIsNotGuessedWhenNoTeamIsNamed(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBy(1, "team-a")
	rig.uploadedBySession(sendSid(2), "team-b")
	code, list := rig.do(http.MethodGet, draftsPath(cmtDoc), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, "%v", list)
	assert.Equal(t, false, list["can_send"])
	assert.Equal(t, "no_board", list["reason"])
}
