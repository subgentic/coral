package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29451, "server_collab_governance/1": a server collaborator reads and changes the names a team's agents read for its guides. The connector's side (Launch, a live epoch, a revoke) is
// pkg/tunnel/hubcollab_governance_29428_test.go.

const rosterPath = "/api/board/gr/guide-roster"

func rosterEnv(t *testing.T) (*BoardHandler, http.Handler) {
	t.Helper()
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	_, err := h.bs.Subscribe(context.Background(), "gr", "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Use(ActivityRecorder(h.bs, nil))
	r.Get("/api/board/{project}/guide-roster", h.GuideRoster)
	r.Put("/api/board/{project}/guide-roster", h.GuideRoster)
	r.Put("/api/board/{project}/orchestrator-grant", (&SessionsHandler{}).OrchestratorGrant) // refused before the handler touches anything
	r.Post("/api/board/{project}/cross-team/enable", h.HubCrossTeamEnable)
	return h, r
}

// collabPut is a stamped collaborator's PUT of the roster that names the revision the roster has now (task #29484: their save must carry If-Match).
func collabPut(t *testing.T, h *BoardHandler) *http.Request {
	t.Helper()
	current, err := h.bs.GetGuideRoster(context.Background(), "gr")
	require.NoError(t, err)
	r := collabReq(t, "PUT", rosterPath, collabOne)
	r.Header.Set("If-Match", `"`+board.GuideRosterRevision(current)+`"`)
	return r
}

func rosterOf(t *testing.T, body []byte) map[string]string {
	t.Helper()
	var out struct {
		Roster map[string]string `json:"roster"`
	}
	require.NoError(t, json.Unmarshal(body, &out), string(body))
	return out.Roster
}

// A stamped collaborator reads the roster and replaces it; the team's Orchestrator is told the old and the new names as the collaborator's change, and the Operator's Activity has a row
// under collab:<id>. The owner's same change is the Operator's, as before.
func TestACollaboratorChangesTheGuidesNamesAndIsNamedForIt(t *testing.T) {
	h, router := rosterEnv(t)
	ctx := context.Background()
	_, err := h.bs.SetGuideRoster(ctx, "gr", map[string]string{"hub-user-aaaa1111": "Ada"})
	require.NoError(t, err)

	w := hubCall(t, router, collabReq(t, "GET", rosterPath, collabOne), "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Ada"}, rosterOf(t, w.Body.Bytes()))
	assert.Empty(t, collabActivityRows(t, h.bs), "a read is no row")

	w = hubCall(t, router, collabPut(t, h), `{"roster":{"hub-user-aaaa1111":"Grace","hub-user-bbbb2222":"Linus"}}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	stored, err := h.bs.GetGuideRoster(ctx, "gr")
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Grace", "hub-user-bbbb2222": "Linus"}, stored)

	h.bs.FlushSettingsNotice(ctx, "gr")
	told := settingsNotices(t, h.bs, "gr")
	require.Len(t, told, 1)
	assert.Contains(t, told[0], "A server collaborator, a person the owner invited and not the Operator (collab:"+collabOne+"), changed ")
	assert.NotContains(t, told[0], "The Operator")
	for _, want := range []string{"guide_roster.hub-user-aaaa1111", "Ada", "Grace", "guide_roster.hub-user-bbbb2222", "Linus"} {
		assert.Contains(t, told[0], want, "the old and the new names")
	}
	rows := collabActivityRows(t, h.bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActCollabAction, rows[0].Action)
	assert.Equal(t, "guide_roster", rows[0].ItemKind)
	assert.Equal(t, "gr", rows[0].Team)
	assert.Equal(t, "hub", rows[0].Source)

	// the owner through the same Hub: the Operator's change, and no collaborator row
	w = hubCall(t, router, hubReq(t, "PUT", rosterPath, "owner", "hub-user-1234abcd"), `{"roster":{"hub-user-aaaa1111":"Ada"}}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	h.bs.FlushSettingsNotice(ctx, "gr")
	told = settingsNotices(t, h.bs, "gr")
	require.Len(t, told, 2)
	assert.Contains(t, told[1], "The Operator (through Coral Hub")
	assert.NotContains(t, told[1], "collab")
	assert.Len(t, collabActivityRows(t, h.bs), 1)
}

// The checks of the list are the same for a collaborator, and a refused write leaves the roster, the notice and the Activity as they were. Anyone who is not a whole collaborator stamp or the
// owner is refused 403 owner_only, read or write; the owner's own team routes refuse the collaborator.
func TestACollaboratorsRosterWriteIsCheckedAndOthersAreRefused(t *testing.T) {
	h, router := rosterEnv(t)
	ctx := context.Background()
	_, err := h.bs.SetGuideRoster(ctx, "gr", map[string]string{"hub-user-aaaa1111": "Ada"})
	require.NoError(t, err)
	unchanged := func(why string) {
		t.Helper()
		stored, err := h.bs.GetGuideRoster(ctx, "gr")
		require.NoError(t, err)
		assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Ada"}, stored, why)
		h.bs.FlushSettingsNotice(ctx, "gr")
		assert.Empty(t, settingsNotices(t, h.bs, "gr"), why)
		assert.Empty(t, collabActivityRows(t, h.bs), why)
	}

	many := map[string]string{}
	for i := 0; i < board.MaxGuideRoster+1; i++ {
		many[fmt.Sprintf("hub-user-%08x", i+1)] = fmt.Sprintf("Guide %c%c", 'A'+i/26, 'a'+i%26)
	}
	tooMany, err := json.Marshal(map[string]any{"roster": many})
	require.NoError(t, err)
	for name, body := range map[string]string{
		"an @ in a name":      `{"roster":{"hub-user-aaaa1111":"@Lead"}}`,
		"a link in a name":    `{"roster":{"hub-user-aaaa1111":"https://example.com"}}`,
		"an address":          `{"roster":{"hub-user-aaaa1111":"ada@example.com"}}`,
		"not a guide's label": `{"roster":{"Operator":"Ada"}}`,
		"more than 20":        string(tooMany),
		"no roster":           `{}`,
		"an unknown field":    `{"roster":{},"cross_team_messaging":true}`,
	} {
		w := hubCall(t, router, collabPut(t, h), body)
		assert.Equal(t, http.StatusBadRequest, w.Code, name+": "+w.Body.String())
		unchanged(name)
	}

	noEpoch := func(m string) *http.Request {
		r := collabReq(t, m, rosterPath, collabOne)
		r.Header.Del(tunnel.HubCollabEpochHeader)
		return r
	}
	for _, m := range []string{"GET", "PUT"} {
		for name, req := range map[string]*http.Request{
			"a plain Hub guest":       hubReq(t, m, rosterPath, "", "hub-user-9999ffff"),
			"another account's owner": hubReq(t, m, rosterPath, "owner", "hub-user-9999ffff"),
			"half a stamp":            noEpoch(m),
			"a malformed id":          collabReq(t, m, rosterPath, "not-an-id"),
		} {
			w := hubCall(t, router, req, `{"roster":{"hub-user-aaaa1111":"Mallory"}}`)
			assert.Equal(t, http.StatusForbidden, w.Code, m+" "+name)
			assert.Contains(t, w.Body.String(), "owner_only", m+" "+name)
			assert.NotContains(t, w.Body.String(), "Ada", m+" "+name)
			unchanged(m + " " + name)
		}
	}

	for _, c := range []struct{ m, p, body string }{{"PUT", "/api/board/gr/orchestrator-grant", `{"enabled":true}`}, {"POST", "/api/board/gr/cross-team/enable", `{}`}} {
		w := hubCall(t, router, collabReq(t, c.m, c.p, collabOne), c.body)
		assert.Equal(t, http.StatusForbidden, w.Code, c.p)
		assert.Contains(t, w.Body.String(), "owner_only", c.p)
	}
}

// The revision (task #29451): a read answers it in the body and as the ETag; a save that names a revision the roster no longer has is refused 412 with the current revision and no name,
// and leaves no notice and no Activity row; a save that names the current one goes through and advances it.
func TestAStaleRosterSaveIsRefusedWithTheCurrentRevisionAndNoRecord(t *testing.T) {
	h, router := rosterEnv(t)
	ctx := context.Background()
	_, err := h.bs.SetGuideRoster(ctx, "gr", map[string]string{"hub-user-aaaa1111": "Ada"})
	require.NoError(t, err)
	revOf := func(body []byte) string {
		t.Helper()
		var out struct {
			Revision string `json:"revision"`
		}
		require.NoError(t, json.Unmarshal(body, &out), string(body))
		require.NotEmpty(t, out.Revision, string(body))
		return out.Revision
	}
	put := func(base *http.Request, ifMatch, body string) (int, []byte, string) {
		t.Helper()
		if ifMatch != "" {
			base.Header.Set("If-Match", ifMatch)
		}
		w := hubCall(t, router, base, body)
		return w.Code, w.Body.Bytes(), w.Header().Get("ETag")
	}

	w := hubCall(t, router, collabReq(t, "GET", rosterPath, collabOne), "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	rev1 := revOf(w.Body.Bytes())
	assert.Equal(t, board.GuideRosterRevision(map[string]string{"hub-user-aaaa1111": "Ada"}), rev1)
	assert.Equal(t, `"`+rev1+`"`, w.Header().Get("ETag"))
	w = hubCall(t, router, hubReq(t, "GET", rosterPath, "owner", "hub-user-1234abcd"), "")
	assert.Equal(t, rev1, revOf(w.Body.Bytes()), "the same for the owner: the revision is the roster's, not the reader's")

	// the owner saves in between
	code, body, etag := put(hubReq(t, "PUT", rosterPath, "owner", "hub-user-1234abcd"), `"`+rev1+`"`, `{"roster":{"hub-user-aaaa1111":"Grace"}}`)
	require.Equal(t, http.StatusOK, code, string(body))
	rev2 := revOf(body)
	assert.NotEqual(t, rev1, rev2)
	assert.Equal(t, `"`+rev2+`"`, etag)
	h.bs.FlushSettingsNotice(ctx, "gr")
	require.Len(t, settingsNotices(t, h.bs, "gr"), 1)

	// the collaborator's save names the roster they read: refused, in each way the header may be written
	for _, ifMatch := range []string{`"` + rev1 + `"`, rev1, `W/"` + rev1 + `"`} {
		code, body, etag = put(collabReq(t, "PUT", rosterPath, collabOne), ifMatch, `{"roster":{"hub-user-aaaa1111":"Mallory"}}`)
		require.Equal(t, http.StatusPreconditionFailed, code, ifMatch+": "+string(body))
		var refused map[string]string
		require.NoError(t, json.Unmarshal(body, &refused))
		assert.Equal(t, map[string]string{"error": "stale_revision", "revision": rev2}, refused, "exactly these two")
		assert.Equal(t, `"`+rev2+`"`, etag)
		assert.NotContains(t, string(body), "Grace")
		assert.NotContains(t, string(body), "hub-user-")
		stored, err := h.bs.GetGuideRoster(ctx, "gr")
		require.NoError(t, err)
		assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Grace"}, stored, "the newer roster stays")
		h.bs.FlushSettingsNotice(ctx, "gr")
		assert.Len(t, settingsNotices(t, h.bs, "gr"), 1, "no notice of a refused save")
		assert.Empty(t, collabActivityRows(t, h.bs), "no Activity row of a refused save")
	}

	// with the current revision it is saved, told and recorded as theirs, and the revision advances
	code, body, etag = put(collabReq(t, "PUT", rosterPath, collabOne), `"`+rev2+`"`, `{"roster":{"hub-user-aaaa1111":"Linus"}}`)
	require.Equal(t, http.StatusOK, code, string(body))
	rev3 := revOf(body)
	assert.NotEqual(t, rev2, rev3)
	assert.Equal(t, `"`+rev3+`"`, etag)
	h.bs.FlushSettingsNotice(ctx, "gr")
	told := settingsNotices(t, h.bs, "gr")
	require.Len(t, told, 2)
	assert.Contains(t, told[1], "collab:"+collabOne)
	assert.Contains(t, told[1], "Grace", "the old name is the one this save replaced")
	assert.Contains(t, told[1], "Linus")
	require.Len(t, collabActivityRows(t, h.bs), 1)

	// an If-Match that is not one revision of the exact form is refused as a bad request, and nothing is written
	for _, ifMatch := range []string{"*", `"` + rev3 + `", "` + rev3 + `"`, rev3[:63], rev3 + "0", strings.ToUpper(rev3), `"` + rev3, "W/" + rev3 + "x", strings.Repeat("a", 5000)} {
		code, body, _ = put(collabReq(t, "PUT", rosterPath, collabOne), ifMatch, `{"roster":{}}`)
		assert.Equal(t, http.StatusBadRequest, code, ifMatch+": "+string(body))
		stored, err := h.bs.GetGuideRoster(ctx, "gr")
		require.NoError(t, err)
		assert.Equal(t, map[string]string{"hub-user-aaaa1111": "Linus"}, stored, ifMatch)
	}
	require.Len(t, collabActivityRows(t, h.bs), 1)

	// no If-Match from the owner: saved whatever the roster is, as before (the collaborator's is TestACollaboratorsRosterSaveMustNameTheRevision)
	code, body, _ = put(hubReq(t, "PUT", rosterPath, "owner", "hub-user-1234abcd"), "", `{"roster":{}}`)
	require.Equal(t, http.StatusOK, code, string(body))
	assert.Equal(t, board.GuideRosterRevision(nil), revOf(body))
	assert.Regexp(t, `^[0-9a-f]{64}$`, revOf(body))
}
