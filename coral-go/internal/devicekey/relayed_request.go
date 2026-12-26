package devicekey

import (
	"context"
	"crypto/subtle"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// A relayed request as this computer receives it (#20879, coral-hub's signer agreed at #267139). The Hub forwards the request unchanged beside four headers: Coral-Device-Key (the signer's kid, 43 characters),
// Coral-Device-Sig (the 64-byte r||s signature, base64url, 86), Coral-Device-Ts (decimal unix seconds) and Coral-Device-Nonce (22). The computer does not read the signed text from the Hub: it builds it from its own state, so
// the signature can only be good for what this computer itself received.

// RelayedRequest is what the route's guard hands the verifier: the first four are this computer's own words (the link and the Hub person from its stamp, the method and the request URI as received), the next four the
// headers, Body the exact bytes received.
type RelayedRequest struct {
	Link, HubUser, Method, Target string
	// HubPerson is the person's 128-bit id from this computer's own stamp (task #29631), "" when the stamp had none; PinPerson is the owner pin's person for this link ("" when none was bound). A v4 kind needs HubPerson.
	HubPerson, PinPerson string
	KID, Sig, Ts, Nonce  string
	Revoke               string // the Coral-Device-Revoke header (an anchor epoch statement); "" when the request carried none
	Cert                 string // the Coral-Device-Cert header (sign once, #21889); "" when the request carried none
	Body                 []byte
	// StreamHash is the Coral-Device-Body-Sha256 header (#21917): set only for a hub-write whose body the guard streams and hashes itself, then Body is nil and the signed body_sha256 is this value. The guard compares
	// it with the hash of the bytes it received, constant time, before any handler runs.
	StreamHash string
	// RequireTrusted is the computer's switch (#21883), set by the guard: while on, only a signer whose origin is on store.TrustedDeviceOrigins signs (signer_no_proof for any other).
	RequireTrusted bool
}

// HandleRelayedRequest finds the request's kind from KindRoutes (a route no kind lists is wrong_request), rebuilds the signed text from this computer's own state and the received bytes, and verifies it with
// HandleRelayedOn and the authorizer for the link's owner pin: the pair, the owner rules, the kind's route, the window, the signature, the body hash, and a single-use nonce spent before it returns. A request with no
// Hub person in its stamp is refused outside_pair: no actor, no message.
func (v *Verifier) HandleRelayedRequest(ctx context.Context, in RelayedRequest, pin OwnerPinFunc, now time.Time) (Relayed, error) {
	k, ok := KindOfRoute(in.Method, in.Target)
	if !ok && IsHubWrite(in.Method, in.Target) { // every other write: the one generic kind (#21883); the guard asks for it only when this computer requires a trusted device
		k, ok = HubWrite, true
	}
	if !ok {
		return Relayed{}, ErrWrongRequest
	}
	if in.StreamHash != "" && (k != HubWrite || !tunnel.BodyHashOK(in.StreamHash) || in.Body != nil) { // only the generic write streams; a named kind's body is parsed for authority and stays in memory
		return Relayed{}, ErrWrongRequest
	}
	if len(in.Body) > RelayedBodyMax {
		return Relayed{}, ErrBodyTooLarge
	}
	if in.HubUser == "" {
		return Relayed{}, ErrOutsidePair
	}
	if !plainInt(in.Ts) {
		return Relayed{}, ErrBadForm
	}
	ts, err := strconv.ParseInt(in.Ts, 10, 64)
	if err != nil {
		return Relayed{}, ErrBadForm
	}
	m := Relayed{Kind: k, KID: in.KID, Computer: v.Computer, Ts: ts, Nonce: in.Nonce, Link: in.Link, HubUser: in.HubUser, Method: in.Method, Path: in.Target, BodySHA256: BodySHA256(in.Body)}
	if V4(k) {
		if in.HubPerson == "" {
			return Relayed{}, ErrOutsidePair
		}
		if in.PinPerson == "" && v.OwnerPerson != nil && pin != nil {
			if label, ok := pin(in.Link); ok && label != "" {
				in.PinPerson = v.OwnerPerson(ctx, in.Link, label)
			}
		}
		m.HubPerson = in.HubPerson // the signed text is built from this computer's own stamp: a signature made for any other person cannot verify
	}
	if in.StreamHash != "" {
		m.BodySHA256 = in.StreamHash
	}
	canon, err := m.Canonical()
	if err != nil {
		return Relayed{}, err
	}
	return v.handleRelayed(ctx, in.Link, in.Method, in.Target, k, canon, in.Body, in.StreamHash != "", in.Sig, in.Cert, in.Revoke, now, trustedSigner(in.RequireTrusted || linkKind(k), personAuthorizer(in, GrantMemberAuthorizer(in.HubUser, pin, in.Body))))
}

type relayedKey struct{}

// WithRelayed marks a request context as one whose relayed signature this computer verified: the message that was signed. Set by the guard only; no route is given more because of it.
func WithRelayed(ctx context.Context, m Relayed) context.Context {
	return context.WithValue(ctx, relayedKey{}, m)
}

// RelayedFrom is the verified message of a request, if the guard verified one.
func RelayedFrom(ctx context.Context) (Relayed, bool) {
	m, ok := ctx.Value(relayedKey{}).(Relayed)
	return m, ok
}

// linkKind is one of the four kinds of the relayed join (#24095): their signer must come from a trusted origin whatever the local switch says, since a Hub broken into could plant an owner-marked key with a weak origin.
func linkKind(k Kind) bool {
	return k == AllowLink || k == MakeLinkKey || k == RevokeLinkKey || k == DenyLink
}

// trustedSigner is authorize with, while the switch is on, the origin rule: a signer whose key was added without proof or by the bootstrap credential signs nothing (#21883).
func trustedSigner(on bool, authorize func(Relayed, store.DeviceKey) error) func(Relayed, store.DeviceKey) error {
	if !on {
		return authorize
	}
	return func(m Relayed, signer store.DeviceKey) error {
		if !store.IsTrustedDeviceOrigin(signer.Origin) {
			return ErrSignerNoProof
		}
		return authorize(m, signer)
	}
}

// personAuthorizer adds the v4 rule of task #29631 to base: the key that signs a person's own name belongs to that person. The signed hub_person is this computer's own stamp (HandleRelayedRequest builds the text from it), and
// the key's own hub_person column must be the same one, and for an owner key the link's owner pin must name that person too. A key with no person (every key made before the id, a label-only bound key) is outside_pair, whatever its label is;
// nothing converts one, and the label is never enough. Every refusal is outside_pair.
func personAuthorizer(in RelayedRequest, base func(Relayed, store.DeviceKey) error) func(Relayed, store.DeviceKey) error {
	return func(m Relayed, signer store.DeviceKey) error {
		if err := base(m, signer); err != nil {
			return err
		}
		if !V4(m.Kind) {
			return nil
		}
		if m.HubPerson == "" || m.HubPerson != in.HubPerson {
			return ErrOutsidePair
		}
		if signer.HubPerson == "" || subtle.ConstantTimeCompare([]byte(signer.HubPerson), []byte(m.HubPerson)) != 1 { // the key's own person, always: a legacy key never qualifies by a link-wide pin
			return ErrOutsidePair
		}
		if owner, _ := signer.PairState(); owner && (in.PinPerson == "" || subtle.ConstantTimeCompare([]byte(in.PinPerson), []byte(m.HubPerson)) != 1) { // and an owner key also needs the link's owner pin to name the same person
			return ErrOutsidePair
		}
		return nil
	}
}
