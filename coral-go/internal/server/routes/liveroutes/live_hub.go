package liveroutes

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Coral Live from the Hub, slice 4 (v2.2.0, #28291): the paired owner starts and runs a one-agent link through the Hub. Create, views, preview, go live, resume and renew go through the relay only while
// "Allow Live from the Hub" is on, only for the owner this computer is linked to, and only on a link that was started from the Hub (a link made here is widened here). Pause and Stop narrow, so they work on any
// link and Stop works with the switch off. The link a Hub-started create pushes through is the Hub link the call came through (the connector's own stamp), never a value in the body. Every Hub-started call
// writes one row of the Operator's record. Nothing here logs a body, a frame or a line.

// callGuard says what a route needs beyond being the owner.
type callGuard struct {
	widen  bool // the call makes more visible or lasts longer: the link must have been started from the Hub
	narrow bool // pause and stop: never refused for the switch being off
}

// hubCall is who made a call: from this computer, or from the Hub and then who.
type hubCall struct {
	settingsCaller
	via string        // the Hub link the call came through (stamped), "" here
	sw  live.Switches // the switches as they were when the call was let in
}

// guardCall is the front of every Live call a Hub may make. From this computer it is guard. Through the Hub it asks, in this order: the gate, the connector's own stamped request, the owner of this computer's link
// (twice: the table's row and the owner stamp here), a person's request (never an agent token), the switch, and for a call that widens a link, that the link was started from the Hub. It reports false after it has
// answered. id is the link the route names, "" for a create.
func (lh *LiveHandler) guardCall(w http.ResponseWriter, r *http.Request, g callGuard, id string) (*live.Manager, hubCall, bool) {
	if !cloud.Tunneled(r) {
		m, ok := lh.guard(w, r)
		return m, hubCall{settingsCaller: settingsCaller{actor: "local"}}, ok
	}
	if !lh.open && !lh.oneAgent {
		liveErr(w, http.StatusNotFound, "live_closed")
		return nil, hubCall{}, false
	}
	if !cloud.TunneledAuthentic(r) {
		liveErr(w, http.StatusForbidden, "operator_only")
		return nil, hubCall{}, false
	}
	if routekit.RefuseNonOwner(w, r) {
		return nil, hubCall{}, false
	}
	idn := routekit.HubOwnerRequest(r)
	if !idn.Owner || !routekit.HumanInputCaller(r) { // fail closed: the owner stamp, checked by the same code as every owner route
		liveErr(w, http.StatusForbidden, "not_paired_owner")
		return nil, hubCall{}, false
	}
	who := hubCall{settingsCaller: settingsCaller{hub: true, label: hubLabelOf(idn), actor: hubActor(idn)}}
	if v, ok := cloud.ViaFrom(r.Context()); ok {
		who.via = v.LinkID
	}
	sw, err := lh.Switches(r.Context())
	who.sw = sw
	if !g.narrow && (err != nil || !sw.FromHub) { // a switch that cannot be read is off
		liveErr(w, http.StatusForbidden, "live_from_hub_off")
		return nil, hubCall{}, false
	}
	m, err := lh.manager()
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return nil, hubCall{}, false
	}
	if id != "" {
		l, err := m.Get(id)
		if err != nil {
			liveFail(w, err)
			return nil, hubCall{}, false
		}
		if g.widen && l.StartedBy == "" {
			liveErr(w, http.StatusForbidden, "not_hub_started")
			return nil, hubCall{}, false
		}
	}
	return m, who, true
}

// hubLabelOf is the Hub account's label for the banner and the record: the stamped hub user, cleaned, and never empty.
func hubLabelOf(id routekit.CallerIdentity) string {
	if l := cleanHubLabel(id.Pseudo); l != "" {
		return l
	}
	return "Hub account"
}

