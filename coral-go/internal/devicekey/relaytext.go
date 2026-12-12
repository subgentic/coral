package devicekey

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"time"
)

// Cross-computer relays (#21890, slice 3, design note v6 section 10): the text the sending computer signs and the one B recomputes. Nothing here sends anything. The text is the signed canonical form of the five forwarded body
// fields plus `message_id`, then the sender's key fingerprint, the target computer, the sender's Hub id and server id, a timestamp and a nonce, under RelayTextPrefix. Every field is length-prefixed with a presence flag, so
// absent differs from empty and no value can shift into the next one (MUST G, H). B uses no other value of the message.

// RelayWindow is how far a relay's timestamp may be from B's clock (design 3.3: five minutes either way).
const RelayWindow = 5 * time.Minute

var (
	// ErrRelayTarget is code relay_target: the certificate does not name the computer the sender wants to reach, or it is stale or for another Hub or server.
	ErrRelayTarget = errors.New("relay_target")
	// ErrRelaySigBad is code relay_sig_bad: the relay signature does not verify over the text B recomputed.
	ErrRelaySigBad = errors.New("relay_sig_bad")
)

// RelayBody is the five fields the Hub forwards in `body`, with presence. A nil pointer is absent; a pointer to "" is present and empty. Required fields are strings. `hops`, `to_address`, the Hub's own `relay` object and the
// dropped `from_cross_team_id` and `from_board_label` are never part of it.
type RelayBody struct {
	FromBoard    string  // required
	SubscriberID string  // required
	SessionName  *string // optional
	Content      string  // required
	To           *string // optional
}

// RelayText is everything a relay signature covers.
type RelayText struct {
	MessageID string
	Body      RelayBody
	// Sender is the sender's signing key fingerprint (computer_sig_fp); Target is the X25519 id of the computer it wants to reach, taken from that computer's certificate (never from the Hub's list).
	Sender, Target string
	HubID          string // normalized Hub origin A's connector registered with
	ServerID       string // the sender's server id at that Hub
	Ts             int64  // unix seconds
	Nonce          string // 16 random bytes, base64url
}

// RelayTextBytes is the one byte form that is signed: RelayTextPrefix, then each field as a presence flag (1 byte) and, when present, a 4-byte length and the bytes, in this order: message_id, from_board, subscriber_id, session_name,
// content, to, sender, target, hub_id, server_id, nonce; then ts as 8 bytes big-endian. nil for a value with a NUL byte in a short id field, or one that does not fit a length prefix. The content may hold any byte.
func RelayTextBytes(t RelayText) []byte {
	if !noNUL(t.MessageID, t.Body.FromBoard, t.Body.SubscriberID, t.Sender, t.Target, t.HubID, t.ServerID, t.Nonce) || (t.Body.SessionName != nil && !noNUL(*t.Body.SessionName)) || (t.Body.To != nil && !noNUL(*t.Body.To)) {
		return nil
	}
	if len(t.Body.Content) > 0xFFFFFFF {
		return nil
	}
	var out []byte
	put := func(present bool, s string) {
		if !present {
			out = append(out, 0)
			return
		}
		out = append(out, 1, byte(len(s)>>24), byte(len(s)>>16), byte(len(s)>>8), byte(len(s)))
		out = append(out, s...)
	}
	out = append(out, RelayTextPrefix...)
	put(true, t.MessageID)
	put(true, t.Body.FromBoard)
	put(true, t.Body.SubscriberID)
	put(t.Body.SessionName != nil, deref(t.Body.SessionName))
	put(true, t.Body.Content)
	put(t.Body.To != nil, deref(t.Body.To))
	put(true, t.Sender)
	put(true, t.Target)
	put(true, t.HubID)
	put(true, t.ServerID)
	put(true, t.Nonce)
	for i := 56; i >= 0; i -= 8 {
		out = append(out, byte(uint64(t.Ts)>>uint(i)))
	}
	return out
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// NewRelayNonce is 16 random bytes, base64url.
func NewRelayNonce() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return b64.EncodeToString(b[:]), nil
}

// SignRelay signs the text with this computer's signing key and returns the signature, base64url. The text's Sender must be this key's own fingerprint: a text naming another sender is refused (nil text bytes or a mismatch is ErrRelaySigBad).
func (c *ComputerSignKey) SignRelay(t RelayText) (string, error) {
	b := RelayTextBytes(t)
	if b == nil || t.Sender != c.Fingerprint() {
		return "", ErrRelaySigBad
	}
	return b64.EncodeToString(c.Sign(b)), nil
}

// VerifyRelaySig checks a relay signature over the text B recomputed from the values it will act on, with the signing key a verified certificate named (sigPK, base64url of 32 bytes). The sender in the text must be the fingerprint of
// that key, and the timestamp must be inside RelayWindow of now. B's own Hub id, server id and target come from B's side, never from the relay.
func VerifyRelaySig(sigPK string, t RelayText, sig string, now time.Time) error {
	pk, ok := fixedB64(sigPK, 43, ed25519.PublicKeySize)
	if !ok || t.Sender != ComputerSignFingerprint(pk) {
		return ErrRelaySigBad
	}
	b := RelayTextBytes(t)
	raw, err := b64.DecodeString(sig)
	if b == nil || err != nil || len(raw) != ed25519.SignatureSize {
		return ErrRelaySigBad
	}
	d := now.Unix() - t.Ts
	if d < -int64(RelayWindow/time.Second) || d > int64(RelayWindow/time.Second) {
		return ErrRelaySigBad
	}
	if !ed25519.Verify(pk, b, raw) {
		return ErrRelaySigBad
	}
	return nil
}

// RelayTarget is MUST E and design 9.3 in one place: the X25519 id A may name as `target`, taken only from a computer certificate A already verified (Verifier.VerifyComputerCert, whose anchor signature held) and only if that
// certificate's Hub id and server id equal the address A itself chose in its own cross-team setting (wantHubID, wantServerID), and it is inside its validity and not below the highest epoch A has seen (minEpoch). Otherwise it is
// ErrRelayTarget and A signs nothing: it never falls back to a value the Hub listed.
func RelayTarget(c ComputerCert, wantHubID, wantServerID string, minEpoch int64, now time.Time) (string, error) {
	wh := NormalizeHubID(wantHubID)
	if wh == "" || wantServerID == "" || c.HubID != wh || c.ServerID != wantServerID || c.Epoch < minEpoch {
		return "", ErrRelayTarget
	}
	if now.Add(certSkew).Before(time.Unix(c.NotBefore, 0)) || !now.Before(time.Unix(c.NotAfter, 0)) {
		return "", ErrRelayTarget
	}
	if _, ok := fixedB64(c.ComputerFP, 43, 32); !ok {
		return "", ErrRelayTarget
	}
	return c.ComputerFP, nil
}
