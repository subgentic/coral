package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/store"
)

// Task #30209: between two teams on this computer, a coral://artifacts link in the text of a cross-team message gives the target team that one file (a received row, as --attach
// makes), under --attach's own gate and checks, and nothing else of the sender's. Reading stays the one read check (artifactReadable); deleting stays the Operator's.

const gammaOrchSID = "cccc4444-0000-4000-8000-000000000004"

// sendText is a local cross-team send with its own text, answered as JSON.
func (e *attachEnv) sendText(from, to, sid, content string) (int, map[string]any) {
	e.t.Helper()
	code, _, raw := e.rawSend(from, to, sid, content)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return code, out
}

// threeOwners puts alpha, beta and gamma under three different owners, each Orchestrator (and beta's QA) on its own team: no file is readable across them by ownership alone. (The env's
// uploads are written without an owner, so they are the machine owner's and none of the three teams reads one by ownership: every read below is a received row's.)
func threeOwners(t *testing.T) {
	t.Helper()
	w := &world{
		sessions: map[string]string{alphaOrchSID: "alpha", alphaDevSID: "alpha", betaOrchSID: "beta", betaQASID: "beta", gammaOrchSID: "gamma"},
		owners:   map[string]artifactPrincipal{"alpha": hubOwner(aliceUser), "beta": hubOwner(bobUser), "gamma": hubOwner("hub-user-cccccccc")},
	}
	useCircle(t, w.circle())
}

// agentReads is the read check itself for an agent session: what GET /api/artifacts/{id}, its metadata and every list go through.
func (e *attachEnv) agentReads(sid, id string) bool {
	e.t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/artifacts/"+id, nil)
	r = r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: sid, SessionName: "claude-" + sid}))
	r = withActor(r, Actor{Kind: ActorToken, Name: "agent", Session: "claude-" + sid})
	return artifactReadable(r, e.coralDir, id)
}

func (e *attachEnv) hasRow(kind, b, id string) bool {
	_, ok := e.h.crossTeamRecord(kind, b, id)
	return ok
}

// The link in the text is the grant: the target reads the linked file and no other file of the sender's; a third team reads neither.
func TestALocalSendGrantsTheTargetTheFileItsTextLinksAndNoOther(t *testing.T) {
	e := newAttachEnv(t, true)
	threeOwners(t)
	linked := e.upload(alphaOrchSID, "# linked report\n")
	unlinked := e.upload(alphaOrchSID, "# alpha's other file, never sent\n")
	for _, sid := range []string{betaOrchSID, betaQASID, gammaOrchSID} {
		assert.False(t, e.agentReads(sid, linked), "before the send nobody outside alpha reads it")
	}

	code, out := e.sendText("alpha", "beta", alphaOrchSID, "the report is "+uri(linked)+" (also /api/artifacts/"+linked+"?v=2)")
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, []any{uri(linked)}, out["attached"])
	assert.Equal(t, []any{uri(linked)}, out["auto_attached"])
	assert.NotContains(t, out, "warnings")
	content, _ := out["message"].(map[string]any)["content"].(string)
	assert.Contains(t, content, "the report is "+uri(linked)+" (also /api/artifacts/"+linked+"?v=2)")
	assert.Equal(t, 1, strings.Count(content, uri(linked)), "the text is as written: no file line is added for a link")

	received, ok := e.h.crossTeamRecord("received", "beta", linked)
	require.True(t, ok)
	assert.Equal(t, "alpha", received.OtherBoard)
	assert.Equal(t, "local", received.Server)
	shared, ok := e.h.crossTeamRecord("shared", "alpha", linked)
	require.True(t, ok)
	assert.Equal(t, "beta", shared.OtherBoard)

	for _, sid := range []string{betaOrchSID, betaQASID} {
		assert.True(t, e.agentReads(sid, linked), "the target team reads the linked file")
		assert.False(t, e.agentReads(sid, unlinked), "and not a file the text did not name")
	}
	assert.False(t, e.hasRow("received", "beta", unlinked))
	assert.False(t, e.agentReads(gammaOrchSID, linked), "a team that was not sent the link reads nothing")
	assert.False(t, e.hasRow("received", "gamma", linked))
	assert.False(t, e.hasRow("received", "alpha", linked), "the sender gets no received row")

	// a guide of the target board reads only its team's own uploads: a received file is not one
	assert.False(t, guideMayRead(context.Background(), e.coralDir, "beta", []string{linked})[linked])

	// the grant is read-only and not transferable: the target cannot send the file onward, by --attach or by link
	code, out = e.send("beta", "gamma", betaOrchSID, uri(linked))
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Equal(t, "not_yours", out["code"])
	code, out = e.sendText("beta", "gamma", betaOrchSID, "passing on "+uri(linked))
	require.Equal(t, http.StatusOK, code, out)
	assert.NotContains(t, out, "attached")
	assert.Equal(t, []any{uri(linked)}, out["unattached_links"])
	assert.Equal(t, []any{"unattached_artifact_links"}, out["warnings"])
	assert.False(t, e.agentReads(gammaOrchSID, linked))
	assert.False(t, e.hasRow("received", "gamma", linked))
}

