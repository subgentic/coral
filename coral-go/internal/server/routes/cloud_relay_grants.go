package routes

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// Cross-computer relays (#21890, slice 5b-3): what the person at this computer decides about the computers of other owners that may relay to it. Every route here is local only and human input (never tunneled, an agent token refused), like
// the owner-certificate routes: a Hub, an agent and another computer cannot press Keep, revoke or remove. A grant or a revoke record is checked by the verifier (the listed owner anchor's signature) before it is stored; a stored grant
// authorizes nothing until Keep.
//
//	GET    /api/cloud/relay-grants               -> every grant (waiting, kept, ended, needs a new grant) and the shadow counters
//	POST   /api/cloud/relay-grants {"grant"}     -> a grant B's owner signed, stored as waiting
//	POST   /api/cloud/relay-grants/{id}/keep     -> Keep: the grant stands from now (a kept grant for the same computer, Hub and server ends)
//	POST   /api/cloud/relay-grants/{id}/revoke   -> ends the grant at once
//	DELETE /api/cloud/relay-grants/{id}          -> removes an ended grant from the list
//	POST   /api/cloud/computer-revokes {"revoke"} -> a revoke record the owner anchor signed for one of its computers' signing keys

type relayGrantRow struct {
	ID         int64    `json:"id"`
	State      string   `json:"state"` // waiting | kept | ended | needs_new_grant
	ComputerFP string   `json:"computer_fp"`
	HubID      string   `json:"hub_id"`
	ServerID   string   `json:"server_id"`
	Kinds      []string `json:"kinds"`
	Boards     []string `json:"boards"`
	NotBefore  int64    `json:"not_before"`
	NotAfter   int64    `json:"not_after"`
	ReceivedAt int64    `json:"received_at"`
	KeptAt     int64    `json:"kept_at,omitempty"`
	RevokedAt  int64    `json:"revoked_at,omitempty"`
}

type relayCountsOut struct {
	Signed    int64            `json:"signed"`
	Unsigned  int64            `json:"unsigned"`
	Bad       int64            `json:"bad"`
	Downgrade int64            `json:"downgrade"`
	ByCode    map[string]int64 `json:"by_code"`
}

type relayGrantsState struct {
	Grants []relayGrantRow `json:"grants"`
	Counts *relayCountsOut `json:"counts,omitempty"` // what relays arrived, signed or not
	// RequireSigned is the person's switch: off (the default) counts and accepts unsigned relays; on, a relay needs a computer signature.
	RequireSigned bool `json:"require_signed"`
	// Enforcing is whether it is being applied now: the switch is on, whatever the state of this computer's own certificate. Notice says when that certificate has lapsed or is gone (its own relays go unsigned).
	Enforcing bool       `json:"enforcing"`
	Notice    string     `json:"notice,omitempty"`
	OwnCert   ownCertOut `json:"own_certificate"`
}

func (h *CloudHandler) relayHuman(w http.ResponseWriter, r *http.Request) bool {
	if h.refuseCloud(w, r, allowDashboard|allowCLI) {
		return false
	}
	if !humanInputCaller(r) {
		errForbidden(w, "Only the person at this computer can decide about relays from other computers")
		return false
	}
	return true
}

func relayKindNames(k int) []string {
	out := []string{}
	if k&devicekey.KindMessage != 0 {
		out = append(out, "message")
	}
	if k&devicekey.KindArtifact != 0 {
		out = append(out, "artifact")
	}
	return out
}

// relayGrantState is the word the settings page shows for a row. A kept grant signed before the owner's epoch rose no longer authorizes (the store filters it on every relay): it reads "needs_new_grant", so the person sees that
// the owner must sign it again, and it is never dropped from the list silently.
func relayGrantState(g store.RelayGrantRow, ownerEpoch int64, now time.Time) string {
	switch {
	case g.RevokedAt != 0 || g.NotAfter <= now.Unix():
		return "ended"
	case g.KeptAt == 0:
		return "waiting"
	case g.Epoch < ownerEpoch:
		return "needs_new_grant"
	}
	return "kept"
}

