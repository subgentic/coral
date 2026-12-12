package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// task #26029 (the Windows team's beta walk, v2.1.40, step 6): the Operator approved a goal's only file, the agent closed the goal with that file as its result, and a second review of the same file
// appeared ("Goal #1 is closed: is its result right?"). `goal close --result <that file>` asks the review route to skip a file the Operator already approved: it stays approved, nothing new waits in
// Needs you. The Operator's and an agent's plain send for a decided file still start a new round, as before.
func TestAGoalResultThatTheOperatorAlreadyApprovedIsNotReviewedAgain(t *testing.T) {
	rig, _ := ownerRig(t)
	_, bh := setupBoardTestServer(t)
	rig.h.bs = bh.bs
	ctx := context.Background()
	req, err := http.NewRequest(http.MethodPost, rig.srv.URL+"/api/agent/artifacts?session_id=a1&tag=for+review&question=Approve+the+plan%3F", strings.NewReader("the plan"))
	require.NoError(t, err)
	req.Header.Set("X-Artifact-Name", "plan.md")
	req.Header.Set("X-Artifact-Media-Type", "text/plain")
	resp, err := agentClient.Do(req)
	require.NoError(t, err)
	var up map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&up))
	resp.Body.Close()
	digest := strings.TrimPrefix(up["uri"].(string), "coral://artifacts/")
	_, _, err = rig.h.bs.DecideArtifactReview(ctx, "team-a", digest, board.ReviewApproved, time.Now())
	require.NoError(t, err)

	send := func(body string) map[string]any {
		r, err := http.NewRequest(http.MethodPost, rig.srv.URL+"/api/agent/artifacts/"+digest+"/review?session_id=a1", bytes.NewReader([]byte(body)))
		require.NoError(t, err)
		r.Header.Set("Content-Type", "application/json")
		rs, err := agentClient.Do(r)
		require.NoError(t, err)
		defer rs.Body.Close()
		require.Equal(t, http.StatusOK, rs.StatusCode)
		var out map[string]any
		require.NoError(t, json.NewDecoder(rs.Body).Decode(&out))
		return out
	}

	out := send(`{"question":"Goal #1 is closed: is its result right?","skip_if_approved":true}`)
	assert.Equal(t, true, out["already_approved"], "the answer says the Operator already approved it")
	assert.NotEqual(t, true, out["for_review"])
	tags, err := rig.h.bs.ArtifactTags(ctx, "team-a")
	require.NoError(t, err)
	assert.Contains(t, tags[digest], "approved", "the approval stands")
	assert.NotContains(t, tags[digest], "for review", "no second review is waiting in Needs you")

	out = send(`{"question":"Look again?"}`)
	assert.Equal(t, true, out["for_review"], "a plain send of a decided file starts a new round, as before")
}
