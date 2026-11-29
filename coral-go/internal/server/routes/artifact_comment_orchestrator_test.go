package routes

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// Task #22394: the team's Orchestrator reads and replies to the comments on the files its team's agents uploaded, with no ask. The right is the registered one (can_peek); a member that only calls itself
// an orchestrator, an Orchestrator of another team and a file an outside agent uploaded stay refused.

// orchestrator registers agent n as the team's launched Orchestrator (can_peek) on board, with its live session on that board.
func (rig *cmtRig) orchestrator(n int, title, boardID string, peek bool) {
	rig.t.Helper()
	ctx := context.Background()
	require.NoError(rig.t, rig.ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sendSid(n), AgentType: "claude", AgentName: title, WorkingDir: rig.t.TempDir(), BoardName: ptr.NonEmpty(boardID)}))
	_, err := rig.h.bs.Subscribe(ctx, boardID, naming.SubscriberID(title, "claude"), title, naming.SessionName("claude", sendSid(n)), nil, "all", peek)
	require.NoError(rig.t, err)
	// the identity of an agent in these tests is its session as "agent-<id>": subscribed on the board, so the board filter lets it see what it may
	_, err = rig.h.bs.Subscribe(ctx, boardID, fmt.Sprintf("alias-%d", n), fmt.Sprintf("Alias%d", n), "agent-"+sendSid(n), nil, "")
	require.NoError(rig.t, err)
}

func TestTheTeamsOrchestratorReadsAndRepliesToCommentsOnItsTeamsUploads(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBySession(sendSid(1), "team-a")
	rig.orchestrator(2, "Orchestrator", "team-a", true)
	cid := rig.reviewComment("Is the nested field 1-2x slower?")

	code, list := rig.do("GET", cp(cmtDoc), asAgentSession(2), nil)
	require.Equal(t, http.StatusOK, code, "the Orchestrator reads its team's file's comments: "+fmt.Sprint(list))
	assert.Len(t, list["comments"], 1)

	code, rep := rig.reply(cid, asAgentSession(2), "Dev is on it; answer by Friday.")
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(rep))
	assert.Equal(t, sendSid(2), rep["author"].(map[string]any)["subject"], "marked as the Orchestrator's own")
	asked, err := rig.ss.HasArtifactAsk(t.Context(), cmtDoc, sendSid(2))
	require.NoError(t, err)
	assert.False(t, asked, "no ask row: the Operator's Send to agent is still the only way an agent is asked in")
}

func TestOnlyARegisteredOrchestratorOfTheUploadersTeamReadsItsComments(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.uploadedBySession(sendSid(1), "team-a")
	cid := rig.reviewComment("hello")

	rig.orchestrator(2, "Orchestrator", "team-a", false) // named so, never launched with the role: no can_peek
	code, out := rig.do("GET", cp(cmtDoc), asAgentSession(2), nil)
	assert.Equal(t, http.StatusForbidden, code, "a name is not the right: "+fmt.Sprint(out))
	assert.Equal(t, "not_yours", out["code"])
	code, out = rig.reply(cid, asAgentSession(2), "me too")
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "not_asked", out["code"])

	rig.orchestrator(3, "Other Orchestrator", "team-b", true) // another team's Orchestrator
	code, out = rig.do("GET", cp(cmtDoc), asAgentSession(3), nil)
	assert.Equal(t, http.StatusForbidden, code, "another team's Orchestrator reads nothing here: "+fmt.Sprint(out))
	code, out = rig.reply(cid, asAgentSession(3), "not mine")
	assert.Equal(t, http.StatusForbidden, code, fmt.Sprint(out))
}

func TestTheOrchestratorDoesNotReadAnOutsideAgentsFileOrAResolvedThread(t *testing.T) {
	rig := newCmtRig(t)
	rig.orchestrator(2, "Orchestrator", "team-a", true)
	cid := rig.reviewComment("a file nobody on this team uploaded")
	code, out := rig.do("GET", cp(cmtDoc), asAgentSession(2), nil)
	assert.Equal(t, http.StatusForbidden, code, "no agent upload record on this board: "+fmt.Sprint(out))
	code, out = rig.reply(cid, asAgentSession(2), "x")
	assert.Equal(t, http.StatusForbidden, code, fmt.Sprint(out))

	rig.agent(1, "Dev", false)
	rig.uploadedBySession(sendSid(1), "team-a")
	rc, _ := rig.do("POST", fmt.Sprintf("%s/%d/resolve", cp(cmtDoc), cid), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, rc)
	code, out = rig.reply(cid, asAgentSession(2), "late")
	assert.Equal(t, http.StatusForbidden, code, "a resolved thread is closed to it: "+fmt.Sprint(out))
}
