package routes

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #25368: who shared a file version and who wrote a file comment are read, as opaque keys, from the same GET /api/record-actors the file decision uses; several refs in one read.

func TestRecordActorsAnswersSeveralVersionsAndCommentsAsKeysOnly(t *testing.T) {
	p := newPeopleRig(t)
	p.r.Get("/api/record-actors", p.h.RecordActors)
	ctx := board.WithActionVia(t.Context(), board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000a"})
	v1, v2 := strings.Repeat("1", 64), strings.Repeat("2", 64)
	require.NoError(t, p.bs.NoteActor(ctx, "team", board.ActorArtifactVersion, v1, "", "Operator"))         // a Hub person shared v1
	require.NoError(t, p.bs.NoteActor(t.Context(), "team", board.ActorArtifactVersion, v2, "", "Operator")) // the person at this computer shared v2
	require.NoError(t, p.bs.NoteActor(ctx, "", board.ActorArtifactComment, "9001", "", "Operator"))
	require.NoError(t, p.bs.NoteActor(t.Context(), "team", board.ActorArtifactVersion, strings.Repeat("3", 64), "", "Lead Developer")) // an agent is no person: nothing is kept

	get := func(q string) (int, map[string]any) {
		return p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/record-actors?"+q, nil)))
	}
	code, out := get("kind=artifact_version&board=team&refs=" + v1 + "," + v2 + "," + strings.Repeat("3", 64))
	require.Equal(t, http.StatusOK, code)
	byRef := out["by_ref"].(map[string]any)
	require.Len(t, byRef, 2, "the agent's version has no row")
	hubKey, _ := p.bs.PersonKey(t.Context(), selfLink, "hub-user-0000000a")
	require.Equal(t, hubKey, byRef[v1].([]any)[0].(map[string]any)["person"])
	require.Equal(t, "local", byRef[v2].([]any)[0].(map[string]any)["person"])
	require.NotContains(t, p.rawBody(t, "kind=artifact_version&board=team&refs="+v1), "hub-user-0000000a", "keys only, never the stamp")

	code, out = get("kind=artifact_comment&board=ignored&refs=9001,9002")
	require.Equal(t, http.StatusOK, code)
	require.Len(t, out["by_ref"].(map[string]any), 1, "a comment is the file's, not a team's: the board named is ignored")

	code, _ = get("kind=artifact_version&refs=" + v1)
	require.Equal(t, http.StatusBadRequest, code, "a version needs its team")
	code, _ = get("kind=artifact_comment")
	require.Equal(t, http.StatusBadRequest, code, "no ref")
	code, _ = get("kind=nonsense&ref=1")
	require.Equal(t, http.StatusBadRequest, code)

	var many []string
	for i := 0; i < maxRecordActorRefs+50; i++ {
		many = append(many, "x"+strings.Repeat("a", i%5))
	}
	code, _ = get("kind=artifact_comment&refs=" + strings.Join(many, ","))
	require.Equal(t, http.StatusOK, code, "a long list is cut, not refused")
}

func (p *peopleRig) rawBody(t *testing.T, q string) string {
	t.Helper()
	w := httptest.NewRecorder()
	p.r.ServeHTTP(w, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/record-actors?"+q, nil)))
	return w.Body.String()
}

func TestAnOwnersFileCommentRecordsItsWriterAndNothingElseDoes(t *testing.T) {
	rig := newCmtRig(t)
	id := rig.ownerComment("The table on page 2 is cut at the right.")
	got, err := rig.h.bs.ActorsOf(t.Context(), "", board.ActorArtifactComment, strings.TrimSpace(fmtInt(id)))
	require.NoError(t, err)
	require.Len(t, got, 1, "the person's comment says who wrote it")
	require.Equal(t, board.PersonLocal, got[0].Person)
	other, err := rig.h.bs.ActorsOf(t.Context(), "", board.ActorArtifactComment, fmtInt(id+1))
	require.NoError(t, err)
	require.Empty(t, other)
}

func fmtInt(n int64) string { return strconv.FormatInt(n, 10) }
