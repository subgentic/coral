package devicekey

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/store"
)

// Cross-computer relays (#21890, slice 2, design note v6): the anchor passkey certifies a computer's Ed25519 signing key; the owner of the receiving computer signs a grant for a computer of another owner; the anchor signs a
// revoke record. This file only parses and verifies those three statements (no relay, no route, no storage of its own: slices 3 to 5). Each has its own domain prefix, and every variable field is length-prefixed (MUST H) so
// no value can shift into the next field; a value with a NUL byte is refused as well.

const (
	computerCertPrefix   = "coral-hub/device-keys/5/computer-cert"
	relayGrantPrefix     = "coral-hub/device-keys/5/relay-grant"
	computerRevokePrefix = "coral-hub/device-keys/5/computer-revoke"
	// RelayTextPrefix is the domain prefix of the relay signature text itself (slice 3). It is here so the four texts' prefixes live in one place and the cross-presentation test can name all four.
	RelayTextPrefix = "coral-hub/device-keys/5/relay-text"

	// ComputerCertDefaultLife is what the Hub asks for; ComputerCertMaxLife is the ceiling B enforces (Security: 30 days by default, 90 at most). A grant's ceiling is the same.
	ComputerCertDefaultLife = 30 * 24 * time.Hour
	ComputerCertMaxLife     = 90 * 24 * time.Hour
	RelayGrantMaxLife       = 90 * 24 * time.Hour

	// KindMessage and KindArtifact are the relay kinds a grant may name (a bitmask): nothing else is a relay kind.
	KindMessage  = 1
	KindArtifact = 2

	maxRelayField = 255 // the longest server id, Hub id or board name
	maxGrantBoard = 32  // boards in one grant
)

// ErrNotGranted is code relay_not_granted: no valid grant covers this computer, board and kind.
var ErrNotGranted = errors.New("relay_not_granted")

// noNUL reports whether every field has no 0x00 byte and fits a length prefix.
func noNUL(fields ...string) bool {
	for _, f := range fields {
		if strings.IndexByte(f, 0) >= 0 || len(f) > 0xFFFF {
			return false
		}
	}
	return true
}

// lp is the 4-byte big-endian length followed by the bytes.
func lp(h interface{ Write([]byte) (int, error) }, b []byte) {
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(len(b)))
	h.Write(n[:])
	h.Write(b)
}

func be8(h interface{ Write([]byte) (int, error) }, ns ...int64) {
	for _, n := range ns {
		var b [8]byte
		binary.BigEndian.PutUint64(b[:], uint64(n))
		h.Write(b[:])
	}
}

