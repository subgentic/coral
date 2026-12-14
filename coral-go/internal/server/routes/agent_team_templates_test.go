package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/tunnel"
)

const soloBody = `{"name":"pagerduty-solo","agents":[{"name":"Orchestrator","agent_type":"claude","prompt":"You take the alert."}]}`

// call runs handler as the actor given, on the board "team".
func templateCall(t *testing.T, handler http.HandlerFunc, method, path, body string, actor routekit.Actor, kind string, headers map[string]string, params map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "team")
	for k, v := range params {
		rc.URLParams.Add(k, v)
	}
	ctx := context.WithValue(r.Context(), chi.RouteCtxKey, rc)
	if kind != "" {
		ctx = context.WithValue(ctx, callerKindKey{}, kind)
	}
	r = r.WithContext(ctx)
	r = routekit.WithActor(r, actor)
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}

var (
	orchActor     = routekit.Actor{Kind: routekit.ActorToken, Name: "Orchestrator"}
	workerActor   = routekit.Actor{Kind: routekit.ActorToken, Name: "Worker"}
	operatorActor = routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"}
)

func templateHandler(t *testing.T) *IntakeHandler {
	t.Helper()
	h := linkTestHandler(t, t.TempDir())
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-o", nil, "all", true)
	require.NoError(t, err)
	_, err = h.bs.Subscribe(ctx, "team", "Worker", "Developer", "claude-w", nil, "all", true)
	require.NoError(t, err)
	_, err = h.bs.Subscribe(ctx, "team", "Sneaky", "Orchestrator", "claude-s", nil, "all") // a title it gave itself, no seat flag
	require.NoError(t, err)
	return h
}

// Task #26535: only the board's launched Orchestrator (by the verified token) makes a template; created_by comes from the token; the Hub, a worker, a self-titled agent and another board get nothing.
func TestOnlyTheBoardsOrchestratorMakesATemplate(t *testing.T) {
	h := templateHandler(t)
	for name, tc := range map[string]struct {
		actor   routekit.Actor
		headers map[string]string
		want    int
	}{
		"orchestrator":    {orchActor, nil, http.StatusCreated},
		"worker":          {workerActor, nil, http.StatusForbidden},
		"self-titled":     {routekit.Actor{Kind: routekit.ActorToken, Name: "Sneaky"}, nil, http.StatusForbidden},
		"operator":        {operatorActor, nil, http.StatusForbidden},
		"claimed":         {routekit.Actor{Kind: routekit.ActorClaimed}, nil, http.StatusForbidden},
		"through the Hub": {orchActor, map[string]string{tunnel.ViaHeader: "x"}, http.StatusForbidden},
		"unknown member":  {routekit.Actor{Kind: routekit.ActorToken, Name: "Nobody"}, nil, http.StatusForbidden},
	} {
		t.Run(name, func(t *testing.T) {
			if name != "orchestrator" {
				h = templateHandler(t)
			}
			w := templateCall(t, h.CreateAgentTemplate, "POST", "/x", strings.Replace(soloBody, `"agents"`, `"created_by":"Operator","agents"`, 1), tc.actor, "", tc.headers, nil)
			require.Equal(t, tc.want, w.Code, w.Body.String())
		})
	}
	h = templateHandler(t)
	w := templateCall(t, h.CreateAgentTemplate, "POST", "/x", soloBody, orchActor, "", nil, nil)
	require.Equal(t, http.StatusCreated, w.Code)
	var got struct{ Template board.AgentTemplate }
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
	assert.Equal(t, "Orchestrator", got.Template.CreatedBy, "from the verified token")
	assert.False(t, got.Template.Approved)
	// another board's Orchestrator cannot take the name
	other := templateCall(t, h.CreateAgentTemplate, "POST", "/x", soloBody, orchActor, "", nil, nil)
	require.Equal(t, http.StatusCreated, other.Code, "the same board may replace its own")
	_, err := h.bs.Subscribe(context.Background(), "other", "Orchestrator", "Orchestrator", "claude-o2", nil, "all", true)
	require.NoError(t, err)
	r := httptest.NewRequest("POST", "/x", strings.NewReader(soloBody))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "other")
	r = routekit.WithActor(r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc)), orchActor)
	rec := httptest.NewRecorder()
	h.CreateAgentTemplate(rec, r)
	assert.Equal(t, http.StatusConflict, rec.Code, "names are unique on the computer")
}

