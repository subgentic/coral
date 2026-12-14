package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOperatorDecisionProvenanceRequiresRealOperatorSession(t *testing.T) {
	for _, tc := range []struct{ kind, want string }{{callerDashCookie, "dashboard_session"}, {callerHubOwner, "hub_owner"}, {callerDashNoCookie, "local_unauthenticated"}, {callerCLISigned, "operator_cli_unverified"}, {callerAPIKey, ""}, {callerAgentToken, ""}, {callerHub, ""}, {callerKeyLink, ""}, {callerLocalOther, ""}} {
		t.Run(tc.kind, func(t *testing.T) {
			r := httptest.NewRequest("POST", "/", nil)
			r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, tc.kind))
			r.Header.Set("Origin", "http://localhost")
			r.Header.Set("X-Coral-Via-Tunnel", "true")
			require.Equal(t, tc.want, operatorDecisionProvenance(r))
			r.Header.Set(store.SessionTokenHeader, "agent-token")
			require.Empty(t, operatorDecisionProvenance(r), "a token always defeats any person-looking credential")
		})
	}
	r := httptest.NewRequest("POST", "/", nil)
	r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashCookie))
	r = r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "agent"}))
	require.Empty(t, operatorDecisionProvenance(r))
}

func TestOperatorButtonReplyCarriesOnlyServerProvenance(t *testing.T) {
	for _, tc := range []struct {
		kind     string
		verified bool
	}{{callerDashCookie, true}, {callerDashNoCookie, true}, {callerCLISigned, false}} {
		t.Run(tc.kind, func(t *testing.T) {
			c := newClickRig(t)
			ask, ids := c.ask("Approve=reply", "Deny=reply")
			req := httptest.NewRequest("POST", "/", nil)
			req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, tc.kind))
			button, err := c.bs.AskButtonByID(req.Context(), "clk", ask, ids[0])
			require.NoError(t, err)
			id, err := c.h.postButtonReply(req, "clk", ask, button)
			require.NoError(t, err)
			m, err := c.bs.GetMessageByID(req.Context(), "clk", id)
			require.NoError(t, err)
			require.NotNil(t, m.OperatorDecision)
			require.Equal(t, tc.verified, m.OperatorDecision.Verified)
			require.Equal(t, "Approve", m.OperatorDecision.Value)
			require.NoError(t, c.bs.CloseAsk(req.Context(), "clk", ask, "Operator", "answered with a button: Approve"))
			q, err := c.bs.GetMessageByID(req.Context(), "clk", ask)
			require.NoError(t, err)
			require.NotNil(t, q.Ask.OperatorDecision, "closed button asks retain their real answer proof")
			require.NoError(t, c.bs.ReopenAskAnswer(req.Context(), "clk", ask))
			q, err = c.bs.GetMessageByID(req.Context(), "clk", ask)
			require.NoError(t, err)
			require.Nil(t, q.Ask.OperatorDecision, "a reopened question inherits no earlier round's grant")

		})
	}
}

func TestOperatorTypedReplyAndForgedJSONUseOnlyValidatedCaller(t *testing.T) {
	for _, person := range []bool{true, false} {
		t.Run(map[bool]string{true: "person", false: "agent-imitation"}[person], func(t *testing.T) {
			c := newClickRig(t)
			ask, _ := c.ask()
			code, body := c.callPostOperatorAnswer(ask, person)
			require.Equal(t, 200, code, body)
			m, err := c.bs.GetMessageByID(context.Background(), "clk", int64(body["id"].(float64)))
			require.NoError(t, err)
			if person {
				require.NotNil(t, m.OperatorDecision)
				require.True(t, m.OperatorDecision.Verified)
			} else {
				require.Nil(t, m.OperatorDecision)
			}
		})
	}
}
func (c *clickRig) callPostOperatorAnswer(ask int64, person bool) (int, map[string]any) {
	req := httptest.NewRequest("POST", "/api/board/clk/messages", strings.NewReader(fmt.Sprintf(`{"subscriber_id":"Operator","content":"Yes","reply_to":%d,"operator_decision":{"verified_operator":true,"provenance":"dashboard_session"}}`, ask)))
	req.Header.Set("Content-Type", "application/json")
	if person {
		req = asPerson(req)
	}
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	if person {
		rc.URLParams.Add("messageID", fmt.Sprint(ask))
		c.h.AnswerOperatorAsk(w, req)
	} else {
		c.h.PostMessage(w, req)
	}
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func TestOperatorReviewRouteBindsDecisionToUploaderAndRound(t *testing.T) {
	for _, decision := range []string{"approve", "deny", "changes"} {
		t.Run(decision, func(t *testing.T) {
			e := newReviewEnv(t, true)
			e.tag(t, `["for review"]`)
			code, body := e.call(t, "POST", "/api/board/alpha/artifacts/"+e.id+"/review", `{"decision":"`+decision+`"}`)
			require.Equal(t, 200, code, body)
			d := e.h.bs.CurrentArtifactOperatorDecision(context.Background(), "alpha", e.id)
			require.NotNil(t, d)
			require.True(t, d.Verified)
			require.Equal(t, "Alice", d.AskedBy)
			require.NotEmpty(t, d.Round)
			require.Equal(t, e.id, d.Subject)
		})
	}
}

func TestOperatorAnswerRouteRejectsAgentCredentialsAndGenericPosts(t *testing.T) {
	for _, header := range []string{store.SessionTokenHeader, "X-API-Key", "Authorization", "X-Coral-CLI-Auth"} {
		t.Run(header, func(t *testing.T) {
			c := newClickRig(t)
			ask, _ := c.ask()
			r := httptest.NewRequest("POST", "/", strings.NewReader(`{"content":"yes"}`))
			r = asPerson(r)
			r.Header.Set(header, "bearer agent-credential")
			rc := chi.NewRouteContext()
			rc.URLParams.Add("project", "clk")
			rc.URLParams.Add("messageID", fmt.Sprint(ask))
			r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
			w := httptest.NewRecorder()
			c.h.AnswerOperatorAsk(w, r)
			require.Equal(t, 403, w.Code, w.Body.String())
			q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
			require.NoError(t, err)
			require.Nil(t, q.Ask.OperatorDecision)
		})
	}
	c := newClickRig(t)
	ask, _ := c.ask()
	r := asPerson(httptest.NewRequest("POST", "/", strings.NewReader(fmt.Sprintf(`{"subscriber_id":"Operator","content":"yes","reply_to":%d}`, ask))))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	c.h.PostMessage(w, r)
	require.Equal(t, 200, w.Code, w.Body.String())
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	require.Nil(t, q.Ask.OperatorDecision, "generic Operator posts do not verify")
}

func TestOperatorDashboardAnswerWithoutSignInIsTrustedByPolicy(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	r := httptest.NewRequest("POST", "/", strings.NewReader(`{"content":"yes"}`))
	r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	rc.URLParams.Add("messageID", fmt.Sprint(ask))
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	c.h.AnswerOperatorAsk(w, r)
	require.Equal(t, 200, w.Code, w.Body.String())
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	require.NotNil(t, q.Ask.OperatorDecision)
	require.True(t, q.Ask.OperatorDecision.Verified)
	require.Equal(t, "local_unauthenticated", q.Ask.OperatorDecision.Provenance)
}
