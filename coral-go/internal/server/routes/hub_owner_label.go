// Confirming who owns this computer on Coral Hub without linking it again (#6108). A computer linked before Coral recorded the owner label refuses the owner's own requests on the owner-only
// routes (hub_owner.go). The person at this computer presses "Confirm owner", which ARMS the adoption for a minute; the first owner-only request the Hub stamps for the owner alone, over this
// computer's own enrolled tunnel, in that minute is adopted as the owner label. Nothing replaces a recorded label, and nothing here is reachable through Coral Hub.

package routes

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// ownerLabelStore is the part of the enrolment record this uses.
type ownerLabelStore interface {
	OwnerUser(ctx context.Context) (string, error)
	OwnerRecord(ctx context.Context) (kind, org string, err error)
	ServerID(ctx context.Context) (string, error)
	AdoptOwnerUser(ctx context.Context, serverID, user, at string) (bool, error)
	OwnerAdoptedAt(ctx context.Context) (string, error)
}

// SetOwnerLabelStore attaches where the owner label is read and adopted.
func (h *CloudHandler) SetOwnerLabelStore(s ownerLabelStore) {
	h.ownerLabels = s
	routekit.HubOwnerAdopt = h.adoptOwner
	// A freshly wired handler starts with no memory of which accounts the Hub stamped and with nothing armed: what was seen before it was wired does not decide who it trusts (#6186).
	routekit.ForgetOwnerStamps()
}

// adoptOwner records user as the owner label when this computer is linked, the tunnel is up to the enrolled hub, and no label is recorded.
func (h *CloudHandler) adoptOwner(ctx context.Context, user string) bool {
	if h.ownerLabels == nil || !h.connectedToEnrolledHub() {
		slog.Warn("[hub] the owner was not adopted: Coral Hub's tunnel is not up to the hub this computer was linked to")
		return false
	}
	sid, err := h.ownerLabels.ServerID(ctx)
	if err != nil || sid == "" {
		return false
	}
	ok, err := h.ownerLabels.AdoptOwnerUser(ctx, sid, user, routekit.OwnerNow().UTC().Format(time.RFC3339))
	if err != nil || !ok {
		return false
	}
	slog.Info("[hub] the owner of this computer was confirmed from Coral Hub's first owner request after Confirm owner") // never the label itself
	return true
}

// connectedToEnrolledHub: the connector is up and the enrolment is for the hub it is configured for.
func (h *CloudHandler) connectedToEnrolledHub() bool {
	if h.connected != nil {
		return h.connected()
	}
	m := h.manager()
	if m == nil {
		return false
	}
	st := m.Status()
	return st.State == cloud.StateConnected && !st.HubMoved
}

// ownerLabelState says whether this enrolment recorded an owner label. known is false when it could not be read; missing is true only for a linked computer whose record holds none.
func (h *CloudHandler) ownerLabelState(ctx context.Context) (missing, known bool) {
	if h.ownerLabels == nil {
		return false, false
	}
	// A team's machine has no owner label and never will: nothing is missing, and nothing is offered to confirm (#7061). A record that cannot be read is not known.
	kind, _, err := h.ownerLabels.OwnerRecord(ctx)
	if err != nil {
		return false, false
	}
	if kind == tunnel.OwnerKindTeam {
		return false, true
	}
	l, err := h.ownerLabels.OwnerUser(ctx)
	if err != nil {
		return false, false
	}
	if h.linkedNow() {
		return l == "", true
	}
	return false, true
}

func (h *CloudHandler) linkedNow() bool {
	if h.linked != nil {
		return h.linked()
	}
	if m := h.manager(); m != nil {
		return m.Status().State != cloud.StateOff
	}
	return false
}

// hubHost is the host of the hub this computer is linked to, for the person to read ("" when unknown).
func (h *CloudHandler) hubHost() string {
	m := h.manager()
	if m == nil {
		return ""
	}
	if u, err := url.Parse(m.Status().HubURL); err == nil {
		return u.Host
	}
	return ""
}

// OwnerLabel: GET /api/cloud/owner-label (this computer's dashboard only). {"label_missing": bool, "armed_until": RFC 3339 or "", "hub": host, "candidate": "hub-user-xxxxxxxx" or "",
// "adopted_at": RFC 3339 or ""}: the candidate is the one hub user the Hub stamped as the owner in the last hour, shown so the person knows who Confirm owner will trust; with several, none.
func (h *CloudHandler) OwnerLabel(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) {
		return
	}
	missing, known := h.ownerLabelState(r.Context())
	if !known {
		errInternalServer(w, "the owner record could not be read")
		return
	}
	now := routekit.OwnerNow()
	reply := map[string]any{"label_missing": missing, "armed_until": "", "hub": h.hubHost(), "candidate": "", "candidate_seen_at": "", "several": false, "adopted_at": ""}
	if at, err := h.ownerLabels.OwnerAdoptedAt(r.Context()); err == nil && at != "" {
		reply["adopted_at"] = at
	}
	if missing {
		user, at, several := ownerCandidate(now)
		reply["candidate"], reply["several"] = user, several
		if several {
			reply["retry_after"] = int(ownerSeveralClearsIn(now)/time.Second) + 1
		}
		if user != "" {
			reply["candidate_seen_at"] = at.UTC().Format(time.RFC3339)
		}
		if until := ownerArmedUntil(now); !until.IsZero() {
			reply["armed_until"] = until.UTC().Format(time.RFC3339)
		}
	}
	writeJSON(w, http.StatusOK, reply)
}

