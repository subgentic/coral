package routes

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #29414 (coral-hub #379033): a picture a server collaborator puts in an answer or a comment is stored as theirs (collab:<id>, role collaborator, uploaded_by collaborator) and is a row of the
// Operator's Activity under collab:<id>, without the picture's bytes or name. The owner's picture is stored as the Operator's, as before, and writes no collaborator row.

func hubBody(t *testing.T, base *http.Request, contentType string, body []byte) *http.Request {
	t.Helper()
	req := httptest.NewRequest(base.Method, base.URL.Path, bytes.NewReader(body))
	req.Header = base.Header.Clone()
	req.Header.Set("Content-Type", contentType)
	// As the connector delivers it: the caller kind the middleware sets for a Hub request, which humanInputCaller needs.
	return req.WithContext(context.WithValue(req.Context(), routekit.CallerKindKey{}, routekit.CallerHub))
}

func TestACollaboratorsPictureForAnAnswerIsStoredAndRecordedAsTheirs(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "a.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ss := store.NewSessionStore(db)
	h := NewAgentAsksHandler(ss, nil)
	dir := t.TempDir()
	h.SetCoralDir(dir)
	o := owner("0001")
	registerAsker(t, ss, o)
	id, err := ss.CreateAgentAsk(context.Background(), o.SessionID, o.SessionName, "Which logo?", nil, time.Now())
	require.NoError(t, err)
	rr := chi.NewRouter()
	rr.Use(ActivityRecorder(bs, nil))
	rr.Post("/api/agent-asks/{id}/images", h.UploadImage)
	path := "/api/agent-asks/" + askIDText(id) + "/images"
	up := func(base *http.Request, shade byte) (string, int) {
		w := httptest.NewRecorder()
		rr.ServeHTTP(w, hubBody(t, base, "image/png", pngBytes(t, 8+int(shade), 8)))
		var hex string
		if i := strings.Index(w.Body.String(), `"hex":"`); i >= 0 {
			hex = w.Body.String()[i+7 : i+7+64]
		}
		return hex, w.Code
	}

	hex, code := up(collabReq(t, "POST", path, collabOne), 1)
	require.Equal(t, http.StatusCreated, code)
	rec, ok := readUploadRecord(dir, o.SessionID, hex)
	require.True(t, ok)
	assert.Equal(t, "collab:"+collabOne, rec.Uploader)
	assert.Equal(t, "collaborator", rec.Role)
	assert.Equal(t, "collaborator", rec.UploadedBy)
	assert.Equal(t, sourceAgentAskImage, rec.Source)
	rows := collabActivityRows(t, bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActCollabAction, rows[0].Action)
	assert.Equal(t, "ask_image", rows[0].ItemKind)
	assert.NotContains(t, rows[0].Title+rows[0].Note+rows[0].ItemID, "picture.png", "no file name")
	assert.NotContains(t, rows[0].Title+rows[0].Note+rows[0].ItemID, hex, "no digest of the bytes")

	hex, code = up(hubReq(t, "POST", path, "owner", "hub-user-1234abcd"), 2)
	require.Equal(t, http.StatusCreated, code)
	rec, ok = readUploadRecord(dir, o.SessionID, hex)
	require.True(t, ok)
	assert.Equal(t, board.OperatorName, rec.Uploader)
	assert.Equal(t, "operator", rec.Role)
	assert.Equal(t, "owner", rec.UploadedBy, "the owner's picture is stored as before")
	assert.Len(t, collabActivityRows(t, bs), 1, "the owner's picture adds no collaborator row")
}

func TestACollaboratorsPictureForACommentIsStoredAndRecordedAsTheirs(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	rig := newImageRig(t)
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	rr := chi.NewRouter()
	rr.Use(ActivityRecorder(bs, nil))
	rr.Post("/api/artifacts/{id}/comment-images", rig.h.uploadCommentImage)
	path := "/api/artifacts/" + rig.doc + "/comment-images"
	up := func(base *http.Request, shade uint8) (string, int, string) {
		w := httptest.NewRecorder()
		rr.ServeHTTP(w, hubBody(t, base, "image/png", shadePNG(t, shade)))
		var hex string
		if i := strings.Index(w.Body.String(), `"hex":"`); i >= 0 {
			hex = w.Body.String()[i+7 : i+7+64]
		}
		return hex, w.Code, w.Body.String()
	}

	hex, code, body := up(collabReq(t, "POST", path, collabOne), 31)
	require.Equal(t, http.StatusCreated, code, body)
	rec, ok := readUploadRecord(rig.h.cfg.CoralDir(), rig.session, hex)
	require.True(t, ok)
	assert.Equal(t, "collab:"+collabOne, rec.Uploader)
	assert.Equal(t, "collaborator", rec.Role)
	assert.Equal(t, "collaborator", rec.UploadedBy)
	assert.Equal(t, sourceCommentImage, rec.Source)
	rows := collabActivityRows(t, bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActCollabAction, rows[0].Action)
	assert.Equal(t, "comment_image", rows[0].ItemKind)
	assert.NotContains(t, rows[0].Title+rows[0].Note+rows[0].ItemID, "picture.png", "no file name")
	assert.NotContains(t, rows[0].Title+rows[0].Note+rows[0].ItemID, hex, "no digest of the picture")

	hex, code, body = up(hubReq(t, "POST", path, "owner", "hub-user-1234abcd"), 32)
	require.Equal(t, http.StatusCreated, code, body)
	rec, ok = readUploadRecord(rig.h.cfg.CoralDir(), rig.session, hex)
	require.True(t, ok)
	assert.Equal(t, board.OperatorName, rec.Uploader)
	assert.Equal(t, "operator", rec.Role)
	assert.Equal(t, "owner", rec.UploadedBy, "the owner's picture is stored as before")
	assert.Len(t, collabActivityRows(t, bs), 1, "the owner's picture adds no collaborator row")
}
