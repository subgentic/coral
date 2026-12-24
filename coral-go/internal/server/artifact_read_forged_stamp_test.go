package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Every route that asks routes.artifactReadable (the reviewed list is TestEveryCallerOfArtifactReadableIsReviewed in internal/server/routes) through the real router and the real stamp (#14913, Security's #14912):
// the owner's own stream reads, and a grantee, a stamp with no Hub account, a forged stamp (with or without a session token) and an owner role for another account read nothing: 401 or 403, never the artifact.
func TestEveryArtifactReadRouteRefusesAForgedTunnelStamp(t *testing.T) {
	r := newE2ERemote(t, "artifact-read-stamp", nil)
	h := r.srv.Router()
	js := map[string]string{"Content-Type": "application/json"}
	ctx := t.Context()
	r.srv.cloudHandler.SetLinkedCheck(func() bool { return true })
	cs := store.NewCloudStore(r.db, store.NewRemoteServerStore(r.db, r.cfg.CoralDir()))
	require.NoError(t, cs.Save(ctx, "https://hub.example.invalid", "srv_1", "L", "coralhub_srv_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"))
	pinned, err := cs.PinOwnerUser(ctx, "srv_1", "hub-user-1234abcd")
	require.NoError(t, err)
	require.True(t, pinned)
	require.Equal(t, 200, call(h, "PUT", "/api/cloud/max-mode", `{"mode":"launch"}`, js).Code)

	objects := filepath.Join(r.cfg.CoralDir(), "artifacts", "objects")
	require.NoError(t, os.MkdirAll(objects, 0o700))
	content := "an agent's note for the stamp census"
	sum := sha256.Sum256([]byte(content))
	id := hex.EncodeToString(sum[:])
	require.NoError(t, os.WriteFile(filepath.Join(objects, id), []byte(content), 0o600))
	meta, _ := json.Marshal(map[string]any{"name": "note.txt", "media_type": "text/plain", "size": len(content), "digest": "sha256:" + id})
	require.NoError(t, os.WriteFile(filepath.Join(objects, id+".json"), meta, 0o600))

	owner := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-1234abcd"}
	refused := map[string]map[string]string{
		"a grantee": {tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "hub-user-9999ffff"},
		"the real stamp and no Hub account at all": {tunnel.ViaHeader: cloud.ViaSecret()},
		"the owner role for another account":       {tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-9999ffff"},
		"a forged stamp":                           {tunnel.ViaHeader: "1"},
		"a forged stamp claiming the owner":        {tunnel.ViaHeader: "1", tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-1234abcd"},
		"a forged stamp and a session token":       {tunnel.ViaHeader: "1", store.SessionTokenHeader: "not-a-real-token"},
		"a close stamp":                            {tunnel.ViaHeader: cloud.ViaSecret() + "x"},
	}
	for _, route := range []string{
		"/api/artifacts/" + id + "?v=2",
		"/api/artifacts/" + id + "/meta",
		"/api/artifacts/" + id + "/comments",
	} {
		rec := call(h, "GET", route, "", owner)
		assert.Equal(t, 200, rec.Code, "the owner's own stream reads %s: %s", route, rec.Body.String())
		for who, hdr := range refused {
			rec := call(h, "GET", route, "", hdr)
			assert.Contains(t, []int{401, 403, 404}, rec.Code, "%s must not read %s: %d %s", who, route, rec.Code, rec.Body.String())
			assert.NotContains(t, rec.Body.String(), content, "%s got the artifact's content from %s", who, route)
		}
	}

	// A chat file link the agent's folder has no file for (task #29013): the answer names the team's uploaded file of
	// that name to the Operator's own dashboard, and to no stream of the Coral Hub tunnel: not its owner's either, which
	// is no caller the artifact routes serve everything to (operatorFetchCaller). It is never the file's content, so the
	// id and the name are the leak to look for.
	const sid = "29013000-aaaa-0000-0000-000000000001"
	team := "alpha"
	work := t.TempDir()
	require.NoError(t, store.NewSessionStore(r.db).RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "claude-stamp", WorkingDir: work, BoardName: &team}))
	_, err = r.srv.boardStore.Subscribe(ctx, team, "Alice", "Alice", "claude-"+sid, nil, "all")
	require.NoError(t, err)
	uploads := filepath.Join(r.cfg.CoralDir(), "artifacts", "uploads", sid)
	require.NoError(t, os.MkdirAll(uploads, 0o700))
	record, _ := json.Marshal(map[string]any{"name": "note.txt", "media_type": "text/plain", "size": len(content), "digest": "sha256:" + id, "created_at": "2026-12-21T10:00:00Z"})
	require.NoError(t, os.WriteFile(filepath.Join(uploads, id+".json"), record, 0o600))
	missing := "/api/sessions/live/claude-stamp/resolve-path?filepath=note.txt&session_id=" + sid
	rec := call(h, "GET", missing, "", map[string]string{"Sec-Fetch-Site": "same-origin"})
	assert.Equal(t, 404, rec.Code, "the folder has no such file: %s", rec.Body.String())
	assert.Contains(t, rec.Body.String(), "coral://artifacts/"+id, "the Operator's own dashboard is offered the uploaded file")
	refused["the tunnel's owner"] = owner
	for who, hdr := range refused {
		rec := call(h, "GET", missing, "", hdr)
		assert.Contains(t, []int{401, 403, 404}, rec.Code, "%s: %d %s", who, rec.Code, rec.Body.String())
		assert.NotContains(t, rec.Body.String(), id, "%s was told of the uploaded file", who)
		assert.NotContains(t, rec.Body.String(), "note.txt", "%s was told the file's name", who)
	}
}