// recordCall writes the Operator's row for one Hub-started call: who, the call, the item and "from the Hub". A call from this computer writes none here.
func (lh *LiveHandler) recordCall(r *http.Request, who hubCall, call, item string) error {
	if !who.hub {
		return nil
	}
	if lh.activity == nil {
		return errNoRecorder
	}
	m := board.ActivityMeta{Actor: who.actor, Source: "hub", Title: call, Note: call + ", from the Hub"}
	return lh.activity(context.WithoutCancel(r.Context()), m, board.ActLiveCall, "link", item, "", "")
}

// recordFirst writes the row BEFORE a call that widens a link and refuses the call when it cannot be written: nothing goes live from the Hub with no row (Security's rule for a Hub switch-on, kept here).
func (lh *LiveHandler) recordFirst(w http.ResponseWriter, r *http.Request, who hubCall, call, item string) bool {
	if err := lh.recordCall(r, who, call, item); err != nil {
		slog.Warn("[live] could not record a call from the Hub", "call", call, "error", err)
		liveErr(w, http.StatusInternalServerError, "internal")
		return false
	}
	return true
}

// recordAfter writes the row after a call that narrows (pause, stop): a failed row is logged and never undoes or delays it.
func (lh *LiveHandler) recordAfter(r *http.Request, who hubCall, call, item string) {
	if err := lh.recordCall(r, who, call, item); err != nil {
		slog.Warn("[live] could not record a call from the Hub", "call", call, "error", err)
	}
}

// hubAnswer is what a call through the Hub gets back: the link (its id here and its opaque Hub link id), its state and its end. No views, agents, viewers or address.
type hubAnswer struct {
	ID           string     `json:"id"`
	HubLink      string     `json:"hub_link,omitempty"` // the opaque id the Hub knows the link by (a canonical v4 UUID): never the Hub's address, a token or a viewer
	State        live.State `json:"state"`
	PausedReason string     `json:"paused_reason,omitempty"`
	Audience     string     `json:"audience"`
	ExpiresAt    int64      `json:"expires_at,omitempty"` // unix seconds, 0 when the link has no end
	RunID        string     `json:"run_id,omitempty"`     // the opaque id of the agent instance the link was bound to at create (live_recovery/1): 24 hex digits, never a name, a process or a session
}

func answerOf(l live.Link) hubAnswer {
	a := hubAnswer{ID: l.ID, HubLink: l.HubLink, RunID: l.RunID, State: l.State, PausedReason: l.PausedReason, Audience: audienceWord(l.Views.Audience)}
	if !l.ExpiresAt.IsZero() {
		a.ExpiresAt = l.ExpiresAt.Unix()
	}
	return a
}

// answer writes the reply of a call: the whole link view for a person here, the closed answer through the Hub.
func (lh *LiveHandler) answer(w http.ResponseWriter, r *http.Request, m *live.Manager, who hubCall, l live.Link, vc *viewerCount) {
	if who.hub {
		routekit.WriteJSON(w, http.StatusOK, answerOf(l))
		return
	}
	v := lh.view(r.Context(), m, l)
	if vc != nil {
		v.Viewers = vc
	}
	routekit.WriteJSON(w, http.StatusOK, v)
}