// NormalizeHubID is the one spelling of a Hub origin the signed texts carry and B compares (design 9.4): https, lower-case host, the default port 443 dropped, any other port kept, no user, path (other than "/"), query or
// fragment, and no trailing slash. http is accepted only for a loopback host (localhost, 127.0.0.1, ::1: a Hub on this computer in development), so a plain-http Hub origin never names a real Hub. "" is returned for anything else.
func NormalizeHubID(s string) string {
	if len(s) == 0 || len(s) > maxRelayField || strings.ContainsAny(s, "\x00 \t\r\n") {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "https" && u.Scheme != "http" || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme == "http" && host != "localhost" && host != "127.0.0.1" && host != "::1" {
		return ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	port := u.Port()
	if (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
		port = ""
	}
	if port != "" {
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return ""
		}
		host += ":" + port
	}
	return u.Scheme + "://" + host
}

func idOK(s string) bool { return s != "" && len(s) <= maxRelayField && noNUL(s) }

// ---- computer certificate ----

// ComputerCert is the anchor's statement about one computer: its Ed25519 signing key, its X25519 id (the `target` a sender names, MUST F), the Hub it is registered at and its server id there. The assertion fields are the browser's WebAuthn answer.
type ComputerCert struct {
	OwnerKID          string // the anchor's kid, 43 characters
	Label             string
	ComputerSigPK     string // 32 raw bytes, base64url
	ComputerFP        string // the X25519 computer id, 43 characters
	HubID             string // normalized Hub origin
	ServerID          string
	NotBefore         int64
	NotAfter          int64
	Epoch             int64
	AuthenticatorData string
	ClientDataJSON    string
	Signature         string
}

// ComputerCertChallenge is SHA-256 of the prefix and the length-prefixed owner_kid, label, signing key (raw), X25519 id, Hub id and server id, then not_before, not_after and epoch as 8 bytes big-endian each. A value with a NUL byte
// has no challenge (nil).
func ComputerCertChallenge(c ComputerCert) []byte {
	pk, ok := fixedB64(c.ComputerSigPK, 43, 32)
	if !ok || !noNUL(c.OwnerKID, c.Label, c.ComputerFP, c.HubID, c.ServerID) {
		return nil
	}
	h := sha256.New()
	h.Write([]byte(computerCertPrefix))
	for _, f := range [][]byte{[]byte(c.OwnerKID), []byte(c.Label), pk, []byte(c.ComputerFP), []byte(c.HubID), []byte(c.ServerID)} {
		lp(h, f)
	}
	be8(h, c.NotBefore, c.NotAfter, c.Epoch)
	return h.Sum(nil)
}

var computerCertKeys = []string{"owner_kid", "label", "computer_sig_pk", "computer", "hub_id", "server_id", "not_before", "not_after", "epoch", "authenticator_data", "client_data_json", "signature"}

// strictFields reads a base64url JSON object with exactly the wanted keys into strings and numbers. Over CertHeaderMax, not base64url, not strict JSON, a missing, extra or repeated key or a wrong type is bad_form.
func strictFields(header string, keys []string, nums ...string) (map[string]string, map[string]int64, error) {
	if header == "" || len(header) > CertHeaderMax {
		return nil, nil, ErrBadForm
	}
	raw, err := b64.DecodeString(header)
	if err != nil {
		return nil, nil, ErrBadForm
	}
	m, ok := strictObject(raw)
	if !ok || len(m) != len(keys) {
		return nil, nil, ErrBadForm
	}
	isNum := map[string]bool{}
	for _, n := range nums {
		isNum[n] = true
	}
	ss, ns := map[string]string{}, map[string]int64{}
	for _, k := range keys {
		r, has := m[k]
		if !has {
			return nil, nil, ErrBadForm
		}
		if isNum[k] {
			t := string(bytes.TrimSpace(r))
			n, perr := strconv.ParseInt(t, 10, 64)
			if !plainInt(t) || perr != nil {
				return nil, nil, ErrBadForm
			}
			ns[k] = n
			continue
		}
		var s string
		if json.Unmarshal(r, &s) != nil {
			return nil, nil, ErrBadForm
		}
		ss[k] = s
	}
	return ss, ns, nil
}

func assertionFieldsOK(a, c, s string) bool {
	return len(a) <= maxCertField && len(c) <= maxCertField && len(s) <= maxCertField
}

// ParseComputerCert reads a computer certificate (the relay_cert value): strict, size-capped, the label rule, a signing key of 32 bytes, an X25519 id of 43 characters, a normalized Hub id, a server id, a window of at most ComputerCertMaxLife.
func ParseComputerCert(header string) (ComputerCert, error) {
	s, n, err := strictFields(header, computerCertKeys, "not_before", "not_after", "epoch")
	if err != nil {
		return ComputerCert{}, err
	}
	c := ComputerCert{OwnerKID: s["owner_kid"], Label: s["label"], ComputerSigPK: s["computer_sig_pk"], ComputerFP: s["computer"], HubID: s["hub_id"], ServerID: s["server_id"],
		NotBefore: n["not_before"], NotAfter: n["not_after"], Epoch: n["epoch"], AuthenticatorData: s["authenticator_data"], ClientDataJSON: s["client_data_json"], Signature: s["signature"]}
	if c.NotBefore < 1 || c.NotAfter <= c.NotBefore || c.Epoch < 0 || c.Epoch > 9_999_999_999_999 || time.Duration(c.NotAfter-c.NotBefore)*time.Second > ComputerCertMaxLife {
		return ComputerCert{}, ErrBadForm
	}
	if _, ok := fixedB64(c.OwnerKID, 43, 32); !ok {
		return ComputerCert{}, ErrBadForm
	}
	if _, ok := fixedB64(c.ComputerSigPK, 43, 32); !ok {
		return ComputerCert{}, ErrBadForm
	}
	if _, ok := fixedB64(c.ComputerFP, 43, 32); !ok {
		return ComputerCert{}, ErrBadForm
	}
	if !LabelOK(c.Label) || !noNUL(c.Label) || !idOK(c.ServerID) || NormalizeHubID(c.HubID) != c.HubID || c.HubID == "" || !assertionFieldsOK(c.AuthenticatorData, c.ClientDataJSON, c.Signature) {
		return ComputerCert{}, ErrBadForm
	}
	return c, nil
}

// ComputerSigFP is the fingerprint of the certificate's signing key (what a relay signature and a revoke name).
func (c ComputerCert) ComputerSigFP() string {
	pk, _ := fixedB64(c.ComputerSigPK, 43, 32)
	return ComputerSignFingerprint(pk)
}

// ComputerRevokedFunc says whether the anchor revoked the computer's signing key (fingerprint) at an epoch at or above the given one: B's durable revoke store (slice 4/5).
type ComputerRevokedFunc func(ctx context.Context, ownerKID, sigFP string) (bool, error)

// VerifyComputerCert checks a computer certificate the way B does for a relay of the same owner. The order is cheap first, one fixed code per class: form and size, the listed anchor, the Hub id and server id against B's own stamp
// (wantHubID, wantServerID: B's values, never the relay's; the Hub id is compared in its normalized spelling), the validity window (skew 5 minutes), the epoch against the highest seen for the anchor, the revoke list, and only then the
// P-256 assertion. After it verified the epoch is adopted (the highest seen in any certificate). It returns the certificate; the relay signature, the target and the allowlist are the caller's next checks.
func (v *Verifier) VerifyComputerCert(ctx context.Context, header, wantHubID, wantServerID string, revoked ComputerRevokedFunc, now time.Time) (ComputerCert, error) {
	if v.Owner == nil {
		return ComputerCert{}, ErrCertNotAllowed
	}
	c, err := ParseComputerCert(header)
	if err != nil {
		return ComputerCert{}, err
	}
	anchor, has, err := v.Owner.OwnerAnchorRow(ctx)
	if err != nil {
		return ComputerCert{}, err
	}
	if !has || anchor.KID != c.OwnerKID {
		return ComputerCert{}, ErrBadSignature // an unlisted owner reads like any bad signature
	}
	if wh := NormalizeHubID(wantHubID); wh == "" || wh != c.HubID || wantServerID == "" || wantServerID != c.ServerID {
		return ComputerCert{}, ErrCertNotAllowed // MUST B: the certificate never authorizes a Hub or server id it was not issued for
	}
	if now.Add(certSkew).Before(time.Unix(c.NotBefore, 0)) || !now.Before(time.Unix(c.NotAfter, 0)) {
		return ComputerCert{}, ErrCertExpired
	}
	cur, err := v.Owner.OwnerEpoch(ctx, anchor.KID)
	if err != nil {
		return ComputerCert{}, err
	}
	if c.Epoch < cur {
		return ComputerCert{}, ErrCertEpoch
	}
	if revoked != nil {
		gone, err := revoked(ctx, anchor.KID, c.ComputerSigFP())
		if err != nil {
			return ComputerCert{}, err
		}
		if gone {
			return ComputerCert{}, ErrCertNotAllowed
		}
	}
	ch := ComputerCertChallenge(c)
	if ch == nil || !v.anchorAssertion(ch, c.AuthenticatorData, c.ClientDataJSON, c.Signature, anchor) {
		return ComputerCert{}, ErrBadSignature
	}
	if err := v.adoptEpoch(ctx, anchor.KID, c.Epoch, now); err != nil {
		return ComputerCert{}, err
	}
	return c, nil
}

// adoptEpoch stores a verified statement's epoch as the highest seen. An epoch equal to the stored one is nothing to do; one more than the step cap above it is bad_form.
func (v *Verifier) adoptEpoch(ctx context.Context, ownerKID string, epoch int64, now time.Time) error {
	switch err := v.Owner.RaiseOwnerEpoch(ctx, ownerKID, epoch, now); {
	case errors.Is(err, store.ErrEpochLower):
		return ErrCertEpoch
	case errors.Is(err, store.ErrEpochJump):
		return ErrBadForm
	default:
		return err
	}
}

// ---- relay grant ----

// RelayGrant is the signed statement of B's owner that one computer of another owner (named by its signing key, never by its owner) may relay to the named boards, for the named kinds, until not_after. Boards are sorted and distinct.
type RelayGrant struct {
	GrantingOwnerKID  string
	GranteeSigFP      string // the grantee computer's signing key fingerprint
	GranteeHubID      string // normalized
	GranteeServerID   string
	Kinds             int // bitmask of KindMessage, KindArtifact
	Boards            []string
	NotBefore         int64
	NotAfter          int64
	Epoch             int64
	AuthenticatorData string
	ClientDataJSON    string
	Signature         string
}

// RelayGrantChallenge is SHA-256 of the prefix and the length-prefixed granting_owner_kid, grantee_computer_sig_fp, grantee Hub id and server id, then the kinds (4 bytes), the number of boards (4 bytes) and each board length-prefixed in
// sorted order, then not_before, not_after and epoch (8 bytes each). nil when a value has a NUL byte, no board, or the boards are not sorted and distinct.
func RelayGrantChallenge(g RelayGrant) []byte {
	if !noNUL(g.GrantingOwnerKID, g.GranteeSigFP, g.GranteeHubID, g.GranteeServerID) || !noNUL(g.Boards...) || len(g.Boards) == 0 || !boardsSorted(g.Boards) {
		return nil
	}
	h := sha256.New()
	h.Write([]byte(relayGrantPrefix))
	for _, f := range []string{g.GrantingOwnerKID, g.GranteeSigFP, g.GranteeHubID, g.GranteeServerID} {
		lp(h, []byte(f))
	}
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(g.Kinds))
	h.Write(n[:])
	binary.BigEndian.PutUint32(n[:], uint32(len(g.Boards)))
	h.Write(n[:])
	for _, b := range g.Boards {
		lp(h, []byte(b))
	}
	be8(h, g.NotBefore, g.NotAfter, g.Epoch)
	return h.Sum(nil)
}

