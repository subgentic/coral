package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #11225 (Security's MUST): through Coral Hub the activity counts are the owner's alone: a grantee at Launch or below, an owner from another account and an unlabelled caller get 403 owner_only; the
// owner and this computer's own dashboard read it.
func TestActivityThroughTheHubIsOwnerOnly(t *testing.T) {
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	_, err = bs.Subscribe(ctx, "team", "Dev", "Dev", "claude-dev", nil, "all")
	require.NoError(t, err)
	_, err = bs.PostMessage(ctx, "team", "Dev", "PRIVATE-TEXT", nil)
	require.NoError(t, err)
	r := chi.NewRouter()
	r.Get("/api/analytics/activity", NewActivityHandler(bs).Activity)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, c := range hubCallers() {
		withLabel(t, c.label, nil)
		status, body := hubGet(t, srv.URL+"/api/analytics/activity?team=team&range=7d", c.header)
		if c.allow {
			require.Equal(t, http.StatusOK, status, c.name+": "+body)
			continue
		}
		require.Equal(t, http.StatusForbidden, status, c.name)
		if strings.Contains(c.name, "no enrolled label") {
			require.Contains(t, body, "owner_label_missing", c.name) // the owner of a machine that recorded no owner at enrolment: asked to confirm it, not told they are not the owner
		} else {
			require.Contains(t, body, "owner_only", c.name)
			require.Contains(t, body, "the account this computer is linked to only", c.name)
		}
		require.NotContains(t, body, "agent_posts", c.name+": a refusal carries no counts")
	}
	// this computer's own request (not through the Hub) is as before
	withLabel(t, ownerLabel, nil)
	status, _ := hubGet(t, srv.URL+"/api/analytics/activity?team=team&range=7d", nil)
	require.Equal(t, http.StatusOK, status)
}