func (h *CloudHandler) relayGrantsState(r *http.Request) (relayGrantsState, error) {
	ctx := r.Context()
	now := time.Now()
	out := relayGrantsState{Grants: []relayGrantRow{}}
	rows, err := h.ss.ListRelayGrants(ctx)
	if err != nil {
		return out, err
	}
	epochs := map[string]int64{}
	for _, g := range rows {
		e, ok := epochs[g.GrantingOwnerKID]
		if !ok {
			if e, err = h.ss.OwnerEpoch(ctx, g.GrantingOwnerKID); err != nil {
				return out, err
			}
			epochs[g.GrantingOwnerKID] = e
		}
		out.Grants = append(out.Grants, relayGrantRow{ID: g.ID, State: relayGrantState(g, e, now), ComputerFP: g.GranteeSigFP, HubID: g.GranteeHubID, ServerID: g.GranteeServerID,
			Kinds: relayKindNames(g.Kinds), Boards: g.Boards, NotBefore: g.NotBefore, NotAfter: g.NotAfter, ReceivedAt: g.ReceivedAt, KeptAt: g.KeptAt, RevokedAt: g.RevokedAt})
	}
	if st, err := h.ss.GetSettings(ctx); err == nil {
		out.RequireSigned = RelayRequireSigned(st)
		out.Enforcing = RelayEnforcing(ctx, h.ss)
		out.Notice = OwnCertNotice(ctx, h.ss, now)
	}
	if oc, err := h.ownCertState(r); err == nil {
		out.OwnCert = oc
	}
	if m := h.manager(); m != nil {
		if rv := m.RelayVerifier(h.ss); rv != nil {
			c := rv.Counts.Snapshot()
			out.Counts = &relayCountsOut{Signed: c.Signed, Unsigned: c.Unsigned, Bad: c.Bad, Downgrade: c.Downgrade, ByCode: c.ByCode}
		}
	}
	return out, nil
}

func (h *CloudHandler) writeRelayGrants(w http.ResponseWriter, r *http.Request) {
	out, err := h.relayGrantsState(r)
	if err != nil {
		errInternalServer(w, "Could not read the relay grants")
		return
	}
	pairNoStore(w)
	writeJSON(w, http.StatusOK, out)
}

// RelayGrantsState: GET /api/cloud/relay-grants
func (h *CloudHandler) RelayGrantsState(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	h.writeRelayGrants(w, r)
}

// RelayGrantAdd: POST /api/cloud/relay-grants {"grant": "<the signed grant>"}
func (h *CloudHandler) RelayGrantAdd(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) || !requireJSON(w, r) {
		return
	}
	v := h.deviceVerifier()
	if v == nil {
		deviceReply(w, errors.New("no verifier"))
		return
	}
	if v.Refuse != nil && v.Refuse() {
		deviceReply(w, devicekey.ErrListUnavailable)
		return
	}
	var body struct {
		Grant string `json:"grant"`
	}
	if err := readDeviceBody(w, r, &body); err != nil {
		deviceReply(w, err)
		return
	}
	now := time.Now()
	g, err := v.VerifyRelayGrant(r.Context(), body.Grant, now)
	if err != nil {
		deviceReply(w, err)
		return
	}
	if _, err := h.ss.AddRelayGrant(r.Context(), devicekey.RelayGrantRowOf(g), now); err != nil {
		if errors.Is(err, store.ErrRelayGrantLimit) {
			errBadRequest(w, "Too many relay grants: remove some that ended")
			return
		}
		errInternalServer(w, "Could not store the relay grant")
		return
	}
	slogCert("a relay grant was received here and waits for Keep", "computer", g.GranteeSigFP)
	h.writeRelayGrants(w, r)
}

func relayGrantID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		errBadRequest(w, "not a relay grant id")
		return 0, false
	}
	return id, true
}

// RelayGrantKeep: POST /api/cloud/relay-grants/{id}/keep
func (h *CloudHandler) RelayGrantKeep(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	id, ok := relayGrantID(w, r)
	if !ok {
		return
	}
	if err := h.ss.KeepRelayGrant(r.Context(), id, time.Now()); err != nil {
		if errors.Is(err, store.ErrUnknownRelayGrant) {
			errNotFound(w, "No such relay grant, or it has ended")
			return
		}
		errInternalServer(w, "Could not keep the relay grant")
		return
	}
	slogCert("a relay grant was kept here", "id", id)
	h.writeRelayGrants(w, r)
}

// RelayGrantRevoke: POST /api/cloud/relay-grants/{id}/revoke
func (h *CloudHandler) RelayGrantRevoke(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	id, ok := relayGrantID(w, r)
	if !ok {
		return
	}
	if err := h.ss.RevokeRelayGrant(r.Context(), id, time.Now()); err != nil {
		if errors.Is(err, store.ErrUnknownRelayGrant) {
			errNotFound(w, "No such relay grant, or it has ended")
			return
		}
		errInternalServer(w, "Could not revoke the relay grant")
		return
	}
	slogCert("a relay grant was revoked here", "id", id)
	h.writeRelayGrants(w, r)
}

