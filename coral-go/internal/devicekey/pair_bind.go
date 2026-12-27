package devicekey

import (
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"strings"
	"time"
)

// The pairing completion signal of rev 2 (task #29665, built in #29671; Hub #383101, #383168): the ok answer of a browser pairing carries person_bound, bind_mac and, only when the key holds a person,
// person_commit. Each is a MAC under the pairing's fragment secret, which only the browser and this computer hold, so no Hub and no label-only pairing can make a person_bound:true. Encoding: lp(x) is a
// two-byte big-endian length and then the bytes; pk_raw is exactly 65 bytes, computer_pub 32, the person id 46 ASCII bytes (hub-person-v1- and 32 lower-case hex), the bit one byte. Nothing is joined by a separator.
const (
	pairBindKeyInfo   = "coral-hub/device-keys/5/bind-mac"
	pairPersonKeyInfo = "coral-hub/device-keys/5/person-commit"
	pairBindTag       = "coral-hub/pair-bind/v2"
	pairPersonTag     = "coral-hub/pair-person/v2"
)

// ErrPairBindSize is a value out of size or form. It is raised before any MAC is made.
var ErrPairBindSize = errors.New("devicekey: a pairing value is out of size or form")

// PairBindInput is what one pairing's signal is made from. Person is "" when the key holds none.
type PairBindInput struct {
	UserCode        string
	PK, ComputerPub []byte
	Computer, Link  string
	Person          string
}

// ValidPairPerson reports whether p is a person id of a known version: hub-person-v1- and 32 lower-case hex, 46 bytes.
func ValidPairPerson(p string) bool {
	if len(p) != 46 || !strings.HasPrefix(p, "hub-person-v1-") {
		return false
	}
	for i := 14; i < len(p); i++ {
		if c := p[i]; !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func (in PairBindInput) check(withPerson bool) error {
	switch {
	case len(in.PK) != 65, len(in.ComputerPub) != 32, len(in.UserCode) > 0xffff, len(in.Computer) > 0xffff, len(in.Link) > 0xffff:
		return ErrPairBindSize
	case withPerson && !ValidPairPerson(in.Person):
		return ErrPairBindSize
	}
	return nil
}

func lenPrefixed(b []byte) []byte { return append([]byte{byte(len(b) >> 8), byte(len(b))}, b...) }

func (in PairBindInput) common() []byte {
	out := lenPrefixed([]byte(in.UserCode))
	out = append(out, in.PK...)
	out = append(out, in.ComputerPub...)
	out = append(out, lenPrefixed([]byte(in.Computer))...)
	return append(out, lenPrefixed([]byte(in.Link))...)
}

func hmacOf(key []byte, parts ...[]byte) []byte {
	h := hmac.New(sha256.New, key)
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

// PairPersonCommit commits to the exact stored person id for this key, computer and link.
func PairPersonCommit(secret []byte, in PairBindInput) ([]byte, error) {
	if len(secret) != 16 || in.check(true) != nil {
		return nil, ErrPairBindSize
	}
	return hmacOf(macKey(secret, pairPersonKeyInfo), []byte(pairPersonTag), in.common(), []byte(in.Person)), nil
}

// PairBindMAC covers the key, computer, link, the person bit and the commitment (empty when the bit is 0).
func PairBindMAC(secret []byte, in PairBindInput, bound bool, commit []byte) ([]byte, error) {
	if len(secret) != 16 || in.check(false) != nil || (bound != (len(commit) == sha256.Size)) || (!bound && len(commit) != 0) {
		return nil, ErrPairBindSize
	}
	bit := byte(0)
	if bound {
		bit = 1
	}
	return hmacOf(macKey(secret, pairBindKeyInfo), []byte(pairBindTag), in.common(), []byte{bit}, lenPrefixed(commit)), nil
}

// DecodeCanonicalMAC reads a 32-byte MAC from its wire form: base64url without padding, in canonical form only. A value with a character outside the alphabet, padding, a line break or non-zero trailing bits is refused
// (Go's decoder skips line breaks, so the value is also encoded again and must be the same text).
func DecodeCanonicalMAC(s string) ([]byte, bool) {
	b, err := b64.DecodeString(s)
	if err != nil || len(b) != sha256.Size || b64.EncodeToString(b) != s {
		return nil, false
	}
	return b, true
}

// Bind makes the signal for an accepted pairing while the secret is still held: person_bound is whether the stored key holds in.Person (then in.Person must be a valid id; when it is not bound the person is not used).
// The two values are made here once, at Allow; nothing keeps the secret to make them again.
func (h *SecretHold) Bind(in PairBindInput, bound bool, now time.Time) (bindMAC, commit []byte, err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.aliveLocked(now) {
		return nil, nil, ErrPairingNoSecret
	}
	if bound {
		if commit, err = PairPersonCommit(h.secret, in); err != nil {
			return nil, nil, err
		}
	}
	if bindMAC, err = PairBindMAC(h.secret, in, bound, commit); err != nil {
		return nil, nil, err
	}
	return bindMAC, commit, nil
}
