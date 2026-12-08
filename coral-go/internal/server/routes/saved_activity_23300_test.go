package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #23300 (beta walk 1): saving a message made an Activity row that said only "Saved" and "a message". The row now keeps what was saved, as Activity shows it: the message's words (as the
// bookmark keeps them, already redacted), its team, and who wrote it (a board message's author, an agent chat's agent). One save is one row. Through the real routes: POST /api/saved behind the
// recorder, then GET /api/activity as the Inbox reads it.
func TestASavedMessagesActivityRowSaysWhatWasSavedWhoWroteItAndItsTeam(t *testing.T) {
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "saved.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	cfg := &config.Config{LogDir: t.TempDir()}
	cfg.UseCoralDir(t.TempDir())
	sys := NewSystemHandler(db, cfg)
	bh := NewBoardHandler(bs)
	t.Cleanup(bh.WaitBackground)
	was := identityActorEnforced()
	setIdentityActorEnforced(true)
	t.Cleanup(func() { setIdentityActorEnforced(was) })
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler { // the dashboard's own request, as the identity layer stamps it
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
			next.ServeHTTP(w, asPerson(req))
		})
	})
	r.Use(ActivityRecorder(bs, nil))
	r.Post("/api/saved", sys.SavedAdd)
	r.Get("/api/activity", bh.ListActivity)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	save := func(body map[string]any) int64 {
		t.Helper()
		b, _ := json.Marshal(body)
		resp, err := http.Post(srv.URL+"/api/saved", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var out struct {
			ID int64 `json:"id"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out.ID
	}
	boardID := save(map[string]any{"kind": "board", "ref": "b-harborlite", "key": "42", "title": "harbor-lights", "snippet": "Warm light on the east pier, please.", "said_at": "2026-11-30T16:58:00Z", "author": "Quill"})
	agentID := save(map[string]any{"kind": "agent", "ref": "sess-9", "key": "00000000000000000001", "agent_type": "claude", "title": "Orchestrator", "snippet": "The lamps are ordered.", "said_at": "2026-11-30T17:00:00Z", "team": "harbor"})

	rows := activityList(t, srv.URL)
	byItem := map[string][]map[string]any{}
	for _, row := range rows {
		if row["action"] == "saved_add" {
			id, _ := row["item_id"].(string)
			byItem[id] = append(byItem[id], row)
		}
	}
	require.Len(t, byItem, 2, "one row per save: %v", rows)
	b := byItem[jsonID(boardID)]
	require.Len(t, b, 1)
	assert.Equal(t, "Warm light on the east pier, please.", b[0]["title"], "the words saved")
	assert.Equal(t, "Quill", b[0]["asker"], "a board message's writer")
	assert.Equal(t, "b-harborlite", b[0]["team"], "the board it was said on")
	a := byItem[jsonID(agentID)]
	require.Len(t, a, 1)
	assert.Equal(t, "The lamps are ordered.", a[0]["title"])
	assert.Equal(t, "Orchestrator", a[0]["asker"], "an agent chat's agent")
	assert.Equal(t, "harbor", a[0]["team"])
}

func jsonID(id int64) string {
	b, _ := json.Marshal(id)
	return string(b)
}