func boardsSorted(b []string) bool {
	for i := range b {
		if b[i] == "" || (i > 0 && b[i-1] >= b[i]) {
			return false
		}
	}
	return true
}

var relayGrantKeys = []string{"granting_owner_kid", "grantee_computer_sig_fp", "grantee_hub_id", "grantee_server_id", "kinds", "boards", "not_before", "not_after", "epoch", "authenticator_data", "client_data_json", "signature"}

// ParseRelayGrant reads a relay grant: strict, size-capped, kinds 1 to 3, one to 32 sorted distinct non-empty boards, a window of at most RelayGrantMaxLife.
func ParseRelayGrant(header string) (RelayGrant, error) {
	if header == "" || len(header) > CertHeaderMax {
		return RelayGrant{}, ErrBadForm
	}
	raw, err := b64.DecodeString(header)
	if err != nil {
		return RelayGrant{}, ErrBadForm
	}
	m, ok := strictObject(raw)
	if !ok || len(m) != len(relayGrantKeys) {
		return RelayGrant{}, ErrBadForm
	}
	var boards []string
	br, has := m["boards"]
	if !has || json.Unmarshal(br, &boards) != nil {
		return RelayGrant{}, ErrBadForm
	}
	// the other keys go through the same strict reader, with boards stood in by an empty string
	flat := map[string]json.RawMessage{}
	for k, r := range m {
		flat[k] = r
	}
	flat["boards"] = json.RawMessage(`""`)
	fb, _ := json.Marshal(flat)
	s, n, err := strictFields(b64.EncodeToString(fb), relayGrantKeys, "kinds", "not_before", "not_after", "epoch")
	if err != nil {
		return RelayGrant{}, err
	}
	g := RelayGrant{GrantingOwnerKID: s["granting_owner_kid"], GranteeSigFP: s["grantee_computer_sig_fp"], GranteeHubID: s["grantee_hub_id"], GranteeServerID: s["grantee_server_id"],
		Kinds: int(n["kinds"]), Boards: boards, NotBefore: n["not_before"], NotAfter: n["not_after"], Epoch: n["epoch"], AuthenticatorData: s["authenticator_data"], ClientDataJSON: s["client_data_json"], Signature: s["signature"]}
	if n["kinds"] < 1 || n["kinds"] > KindMessage|KindArtifact || g.NotBefore < 1 || g.NotAfter <= g.NotBefore || g.Epoch < 0 || g.Epoch > 9_999_999_999_999 || time.Duration(g.NotAfter-g.NotBefore)*time.Second > RelayGrantMaxLife {
		return RelayGrant{}, ErrBadForm
	}
	if len(g.Boards) == 0 || len(g.Boards) > maxGrantBoard || !boardsSorted(g.Boards) {
		return RelayGrant{}, ErrBadForm
	}
	for _, b := range g.Boards {
		if !idOK(b) {
			return RelayGrant{}, ErrBadForm
		}
	}
	if _, ok := fixedB64(g.GrantingOwnerKID, 43, 32); !ok {
		return RelayGrant{}, ErrBadForm
	}
	if _, ok := fixedB64(g.GranteeSigFP, 43, 32); !ok {
		return RelayGrant{}, ErrBadForm
	}
	if !idOK(g.GranteeServerID) || g.GranteeHubID == "" || NormalizeHubID(g.GranteeHubID) != g.GranteeHubID || !assertionFieldsOK(g.AuthenticatorData, g.ClientDataJSON, g.Signature) {
		return RelayGrant{}, ErrBadForm
	}
	return g, nil
}

