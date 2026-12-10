package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/hubowner"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Actual self-hosted Hub routers and the request-key bridge,
// with private temporary data directories and no agent processes.
func TestSelfHostedHubDocumentOwnerAndUnapprovedHub(t *testing.T) {
	t.Setenv("CORAL_CLOUD_URL", "off")
	t.Setenv("CORAL_TELEMETRY_DISABLED", "1")
	env := newE2EEnv(t)
	w := newKeyLinkWorld(t)
	a := newE2EHub(t, env, "", true)

	keyID, ka := makeKeyForTest(t, w.h, "Hub A")

	joinFromHub(t, w, a, "box", ka, "launch", "launch")

	content := []byte("# Isolated review document\n")
	sum := sha256.Sum256(content)
	id := hex.EncodeToString(sum[:])
	objects := filepath.Join(w.r.cfg.CoralDir(), "artifacts", "objects")
	require.NoError(t, os.MkdirAll(objects, 0700))
	require.NoError(t, os.WriteFile(filepath.Join(objects, id), content, 0600))
	meta, _ := json.Marshal(map[string]any{"name": "review.md", "media_type": "text/markdown", "size": len(content), "digest": "sha256:" + id})
	require.NoError(t, os.WriteFile(filepath.Join(objects, id+".json"), meta, 0600))
	hubID, err := hubowner.HubID(a.cfg.CoralDir())
	require.NoError(t, err)
	secret := strings.Repeat("3c", 32)
	require.NoError(t, hubowner.Install(w.r.cfg.CoralDir(), hubowner.Link{Hub: hubID, Name: "Test Hub A", Remote: "box", Secret: secret}, time.Now()))
	require.NoError(t, store.NewRemoteServerStore(a.db, a.cfg.CoralDir()).SetOwnerSecret(context.Background(), "box", secret))
	// A real password-session cookie makes this the signed-in Hub owner.
	sendOwner := func(h *e2eHub, method, path string, body any) (int, []byte) {
		raw, _ := json.Marshal(body)
		if body == nil {
			raw = nil
		}
		req, err := http.NewRequest(method, h.ts.URL+path, bytes.NewReader(raw))
		require.NoError(t, err)
		token, err := h.srv.keyStore.NewSession(req, auth.SessionByPassword, false)
		require.NoError(t, err)
		req.AddCookie(&http.Cookie{Name: h.srv.keyStore.SessionCookieName(req), Value: token})
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		return h.send(req)
	}
	for _, h := range []*e2eHub{a} {
		c, raw := sendOwner(h, "GET", "/api/remote/box/api/sessions/live", nil)
		require.Equal(t, 200, c, string(raw))
		for _, suffix := range []string{"", "/meta", "/comments", "/review-drafts"} {
			c, raw = sendOwner(h, "GET", "/api/remote/box/api/artifacts/"+id+suffix, nil)
			t.Logf("hub=%s GET artifact%s => %d %s", h.ts.URL, suffix, c, raw)
			assert.Equal(t, 200, c, string(raw))
		}
		for _, suffix := range []string{"/comments", "/review-drafts"} {
			c, raw = sendOwner(h, "POST", "/api/remote/box/api/artifacts/"+id+suffix, map[string]any{"body": "Isolated comment", "board": "", "anchor": map[string]bool{"whole": true}})
			t.Logf("hub=%s POST artifact%s => %d %s", h.ts.URL, suffix, c, raw)
			assert.Equal(t, 201, c, string(raw))
		}
	}
	// Local owner and approved Hub share the same private draft identity.
	local := call(w.h, "GET", "/api/artifacts/"+id+"/review-drafts", "", nil)
	require.Equal(t, 200, local.Code, local.Body.String())
	require.Contains(t, local.Body.String(), "Isolated comment")
	// A second Hub with a key and no Approve secret remains a non-owner.
	b := newE2EHub(t, env, "", true)
	_, kb := makeKeyForTest(t, w.h, "Hub B")
	joinFromHub(t, w, b, "box", kb, "launch", "launch")
	c, raw := sendOwner(b, "GET", "/api/remote/box/api/artifacts/"+id+"/comments", nil)
	t.Logf("second Hub, no approval secret => %d %s", c, raw)
	require.Equal(t, 403, c, string(raw))
	c, raw = sendOwner(b, "GET", "/api/remote/box/api/artifacts/"+id+"/review-drafts", nil)
	require.Equal(t, 403, c, string(raw))
	require.NotContains(t, string(raw), "Isolated comment")
	// Positive control: Hub A's existing allowlisted signed action reaches the
	// terminal handler (404: no agent), rather than owner/stamp rejection.
	routes.SetHubLinkID(hubID)
	c, raw = sendOwner(a, "POST", "/api/remote/box/api/sessions/live/no-such-agent/answer-prompt", map[string]string{"answer": "1"})
	t.Logf("signed owner existing person action => %d %s", c, raw)
	require.NotContains(t, string(raw), "key_link_person_act")
	require.NotContains(t, string(raw), "hub_owner_stamp_refused")
	// A request key and forged managed-owner headers never become a person.
	c, raw = a.do("GET", "/api/remote/box/api/artifacts/"+id+"/comments", nil)
	require.Equal(t, 403, c, string(raw))
	c, body := w.send(t, "GET", "/api/artifacts/"+id+"/comments", ka, map[string]string{"X-Coral-Hub-Role": "owner", "X-Coral-Hub-User": "hub-user-1234abcd"})
	require.Equal(t, 403, c, body)
	// One signed request is usable once and only by the link whose secret made it.
	path := "/api/artifacts/" + id + "/comments"
	stamp, err := hubowner.Sign(secret, "box", "GET", path, nil, time.Now())
	require.NoError(t, err)
	c, body = w.send(t, "GET", path, ka, map[string]string{hubowner.Header: stamp})
	require.Equal(t, 200, c, body)
	c, body = w.send(t, "GET", path, ka, map[string]string{hubowner.Header: stamp})
	require.Equal(t, 403, c, body)
	require.Contains(t, body, "replay")
	stamp, err = hubowner.Sign(secret, "box", "GET", path, nil, time.Now())
	require.NoError(t, err)
	c, body = w.send(t, "GET", path, kb, map[string]string{hubowner.Header: stamp})
	require.Equal(t, 403, c, body)
	require.Contains(t, body, "hub_owner_stamp_refused")
	// Lowering the link cap still refuses document writes before the handler.
	link, err := w.cs.KeyLink(context.Background(), keyID)
	require.NoError(t, err)
	cap := call(w.h, "PUT", "/api/cloud/links/"+link.LinkID+"/cap", `{"mode":"view"}`, map[string]string{"Content-Type": "application/json"})
	require.Equal(t, 200, cap.Code, cap.Body.String())
	c, raw = sendOwner(a, "POST", "/api/remote/box/api/artifacts/"+id+"/comments", map[string]any{"body": "must not save", "anchor": map[string]bool{"whole": true}})
	require.Equal(t, 403, c, string(raw))
}
