package routes

import (
	"context"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/httputil"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/ptymanager"
)

// Task #30181 (goal #533, design #30174): scoped, single-use authorization requests.
//
//	POST /api/board/{project}/auth-requests               the worker's own token: {action, destination, items[{sha256,name,size}], summary?, ttl_s?, valid_s?} -> the request and its ask
//	GET  /api/board/{project}/auth-requests[?state=]      the Operator (or a server collaborator through the owner route): the team's requests, newest first
//	GET  /api/board/{project}/auth-requests/{id}          the person (full), the worker that made it (its own decision, no ids), the board's Orchestrator (status only)
//	POST /api/board/{project}/auth-requests/{id}/decide   the person: {decision: approve|deny, scope_digest}: written from the authenticated session only, never from chat text
//	POST /api/board/{project}/auth-requests/{id}/consume  the worker's own token: {action, destination, item_sha256, scope_digest?, consume_id?}: one item, once
//	POST /api/board/{project}/auth-requests/{id}/withdraw the worker's own token: takes the request back
//
// Security M1: consume is the worker's own report; the tool-level permission check of the agent's provider stays the only enforcement, and nothing here touches it.
// Security M2: create, consume and withdraw are agent routes. They are in no Hub allowlist (a request that came through the tunnel is refused here too). Only decide and the read routes are owner routes.

const authBodyMax = 64 << 10