// VerifyRelayGrant checks a grant B's own anchor signed (grants are inbound authority: only the owner of the receiving computer can make one). Form, the listed anchor, the window, the epoch, then the assertion. Whether the person at B
// pressed Keep is the store's (slice 4/5): a verified grant alone authorizes nothing.
func (v *Verifier) VerifyRelayGrant(ctx context.Context, header string, now time.Time) (RelayGrant, error) {
	if v.Owner == nil {
		return RelayGrant{}, ErrCertNotAllowed
	}
	g, err := ParseRelayGrant(header)
	if err != nil {
		return RelayGrant{}, err
	}
	anchor, has, err := v.Owner.OwnerAnchorRow(ctx)
	if err != nil {
		return RelayGrant{}, err
	}
	if !has || anchor.KID != g.GrantingOwnerKID {
		return RelayGrant{}, ErrBadSignature
	}
	if now.Add(certSkew).Before(time.Unix(g.NotBefore, 0)) || !now.Before(time.Unix(g.NotAfter, 0)) {
		return RelayGrant{}, ErrCertExpired
	}
	cur, err := v.Owner.OwnerEpoch(ctx, anchor.KID)
	if err != nil {
		return RelayGrant{}, err
	}
	if g.Epoch < cur {
		return RelayGrant{}, ErrCertEpoch
	}
	ch := RelayGrantChallenge(g)
	if ch == nil || !v.anchorAssertion(ch, g.AuthenticatorData, g.ClientDataJSON, g.Signature, anchor) {
		return RelayGrant{}, ErrBadSignature
	}
	if err := v.adoptEpoch(ctx, anchor.KID, g.Epoch, now); err != nil {
		return RelayGrant{}, err
	}
	return g, nil
}

