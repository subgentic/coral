package devicekey

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/store"
)

// Cross-computer relays (#21890, slice 4): what B does with a relay that carries a signature, in shadow mode. VerifyRelay checks, never decides: the caller counts the verdict and, in shadow, accepts the relay whatever it was.
// Enforcement (a refusal) is slice 5's setting. Nothing here is called from a route yet: the Hub's shape for the two optional keys is not final, so slice 5 wires it.

var (
	// ErrRelayUnsigned is code relay_unsigned: the relay carried no signature (the only thing sent today).
	ErrRelayUnsigned = errors.New("relay_unsigned")
	// ErrRelayReplay is code relay_replay: this relay's nonce was already accepted inside the window.
	ErrRelayReplay = errors.New("relay_replay")
	// ErrNoRelayVerifier: there is nothing to check a relay with (no Hub link, no manager). Under required signed relays that is a refusal, never an acceptance.
	ErrNoRelayVerifier = errors.New("relay_no_verifier")
)

// RelayCodes is the closed list of codes the relay path may report (separate from ReplyCodes: they are for the relay verdicts and counters, and the Hub's reply cut is not changed by this slice).
var RelayCodes = []string{"relay_unsigned", "relay_sig_bad", "relay_replay", "relay_not_granted", "bad_form", "cert_expired", "cert_epoch", "cert_not_allowed", "bad_signature", "before_start", "nonce_store_full"}

// RelayCode is the code for an error from VerifyRelay, or CodeInternal for any other.
func RelayCode(err error) string {
	for _, e := range []error{ErrRelayUnsigned, ErrRelaySigBad, ErrRelayReplay, ErrNotGranted, ErrBadForm, ErrCertExpired, ErrCertEpoch, ErrCertNotAllowed, ErrBadSignature, ErrBeforeStart, ErrNonceStoreFull} {
		if errors.Is(err, e) {
			return e.Error()
		}
	}
	return CodeInternal
}

// RelayNonces is the persisted replay cache (the session store).
type RelayNonces interface {
	RecordRelayNonce(ctx context.Context, nonce, senderSigFP string, now time.Time, window time.Duration) error
}

// RelayGrants is the store of grants the person at this computer kept (slice 5). A grant is only ever offered here after Keep.
type RelayGrants interface {
	RelayGrantsFor(ctx context.Context, senderSigFP string) ([]RelayGrant, error)
}

// RelaySig is the relay_sig value: base64url of one strict JSON object {"ts", "nonce", "sig"}.
type RelaySig struct {
	Ts    int64
	Nonce string
	Sig   string
}

// ParseRelaySig reads a relay_sig value: strict, size-capped, a 22-character nonce, a signature of 64 bytes.
func ParseRelaySig(header string) (RelaySig, error) {
	s, n, err := strictFields(header, []string{"ts", "nonce", "sig"}, "ts")
	if err != nil {
		return RelaySig{}, err
	}
	r := RelaySig{Ts: n["ts"], Nonce: s["nonce"], Sig: s["sig"]}
	if r.Ts < 1 {
		return RelaySig{}, ErrBadForm
	}
	if _, ok := fixedB64(r.Nonce, 22, 16); !ok {
		return RelaySig{}, ErrBadForm
	}
	if _, ok := fixedB64(r.Sig, 86, 64); !ok {
		return RelaySig{}, ErrBadForm
	}
	return r, nil
}

// EncodeRelaySig is the relay_sig value a sender builds.
func EncodeRelaySig(ts int64, nonce, sig string) string {
	b, _ := json.Marshal(map[string]any{"ts": ts, "nonce": nonce, "sig": sig})
	return b64.EncodeToString(b)
}

// RelayIn is one relay as B received it. Cert and Sig are the untrusted claims (relay_cert, relay_sig). Body and MessageID are the values B will act on. HubID and ServerID come from B's own connector and stamp, never from the relay.
// Kind is KindMessage or KindArtifact; Board is the board the relay is for.
type RelayIn struct {
	Cert, Sig string
	MessageID string
	Body      RelayBody
	HubID     string
	ServerID  string
	Kind      int
	Board     string
}

// RelayVerifier checks relays for a Verifier (its anchor, epoch, computer id, clock guard and HubOrigin are used as they are).
type RelayVerifier struct {
	V       *Verifier
	Nonces  RelayNonces
	Grants  RelayGrants         // nil: no cross-owner relay is covered
	Revoked ComputerRevokedFunc // nil: no revoke list yet
	Counts  RelayCounters
}

// RelayCounters are the shadow-mode counters (design 3.6): how many relays verified, were unsigned, or failed, and by what code. Safe for concurrent use.
type RelayCounters struct {
	ok, unsigned, bad, downgrade atomic.Int64
	mu                           sync.Mutex
	codes                        map[string]int64
	signedSeen                   map[string]bool
}