// Only the sender's own team's upload is granted: a link to another team's file, to a file the sender only received, or to nothing, grants nothing, says no more than "not attached",
// and the message goes.
func TestALocalSendGrantsOnlyTheSendersOwnUploads(t *testing.T) {
	e := newAttachEnv(t, true)
	threeOwners(t)
	mine := e.upload(alphaOrchSID, "# alpha's own\n")
	teammates := e.upload(alphaDevSID, "# alpha's worker's\n")
	gammas := e.upload(gammaOrchSID, "# gamma's, which alpha names\n")
	missing := strings.Repeat("e", 64)

	code, out := e.sendText("alpha", "beta", alphaOrchSID, strings.Join([]string{uri(mine), uri(gammas), uri(missing), uri(teammates)}, " "))
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, []any{uri(mine), uri(teammates)}, out["auto_attached"])
	assert.Equal(t, []any{uri(gammas), uri(missing)}, out["unattached_links"], "one answer for a file that is another team's and one that does not exist")
	assert.True(t, e.agentReads(betaOrchSID, mine))
	assert.True(t, e.agentReads(betaOrchSID, teammates))
	assert.False(t, e.agentReads(betaOrchSID, gammas), "naming another team's file gives the target nothing")
	assert.False(t, e.hasRow("received", "beta", gammas))
	assert.Equal(t, 1, e.messages("beta"))
}

// The gate is --attach's: with the files switch off or only on by default on either board, or a link that shares no files, a link in the text grants nothing, nothing is looked up
// and the reply says nothing of links; the message is sent as before.
func TestALocalSendsLinkGrantsNothingWhereAttachWouldBeRefused(t *testing.T) {
	ctx := context.Background()
	closed := func(t *testing.T, e *attachEnv) {
		t.Helper()
		threeOwners(t)
		d := e.upload(alphaOrchSID, "# report\n")
		code, out := e.sendText("alpha", "beta", alphaOrchSID, "see "+uri(d))
		require.Equal(t, http.StatusOK, code, out)
		for _, k := range []string{"attached", "auto_attached", "warnings", "unattached_links"} {
			assert.NotContains(t, out, k)
		}
		assert.False(t, e.hasRow("received", "beta", d))
		assert.False(t, e.hasRow("shared", "alpha", d))
		assert.False(t, e.agentReads(betaOrchSID, d))
		assert.Equal(t, 1, e.messages("beta"))
	}
	t.Run("the switch is off", func(t *testing.T) { closed(t, newAttachEnv(t, false)) })
	t.Run("the switch is on only by default", func(t *testing.T) { closed(t, newAttachEnvFiles(t, nil)) })
	t.Run("the target's switch is off", func(t *testing.T) {
		e := newAttachEnv(t, true)
		_, err := e.h.bs.UpdateBoardSettings(ctx, "beta", board.BoardSettingsUpdate{CrossTeamArtifacts: ptrBool(false)})
		require.NoError(t, err)
		closed(t, e)
	})
	t.Run("the link shares no files", func(t *testing.T) {
		e := newAttachEnv(t, true)
		e.h.SetAllowlistFlag(func(context.Context) bool { return true })
		code, _ := e.call("POST", "/api/board/alpha/cross-team-links", opHdr, map[string]any{"with": "beta", "both": false, "files": false})
		require.Equal(t, http.StatusOK, code)
		closed(t, e)
	})
}

