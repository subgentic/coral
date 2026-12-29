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
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29968 (Goal #521): an Activity row with a person carries the four Hub-safe display fields, set only through personShown.put, so Team Activity on Coral Hub shows a name and not a numbered "Operator".

const apUser = "hub-user-0a0e0000"

func (e *wsCollabEnv) hubReq(method, path string) *http.Request {
	req := asPerson(httptest.NewRequest(method, path, nil))
	req.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	req.Header.Set(tunnel.HubUserHeader, apUser)
	return req.WithContext(cloud.WithVia(req.Context(), cloud.Via{LinkID: wsCollabLink, HubUser: apUser}))
}

func TestActivityRowsCarryTheFourDisplayFieldsAndNothingSensitive(t *testing.T) {
	e := newWSCollabEnv(t)
	ctx := context.Background()
	setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) {
		return map[string]store.CloudLink{wsCollabLink: {LinkID: wsCollabLink, HubOrigin: managedHubOrigin, Label: "Secret Hub Label"}}, nil
	})
	t.Cleanup(func() { setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) { return nil, nil }) })

	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	// a Hub person (named, after they first appear) and the person at this computer (named)
	h.recordWords(e.hubReq("POST", "/api/board/"+csTeam+"/messages"), board.ActMessage, "message", "7", csTeam, "", "hello from the Hub")
	require.NoError(t, e.bs.SetHubPersonName(ctx, wsCollabLink, apUser, "Joe", board.NameSetBySelf))
	require.NoError(t, e.bs.SetHubPersonName(ctx, board.PersonLocal, "", "Chris", board.NameSetHere))
	h.recordWords(asPerson(httptest.NewRequest("POST", "/api/board/"+csTeam+"/messages", nil)), board.ActMessage, "message", "8", csTeam, "", "hello from here")
	h.recordWords(e.hubReq("POST", "/api/board/"+csTeam+"/tasks/3/reply"), board.ActTaskReply, "task", "3", csTeam, "A task", "my reply")
	// a decision on a file: the maker is kept in the who-did-it store under the file's digest
	digest := strings.Repeat("ab", 32)
	hubCtx := board.WithActionVia(ctx, board.ActionVia{LinkID: wsCollabLink, HubUser: apUser})
	require.NoError(t, e.bs.NoteActor(hubCtx, csTeam, board.ActorArtifactDecision, digest, board.ActApprove, "Operator"))
	require.NoError(t, e.bs.RecordActivity(ctx, board.ActivityMeta{Actor: "Operator", Source: "hub"}, board.ActApprove, "file", digest, digest, csTeam))

	rows := e.activityRows(t, "?team="+csTeam)
	require.NotEmpty(t, rows)
	hubKey, err := e.bs.PersonKey(ctx, wsCollabLink, apUser)
	require.NoError(t, err)
	var sawHub, sawLocal, sawDecision int
	for _, r := range rows {
		switch r["person"] {
		case hubKey:
			sawHub++
			assert.Equal(t, "Joe", r["person_name"])
			assert.Equal(t, "Coral Hub", r["person_from"])
			assert.Equal(t, "coral-hub", r["person_kind"])
			assert.EqualValues(t, 1, r["person_n"])
			if r["action"] == board.ActApprove {
				sawDecision++
			}
		case board.PersonLocal:
			sawLocal++
			assert.Equal(t, "Chris", r["person_name"])
			assert.Equal(t, "this computer", r["person_from"])
			assert.Equal(t, "local", r["person_kind"])
			assert.NotContains(t, r, "person_n")
		default:
			assert.NotContains(t, r, "person_name", "a row with no person has no display fields")
			assert.NotContains(t, r, "person_from")
		}
	}
	assert.Equal(t, 3, sawHub)
	assert.Equal(t, 1, sawDecision, "the file decision carries the fields too")
	assert.Equal(t, 1, sawLocal)

	// nothing sensitive is anywhere in the answer
	raw, _ := json.Marshal(rows)
	for _, leak := range []string{wsCollabLink, apUser, "Secret Hub Label", "hub_user", "email", "stamp"} {
		assert.NotContains(t, string(raw), leak)
	}
	// and no field beyond the four
	for _, r := range rows {
		for k := range r {
			if strings.HasPrefix(k, "person") {
				assert.Contains(t, []string{"person", "person_name", "person_from", "person_kind", "person_n"}, k)
			}
		}
	}
}

func TestActivityDisplayFieldsLeaveAPersonWhoseLinkIsGoneWithNone(t *testing.T) {
	e := newWSCollabEnv(t)
	setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) { return nil, nil })
	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	h.recordWords(e.hubReq("POST", "/api/board/"+csTeam+"/messages"), board.ActMessage, "message", "7", csTeam, "", "hi")
	rows := e.activityRows(t, "?team="+csTeam)
	require.Len(t, rows, 1)
	assert.NotEmpty(t, rows[0]["person"])
	for _, k := range []string{"person_name", "person_from", "person_kind", "person_n"} {
		assert.NotContains(t, rows[0], k)
	}
}

func TestActivityReadStaysOwnerOnlyForAHubViewerAndGuest(t *testing.T) {
	e := newWSCollabEnv(t)
	h := NewBoardHandler(e.bs)
	t.Cleanup(h.WaitBackground)
	h.recordWords(e.hubReq("POST", "/api/board/"+csTeam+"/messages"), board.ActMessage, "message", "7", csTeam, "", "secret words")
	for _, role := range []string{"viewer", "guest"} {
		vr := httptest.NewRequest("GET", "/api/activity?team="+csTeam, nil)
		vr.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		vr.Header.Set(tunnel.HubUserHeader, "hub-user-90e57000")
		vr.Header.Set(tunnel.HubRoleHeader, role)
		w := httptest.NewRecorder()
		h.ListActivity(w, vr.WithContext(context.WithValue(vr.Context(), callerKindKey{}, callerHub)))
		assert.Equal(t, 403, w.Code, role+": "+w.Body.String())
		assert.NotContains(t, w.Body.String(), "person")
		assert.NotContains(t, w.Body.String(), "secret words")
	}
}