// RelayGrantRemove: DELETE /api/cloud/relay-grants/{id}: only an ended grant is removed; a standing or waiting one is revoked first.
func (h *CloudHandler) RelayGrantRemove(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	id, ok := relayGrantID(w, r)
	if !ok {
		return
	}
	if err := h.ss.RemoveRelayGrant(r.Context(), id, time.Now()); err != nil {
		if errors.Is(err, store.ErrUnknownRelayGrant) {
			errNotFound(w, "No such ended relay grant")
			return
		}
		errInternalServer(w, "Could not remove the relay grant")
		return
	}
	h.writeRelayGrants(w, r)
}

// ComputerRevokeAdd: POST /api/cloud/computer-revokes {"revoke": "<the signed record>"}: the owner anchor's statement that one of its computers' signing keys is void. It works whatever the relay setting (revoking is never refused for a setting).
func (h *CloudHandler) ComputerRevokeAdd(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) || !requireJSON(w, r) {
		return
	}
	v := h.deviceVerifier()
	if v == nil {
		deviceReply(w, errors.New("no verifier"))
		return
	}
	var body struct {
		Revoke string `json:"revoke"`
	}
	if err := readDeviceBody(w, r, &body); err != nil {
		deviceReply(w, err)
		return
	}
	rec, err := v.VerifyComputerRevoke(r.Context(), body.Revoke, time.Now())
	if err != nil {
		deviceReply(w, err)
		return
	}
	if err := h.ss.AddComputerRevoke(r.Context(), rec.OwnerKID, rec.ComputerSigFP, rec.Epoch, rec.IssuedAt); err != nil {
		errInternalServer(w, "Could not store the revoke record")
		return
	}
	slogCert("a computer signing key was revoked by its owner", "computer", rec.ComputerSigFP)
	h.writeRelayGrants(w, r)
}

// Slice 6a: this computer's own certificate and the "require signed relays" switch.
//
//	GET    /api/cloud/computer-certificate        -> whether this computer holds its own certificate, whose it is and until when
//	POST   /api/cloud/computer-certificate {"cert"} -> the certificate the owner anchor signed for THIS computer's signing key, this Hub and this server
//	DELETE /api/cloud/computer-certificate        -> forget it
//	PUT    /api/cloud/relay-require-signed {"require"} -> off (the default): unsigned relays are counted and accepted; on: a relay needs a computer signature (enforced by slice 6b)

type ownCertOut struct {
	Held       bool   `json:"held"`
	OwnerFP    string `json:"owner_fp,omitempty"`
	ComputerFP string `json:"computer_fp,omitempty"`
	Epoch      int64  `json:"epoch,omitempty"`
	NotAfter   int64  `json:"not_after,omitempty"`
	Expired    bool   `json:"expired,omitempty"`
}

func (h *CloudHandler) ownCertState(r *http.Request) (ownCertOut, error) {
	c, ok, err := h.ss.OwnComputerCertRow(r.Context())
	if err != nil || !ok {
		return ownCertOut{}, err
	}
	return ownCertOut{Held: true, OwnerFP: devicekey.FingerprintOfKID(c.OwnerKID), ComputerFP: c.SigFP, Epoch: c.Epoch, NotAfter: c.NotAfter, Expired: c.NotAfter <= time.Now().Unix()}, nil
}

func (h *CloudHandler) writeOwnCert(w http.ResponseWriter, r *http.Request) {
	out, err := h.ownCertState(r)
	if err != nil {
		errInternalServer(w, "Could not read this computer's certificate")
		return
	}
	pairNoStore(w)
	writeJSON(w, http.StatusOK, out)
}

// OwnComputerCertState: GET /api/cloud/computer-certificate
func (h *CloudHandler) OwnComputerCertState(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	h.writeOwnCert(w, r)
}