// RelayCountsSnapshot is what the Hub's device settings show ("unsigned relays accepted: N").
type RelayCountsSnapshot struct {
	Signed, Unsigned, Bad, Downgrade int64
	ByCode                           map[string]int64
}

// Snapshot copies the counters.
func (c *RelayCounters) Snapshot() RelayCountsSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	by := make(map[string]int64, len(c.codes))
	for k, v := range c.codes {
		by[k] = v
	}
	return RelayCountsSnapshot{c.ok.Load(), c.unsigned.Load(), c.bad.Load(), c.downgrade.Load(), by}
}

// count records one verdict. serverID is the sender's server (B's own stamp): a first signed relay from it is remembered, and a later unsigned one from it is a downgrade, which in shadow only counts (the SHOULD of design 3.6).
func (c *RelayCounters) count(serverID string, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.codes == nil {
		c.codes, c.signedSeen = map[string]int64{}, map[string]bool{}
	}
	switch {
	case err == nil:
		c.ok.Add(1)
		if len(c.signedSeen) < 4096 {
			c.signedSeen[serverID] = true
		}
	case errors.Is(err, ErrRelayUnsigned):
		c.unsigned.Add(1)
		c.codes[RelayCode(err)]++
		if c.signedSeen[serverID] {
			c.downgrade.Add(1)
		}
	default:
		c.bad.Add(1)
		c.codes[RelayCode(err)]++
	}
}

// Observe is shadow mode: it verifies, counts and returns the verdict, which the caller logs and otherwise ignores (the relay is accepted either way). A relay with neither key is relay_unsigned.
func (r *RelayVerifier) Observe(ctx context.Context, in RelayIn, now time.Time) error {
	err := r.VerifyRelay(ctx, in, now)
	r.Counts.count(in.ServerID, err)
	return err
}

// VerifyRelay checks one relay, cheap first and one code per class: both keys present (relay_unsigned), form and size, the sender's key (a certificate from this computer's own listed anchor, verified against B's own Hub id and server
// id; or, for another owner, a grant naming that key, Hub id and server id for this kind and board, the certificate then only carrying the key), the clock guard, the signature over the text B recomputes with its own target, Hub id
// and server id, and only then the nonce (so a bad signature spends none). A nonce already accepted is relay_replay.
func (r *RelayVerifier) VerifyRelay(ctx context.Context, in RelayIn, now time.Time) error {
	v := r.V
	if in.Cert == "" && in.Sig == "" {
		return ErrRelayUnsigned
	}
	if in.Cert == "" || in.Sig == "" {
		return ErrBadForm
	}
	cert, err := ParseComputerCert(in.Cert)
	if err != nil {
		return err
	}
	sig, err := ParseRelaySig(in.Sig)
	if err != nil {
		return err
	}
	senderFP := cert.ComputerSigFP()
	if v.Owner == nil {
		return ErrCertNotAllowed
	}
	anchor, has, err := v.Owner.OwnerAnchorRow(ctx)
	if err != nil {
		return err
	}
	switch {
	case has && anchor.KID == cert.OwnerKID:
		// the same owner: the certificate is the authority, and it must be for this Hub and server
		if _, err := v.VerifyComputerCert(ctx, in.Cert, in.HubID, in.ServerID, r.Revoked, now); err != nil {
			return err
		}
	default:
		// another owner: only a grant this computer's owner signed and the person kept covers the sender, by key, Hub id and server id, for this kind and board
		if r.Grants == nil {
			return ErrNotGranted
		}
		gs, err := r.Grants.RelayGrantsFor(ctx, senderFP)
		if err != nil {
			return err
		}
		covered := false
		for _, g := range gs {
			if g.Covers(senderFP, in.HubID, in.ServerID, in.Kind, in.Board, now) {
				covered = true
				break
			}
		}
		if !covered {
			return ErrNotGranted
		}
	}
	if !v.RefuseBefore.IsZero() && time.Unix(sig.Ts, 0).Before(v.RefuseBefore) {
		return ErrBeforeStart
	}
	text := RelayText{MessageID: in.MessageID, Body: in.Body, Sender: senderFP, Target: v.Computer, HubID: NormalizeHubID(in.HubID), ServerID: in.ServerID, Ts: sig.Ts, Nonce: sig.Nonce}
	if err := VerifyRelaySig(cert.ComputerSigPK, text, sig.Sig, now); err != nil {
		return err
	}
	switch err := r.Nonces.RecordRelayNonce(ctx, sig.Nonce, senderFP, now, RelayWindow); {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrNonceRepeat):
		return ErrRelayReplay
	case errors.Is(err, store.ErrNonceStoreFull):
		return ErrNonceStoreFull
	default:
		return err
	}
}
