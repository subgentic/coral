package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// operatorDecisionCredentials is deliberately narrower than authorization or
// humanInputCaller. Agents share the OS user's CLI signing key; a signature,
// API key or browser-looking headers are NOT evidence of the person's input.
func operatorDecisionCredentials(r *http.Request) bool {
	kind, _ := r.Context().Value(callerKindKey{}).(string)
	if r.Header.Get(store.SessionTokenHeader) != "" || r.Header.Get(cliauth.CLIAuthHeader) != "" || r.Header.Get("X-API-Key") != "" || r.URL.Query().Get("api_key") != "" || (kind != callerHubOwner && strings.HasPrefix(strings.ToLower(r.Header.Get("Authorization")), "bearer ")) {
		return false
	}
	if o, ok := VerifiedSession(r.Context()); ok && o != nil {
		return false
	}
	if callerActor(r).Kind == ActorToken {
		return false
	}
	return true
}

func operatorDecisionProvenance(r *http.Request) string {
	if !operatorDecisionCredentials(r) {
		return ""
	}
	kind, _ := r.Context().Value(callerKindKey{}).(string)
	switch kind {
	case callerDashCookie:
		return "dashboard_session"
	case callerHubOwner:
		// Only identity middleware can produce this kind after verifying the
		// owner signature. The bearer alone remains automation.
		if tunnel.IsOwnerRoute(r.Method, r.URL.Path) && !routekit.MachineIsTeam(r.Context(), routekit.HubOwnerRecord) {
			return "hub_owner"
		}
	case callerHub:
		// Use the existing owner policy, never the ability to post as Operator.
		// A signed self-hosted stamp is classified by identity middleware; a
		// connector owner must also carry the connector's authentic stamp.
		if !tunnel.IsOwnerRoute(r.Method, r.URL.Path) || (kind == callerHub && !cloud.TunneledAuthentic(r)) {
			return ""
		}
		id := hubOwnerRequest(r)
		if id.Collab {
			return "hub_collaborator:" + id.HubUserID // a server collaborator is not the Operator: verified_operator stays false (#28585)
		}
		if id.Owner && !id.Team && !routekit.MachineIsTeam(r.Context(), routekit.HubOwnerRecord) {
			return "hub_owner"
		}
	case callerDashNoCookie:
		return "local_unauthenticated"
	case callerCLISigned:
		return "operator_cli_unverified"
	}
	return ""
}

// Only this dashboard answer action enables typed-answer provenance. Generic
// board posts never do, even when they name Operator or quote an answer.
type dashboardAnswerKey struct{}
type answerSubmissionKey struct{}

func (h *BoardHandler) AnswerOperatorAsk(w http.ResponseWriter, r *http.Request) {
	if !operatorDecisionCredentials(r) {
		writeError(w, http.StatusForbidden, "owner_only", "only the dashboard answer action can verify an Operator answer")
		return
	}
	if !buttonClickCaller(w, r) {
		return
	}
	id, err := strconv.ParseInt(urlParam(r, "messageID"), 10, 64)
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid question id")
		return
	}
	var body struct {
		Content      string `json:"content"`
		SubmissionID string `json:"submission_id"`
	}
	if err = decodeJSONLimit(r, &body, 1<<20); err != nil {
		errBadRequest(w, "content required")
		return
	}
	if body.SubmissionID != "" && !board.ValidSubmissionID(body.SubmissionID) {
		errBadRequest(w, "submission_id is 1 to 64 letters, digits, - or _")
		return
	}
	data, _ := json.Marshal(postMessageBody{SubscriberID: board.OperatorName, As: board.OperatorName, Content: body.Content, ReplyTo: id})
	r = r.Clone(context.WithValue(r.Context(), dashboardAnswerKey{}, true))
	if body.SubmissionID != "" { // the caller is the server's own reading of who is answering, never a field; the text binds the id to this answer
		if caller := operatorDecisionProvenance(r); caller != "" {
			r = r.Clone(context.WithValue(r.Context(), answerSubmissionKey{}, board.AskSubmissionRef{ID: body.SubmissionID, Caller: caller, Content: body.Content}))
		}
	}
	r.Body = io.NopCloser(bytes.NewReader(data))
	h.PostMessage(w, r)
}