// createFromHub: POST /api/live/links through the Hub {team, agent_key}. It makes a link for ONE agent on a new Hub link, through the Hub link the call came through (the stamp), marked as started from the Hub by the
// stamped account. The body has no hub_link and no via: a field that is not in it is refused.
//
// The target is exact (live_target/1): the one active agent of that team whose key is the agent_key as sent, never a display name, another case, a trimmed key or another team's agent. None is 400 bad_agent, two are
// 409 target_ambiguous. The link is bound to that agent's instance, and a preview, go live or resume after the agent was replaced is 409 target_stale.
//
// Idempotency-Key (optional, once): a canonical lower-case v4 UUID, or 400 bad_idempotency_key. It is sent on to the Hub unchanged as the create's request key, on every try. A repeat of a create this computer made a link
// for answers that link (any state) and asks the Hub for nothing; the same key for another team or agent is 409 idempotency_conflict. The key is kept with the link in the store, so a repeat after the Hub's replay window or a
// restart still makes no second link. Without a key the create is as before: this computer makes its own request key.
func (lh *LiveHandler) createFromHub(w http.ResponseWriter, r *http.Request) {
	m, who, ok := lh.guardCall(w, r, callGuard{widen: true}, "")
	if !ok {
		return
	}
	idem, ok := idempotencyKeyOf(w, r)
	if !ok {
		return
	}
	var body struct {
		Team     string `json:"team"`
		AgentKey string `json:"agent_key"`
	}
	if err := routekit.DecodeJSONStrict(r, &body); err != nil || strings.TrimSpace(body.AgentKey) == "" {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if subs, err := lh.bs.ListAllSubscribers(r.Context(), body.Team); err != nil || len(subs) == 0 {
		liveErr(w, http.StatusBadRequest, "bad_agent") // no such team (or no agent in it): there is no target
		return
	}
	if who.via == "" || !lh.linkActive(who.via) {
		liveErr(w, http.StatusBadRequest, "bad_via")
		return
	}
	if lh.linkCreator == nil {
		createFail(w, live.ErrCreateUnavailable)
		return
	}
	if !lh.recordFirst(w, r, who, "create", body.AgentKey) {
		return
	}
	l, err := m.CreateScopedNewFromHub(r.Context(), body.Team, who.label, who.via, body.AgentKey, idem, func(ctx context.Context, request string) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, hubTimeout)
		defer cancel()
		return lh.linkCreator.CreateLink(ctx, who.via, body.Team, request)
	})
	if err != nil {
		createFail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, createAnswer{ID: l.ID, HubLink: l.HubLink, RunID: l.RunID})
}

// createAnswer is the create's reply: the same two fields as before, and run_id when the create carried an Idempotency-Key (live_recovery/1; a create without one has no run to name).
type createAnswer struct {
	ID      string `json:"id"`
	HubLink string `json:"hub_link"`
	RunID   string `json:"run_id,omitempty"`
}

// The three shapes of a lookup's answer (live_recovery/1, agreed with the Hub in #366464 and #366535). Closed fields only, no views, agents, chat, viewers, address or token.
//   - unknown_after_restart: request and outcome, nothing else.
//   - pending and never_allocated: request, outcome, team, agent_key, run_id, run_matches, run_status, checked_at; nothing of an allocation.
//   - allocated and stopped: those, and id, hub_link, state, audience, expires_in_s and expires_at (explicit integers; expires_in_s is the length the person agreed to, never what is left of it), and approved_at
//     only once the link was approved.
//
// run_status is read live on every lookup (matched, replaced, ambiguous or absent); checked_at is that moment in unix seconds.
type unknownAnswer struct {
	Request string `json:"request"`
	Outcome string `json:"outcome"`
}

type runAnswer struct {
	unknownAnswer
	Team       string `json:"team"`
	AgentKey   string `json:"agent_key"`
	RunID      string `json:"run_id"`
	RunMatches bool   `json:"run_matches"`
	RunStatus  string `json:"run_status"`
	CheckedAt  int64  `json:"checked_at"`
}

type linkAnswer struct {
	runAnswer
	ID         string     `json:"id"`
	HubLink    string     `json:"hub_link"`
	State      live.State `json:"state"`
	Audience   string     `json:"audience"`
	ExpiresInS int        `json:"expires_in_s"`
	ExpiresAt  int64      `json:"expires_at"`
	ApprovedAt int64      `json:"approved_at,omitempty"`
}

// requestBody picks the shape of the answer by its outcome.
func requestBody(st live.RequestStatus) any {
	head := unknownAnswer{Request: st.Request, Outcome: st.Outcome}
	if st.Outcome == live.OutcomeUnknownAfterRestart {
		return head
	}
	run := runAnswer{unknownAnswer: head, Team: st.Team, AgentKey: st.AgentKey, RunID: st.RunID, RunMatches: st.RunStatus == live.RunMatched, RunStatus: st.RunStatus, CheckedAt: st.CheckedAt}
	if st.Outcome == live.OutcomePending || st.Outcome == live.OutcomeNeverAllocated {
		return run
	}
	return linkAnswer{runAnswer: run, ID: st.ID, HubLink: st.HubLink, State: st.State, Audience: st.Audience, ExpiresInS: st.ExpiresInS, ExpiresAt: st.ExpiresAt, ApprovedAt: st.ApprovedAt}
}

