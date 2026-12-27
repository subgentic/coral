package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29749 (Hub #29747): a picture a server collaborator adds for a team's question or goal (POST /api/board/{project}/goal-images) is stored as theirs (collab:<id>, role collaborator, uploaded_by
// collaborator) and is a row of the Operator's Activity under collab:<id>, without the picture's bytes, name or digest. The owner's picture is stored as the Operator's and writes no collaborator row.
func TestACollaboratorsPictureForATeamIsStoredAndRecordedAsTheirs(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, coralDir := teamArtifactServer(t)
	old := uploaderLookup
	uploaderLookup = func(_ context.Context, sessionID string) (string, string, string) { return "alpha", "Alice", "worker" }
	t.Cleanup(func() { uploaderLookup = old })
	subscribeSession(t, h, "alpha", "Alice", sessAlice)
	rr := chi.NewRouter()
	rr.Use(ActivityRecorder(h.bs, nil))
	rr.Post("/api/board/{project}/goal-images", h.UploadGoalImage)
	path := "/api/board/alpha/goal-images"
	up := func(base *http.Request, shade uint8) (string, int, string) {
		w := httptest.NewRecorder()
		rr.ServeHTTP(w, hubBody(t, base, "image/png", shadePNG(t, shade)))
		var hex string
		if i := strings.Index(w.Body.String(), `"hex":"`); i >= 0 {
			hex = w.Body.String()[i+7 : i+7+64]
		}
		return hex, w.Code, w.Body.String()
	}

	hex, code, body := up(collabReq(t, "POST", path, collabOne), 41)
	require.Equal(t, http.StatusCreated, code, body)
	rec, ok := readUploadRecord(coralDir, sessAlice, hex)
	require.True(t, ok)
	assert.Equal(t, "collab:"+collabOne, rec.Uploader)
	assert.Equal(t, "collaborator", rec.Role)
	assert.Equal(t, "collaborator", rec.UploadedBy)
	assert.Equal(t, sourceGoalImage, rec.Source)
	rows := collabActivityRows(t, h.bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActCollabAction, rows[0].Action)
	assert.Equal(t, "goal_image", rows[0].ItemKind)
	text := rows[0].Title + rows[0].Note + rows[0].ItemID + rows[0].Team
	assert.NotContains(t, text, "picture.png", "no file name")
	assert.NotContains(t, text, hex, "no digest of the picture")
	assert.NotContains(t, text, hex[:12], "no part of the digest")

	hex, code, body = up(hubReq(t, "POST", path, "owner", "hub-user-1234abcd"), 42)
	require.Equal(t, http.StatusCreated, code, body)
	rec, ok = readUploadRecord(coralDir, sessAlice, hex)
	require.True(t, ok)
	assert.Equal(t, board.OperatorName, rec.Uploader)
	assert.Equal(t, "operator", rec.Role)
	assert.Equal(t, "owner", rec.UploadedBy, "the owner's picture is stored as before")
	assert.Len(t, collabActivityRows(t, h.bs), 1, "the owner's picture adds no collaborator row")
}