// --attach files come first and count; a link to one of them is not granted twice; past 4 files a link is only named.
func TestALocalSendsLinksFollowAttachAndStopAtTheFileLimit(t *testing.T) {
	e := newAttachEnv(t, true)
	threeOwners(t)
	var ids []string
	for _, c := range []string{"one1", "two2", "thr3", "fou4", "fiv5"} {
		ids = append(ids, e.upload(alphaOrchSID, c+" file\n"))
	}
	text := "files"
	for _, id := range ids {
		text += " " + uri(id)
	}
	b, _ := json.Marshal(map[string]any{"from_board": "alpha", "subscriber_id": "Orchestrator", "session_name": "claude-" + alphaOrchSID, "content": text, "attach": []string{uri(ids[4])}})
	req, _ := http.NewRequest("POST", e.url+"/api/board/beta/external-messages", strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Test-Session", alphaOrchSID)
	req.Header.Set("X-Test-Name", "Orchestrator")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	require.Equal(t, http.StatusOK, resp.StatusCode, out)
	assert.Equal(t, []any{uri(ids[4]), uri(ids[0]), uri(ids[1]), uri(ids[2])}, out["attached"], "the --attach one first, then the links in the order of the text")
	assert.Equal(t, []any{uri(ids[0]), uri(ids[1]), uri(ids[2])}, out["auto_attached"])
	assert.Equal(t, []any{uri(ids[3])}, out["unattached_links"])
	assert.True(t, e.agentReads(betaOrchSID, ids[2]))
	assert.False(t, e.agentReads(betaOrchSID, ids[3]), "the fifth file is not granted")
}

// A refused send grants nothing: the same text to a board that does not take the message leaves no row.
func TestARefusedLocalSendGrantsNothing(t *testing.T) {
	e := newAttachEnv(t, true)
	threeOwners(t)
	_, err := e.h.bs.UpdateBoardSettings(context.Background(), "beta", board.BoardSettingsUpdate{CrossTeamMessaging: ptrBool(false)})
	require.NoError(t, err)
	d := e.upload(alphaOrchSID, "# report\n")
	code, out := e.sendText("alpha", "beta", alphaOrchSID, "see "+uri(d))
	require.NotEqual(t, http.StatusOK, code, out)
	assert.False(t, e.hasRow("received", "beta", d))
	assert.False(t, e.hasRow("shared", "alpha", d))
	assert.False(t, e.agentReads(betaOrchSID, d))
}

// Through the real routes: with a received row the target team's agent downloads the file and reads its metadata; without one it is the 404 of a file that does not exist; no agent,
// of the target or of the sender, deletes it.
func TestAReceivedFileIsReadOnlyThroughTheArtifactRoutes(t *testing.T) {
	rig, _ := ownerRig(t)
	linked := rig.uploadText("a1", "report.txt", "alice's linked report")
	unlinked := rig.uploadText("a1", "other.txt", "alice's other file")
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	bh := NewBoardHandler(bs)
	bh.SetTaskArtifactWriter(rig.coralDir, nil)
	t.Cleanup(bh.WaitBackground)

	code, body := rig.getAs("b1", "/api/artifacts/"+linked)
	require.Equal(t, http.StatusNotFound, code, body)
	require.NoError(t, bh.writeCrossTeamRecord("received", crossTeamArtifactRecord{ID: linked, Name: "report.txt", MediaType: "text/plain", Size: 21, Server: "local", Board: "team-b", OtherBoard: "team-a", By: "Orchestrator", At: "2026-12-31T00:00:00Z"}))

	code, body = rig.getAs("b1", "/api/artifacts/"+linked)
	require.Equal(t, http.StatusOK, code, body)
	assert.Equal(t, "alice's linked report", body)
	code, _ = rig.getAs("b1", "/api/artifacts/"+linked+"/meta")
	assert.Equal(t, http.StatusOK, code)
	for _, route := range []string{"/api/artifacts/" + unlinked, "/api/artifacts/" + unlinked + "/meta"} {
		code, body = rig.getAs("b1", route)
		assert.Equal(t, http.StatusNotFound, code, route)
		assert.NotContains(t, body, "alice")
	}
	code, _ = rig.getAs("o1", "/api/artifacts/"+linked)
	assert.Equal(t, http.StatusNotFound, code, "a team that got no row")

	for _, sid := range []string{"b1", "a1"} {
		req, err := http.NewRequest(http.MethodDelete, rig.srv.URL+"/api/artifacts/"+linked+"?session_id="+sid, nil)
		require.NoError(t, err)
		resp, err := agentClient.Do(req)
		require.NoError(t, err)
		resp.Body.Close()
		assert.Equal(t, http.StatusForbidden, resp.StatusCode, "an agent deletes nothing: "+sid)
	}
	code, _ = rig.getAs("b1", "/api/artifacts/"+linked)
	assert.Equal(t, http.StatusOK, code, "still there")
}