// Covers reports whether the grant names this computer (signing key fingerprint, Hub id and server id), the kind and the board, and is inside its window. The board names are compared exactly.
func (g RelayGrant) Covers(sigFP, hubID, serverID string, kind int, board string, now time.Time) bool {
	if g.GranteeSigFP != sigFP || g.GranteeHubID != NormalizeHubID(hubID) || g.GranteeServerID != serverID || g.Kinds&kind != kind || kind == 0 {
		return false
	}
	if now.Add(certSkew).Before(time.Unix(g.NotBefore, 0)) || !now.Before(time.Unix(g.NotAfter, 0)) {
		return false
	}
	i := sort.SearchStrings(g.Boards, board)
	return i < len(g.Boards) && g.Boards[i] == board
}

// ---- computer revoke ----

// ComputerRevoke is the anchor's statement that one computer's signing key is void from this epoch on (MUST A). It is carried to every computer that must refuse it.
type ComputerRevoke struct {
	OwnerKID          string
	ComputerSigFP     string
	Epoch             int64
	IssuedAt          int64
	AuthenticatorData string
	ClientDataJSON    string
	Signature         string
}

// ComputerRevokeChallenge is SHA-256 of the prefix, the length-prefixed owner_kid and computer_sig_fp, then epoch and issued_at as 8 bytes big-endian each. nil on a NUL byte.
func ComputerRevokeChallenge(r ComputerRevoke) []byte {
	if !noNUL(r.OwnerKID, r.ComputerSigFP) {
		return nil
	}
	h := sha256.New()
	h.Write([]byte(computerRevokePrefix))
	lp(h, []byte(r.OwnerKID))
	lp(h, []byte(r.ComputerSigFP))
	be8(h, r.Epoch, r.IssuedAt)
	return h.Sum(nil)
}