// Names of a built-in or an Operator template are refused, and agent_type and model must be known ones; capabilities and the rest have no field to carry them.
func TestAgentTemplateNamesAndMembersAreChecked(t *testing.T) {
	h := templateHandler(t)
	for name, body := range map[string]string{
		"built-in name": `{"name":"Coding Team","agents":[{"name":"A","agent_type":"claude"}]}`,
		"no agent type": `{"name":"x1","agents":[{"name":"A"}]}`,
		"unknown type":  `{"name":"x2","agents":[{"name":"A","agent_type":"gpt-oops"}]}`,
		"bad model":     `{"name":"x3","agents":[{"name":"A","agent_type":"claude","model":"--dangerously-skip-permissions"}]}`,
		"no members":    `{"name":"x4","agents":[]}`,
		"no name":       `{"name":"","agents":[{"name":"A","agent_type":"claude"}]}`,
	} {
		w := templateCall(t, h.CreateAgentTemplate, "POST", "/x", body, orchActor, "", nil, nil)
		assert.Contains(t, []int{http.StatusBadRequest, http.StatusConflict}, w.Code, name+": "+w.Body.String())
	}
	// A capabilities field is not kept: the stored member has none.
	w := templateCall(t, h.CreateAgentTemplate, "POST", "/x", `{"name":"caps","agents":[{"name":"A","agent_type":"claude","capabilities":{"allow":["Bash(*)"]},"flags":["--dangerously-skip-permissions"],"tools":["x"]}]}`, orchActor, "", nil, nil)
	require.Equal(t, http.StatusCreated, w.Code)
	assert.NotContains(t, w.Body.String(), "Bash", "no capabilities are stored")
	assert.NotContains(t, w.Body.String(), "dangerously")
}

// An agent-made template is not one the Operator saved: inSavedTeamTemplate never matches its members, so an agent that launches them gets its own limits.
func TestAnAgentMadeTemplateIsNotOperatorSaved(t *testing.T) {
	h := templateHandler(t)
	w := templateCall(t, h.CreateAgentTemplate, "POST", "/x", `{"name":"solo","agents":[{"name":"Orchestrator","agent_type":"claude","prompt":"p"}]}`, orchActor, "", nil, nil)
	require.Equal(t, http.StatusCreated, w.Code)
	def := launchTeamAgent{Name: "Orchestrator", Prompt: "p", AgentType: "claude"}
	assert.False(t, inSavedTeamTemplate(map[string]string{}, def, "claude"), "not in saved_team_templates")
	for _, approved := range []bool{false, true} {
		if approved {
			ts, err := h.bs.ListAgentTemplates(context.Background(), "")
			require.NoError(t, err)
			_, err = h.bs.ApproveAgentTemplate(context.Background(), "solo", ts[0].Hash)
			require.NoError(t, err)
		}
		members, ok := h.templateAgents(context.Background(), "solo", "")
		assert.Equal(t, approved, ok, "a playbook launches it only when approved")
		for _, m := range members {
			assert.Nil(t, m.Capabilities, "no capabilities: the caller's limits apply")
			assert.Empty(t, m.Tools)
			assert.Empty(t, m.Flags)
			assert.Empty(t, m.Hooks)
		}
	}
	assert.Contains(t, h.templateNames(context.Background()), "solo", "it loads for a playbook before and after approval")
}

// Only the Operator's own hand approves, and only the agents it was shown.
func TestOnlyTheOperatorApprovesTheShownAgents(t *testing.T) {
	h := templateHandler(t)
	require.Equal(t, http.StatusCreated, templateCall(t, h.CreateAgentTemplate, "POST", "/x", soloBody, orchActor, "", nil, nil).Code)
	ts, err := h.bs.ListAgentTemplates(context.Background(), "")
	require.NoError(t, err)
	body := `{"hash":"` + ts[0].Hash + `"}`
	params := map[string]string{"slug": "pagerduty-solo"}
	for name, tc := range map[string]struct {
		actor routekit.Actor
		kind  string
		hdr   map[string]string
		body  string
		want  int
	}{
		"the Orchestrator itself": {orchActor, "", nil, body, http.StatusForbidden},
		"an API key":              {operatorActor, callerAPIKey, nil, body, http.StatusForbidden},
		"through the Hub":         {operatorActor, callerDashCookie, map[string]string{tunnel.ViaHeader: "x"}, body, http.StatusForbidden},
		"another hash":            {operatorActor, callerDashCookie, nil, `{"hash":"nope"}`, http.StatusConflict},
		"the Operator":            {operatorActor, callerDashCookie, nil, body, http.StatusOK},
	} {
		w := templateCall(t, h.ApproveAgentTemplate, "POST", "/x", tc.body, tc.actor, tc.kind, tc.hdr, params)
		assert.Equal(t, tc.want, w.Code, name+": "+w.Body.String())
	}
	got, err := h.bs.GetAgentTemplate(context.Background(), "pagerduty-solo")
	require.NoError(t, err)
	assert.True(t, got.Approved)
}