type authItemIn struct {
	SHA256 string `json:"sha256"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
}

// authWorker is the agent a request is from, by its session token and nothing else (M4): never the body, never a display name. A request that came through Coral Hub, a custom check and a caller with no
// member name on the team are refused.
func authWorker(w http.ResponseWriter, r *http.Request) (name, sessionID string, ok bool) {
	if cloud.Tunneled(r) {
		writeError(w, http.StatusForbidden, "agent_only", "an authorization request is made and used by the agent itself, never through Coral Hub")
		return "", "", false
	}
	a := callerActor(r)
	owner, verified := VerifiedSession(r.Context())
	if a.Kind != ActorToken || a.Name == "" || a.ViaCheck != "" || !verified || owner == nil || owner.SessionID == "" {
		writeError(w, http.StatusForbidden, "agent_only", "only an agent that is a member of this team can use its own authorization requests")
		return "", "", false
	}
	return a.Name, owner.SessionID, true
}

func authID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(urlParam(r, "id"), 10, 64)
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid request id")
		return 0, false
	}
	return id, true
}

// authDestinationHost is the host (or system name) of a normalised destination, for the notice and the Activity row.
func authDestinationHost(d string) string {
	if u, err := url.Parse(d); err == nil && u.Host != "" {
		return u.Host
	}
	return d
}

// authWords is the fixed line that says what a request is, from validated fields only.
func authWords(r *board.AuthRequest) string {
	return fmt.Sprintf("request %d: %s may %s, %d item(s), to %s, scope %s", r.ID, r.Worker, r.Action, len(r.Items), authDestinationHost(r.Destination), r.ScopeDigest[:12])
}

func authErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, board.ErrAuthNotFound):
		errNotFound(w, "no such authorization request")
	case errors.Is(err, board.ErrAuthInvalid):
		errBadRequest(w, err.Error())
	case errors.Is(err, board.ErrAuthTooMany):
		httputil.WriteActionLimit(w, 0, "too_many_auth_requests", err.Error()) // a per-action limit (open requests per worker), marked as one: it clears when a request ends, not at a time
	case errors.Is(err, board.ErrAuthScopeChanged):
		writeError(w, http.StatusConflict, "scope_changed", "the request's scope is not the one that was shown")
	case errors.Is(err, board.ErrAuthExpired):
		writeError(w, http.StatusConflict, "expired", "this request has expired")
	case errors.Is(err, board.ErrAuthNotPending):
		writeError(w, http.StatusConflict, "already_decided", "this request is not waiting for a decision")
	case errors.Is(err, board.ErrAuthClosed):
		writeError(w, http.StatusConflict, "closed", "the question of this request is closed")
	case errors.Is(err, board.ErrAuthNotApproved):
		writeError(w, http.StatusConflict, "not_approved", "this request is not approved")
	case errors.Is(err, board.ErrAuthWrongCaller):
		writeError(w, http.StatusForbidden, "not_your_request", "only the worker that made this request, in its own session, can use it")
	case errors.Is(err, board.ErrAuthScopeMismatch):
		writeError(w, http.StatusConflict, "scope_mismatch", "the action, destination or file is not the one approved; nothing was used")
	case errors.Is(err, board.ErrAuthConsumed):
		writeError(w, http.StatusConflict, "already_consumed", "this item was already used")
	case errors.Is(err, board.ErrAuthNotVerified):
		writeError(w, http.StatusConflict, "not_verified", "the decision is not one of a person with the right to decide")
	default:
		errInternalServer(w, "could not complete the request")
	}
}

// CreateAuthRequest: POST /api/board/{project}/auth-requests.
func (h *BoardHandler) CreateAuthRequest(w http.ResponseWriter, r *http.Request) {
	worker, session, ok := authWorker(w, r)
	if !ok {
		return
	}
	project := urlParam(r, "project")
	var body struct {
		Action      string       `json:"action"`
		Destination string       `json:"destination"`
		Summary     string       `json:"summary"`
		Items       []authItemIn `json:"items"`
		TTLS        int64        `json:"ttl_s"`
		ValidS      int64        `json:"valid_s"`
	}
	if err := decodeJSONLimit(r, &body, authBodyMax); err != nil {
		errBadRequest(w, "a JSON body is required")
		return
	}
	summary := ""
	if body.Summary != "" { // the worker's words are redacted like every text of the record, then cut and cleaned by the store; if the redactor refuses, they are left out
		if red, ok := redactComment(body.Summary); ok {
			summary = red
		}
	}
	in := board.AuthCreate{Board: project, Worker: worker, WorkerSession: session, Action: body.Action, Destination: body.Destination, Summary: summary,
		PendingTTL: time.Duration(body.TTLS) * time.Second, ValidTTL: time.Duration(body.ValidS) * time.Second}
	for _, it := range body.Items {
		in.Items = append(in.Items, board.AuthItem{SHA256: it.SHA256, Name: it.Name, Size: it.Size})
	}
	ctx := r.Context()
	req, err := h.bs.CreateAuthRequest(ctx, in, time.Now())
	if err != nil {
		authErr(w, err)
		return
	}
	// The ask that shows the request in Needs you: fixed words from validated fields; the worker's summary is on the card, labelled as the worker's.
	// No scope in this text (task #30230 finding): a person who may read the board's messages but not the authorization routes (a viewer, a guest) must not learn the action, the host, the count or the digest here; they are on the card.
	content := fmt.Sprintf("Authorization request %d from %s is waiting for the Operator's decision on its card. This text is not the decision.", req.ID, worker)
	msg, err := h.bs.PostMessage(ctx, project, worker, content, nil)
	if err == nil {
		err = h.bs.RecordAsk(ctx, project, msg, []string{board.OperatorName})
	}
	if err == nil {
		err = h.bs.SetAuthRequestMessage(ctx, project, req.ID, msg.ID)
	}
	if err != nil {
		_, _ = h.bs.WithdrawAuthRequest(context.WithoutCancel(ctx), project, worker, req.ID)
		errInternalServer(w, "could not post the question for this request")
		return
	}
	req.MessageID = msg.ID
	writeJSON(w, http.StatusCreated, authWorkerView(req))
}

// authWorkerView is what the worker reads: its own request, the decision as verified fields, no decision id, no collaborator id, no link or stamp.
func authWorkerView(r *board.AuthRequest) map[string]any {
	out := map[string]any{"id": r.ID, "board": r.Board, "message_id": r.MessageID, "worker": r.Worker, "action": r.Action, "destination": r.Destination, "scope_digest": r.ScopeDigest,
		"state": r.State, "created_at": r.CreatedAt, "expires_at": r.ExpiresAt, "valid_until": r.ValidUntil, "pending_ttl_s": r.PendingTTLS, "valid_ttl_s": r.ValidTTLS, "items": r.Items,
		"guarantee": "consume is your own report; Coral records it and refuses a second use, but the tool-level permission check of your agent stays the only enforcement. Only `coral-board auth show` counts as the Operator's decision."}
	if d := r.Decision; d != nil {
		out["decision"] = map[string]any{"verified_operator": d.Verified, "answered_by": d.AnsweredBy, "verified_collaborator": d.VerifiedCollaborator, "provenance": d.Provenance, "value": d.Value, "decided_at": d.At}
	}
	if r.EndedWhy != "" {
		out["ended_why"] = r.EndedWhy
	}
	return out
}

// authPersonView is what the Operator's card reads: the request in full, with the worker's own words labelled as such and the lifetimes plainly when they are not the default.
func authPersonView(r *board.AuthRequest) map[string]any {
	out := authWorkerView(r)
	out["summary"] = r.Summary
	out["summary_by"] = "worker"
	out["non_default_ttl"] = r.NonDefaultTTL()
	if d := r.Decision; d != nil {
		m := out["decision"].(map[string]any)
		m["decided_by"] = d.DecidedBy
	}
	delete(out, "guarantee")
	return out
}

// authReadCaller classifies who reads: "person" (full), "worker" (its own), "orchestrator" (status only), "" (refused, the answer is written).
func (h *BoardHandler) authReadCaller(w http.ResponseWriter, r *http.Request, project string, req *board.AuthRequest) string {
	if a := callerActor(r); a.Kind == ActorToken && !cloud.Tunneled(r) {
		if a.Name != "" && a.ViaCheck == "" {
			if req != nil && a.Name == req.Worker {
				return "worker"
			}
			if ok, _ := h.bs.IsLaunchedOrchestrator(r.Context(), project, a.Name); ok {
				return "orchestrator"
			}
		}
		writeError(w, http.StatusForbidden, "not_your_request", "only the worker that made this request, or the team's Orchestrator, can read it")
		return ""
	}
	if refuseNonOwner(w, r) || refuseUnlessPerson(w, r, "read authorization requests") {
		return ""
	}
	return "person"
}

// ListAuthRequests: GET /api/board/{project}/auth-requests?state=pending|approved|...
func (h *BoardHandler) ListAuthRequests(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if refuseNonOwner(w, r) || refuseUnlessPerson(w, r, "read authorization requests") {
		return
	}
	state := r.URL.Query().Get("state")
	if state != "" {
		switch state {
		case board.AuthPending, board.AuthApproved, board.AuthDenied, board.AuthExpired, board.AuthWithdrawn, board.AuthInvalidated, board.AuthConsumed:
		default:
			errBadRequest(w, "unknown state")
			return
		}
	}
	rows, err := h.bs.ListAuthRequests(r.Context(), project, state, 50, time.Now())
	if err != nil {
		errInternalServer(w, "could not read the requests")
		return
	}
	views := make([]map[string]any, 0, len(rows))
	for i := range rows {
		views = append(views, authPersonView(&rows[i]))
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": views})
}

// GetAuthRequest: GET /api/board/{project}/auth-requests/{id}.
func (h *BoardHandler) GetAuthRequest(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, ok := authID(w, r)
	if !ok {
		return
	}
	req, err := h.bs.GetAuthRequest(r.Context(), project, id, time.Now())
	if err != nil {
		authErr(w, err)
		return
	}
	switch h.authReadCaller(w, r, project, req) {
	case "person":
		writeJSON(w, http.StatusOK, authPersonView(req))
	case "worker":
		writeJSON(w, http.StatusOK, authWorkerView(req))
	case "orchestrator": // status only: no items, no decision
		writeJSON(w, http.StatusOK, map[string]any{"id": req.ID, "worker": req.Worker, "action": req.Action, "destination": req.Destination, "scope_digest": req.ScopeDigest, "state": req.State})
	}
}

// DecideAuthRequest: POST /api/board/{project}/auth-requests/{id}/decide. The decision comes only from an authenticated person (the dashboard session, the Hub owner, or a server collaborator through the owner
// route, D3), never from an agent token, a CLI signature, an API key or a sign-in link, and is bound to the scope digest the person was shown.
func (h *BoardHandler) DecideAuthRequest(w http.ResponseWriter, r *http.Request) {
	if !operatorDecisionCredentials(r) {
		writeError(w, http.StatusForbidden, "owner_only", "only a person can decide an authorization request")
		return
	}
	if !buttonClickCaller(w, r) {
		return
	}
	prov := operatorDecisionProvenance(r)
	switch p, _, _ := strings.Cut(prov, ":"); p {
	case "dashboard_session", "hub_owner", "local_unauthenticated", "hub_collaborator":
	default:
		writeError(w, http.StatusForbidden, "owner_only", "only a person can decide an authorization request")
		return
	}
	project := urlParam(r, "project")
	id, ok := authID(w, r)
	if !ok {
		return
	}
	var body struct {
		Decision    string `json:"decision"`
		ScopeDigest string `json:"scope_digest"`
	}
	if err := decodeJSONLimit(r, &body, 4<<10); err != nil || body.ScopeDigest == "" {
		errBadRequest(w, "decision and scope_digest are required")
		return
	}
	ctx := r.Context()
	req, err := h.bs.DecideAuthRequest(ctx, board.AuthDecide{Board: project, ID: id, Decision: body.Decision, Digest: body.ScopeDigest, Provenance: prov, Channel: "auth_card"}, time.Now())
	if err != nil {
		authErr(w, err)
		return
	}
	action := board.ActAuthApprove
	verb := "approved"
	if req.State == board.AuthDenied {
		action, verb = board.ActAuthDeny, "denied"
	}
	by := "The Operator"
	if strings.HasPrefix(prov, "hub_collaborator") {
		by = "A server collaborator"
	}
	bg := context.WithoutCancel(ctx)
	meta := activityMetaFor(r, authDestinationHost(req.Destination), "")
	meta.Note = authWords(req)
	_ = h.bs.RecordActivityBy(bg, meta, action, "auth", strconv.FormatInt(req.ID, 10), req.ScopeDigest, project, activityPersonActor(meta, action))
	// The notice carries no authority (M7): a fixed line from the system author agents cannot post under; only `coral-board auth show` counts.
	_, _ = h.postNotice(bg, project, fmt.Sprintf("[Coral server record] %s %s authorization request %d. Verify with: coral-board auth show %d --json", by, verb, req.ID, req.ID), "Coral")
	h.tellWorkerOfDecision(bg, project, req, verb)
	writeJSON(w, http.StatusOK, authPersonView(req))
}

// ConsumeAuthRequest: POST /api/board/{project}/auth-requests/{id}/consume.
func (h *BoardHandler) ConsumeAuthRequest(w http.ResponseWriter, r *http.Request) {
	worker, session, ok := authWorker(w, r)
	if !ok {
		return
	}
	project := urlParam(r, "project")
	id, ok := authID(w, r)
	if !ok {
		return
	}
	var body struct {
		Action      string `json:"action"`
		Destination string `json:"destination"`
		ItemSHA256  string `json:"item_sha256"`
		ScopeDigest string `json:"scope_digest"`
		ConsumeID   string `json:"consume_id"`
	}
	if err := decodeJSONLimit(r, &body, 8<<10); err != nil {
		errBadRequest(w, "a JSON body is required")
		return
	}
	dest, err := board.NormalizeAuthDestination(body.Destination)
	if err != nil {
		authErr(w, err)
		return
	}
	rc, err := h.bs.ConsumeAuthItem(r.Context(), board.AuthConsume{Board: project, Caller: worker, CallerSession: session, ID: id, Action: body.Action, Destination: dest,
		ItemSHA: body.ItemSHA256, Digest: body.ScopeDigest, ConsumeID: body.ConsumeID}, time.Now())
	if err != nil {
		authErr(w, err)
		return
	}
	if !rc.Replayed {
		if req, err := h.bs.GetAuthRequest(r.Context(), project, id, time.Now()); err == nil {
			meta := board.ActivityMeta{Actor: worker, Source: "agent", Title: authDestinationHost(req.Destination), Note: authWords(req)}
			_ = h.bs.RecordActivity(context.WithoutCancel(r.Context()), meta, board.ActAuthConsume, "auth", strconv.FormatInt(id, 10), req.ScopeDigest, project)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"consumed": true, "receipt": rc.Receipt, "remaining": rc.Remaining, "replayed": rc.Replayed, "state": rc.State,
		"note": "This is a record of your own use, not a permission: your agent's tool-level permission check still applies."})
}

// WithdrawAuthRequest: POST /api/board/{project}/auth-requests/{id}/withdraw.
func (h *BoardHandler) WithdrawAuthRequest(w http.ResponseWriter, r *http.Request) {
	worker, _, ok := authWorker(w, r)
	if !ok {
		return
	}
	id, ok := authID(w, r)
	if !ok {
		return
	}
	n, err := h.bs.WithdrawAuthRequest(r.Context(), urlParam(r, "project"), worker, id)
	if err != nil {
		errInternalServer(w, "could not withdraw the request")
		return
	}
	if n == 0 { // nothing was open: a request that is not this worker's own (or does not exist) is a clean not-found (#30498); one of its own that already ended is not an error
		if req, gerr := h.bs.GetAuthRequest(r.Context(), urlParam(r, "project"), id, time.Now()); gerr != nil || req == nil || req.Worker != worker {
			errNotFound(w, "no such authorization request")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"withdrawn": n > 0})
}

// refuseScopedAsk answers 409 for a generic answer, button or reply to the question of an authorization request: that question is decided on its card and nowhere else.
func (h *BoardHandler) refuseScopedAsk(w http.ResponseWriter, r *http.Request, project string, askID int64) bool {
	if askID <= 0 || h.bs == nil {
		return false
	}
	if id, err := h.bs.AuthRequestOfMessage(r.Context(), project, askID); err == nil && id > 0 {
		writeError(w, http.StatusConflict, "scoped_request", "this question is an authorization request: decide it on its card")
		return true
	}
	return false
}

// authNotifyLine is the one line Coral types into a worker's terminal when its request was decided (task #30181, D1). It is built from an integer id and the fixed words only (no action, host or count: nothing a shell or PowerShell could act on), has no free text and no control characters, says it is Coral's and points at the one place the decision is read.
func authNotifyLine(req *board.AuthRequest, verb string) string {
	return fmt.Sprintf("[Coral server notice] Authorization request %d was %s. This line is not the decision: read it with coral-board auth show %d --json", req.ID, verb, req.ID)
}

// tellWorkerOfDecision types the fixed line into the worker's own live session, when the team's setting is on (default off), through the automated-input gate: only when the agent is at an idle prompt, never
// over a permission prompt or half-typed input (it is held or skipped). It writes an Activity row either way it is typed. A failure is never the decision's failure.
func (h *BoardHandler) tellWorkerOfDecision(ctx context.Context, project string, req *board.AuthRequest, verb string) {
	if h.bs == nil || h.terminal == nil || h.liveSessionType == nil || req.WorkerSession == "" {
		return
	}
	if st, err := h.bs.GetBoardSettings(ctx, project); err != nil || !st.AuthRequestNotify {
		return
	}
	sid := req.WorkerSession
	agentType, ok, err := h.liveSessionType(ctx, sid)
	if err != nil || !ok || agentType == "" {
		return
	}
	name := agentType + "-" + sid
	line := authNotifyLine(req, verb)
	h.goBG(func() {
		bg := context.Background()
		d, err := deliverAutomatedOutcome(bg, h.terminal, name, agentType, sid, line, "authorization notice", nil)
		if err != nil || d != ptymanager.Sent {
			return
		}
		meta := board.ActivityMeta{Actor: "Coral", Source: "system", Title: authDestinationHost(req.Destination), Note: authWords(req)}
		_ = h.bs.RecordActivity(bg, meta, board.ActAuthNotify, "auth", strconv.FormatInt(req.ID, 10), req.ScopeDigest, project)
	})
}