// RequestStatus: GET /api/live/links/requests/{request_id}, through the Hub only, the paired owner's. It says what became of a create the Hub sent under that Idempotency-Key, so the Hub can recover from a lost reply. It
// reads and changes nothing, and replays nothing; a key made through another Hub link of this computer, or not known here, is unknown_after_restart.
func (lh *LiveHandler) RequestStatus(w http.ResponseWriter, r *http.Request) {
	if !cloud.Tunneled(r) { // no browser, dashboard or agent route
		liveErr(w, http.StatusForbidden, "operator_only")
		return
	}
	m, who, ok := lh.guardCall(w, r, callGuard{narrow: true}, "")
	if !ok {
		return
	}
	id := chi.URLParam(r, "request_id")
	if !live.ValidHubID(id) {
		liveErr(w, http.StatusBadRequest, "bad_request_id")
		return
	}
	if who.via == "" || !lh.linkActive(who.via) {
		liveErr(w, http.StatusBadRequest, "bad_via")
		return
	}
	st := m.LookupRequest(r.Context(), id, who.via)
	routekit.WriteJSON(w, http.StatusOK, requestBody(st))
}

// idempotencyKeyOf reads the Hub's Idempotency-Key: "" when there is none; a key given more than once, or one that is not a canonical lower-case v4 UUID, is answered 400 bad_idempotency_key.
func idempotencyKeyOf(w http.ResponseWriter, r *http.Request) (string, bool) {
	keys := r.Header.Values(tunnel.IdempotencyKeyHeader)
	if len(keys) == 0 {
		return "", true
	}
	if len(keys) != 1 || !live.ValidHubID(keys[0]) {
		liveErr(w, http.StatusBadRequest, "bad_idempotency_key")
		return "", false
	}
	return keys[0], true
}

// RenewLink: POST /api/live/links/{id}/renew {"add":seconds}: move the end of a live link later (never past 30 days from now). Through the Hub it is the paired owner's, with the switch on, on a link started from
// the Hub. It never lifts the chat re-confirm or the idle pause.
func (lh *LiveHandler) RenewLink(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	m, who, ok := lh.guardCall(w, r, callGuard{widen: true}, id)
	if !ok {
		return
	}
	var body struct {
		Add int `json:"add"`
	}
	if err := routekit.DecodeJSONStrict(r, &body); err != nil && !errors.Is(err, io.EOF) {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if who.hub && !lh.hubPublicOK(w, m, id, who) {
		return
	}
	if !lh.recordFirst(w, r, who, "renew", id) {
		return
	}
	l, err := m.Renew(id, body.Add)
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.answer(w, r, m, who, l, nil)
}

// hubPublicOK refuses a call through the Hub on a public link while "Allow public links" is off. (The manager refuses a go live, resume or renew of one too; this gives the typed word before anything is recorded.)
func (lh *LiveHandler) hubPublicOK(w http.ResponseWriter, m *live.Manager, id string, who hubCall) bool {
	l, err := m.Get(id)
	if err == nil && l.Public() && !who.sw.Public {
		liveErr(w, http.StatusForbidden, "public_off")
		return false
	}
	return true
}

// stopCaller is the Hub account behind a Stop that guardStop let through (the owner, checked there): for the row of the Operator's record.
func (lh *LiveHandler) stopCaller(r *http.Request) settingsCaller {
	idn := routekit.HubOwnerRequest(r)
	return settingsCaller{hub: true, label: hubLabelOf(idn), actor: hubActor(idn)}
}
