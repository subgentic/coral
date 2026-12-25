package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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

	w = hubCall(t, router, collabReq(t, "PUT", rosterPath, collabOne), `{"roster":{"hub-user-aaaa1111":"Grace","hub-user-bbbb2222":"Linus"}}`)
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
		w := hubCall(t, router, collabReq(t, "PUT", rosterPath, collabOne), body)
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