// textSeveralHubUsers is the answer to Confirm owner when the Hub stamped more than one account as the owner in the last hour (#6186): there is no one account to trust.
const textSeveralHubUsers = "More than one Coral Hub account tried this; check who has access, then try again"

// ArmOwnerLabel: POST /api/cloud/owner-label/arm {} (this computer's dashboard only; never through Coral Hub). It arms the adoption for a minute, only while no owner label is recorded and the
// tunnel is up to the enrolled hub, and at most three times an hour per run of Coral (the count is in memory). The label itself is recorded by the first owner-only request the Hub stamps for the owner in that minute (adoptOwnerFromRequest).
func (h *CloudHandler) ArmOwnerLabel(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) || !requireJSON(w, r) {
		return
	}
	var raw map[string]any
	if err := decodeJSONMax(w, r, &raw, 1<<10); err != nil {
		errBadRequest(w, `the body is {} or {"hub": the address of an added Hub}`)
		return
	}
	if hub, has := raw["hub"]; has && len(raw) == 1 {
		if addr, ok := hub.(string); ok {
			h.armAddedLinkOwner(w, r, addr)
			return
		}
	}
	if len(raw) != 0 {
		errBadRequest(w, `the body is {} or {"hub": the address of an added Hub}`)
		return
	}
	missing, known := h.ownerLabelState(r.Context())
	switch {
	case !known:
		errInternalServer(w, "the owner record could not be read")
		return
	case h.ownerIsTeam(r.Context()):
		writeJSON(w, http.StatusConflict, map[string]string{"code": "team_machine", "error": "this computer belongs to a Coral Hub organisation: its owners are the organisation's, and there is no person to confirm"})
		return
	case !missing:
		writeJSON(w, http.StatusConflict, map[string]string{"code": "owner_label_set", "error": "this computer already has an owner recorded, or is not linked to Coral Hub"})
		return
	case !h.connectedToEnrolledHub():
		writeJSON(w, http.StatusConflict, map[string]string{"code": "hub_not_connected", "error": "Coral Hub is not connected to the hub this computer was linked to"})
		return
	}
	if _, _, several := ownerCandidate(routekit.OwnerNow()); several {
		wait := int(ownerSeveralClearsIn(routekit.OwnerNow())/time.Second) + 1
		w.Header().Set("Retry-After", strconv.Itoa(wait))
		writeJSON(w, http.StatusConflict, map[string]any{"code": "several_hub_users", "error": textSeveralHubUsers, "retry_after": wait})
		return
	}
	until, ok, retry := armOwnerAdoption(routekit.OwnerNow(), "")
	if !ok {
		httputil.WriteActionLimit(w, int(retry/time.Second)+1, "too_soon", "Confirm owner was pressed a few times already: try again later")
		return
	}
	user, _, _ := ownerCandidate(routekit.OwnerNow())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "armed_until": until.UTC().Format(time.RFC3339), "seconds": int(ownerArmWindow / time.Second), "hub": h.hubHost(), "candidate": user})
}

// ownerIsTeam reports whether the enrolment record says this computer belongs to a Coral Hub organisation (#7061). A record that cannot be read, or no store, is not one here (the callers that
// ask have already refused an unreadable record).
func (h *CloudHandler) ownerIsTeam(ctx context.Context) bool {
	if h.ownerLabels == nil {
		return false
	}
	kind, _, err := h.ownerLabels.OwnerRecord(ctx)
	return err == nil && kind == tunnel.OwnerKindTeam
}

// armAddedLinkOwner is Confirm owner for one added Hub (#20407): the fallback when the Hub named no owner to confirm (or the candidate expired). It arms the adoption for that link alone, for a minute, one
// shot; the first read through THAT link in the minute that the Hub stamps for its owner is recorded as the owner, and a request through another link neither uses it nor spends it. The label is the Hub
// person the stamp carries: nothing the Hub says in words is trusted. The same three presses an hour as the first link.
func (h *CloudHandler) armAddedLinkOwner(w http.ResponseWriter, r *http.Request, addr string) {
	origin, err := store.CanonicalHubOrigin(addr)
	if err != nil {
		errBadRequest(w, "That is not a Hub address")
		return
	}
	if h.links == nil {
		errInternalServer(w, "the link store is not available")
		return
	}
	links, err := h.links.ListLinks(r.Context())
	if err != nil {
		errInternalServer(w, "the links could not be read")
		return
	}
	var link *store.CloudLink
	for i := range links {
		if links[i].HubOrigin == origin {
			link = &links[i]
		}
	}
	switch {
	case link == nil || link.Source != store.LinkSourceAdded:
		errNotFound(w, "No Hub added at that address")
		return
	case link.OwnerUser != "":
		writeJSON(w, http.StatusConflict, map[string]string{"code": "owner_label_set", "error": "this Hub link already has an owner recorded"})
		return
	case link.State == store.LinkStateRemoving:
		writeJSON(w, http.StatusConflict, map[string]string{"code": "link_removing", "error": "this Hub link is being removed"})
		return
	}
	until, ok, retry := armOwnerAdoption(routekit.OwnerNow(), link.LinkID)
	if !ok {
		httputil.WriteActionLimit(w, int(retry/time.Second)+1, "too_soon", "Confirm owner was pressed a few times already: try again later")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "armed_until": until.UTC().Format(time.RFC3339), "seconds": int(ownerArmWindow / time.Second), "hub": origin})
}
