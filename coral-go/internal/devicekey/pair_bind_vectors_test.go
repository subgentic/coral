package devicekey

// Rev 2 known-answer vectors for the pairing completion signal (task #29665, Hub #383130). FIXTURE ONLY: nothing in the production pairing path uses these functions; they are the
// reference the build will be held to. testdata/pair_bind_vectors.json is read by this test and (later) by the browser's test, so both sides agree on the same bytes.
//
//	go test ./internal/devicekey -run TestPairBindVectors                              verify the file
//	UPDATE_PAIR_BIND_VECTORS=1 go test ./internal/devicekey -run TestPairBindVectors   rewrite it

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

const (
	bindKeyInfo   = "coral-hub/device-keys/5/bind-mac"
	personKeyInfo = "coral-hub/device-keys/5/person-commit"
	bindTag       = "coral-hub/pair-bind/v2"
	personTag     = "coral-hub/pair-person/v2"
	vectorsFile   = "testdata/pair_bind_vectors.json"
)

var errBindSize = errors.New("a field is out of size")

// bindIn is every value one pairing's MACs are made from.
type bindIn struct {
	Secret, UserCode, PK, ComputerPub, Computer, Link []byte
	Person                                            string // "" when the key holds none
}

func lenp(b []byte) []byte {
	return append([]byte{byte(len(b) >> 8), byte(len(b))}, b...)
}

func (in bindIn) check(withPerson bool) error {
	switch {
	case len(in.Secret) != 16, len(in.PK) != 65, len(in.ComputerPub) != 32, len(in.UserCode) > 0xffff, len(in.Computer) > 0xffff, len(in.Link) > 0xffff:
		return errBindSize
	case withPerson && !validPerson(in.Person):
		return errBindSize
	}
	return nil
}