// OwnComputerCertSet: POST /api/cloud/computer-certificate {"cert": "<the signed certificate>"}
func (h *CloudHandler) OwnComputerCertSet(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) || !requireJSON(w, r) {
		return
	}
	v, m := h.deviceVerifier(), h.manager()
	if v == nil || m == nil {
		deviceReply(w, errors.New("no verifier"))
		return
	}
	var body struct {
		Cert string `json:"cert"`
	}
	if err := readDeviceBody(w, r, &body); err != nil {
		deviceReply(w, err)
		return
	}
	now := time.Now()
	c, err := v.VerifyComputerCert(r.Context(), body.Cert, m.RelayHubID(), m.Status().ServerID, devicekey.StoreRevoked(h.ss), now)
	if err != nil {
		deviceReply(w, err)
		return
	}
	// It must be THIS computer's: its own signing key and its own X25519 id, never another computer's certificate.
	if err := devicekey.CheckOwnCert(c, m.ComputerSigFP(), v.Computer); err != nil {
		deviceReply(w, err)
		return
	}
	if err := h.ss.SetOwnComputerCert(r.Context(), store.OwnComputerCert{Cert: body.Cert, OwnerKID: c.OwnerKID, SigFP: c.ComputerSigFP(), Epoch: c.Epoch, NotAfter: c.NotAfter}, now); err != nil {
		errInternalServer(w, "Could not store this computer's certificate")
		return
	}
	slogCert("this computer's own certificate was stored here", "computer", c.ComputerSigFP())
	h.writeOwnCert(w, r)
}

// OwnComputerCertClear: DELETE /api/cloud/computer-certificate
func (h *CloudHandler) OwnComputerCertClear(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) {
		return
	}
	if err := h.ss.ClearOwnComputerCert(r.Context()); err != nil {
		errInternalServer(w, "Could not forget this computer's certificate")
		return
	}
	h.writeOwnCert(w, r)
}

// SetRelayRequireSigned: PUT /api/cloud/relay-require-signed {"require": bool}. The person at this computer only, never through the tunnel. Off is the default.
func (h *CloudHandler) SetRelayRequireSigned(w http.ResponseWriter, r *http.Request) {
	if !h.relayHuman(w, r) || !requireJSON(w, r) {
		return
	}
	var body struct {
		Require *bool `json:"require"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Require == nil {
		errBadRequest(w, "require is required")
		return
	}
	// Never a lock-out: it cannot be turned on while this computer holds no certificate of its own that is still in date (as hub_require_trusted_device is refused with no trusted device). Turning it off is always allowed.
	if *body.Require {
		if oc, has, err := h.ss.OwnComputerCertRow(r.Context()); err != nil {
			errInternalServer(w, "Could not read this computer's certificate")
			return
		} else if !has || !OwnCertInDate(oc, time.Now()) {
			writeError(w, http.StatusConflict, "needs_certificate", "Store this computer's certificate first: with none in date, turning this on would refuse every relay")
			return
		}
	}
	if err := h.ss.SetSetting(r.Context(), RelayRequireSignedSetting, strconv.FormatBool(*body.Require)); err != nil {
		errInternalServer(w, "Could not save the setting")
		return
	}
	slogCert("require signed relays changed", "on", *body.Require)
	h.writeRelayGrants(w, r)
}

// OwnCertInDate is whether the stored own certificate is still valid at now. Enforcement of required signed relays acts only while it is (checked on each relay): once it has lapsed the person is told in the state and the
// relays are not all refused.
func OwnCertInDate(c store.OwnComputerCert, now time.Time) bool {
	return c.Cert != "" && now.Unix() < c.NotAfter
}

// RelayEnforcing is whether relayed messages must be signed at this moment: the person's switch, and nothing else. B checks the SENDER's certificate and signature, never its own, so this computer's own certificate lapsing does
// not end the protection the person turned on; the state says so instead (OwnCertNotice) and the person renews it. Turning the switch off is always allowed and local, so it can never lock anyone out.
func RelayEnforcing(ctx context.Context, ss *store.SessionStore) bool {
	st, err := ss.GetSettings(ctx)
	return err == nil && RelayRequireSigned(st)
}

// RelayMustBeSigned is the question the relay path asks on each relay: RelayEnforcing, except that an unreadable settings table means refuse, never accept (the answer cannot be known, so nothing is let through unchecked).
func RelayMustBeSigned(ctx context.Context, ss *store.SessionStore) bool {
	st, err := ss.GetSettings(ctx)
	return err != nil || RelayRequireSigned(st)
}

// OwnCertNotice is the visible state while the switch is on and this computer's own certificate is missing or lapsed: its own relays go out unsigned, which a computer that requires signatures will refuse.
func OwnCertNotice(ctx context.Context, ss *store.SessionStore, now time.Time) string {
	if !RelayEnforcing(ctx, ss) {
		return ""
	}
	if oc, has, err := ss.OwnComputerCertRow(ctx); err == nil && has && OwnCertInDate(oc, now) {
		return ""
	}
	return "Your certificate lapsed: your own relays go unsigned. Store a new one."
}
