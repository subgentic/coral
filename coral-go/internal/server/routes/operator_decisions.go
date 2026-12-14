package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// operatorDecisionProvenance is deliberately narrower than authorization or
// humanInputCaller. Agents share the OS user's CLI signing key; a signature,
// API key or browser-looking headers are NOT evidence of the person's input.
func operatorDecisionProvenance(r *http.Request) string {
	if r.Header.Get(store.SessionTokenHeader) != "" || r.Header.Get(cliauth.CLIAuthHeader) != "" || r.Header.Get("X-API-Key") != "" || r.URL.Query().Get("api_key") != "" || strings.HasPrefix(strings.ToLower(r.Header.Get("Authorization")), "bearer ") {
		return ""
	}
	if o, ok := VerifiedSession(r.Context()); ok && o != nil {
		return ""
	}
	if callerActor(r).Kind == ActorToken {
		return ""
	}
	kind, _ := r.Context().Value(callerKindKey{}).(string)
	switch kind {
	case callerDashCookie:
		return "dashboard_session"
	case callerHubOwner:
		return "hub_owner"
	case callerHub:
		if cloud.TunneledAuthentic(r) && callerActor(r).Name == board.OperatorName && hubOperatorUser(r) != "" {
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

func (h *BoardHandler) AnswerOperatorAsk(w http.ResponseWriter, r *http.Request) {
	if operatorDecisionProvenance(r) == "" || !buttonClickCaller(w, r) {
		if operatorDecisionProvenance(r) == "" {
			writeError(w, http.StatusForbidden, "owner_only", "only the dashboard answer action can verify an Operator answer")
		}
		return
	}
	id, err := strconv.ParseInt(urlParam(r, "messageID"), 10, 64)
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid question id")
		return
	}
	var body struct {
		Content string `json:"content"`
	}
	if err = json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		errBadRequest(w, "content required")
		return
	}
	data, _ := json.Marshal(postMessageBody{SubscriberID: board.OperatorName, As: board.OperatorName, Content: body.Content, ReplyTo: id})
	r = r.Clone(context.WithValue(r.Context(), dashboardAnswerKey{}, true))
	r.Body = io.NopCloser(bytes.NewReader(data))
	h.PostMessage(w, r)
}