func validPerson(p string) bool {
	if len(p) != 46 || !strings.HasPrefix(p, "hub-person-v1-") {
		return false
	}
	for _, c := range p[14:] {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func mac(key []byte, parts ...[]byte) []byte {
	h := hmac.New(sha256.New, key)
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

// personCommit commits to the exact stored person id for this key, computer and link.
func personCommit(in bindIn) ([]byte, error) {
	if err := in.check(true); err != nil {
		return nil, err
	}
	return mac(macKey(in.Secret, personKeyInfo), []byte(personTag), lenp(in.UserCode), in.PK, in.ComputerPub, lenp(in.Computer), lenp(in.Link), []byte(in.Person)), nil
}

// bindMAC covers the key, computer, link, the person bit and the commitment (empty when the bit is 0).
func bindMAC(in bindIn, bit bool, commit []byte) ([]byte, error) {
	if err := in.check(false); err != nil {
		return nil, err
	}
	b := byte(0)
	if bit {
		b = 1
	}
	return mac(macKey(in.Secret, bindKeyInfo), []byte(bindTag), lenp(in.UserCode), in.PK, in.ComputerPub, lenp(in.Computer), lenp(in.Link), []byte{b}, lenp(commit)), nil
}

// answer is the ok answer of POST /api/device-keys/pair as the browser reads it. A field the answer lacks is nil / absent.
type answer struct {
	Computer     string  `json:"computer"`
	Link         *string `json:"link,omitempty"`
	PersonBound  *bool   `json:"person_bound,omitempty"`
	ReplyMAC     string  `json:"reply_mac"`
	BindMAC      *string `json:"bind_mac,omitempty"`
	PersonCommit *string `json:"person_commit,omitempty"`
}

type verdict struct {
	ReplyMAC     bool  `json:"reply_mac"`
	BindMAC      bool  `json:"bind_mac"`
	PersonCommit *bool `json:"person_commit"`  // null when the answer claims no person
	PinPerson    bool  `json:"pin_person"`     // the browser pins an expected person
	PinLabelOnly bool  `json:"pin_label_only"` // the LEGACY path only: a label-only pin, which never enables name editing
	// DedicatedPath is what the person-bound path does with this answer: "pin" only when pin_person, otherwise "refuse": it creates or replaces NO pin and only counts the refusal.
	DedicatedPath string `json:"dedicated_path"`
}

// browser is what the browser knows itself: its own key, the secret from its link's fragment, what it enrolled, and the person the Hub says it is.
type browser struct {
	SecretHex      string `json:"secret_hex"`
	UserCode       string `json:"user_code"`
	PKHex          string `json:"pk_hex"`
	ComputerPubHex string `json:"computer_pub_hex"`
	Computer       string `json:"computer"`
	Link           string `json:"link"`
	ExpectedPerson string `json:"expected_hub_person"`
}

func (b browser) in(t *testing.T) bindIn {
	return bindIn{Secret: unhex(t, b.SecretHex), UserCode: []byte(b.UserCode), PK: unhex(t, b.PKHex), ComputerPub: unhex(t, b.ComputerPubHex), Computer: []byte(b.Computer), Link: []byte(b.Link), Person: b.ExpectedPerson}
}

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	require.NoError(t, err)
	return b
}

func eq(a, b []byte) bool { return hmac.Equal(a, b) }

// verifyAnswer is the browser's rule from the rev 2 contract: every value is recomputed from the browser's own values, never read from the answer.
func verifyAnswer(t *testing.T, b browser, a answer) verdict {
	t.Helper()
	v := verifyAnswerRaw(t, b, a)
	v.DedicatedPath = "refuse"
	if v.PinPerson {
		v.DedicatedPath = "pin"
	}
	return v
}

func verifyAnswerRaw(t *testing.T, b browser, a answer) verdict {
	t.Helper()
	in := b.in(t)
	var v verdict
	rep, repOK := canon32(a.ReplyMAC)
	v.ReplyMAC = repOK && eq(ReplyMAC(in.Secret, b.UserCode, in.PK, in.ComputerPub), rep)
	if a.Computer != b.Computer || a.Link == nil || *a.Link != b.Link || a.PersonBound == nil || a.BindMAC == nil { // an older Coral, or another computer or link: no person
		v.PinLabelOnly = v.ReplyMAC && a.Computer == b.Computer && a.PersonBound == nil && a.BindMAC == nil && a.Link == nil && a.PersonCommit == nil
		return v
	}
	var commit []byte
	if a.PersonCommit != nil {
		c, ok := canon32(*a.PersonCommit)
		if !ok {
			return v
		}
		commit = c
	}
	bit := *a.PersonBound
	if bit != (commit != nil) { // true needs a commitment, false must carry none
		return v
	}
	bm, bmOK := canon32(*a.BindMAC)
	if want, werr := bindMAC(in, bit, commit); bmOK && werr == nil {
		v.BindMAC = eq(want, bm)
	}
	if bit {
		ok := false
		if want, werr := personCommit(in); werr == nil {
			ok = eq(want, commit)
		}
		v.PersonCommit = &ok
	}
	v.PinPerson = v.ReplyMAC && v.BindMAC && bit && v.PersonCommit != nil && *v.PersonCommit
	v.PinLabelOnly = v.ReplyMAC && v.BindMAC && !bit
	return v
}

type vcase struct {
	Name     string  `json:"name"`
	Note     string  `json:"note"`
	Browser  browser `json:"browser"`
	Answer   answer  `json:"answer"`
	Hex      hexes   `json:"hex"`
	Expected verdict `json:"expected_verify"`
}

type hexes struct { // the values the CORRECT answer for the browser's own inputs would carry (empty when it carries none)
	ReplyMAC     string `json:"reply_mac"`
	BindMAC      string `json:"bind_mac"`
	PersonCommit string `json:"person_commit"`
}

type vpair struct {
	Name     string `json:"name"`
	Note     string `json:"note"`
	A, B     pairIn
	Distinct bool `json:"expected_distinct"`
}

type pairIn struct {
	UserCodeHex string `json:"user_code_hex"`
	LinkHex     string `json:"link_hex"`
	Bit         bool   `json:"person_bound"`
	BindMACHex  string `json:"bind_mac_hex"`
	CommitHex   string `json:"person_commit_hex"`
}

type refusal struct {
	Name           string  `json:"name"`
	Note           string  `json:"note"`
	Browser        browser `json:"browser"`
	ExpectedRefuse bool    `json:"expected_refused"`
}

// stampIn is the connector's stamp of who is asking or polling.
type stampIn struct {
	HubUser   string `json:"hub_user"`
	HubPerson string `json:"hub_person"`
}

// snapshot is what Allow sees in the SAME step as AddPairedKeyFor: the stored key row, re-read by kid, and the stamp held with the ask.
type snapshot struct {
	Name         string `json:"name"`
	Note         string `json:"note"`
	RemovedAt    int    `json:"row_removed_at"`
	RowLink      string `json:"row_link"`
	RowHubUser   string `json:"row_hub_user"`
	RowHubPerson string `json:"row_hub_person"`
	HeldLabel    string `json:"held_label"`
	HeldPerson   string `json:"held_person"`
	OwnerLabel   string `json:"link_owner_label"`
	PersonBound  bool   `json:"expected_person_bound"`
}

func (n snapshot) bound() bool {
	return n.RemovedAt == 0 && n.RowLink == "owner" && n.RowHubUser == "owner" && validPerson(n.HeldPerson) && n.RowHubPerson != "" && hmac.Equal([]byte(n.RowHubPerson), []byte(n.HeldPerson)) &&
		n.HeldLabel != "" && n.HeldLabel == n.OwnerLabel
}

type step struct {
	Op     string   `json:"op"` // allow | poll | restart
	Stamp  *stampIn `json:"stamp,omitempty"`
	Expect string   `json:"expect,omitempty"` // for a poll: refused | pending | ok_bound | ok_unbound
}

// sequence is the read-once state of one pairing: what a poll gets after an Allow. State is in memory only: a restart loses it and a later poll is refused (fail closed).
type sequence struct {
	Name         string  `json:"name"`
	Note         string  `json:"note"`
	Held         stampIn `json:"held_stamp"`
	BoundAtAllow bool    `json:"person_bound_at_allow"`
	Steps        []step  `json:"steps"`
}

// run models the contract: M2 (computed once at Allow, released once), M3 (same hub_user AND hub_person, constant time; an empty held person never gives a bound answer and ignores the poll's person).
func (q sequence) run(t *testing.T) []string {
	allowed, consumed, lost := false, false, false
	var out []string
	for _, st := range q.Steps {
		switch st.Op {
		case "allow":
			allowed = true
		case "restart":
			lost = true
		case "poll":
			switch {
			case lost || consumed:
				out = append(out, "refused")
			case !allowed:
				out = append(out, "pending")
			default:
				userOK := hmac.Equal([]byte(st.Stamp.HubUser), []byte(q.Held.HubUser))
				personOK := q.Held.HubPerson == "" || hmac.Equal([]byte(st.Stamp.HubPerson), []byte(q.Held.HubPerson))
				if !userOK || !personOK {
					out = append(out, "refused") // not consumed: the right asker can still read once
					continue
				}
				consumed = true
				if q.BoundAtAllow && q.Held.HubPerson != "" {
					out = append(out, "ok_bound")
				} else {
					out = append(out, "ok_unbound")
				}
			}
		default:
			t.Fatalf("unknown step %q", st.Op)
		}
	}
	return out
}

type vectorFile struct {
	Version   string            `json:"version"`
	Spec      map[string]string `json:"spec"`
	Cases     []vcase           `json:"cases"`
	Pairs     []vpair           `json:"encoding_pairs"`
	Refusals  []refusal         `json:"refusals"`
	Snapshots []snapshot        `json:"allow_snapshots"`
	Sequences []sequence        `json:"sequences"`
}

func s(b []byte) string   { return b64.EncodeToString(b) }
func sp(x string) *string { return &x }
func bp(x bool) *bool     { return &x }

func fixedBytes(label string, n int) []byte {
	var out []byte
	for i := 0; len(out) < n; i++ {
		h := sha256.Sum256([]byte(label + string(rune('0'+i))))
		out = append(out, h[:]...)
	}
	return out[:n]
}

// computerIDOf is the computer id as the Hub and the browser know it: the base64url of the SHA-256 of the computer key (43 characters).
func computerIDOf(pub []byte) string {
	h := sha256.Sum256(pub)
	return b64.EncodeToString(h[:])
}

// canon32 reads a 32-byte MAC only in canonical base64url without padding: strict decoding, and the same text again when encoded (Go skips line breaks, and a lax reader accepts trailing bits).
func canon32(x string) ([]byte, bool) {
	b, err := b64.DecodeString(x)
	if err != nil || len(b) != 32 || b64.EncodeToString(b) != x {
		return nil, false
	}
	return b, true
}

func baseBrowser() browser {
	pk := append([]byte{0x04}, fixedBytes("synthetic pk", 64)...)
	return browser{
		SecretHex: hex.EncodeToString(fixedBytes("synthetic secret", 16)), UserCode: "ABCD-EFGH", PKHex: hex.EncodeToString(pk),
		ComputerPubHex: hex.EncodeToString(fixedBytes("synthetic computer pub", 32)), Computer: computerIDOf(fixedBytes("synthetic computer pub", 32)), Link: "lnk-0123abcd",
		ExpectedPerson: personA,
	}
}

const (
	personA = "hub-person-v1-00112233445566778899aabbccddeeff"
	personB = "hub-person-v1-ffeeddccbbaa99887766554433221100"
)

// correct is the answer Coral would send for what the browser holds, with the person stored (or "" for none).
func correct(t *testing.T, b browser, stored string) (answer, hexes) {
	t.Helper()
	in := b.in(t)
	rep := ReplyMAC(in.Secret, b.UserCode, in.PK, in.ComputerPub)
	var commit []byte
	if stored != "" {
		c, err := personCommit(bindIn{Secret: in.Secret, UserCode: in.UserCode, PK: in.PK, ComputerPub: in.ComputerPub, Computer: in.Computer, Link: in.Link, Person: stored})
		require.NoError(t, err)
		commit = c
	}
	bm, err := bindMAC(in, stored != "", commit)
	require.NoError(t, err)
	a := answer{Computer: b.Computer, Link: sp(b.Link), PersonBound: bp(stored != ""), ReplyMAC: s(rep), BindMAC: sp(s(bm))}
	h := hexes{ReplyMAC: hex.EncodeToString(rep), BindMAC: hex.EncodeToString(bm)}
	if commit != nil {
		a.PersonCommit = sp(s(commit))
		h.PersonCommit = hex.EncodeToString(commit)
	}
	return a, h
}

func buildVectors(t *testing.T) vectorFile {
	base := baseBrowser()
	var cases []vcase
	add := func(name, note string, b browser, stored string, tamper func(*answer, *browser)) {
		a, h := correct(t, b, stored)
		if tamper != nil {
			tamper(&a, &b)
		}
		_, h = correct(t, b, stored) // the correct values for the browser's own inputs, after any change to them
		cases = append(cases, vcase{Name: name, Note: note, Browser: b, Answer: a, Hex: h})
	}
	add("positive_person_a", "person_bound true; reply_mac, bind_mac and person_commit all verify against the expected person A: the browser pins A", base, personA, nil)
	add("mismatch_expected_a_stored_b", "Coral stored person B, the browser expects A: person_commit fails, no person is pinned", base, personB, nil)
	add("unbound_guest", "a guest or non-owner pairing: person_bound false, no person_commit: label-only", base, "", nil)
	add("label_mismatch_unbound", "the stamp's label is not the link's confirmed owner label: Coral writes no person, so person_bound false (see allow_snapshots)", base, "", nil)
	add("legacy_already_listed_key", "the key was listed before (no person written): person_bound false though a stamp person was seen; label-only", base, "", nil)
	add("unstamped_pairing", "an old Hub sent no 128-bit person: person_bound false", base, "", nil)
	add("tamper_person_bound_false_to_true_no_commit", "an unbound answer flipped to true with no commitment", base, "", func(a *answer, _ *browser) { a.PersonBound = bp(true) })
	add("tamper_person_bound_false_to_true_with_commit", "flipped to true and a commitment for A added, but bind_mac is the false one", base, "", func(a *answer, b *browser) {
		in := b.in(t)
		c, _ := personCommit(in)
		a.PersonBound, a.PersonCommit = bp(true), sp(s(c))
	})
	add("tamper_person_bound_true_to_false", "a bound answer flipped to false (commitment dropped): bind_mac no longer verifies", base, personA, func(a *answer, _ *browser) { a.PersonBound, a.PersonCommit = bp(false), nil })
	add("tamper_link", "the answer names another link", base, personA, func(a *answer, _ *browser) { a.Link = sp("lnk-0123abce") })
	add("tamper_computer", "the answer names another computer", base, personA, func(a *answer, _ *browser) { a.Computer = computerIDOf(fixedBytes("another computer pub", 32)) })
	add("tamper_pk", "the browser's own key is not the one the MACs were made over", base, personA, func(_ *answer, b *browser) {
		pk := unhex(t, b.PKHex)
		pk[64] ^= 1
		b.PKHex = hex.EncodeToString(pk)
	})
	add("missing_person_commit", "person_bound true but no person_commit", base, personA, func(a *answer, _ *browser) { a.PersonCommit = nil })
	add("extra_person_commit", "person_bound false but a person_commit is present", base, "", func(a *answer, b *browser) {
		c, _ := personCommit(b.in(t))
		a.PersonCommit = sp(s(c))
	})
	add("cross_label_bind_mac_is_reply_mac", "bind_mac carries the reply key's MAC over the bind input", base, personA, func(a *answer, b *browser) {
		in := b.in(t)
		c, _ := personCommit(in)
		a.BindMAC = sp(s(mac(macKey(in.Secret, replyMACInfo), []byte(bindTag), lenp(in.UserCode), in.PK, in.ComputerPub, lenp(in.Computer), lenp(in.Link), []byte{1}, lenp(c))))
	})
	add("cross_label_person_commit_under_bind_key", "person_commit made with the bind key", base, personA, func(a *answer, b *browser) {
		in := b.in(t)
		a.PersonCommit = sp(s(mac(macKey(in.Secret, bindKeyInfo), []byte(personTag), lenp(in.UserCode), in.PK, in.ComputerPub, lenp(in.Computer), lenp(in.Link), []byte(personA))))
	})
	add("replayed_commit_of_another_pairing", "a person_commit from a pairing with another key", base, personA, func(a *answer, b *browser) {
		o := *b
		pk := unhex(t, o.PKHex)
		pk[1] ^= 1
		o.PKHex = hex.EncodeToString(pk)
		c, _ := personCommit(o.in(t))
		a.PersonCommit = sp(s(c))
	})
	add("v1_compat_answer", "an older Coral: only status, reply_mac and computer; the browser reads person_bound false and pins label-only", base, "", func(a *answer, _ *browser) {
		a.Link, a.PersonBound, a.BindMAC, a.PersonCommit = nil, nil, nil, nil
	})
	// a spelling of the same 32 bytes that a lax reader accepts: the last of 43 characters holds 4 bits and 2 that must be zero
	nonCanon := func(x string) string {
		const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
		i := strings.IndexByte(alphabet, x[len(x)-1])
		return x[:len(x)-1] + string(alphabet[i+1])
	}
	add("noncanonical_trailing_bits_reply_mac", "reply_mac with non-zero trailing bits: the same bytes to a lax reader, refused", base, personA, func(a *answer, _ *browser) { a.ReplyMAC = nonCanon(a.ReplyMAC) })
	add("noncanonical_trailing_bits_bind_mac", "bind_mac with non-zero trailing bits", base, personA, func(a *answer, _ *browser) { a.BindMAC = sp(nonCanon(*a.BindMAC)) })
	add("noncanonical_trailing_bits_person_commit", "person_commit with non-zero trailing bits", base, personA, func(a *answer, _ *browser) { a.PersonCommit = sp(nonCanon(*a.PersonCommit)) })
	add("padded_person_commit", "person_commit with = padding", base, personA, func(a *answer, _ *browser) { a.PersonCommit = sp(*a.PersonCommit + "=") })
	add("line_break_in_bind_mac", "bind_mac with a line break inside (Go's decoder would skip it)", base, personA, func(a *answer, _ *browser) { a.BindMAC = sp((*a.BindMAC)[:20] + "\n" + (*a.BindMAC)[20:]) })
	add("bad_base64_bind_mac", "a bind_mac that is not base64url", base, personA, func(a *answer, _ *browser) { a.BindMAC = sp("!!not-base64!!") })
	for i := range cases {
		cases[i].Expected = verifyAnswer(t, cases[i].Browser, cases[i].Answer)
	}

	// Pairs: inputs a naive join would run together must give different MACs.
	pairMake := func(userCode, link []byte, stored string) pairIn {
		b := base
		in := b.in(t)
		in.UserCode, in.Link = userCode, link
		var commit []byte
		if stored != "" {
			in.Person = stored
			commit, _ = personCommit(in)
		}
		bm, _ := bindMAC(in, stored != "", commit)
		return pairIn{UserCodeHex: hex.EncodeToString(userCode), LinkHex: hex.EncodeToString(link), Bit: stored != "", BindMACHex: hex.EncodeToString(bm), CommitHex: hex.EncodeToString(commit)}
	}
	pairs := []vpair{
		{Name: "shifted_boundary_user_code_link", Note: "user_code ab + link cde vs user_code abc + link de: a plain join is the same bytes; the length prefixes make the MACs differ",
			A: pairMake([]byte("ab"), []byte("cde"), personA), B: pairMake([]byte("abc"), []byte("de"), personA), Distinct: true},
		{Name: "nul_inside_a_field", Note: "a \\x00 inside user_code cannot move into link",
			A: pairMake([]byte("AB\x00CD"), []byte("x"), personA), B: pairMake([]byte("AB"), []byte("CD\x00x"), personA), Distinct: true},
		{Name: "bit_changes_the_mac", Note: "the same inputs with and without a stored person give different bind_mac",
			A: pairMake([]byte("AB"), []byte("x"), personA), B: pairMake([]byte("AB"), []byte("x"), ""), Distinct: true},
	}
	// Out of size: refused before any MAC is made.
	var refusals []refusal
	r := func(name, note string, mut func(*browser)) {
		b := base
		mut(&b)
		refusals = append(refusals, refusal{Name: name, Note: note, Browser: b, ExpectedRefuse: true})
	}
	r("pk_64_bytes", "pk_raw must be exactly 65 bytes", func(b *browser) { b.PKHex = b.PKHex[:128] })
	r("computer_pub_31_bytes", "computer_pub must be exactly 32 bytes", func(b *browser) { b.ComputerPubHex = b.ComputerPubHex[:62] })
	r("secret_15_bytes", "the secret must be exactly 16 bytes", func(b *browser) { b.SecretHex = b.SecretHex[:30] })
	r("person_45_chars", "the person id must be exactly 46 ASCII bytes", func(b *browser) { b.ExpectedPerson = personA[:45] })
	r("person_wrong_version", "the person id must start hub-person-v1-", func(b *browser) { b.ExpectedPerson = "hub-person-v2-" + personA[14:] })
	r("person_upper_case_hex", "the person id is lower-case hex", func(b *browser) { b.ExpectedPerson = personA[:14] + strings.ToUpper(personA[14:]) })
	r("person_not_hex", "the person id is hex", func(b *browser) { b.ExpectedPerson = personA[:14] + strings.Repeat("g", 32) })
	snap := func(name, note string, mut func(*snapshot), want bool) snapshot {
		n := snapshot{Name: name, Note: note, RowLink: "owner", RowHubUser: "owner", RowHubPerson: personA, HeldLabel: "abcd1234", HeldPerson: personA, OwnerLabel: "abcd1234"}
		mut(&n)
		n.PersonBound = want
		return n
	}
	snaps := []snapshot{
		snap("consistent_allow_snapshot", "active owner-pair row, stored person equals the held stamp person, label is the link's owner label: person_bound true", func(*snapshot) {}, true),
		snap("row_removed", "the row has removed_at set", func(n *snapshot) { n.RemovedAt = 1 }, false),
		snap("row_not_owner_pair", "the row's link is not the owner pair", func(n *snapshot) { n.RowLink = "lnk-other" }, false),
		snap("row_has_no_person", "an already-listed key: no person was written", func(n *snapshot) { n.RowHubPerson = "" }, false),
		snap("row_person_differs_from_held", "stored person is not the held stamp's", func(n *snapshot) { n.RowHubPerson = personB }, false),
		snap("label_mismatch", "the held stamp label is not the confirmed owner label", func(n *snapshot) { n.HeldLabel = "ffff0000" }, false),
		snap("held_person_empty", "the stamp carried no 128-bit person (old Hub)", func(n *snapshot) { n.HeldPerson = "" }, false),
		snap("held_person_invalid", "the held person is not a valid id", func(n *snapshot) { n.HeldPerson = personA[:45] }, false),
	}
	owner := stampIn{HubUser: "abcd1234", HubPerson: personA}
	other := stampIn{HubUser: "abcd1234", HubPerson: personB}
	otherUser := stampIn{HubUser: "ffff0000", HubPerson: personA}
	seqs := []sequence{
		{Name: "mismatched_poll_then_valid_read", Note: "a poll by another person is refused and does not consume the answer; the right asker then reads it once", Held: owner, BoundAtAllow: true,
			Steps: []step{{Op: "allow"}, {Op: "poll", Stamp: &other, Expect: "refused"}, {Op: "poll", Stamp: &otherUser, Expect: "refused"}, {Op: "poll", Stamp: &owner, Expect: "ok_bound"}}},
		{Name: "duplicate_read_is_read_once", Note: "a second read of the same answer is refused", Held: owner, BoundAtAllow: true,
			Steps: []step{{Op: "allow"}, {Op: "poll", Stamp: &owner, Expect: "ok_bound"}, {Op: "poll", Stamp: &owner, Expect: "refused"}}},
		{Name: "poll_before_allow_is_pending", Note: "nothing is released before the person here says Allow", Held: owner, BoundAtAllow: true,
			Steps: []step{{Op: "poll", Stamp: &owner, Expect: "pending"}, {Op: "allow"}, {Op: "poll", Stamp: &owner, Expect: "ok_bound"}}},
		{Name: "restart_before_poll_fails_closed", Note: "the answer lives in memory only: after a restart the poll is refused and the browser creates no pin", Held: owner, BoundAtAllow: true,
			Steps: []step{{Op: "allow"}, {Op: "restart"}, {Op: "poll", Stamp: &owner, Expect: "refused"}}},
		{Name: "held_person_empty_never_bound", Note: "when the held person is empty a poll that carries a person never gets person_bound true", Held: stampIn{HubUser: "abcd1234"}, BoundAtAllow: false,
			Steps: []step{{Op: "allow"}, {Op: "poll", Stamp: &owner, Expect: "ok_unbound"}}},
	}
	return vectorFile{
		Version: "pair-bind-vectors/2",
		Spec: map[string]string{
			"hkdf":           "HKDF-SHA256(ikm = 16-byte secret, salt = empty, 32 bytes out)",
			"reply_key":      replyMACInfo,
			"bind_key":       bindKeyInfo,
			"person_key":     personKeyInfo,
			"lp":             "2-byte big-endian length, then the bytes",
			"person_commit":  "HMAC(person_key, '" + personTag + "' || lenp(user_code) || pk_raw(65) || computer_pub(32) || lenp(computer) || lenp(link) || person_id(46 ASCII))",
			"bind_mac":       "HMAC(bind_key, '" + bindTag + "' || lenp(user_code) || pk_raw(65) || computer_pub(32) || lenp(computer) || lenp(link) || bit(1 byte 00/01) || lenp(person_commit_bytes; empty when bit is 00))",
			"reply_mac":      "unchanged: HMAC(reply_key, 'v1' 00 user_code 00 pk_raw 00 computer_pub)",
			"wire":           "base64url without padding; the hex of the correct values is in each case's hex",
			"verify_rule":    "the browser recomputes every MAC from its own values; reply_mac, bind_mac and person_commit must all match, person_bound true needs a person_commit, false must carry none; pin_person needs all of it; an answer with none of the new fields is label-only",
			"dedicated_path": "on the person-bound path a missing, inconsistent, unbound or invalid reply is REFUSED: no pin is created or replaced, only the refusal is counted; a legacy label-only pin never enables name editing",
			"poll_rule":      "a poll must carry the held hub_user AND hub_person (constant time); a mismatch is refused and does not consume the answer; with an empty held person the poll's person is ignored and the answer is unbound; the answer is read once and lives in memory only",
			"synthetic":      "every input is synthetic and derived from fixed strings; none is a real key, secret, computer or person",
		},
		Cases: cases, Pairs: pairs, Refusals: refusals, Snapshots: snaps, Sequences: seqs,
	}
}

func TestPairBindVectors(t *testing.T) {
	want := buildVectors(t)
	if os.Getenv("UPDATE_PAIR_BIND_VECTORS") == "1" {
		out, err := json.MarshalIndent(want, "", "  ")
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(vectorsFile, append(out, '\n'), 0o644))
	}
	raw, err := os.ReadFile(vectorsFile)
	require.NoError(t, err)
	var got vectorFile
	require.NoError(t, json.Unmarshal(raw, &got))
	wantRaw, _ := json.MarshalIndent(want, "", "  ")
	require.Equal(t, string(wantRaw)+"\n", string(raw), "the file is not what the reference code makes: UPDATE_PAIR_BIND_VECTORS=1 rewrites it")

	// The file is read back and each case is verified from its own bytes, so the reading side agrees with the writing side.
	byName := map[string]verdict{}
	for _, c := range got.Cases {
		v := verifyAnswer(t, c.Browser, c.Answer)
		require.Equal(t, c.Expected, v, c.Name)
		byName[c.Name] = v
		// the hex values are the raw form of the wire values of the correct answer
		in := c.Browser.in(t)
		require.Equal(t, hex.EncodeToString(ReplyMAC(in.Secret, c.Browser.UserCode, in.PK, in.ComputerPub)), c.Hex.ReplyMAC, c.Name+": reply_mac is the real devicekey.ReplyMAC")
	}
	for _, c := range got.Cases {
		require.True(t, tunnel.ValidLinkID(c.Browser.Link), c.Name+": a canonical connector link id")
		require.Equal(t, c.Browser.Computer, computerIDOf(unhex(t, c.Browser.ComputerPubHex)), c.Name+": the computer id is base64url(SHA-256(computer_pub))")
	}
	for _, name := range []string{"noncanonical_trailing_bits_reply_mac", "noncanonical_trailing_bits_bind_mac", "noncanonical_trailing_bits_person_commit", "padded_person_commit", "line_break_in_bind_mac"} {
		require.False(t, byName[name].PinPerson, name)
	}
	require.True(t, byName["positive_person_a"].PinPerson)
	require.Equal(t, 1, countTrue(got.Cases, func(v verdict) bool { return v.PinPerson }), "only the positive case pins a person")
	for _, name := range []string{"unbound_guest", "legacy_already_listed_key", "unstamped_pairing", "v1_compat_answer"} {
		require.True(t, byName[name].PinLabelOnly && !byName[name].PinPerson, name)
	}
	require.False(t, byName["mismatch_expected_a_stored_b"].PinPerson)
	require.NotNil(t, byName["mismatch_expected_a_stored_b"].PersonCommit)
	require.False(t, *byName["mismatch_expected_a_stored_b"].PersonCommit)
	for _, n := range got.Snapshots {
		require.Equal(t, n.PersonBound, n.bound(), n.Name)
	}
	require.True(t, got.Snapshots[0].PersonBound && got.Snapshots[0].Name == "consistent_allow_snapshot")
	for _, q := range got.Sequences {
		var want []string
		for _, st := range q.Steps {
			if st.Op == "poll" {
				want = append(want, st.Expect)
			}
		}
		require.Equal(t, want, q.run(t), q.Name)
	}
	for _, c := range got.Cases {
		require.Equal(t, c.Expected.PinPerson, c.Expected.DedicatedPath == "pin", c.Name)
	}
	for _, p := range got.Pairs {
		require.Equal(t, p.Distinct, !bytes.Equal(unhex(t, p.A.BindMACHex), unhex(t, p.B.BindMACHex)), p.Name)
	}
	for _, r := range got.Refusals {
		in := r.Browser.in(t)
		_, err := personCommit(in)
		require.ErrorIs(t, err, errBindSize, r.Name)
		if r.Name == "person_45_chars" || strings.HasPrefix(r.Name, "person_") {
			_, err = bindMAC(in, false, nil) // the person is not part of bind_mac itself: only the commitment refuses it
			require.NoError(t, err, r.Name)
		} else {
			_, err = bindMAC(in, false, nil)
			require.ErrorIs(t, err, errBindSize, r.Name)
		}
	}
}

func countTrue(cs []vcase, f func(verdict) bool) int {
	n := 0
	for _, c := range cs {
		if f(c.Expected) {
			n++
		}
	}
	return n
}