var computerRevokeKeys = []string{"owner_kid", "computer_sig_fp", "epoch", "issued_at", "authenticator_data", "client_data_json", "signature"}

// ParseComputerRevoke reads a revoke record: strict, size-capped, both ids 43 characters.
func ParseComputerRevoke(header string) (ComputerRevoke, error) {
	s, n, err := strictFields(header, computerRevokeKeys, "epoch", "issued_at")
	if err != nil {
		return ComputerRevoke{}, err
	}
	r := ComputerRevoke{OwnerKID: s["owner_kid"], ComputerSigFP: s["computer_sig_fp"], Epoch: n["epoch"], IssuedAt: n["issued_at"], AuthenticatorData: s["authenticator_data"], ClientDataJSON: s["client_data_json"], Signature: s["signature"]}
	if r.Epoch < 0 || r.Epoch > 9_999_999_999_999 || r.IssuedAt < 1 || !assertionFieldsOK(r.AuthenticatorData, r.ClientDataJSON, r.Signature) {
		return ComputerRevoke{}, ErrBadForm
	}
	if _, ok := fixedB64(r.OwnerKID, 43, 32); !ok {
		return ComputerRevoke{}, ErrBadForm
	}
	if _, ok := fixedB64(r.ComputerSigFP, 43, 32); !ok {
		return ComputerRevoke{}, ErrBadForm
	}
	return r, nil
}

// VerifyComputerRevoke checks a revoke record the way applyRevoke checks an epoch statement: form, the listed anchor, the epoch (lower than stored is cert_epoch, beyond the step cap bad_form), then the assertion, then adopts the epoch.
// It works whatever the relay setting: revoking is never refused for a setting. The caller stores (owner, fingerprint, epoch) durably.
func (v *Verifier) VerifyComputerRevoke(ctx context.Context, header string, now time.Time) (ComputerRevoke, error) {
	if v.Owner == nil {
		return ComputerRevoke{}, ErrCertNotAllowed
	}
	r, err := ParseComputerRevoke(header)
	if err != nil {
		return ComputerRevoke{}, err
	}
	anchor, has, err := v.Owner.OwnerAnchorRow(ctx)
	if err != nil {
		return ComputerRevoke{}, err
	}
	if !has || anchor.KID != r.OwnerKID {
		return ComputerRevoke{}, ErrBadSignature
	}
	cur, err := v.Owner.OwnerEpoch(ctx, anchor.KID)
	if err != nil {
		return ComputerRevoke{}, err
	}
	if r.Epoch < cur {
		return ComputerRevoke{}, ErrCertEpoch
	}
	if r.Epoch-cur > store.EpochStepCap {
		return ComputerRevoke{}, ErrBadForm
	}
	ch := ComputerRevokeChallenge(r)
	if ch == nil || !v.anchorAssertion(ch, r.AuthenticatorData, r.ClientDataJSON, r.Signature, anchor) {
		return ComputerRevoke{}, ErrBadSignature
	}
	if err := v.adoptEpoch(ctx, anchor.KID, r.Epoch, now); err != nil {
		return ComputerRevoke{}, err
	}
	return r, nil
}

// CheckOwnCert is the rule for storing a certificate as THIS computer's own (#21890 slice 6b): it must be for this computer's own signing key and its own X25519 id. A valid certificate for another computer is
// refused with cert_not_allowed, whoever's anchor signed it.
func CheckOwnCert(c ComputerCert, ownSigFP, ownComputerFP string) error {
	if ownSigFP == "" || c.ComputerSigFP() != ownSigFP || c.ComputerFP != ownComputerFP {
		return ErrCertNotAllowed
	}
	return nil
}
