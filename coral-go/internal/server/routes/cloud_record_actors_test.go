package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #25390: exercise the handler's stamp gate, not just the tunnel route allowlist.
func recordActorsRig(t *testing.T) *peopleRig {
	t.Helper()
	p := newPeopleRig(t)
	p.r.Get("/api/record-actors", p.h.RecordActors)
	return p
}

func TestRecordActorsHubViewerGetsOpaqueKeysAndTimes(t *testing.T) {
	p := recordActorsRig(t)
	ctx := board.WithActionVia(context.Background(), board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000a"})
	_, person, err := p.bs.NoteInputActor(ctx, "session-a", "Operator", "private input")
	require.NoError(t, err)
	require.NotEmpty(t, person)
	require.NoError(t, p.bs.NoteActor(ctx, "team", board.ActorArtifactDecision, "digest-a", "approved", "Operator"))
	for _, query := range []string{"kind=terminal_input&ref=session-a", "kind=artifact_decision&ref=digest-a&board=team"} {
		t.Run(query, func(t *testing.T) {
			path := "/api/record-actors?" + query
			code, local := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, path, nil)))
			require.Equal(t, http.StatusOK, code)
			localRows := local["actors"].([]any)
			require.Len(t, localRows, 1)
			require.NotEmpty(t, localRows[0].(map[string]any)["at"], "fixture really contains a timestamp")
			code, out := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, path, nil), selfLink, "hub-user-0000000a"))
			require.Equal(t, http.StatusOK, code)
			rows := out["actors"].([]any)
			require.Len(t, rows, 1)
			row := rows[0].(map[string]any)
			require.Equal(t, person, row["person"])
			require.Equal(t, localRows[0].(map[string]any)["at"], row["at"], "a Hub viewer sees when (task #25443)")
			if strings.Contains(query, "terminal_input") {
				require.Len(t, row, 4, "only kind, ref, at and opaque person: what was typed is never in a Hub reply (task #29454)")
				require.NotContains(t, row, "detail")
			} else {
				require.Len(t, row, 5, "only kind, ref, detail, at and opaque person")
			}
			if strings.Contains(query, "terminal_input") {
				require.Equal(t, []any{person}, out["people"])
			}
			raw, err := json.Marshal(out)
			require.NoError(t, err)
			for _, never := range []string{"lnk-", "hub-user-", "private input"} {
				require.NotContains(t, string(raw), never)
			}
		})
	}
}

func TestRecordActorsRefusesUntrustedHubAndAgentRequests(t *testing.T) {
	p := recordActorsRig(t)
	const path = "/api/record-actors?kind=terminal_input&ref=session-a"
	cases := map[string]func() *http.Request{
		"unstamped": func() *http.Request {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
			return r
		},
		"forged secret": func() *http.Request {
			r := peopleStamped(httptest.NewRequest(http.MethodGet, path, nil), selfLink, "hub-user-0000000a")
			r.Header.Set(tunnel.ViaHeader, "forged")
			return r
		},
		"removed link": func() *http.Request {
			return peopleStamped(httptest.NewRequest(http.MethodGet, path, nil), "lnk-00000009", "hub-user-0000000a")
		},
		"agent token": func() *http.Request {
			r := dashboardRequest(httptest.NewRequest(http.MethodGet, path, nil))
			r.Header.Set("Authorization", "Bearer agent-token")
			return r
		},
	}
	for name, request := range cases {
		t.Run(name, func(t *testing.T) {
			code, out := p.do(t, request())
			require.Equal(t, http.StatusForbidden, code)
			require.NotContains(t, out, "actors")
			require.NotContains(t, out, "people")
		})
	}
}

func TestRecordActorsHubViewerQueryBounds(t *testing.T) {
	p := recordActorsRig(t)
	for _, q := range []url.Values{
		{"kind": {"task_edit"}, "ref": {"1"}},
		{"kind": {"task_verdict"}, "ref": {"1"}},
		{"kind": {"made_up"}, "ref": {"1"}},
		{"kind": {"terminal_input"}, "ref": {strings.Repeat("x", 201)}},
		{"kind": {"terminal_input"}, "ref": {""}},
		{"kind": {"artifact_decision"}, "ref": {"digest"}},
	} {
		t.Run(q.Encode(), func(t *testing.T) {
			code, _ := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/record-actors?"+q.Encode(), nil), selfLink, "hub-user-0000000a"))
			require.Equal(t, http.StatusBadRequest, code)
		})
	}
	code, _ := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/record-actors?kind=terminal_input&ref="+strings.Repeat("x", 200), nil), selfLink, "hub-user-0000000a"))
	require.Equal(t, http.StatusOK, code, "200 characters is allowed")
}

// Task #25443: the several-refs read (refs=a,b, task #25368) answers a stamped Hub viewer as the single ref does: opaque keys and times, never the stamp or a link id.
func TestRecordActorsHubViewerGetsKeysAndTimesForSeveralRefs(t *testing.T) {
	p := recordActorsRig(t)
	ctx := board.WithActionVia(context.Background(), board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000a"})
	v1, v2 := strings.Repeat("1", 64), strings.Repeat("2", 64)
	require.NoError(t, p.bs.NoteActor(ctx, "team", board.ActorArtifactVersion, v1, "", "Operator"))
	require.NoError(t, p.bs.NoteActor(ctx, "team", board.ActorArtifactVersion, v2, "", "Operator"))
	path := "/api/record-actors?kind=artifact_version&board=team&refs=" + v1 + "," + v2
	code, local := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, path, nil)))
	require.Equal(t, http.StatusOK, code)
	at := local["by_ref"].(map[string]any)[v1].([]any)[0].(map[string]any)["at"]
	require.NotEmpty(t, at, "fixture really contains a timestamp")
	code, out := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, path, nil), selfLink, "hub-user-0000000a"))
	require.Equal(t, http.StatusOK, code)
	byRef := out["by_ref"].(map[string]any)
	require.Len(t, byRef, 2)
	for _, ref := range []string{v1, v2} {
		rows := byRef[ref].([]any)
		require.Len(t, rows, 1)
		row := rows[0].(map[string]any)
		require.NotEmpty(t, row["person"])
		require.NotEmpty(t, row["at"], "a Hub viewer sees when (task #25443)")
		for k := range row {
			require.Contains(t, []string{"kind", "ref", "detail", "at", "person"}, k, "only kind, ref, detail, at and opaque person")
		}
	}
	require.Equal(t, at, byRef[v1].([]any)[0].(map[string]any)["at"])
	raw, err := json.Marshal(out)
	require.NoError(t, err)
	for _, never := range []string{"lnk-", "hub-user-"} {
		require.NotContains(t, string(raw), never)
	}
}
