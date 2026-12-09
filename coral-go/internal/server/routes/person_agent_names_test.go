package routes

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #25376: an agent made after a person picked a name may not go by it, nor by a look-alike: a join (as the member or its role), a launch (on a team or none) and a rename are refused with 409 person_name,
// and the reason names the name asked for, never the person's stored one. An agent that already had the name keeps it (a re-join), and other names pass.
func TestAgentCannotTakeAPersonsName(t *testing.T) {
	ctx := context.Background()
	server, bh := setupBoardTestServer(t)
	_, err := bh.bs.Subscribe(ctx, "p", "Sam", "Developer", "", nil, "") // an agent that had the name before a person took it
	require.NoError(t, err)
	require.NoError(t, bh.bs.SetHubPersonName(ctx, "lnk-00000001", "hub-user-0000000a", "Maya Chen", board.NameSetBySelf))
	require.NoError(t, bh.bs.SetHubPersonName(ctx, board.PersonLocal, "", "Sam", board.NameSetBySelf))

	refused := func(t *testing.T, code int, body, asked string) {
		t.Helper()
		assert.Equal(t, http.StatusConflict, code, body)
		var got struct{ Code, Error string }
		require.NoError(t, json.Unmarshal([]byte(body), &got), body)
		assert.Equal(t, "person_name", got.Code, body)
		assert.Equal(t, board.PersonNameRefusal(asked), got.Error)
		if asked != "Maya Chen" {
			assert.NotContains(t, got.Error, `"Maya Chen"`, "the person's stored name is not shown")
		}
	}
	join := func(body map[string]string) (int, string) {
		resp := postJSON(t, server.URL+"/api/board/p/subscribe", body)
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	for _, c := range []struct{ id, role, asked string }{
		{"Maya Chen", "Developer", "Maya Chen"},
		{"maya  chen", "Developer", "maya  chen"},
		{"Mаya Chеn", "Developer", "Mаya Chеn"}, // Cyrillic a and e
		{"Dev", "Maya Chen", "Maya Chen"},       // as the role
		{"Dev", "MAYA CHÉN", "MAYA CHÉN"},
	} {
		code, body := join(map[string]string{"subscriber_id": c.id, "job_title": c.role})
		refused(t, code, body, c.asked)
	}
	code, body := join(map[string]string{"subscriber_id": "Sam", "job_title": "Developer"})
	assert.Equal(t, http.StatusOK, code, "an agent that had the name keeps it: "+body)
	code, body = join(map[string]string{"subscriber_id": "Dev", "job_title": "Developer"})
	assert.Equal(t, http.StatusOK, code, body)
	subs, err := bh.bs.ListSubscribers(ctx, "p")
	require.NoError(t, err)
	var names []string
	for _, s := range subs {
		names = append(names, s.SubscriberID+"/"+s.JobTitle)
	}
	assert.ElementsMatch(t, []string{"Sam/Developer", "Dev/Developer"}, names, "nobody joined under a person's name")

	h := reservedNamesFixture(t)
	require.NoError(t, h.bs.SetHubPersonName(ctx, "lnk-00000001", "hub-user-0000000a", "Maya Chen", board.NameSetBySelf))
	dir := filepath.ToSlash(t.TempDir())
	for _, c := range []struct{ launch, asked string }{
		{`{"agent_type":"claude","working_dir":"` + dir + `","display_name":"Maya Chen","board_name":"crew"}`, "Maya Chen"},
		{`{"agent_type":"claude","working_dir":"` + dir + `","display_name":"Maya Chеn"}`, "Maya Chеn"}, // no team at all
	} {
		rec := httptest.NewRecorder()
		h.Launch(rec, withActor(httptest.NewRequest(http.MethodPost, "/api/sessions/launch", strings.NewReader(c.launch)), Actor{Kind: ActorOperator, Name: "Operator"}))
		refused(t, rec.Code, rec.Body.String(), c.asked)
	}
	rec := httptest.NewRecorder()
	h.SetDisplayName(rec, withActor(httptest.NewRequest(http.MethodPut, "/api/sessions/live/x/display-name", strings.NewReader(`{"session_id":"abc","display_name":"maya chen"}`)), Actor{Kind: ActorOperator, Name: "Operator"}))
	refused(t, rec.Code, rec.Body.String(), "maya chen")
}
