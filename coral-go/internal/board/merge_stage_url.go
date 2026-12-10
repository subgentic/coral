package board

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/subgentic/coral/internal/timefmt"
	"net/url"
	"strings"
	"time"
	"unicode"
)

// The url check of a Deploys stage (Queues slice 13, task #24843): the service says itself which commit or version it runs. Coral calls an address only after the Operator approved exactly that text, as for a
// custom check's script (spec section 1): a question in Needs you with Approve and Deny, or the Operator's own edit. Change the text and it is pending again.

// What the address's answer names.
const (
	URLHoldsCommit  = "commit"
	URLHoldsVersion = "version"
)

// The states of an address.
const (
	URLPending  = "pending"
	URLApproved = "approved"
	URLDenied   = "denied"
)

// MaxStageURL bounds an address.
const MaxStageURL = 300

// ErrURLNotInQueue is a decision about an address no stage of the queue names (any more).
var ErrURLNotInQueue = errors.New("no stage of this queue reads that address")

// MergeURLDecision is the Operator's answer about one address, exactly as written.
type MergeURLDecision struct {
	URL   string `json:"url"`
	State string `json:"state"` // approved or denied
	By    string `json:"by"`
	At    string `json:"at"`
}

// checkStageURL says what is wrong with an address, "" when nothing is: https, a host, no user name or password, no fragment, plain characters.
func checkStageURL(raw string) string {
	if len(raw) > MaxStageURL || strings.IndexFunc(raw, func(r rune) bool { return r > unicode.MaxASCII || unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return "the address is plain https text of at most 300 characters, with no spaces"
	}
	u, err := url.Parse(raw)
	switch {
	case err != nil || u.Scheme != "https" || u.Hostname() == "" || u.Opaque != "":
		return "the address is an https address with a host, such as https://shop.example/version"
	case u.User != nil:
		return "the address has no user name or password: Coral shows it to every mover"
	case u.Fragment != "" || strings.Contains(raw, "#"):
		return "the address has no fragment (#...)"
	case u.RawQuery != "" || strings.Contains(raw, "?"):
		return "the address has no query (?...): nothing secret belongs in the address, since Coral shows it to every mover and in Needs you"
	}
	return ""
}

// URLHash names an address in a question's button: the first 16 hex characters of its SHA-256.
func URLHash(u string) string {
	sum := sha256.Sum256([]byte(u))
	return hex.EncodeToString(sum[:])[:16]
}

// stageURLs are the addresses the queue's stages read, in order, once each.
func stageURLs(list []MergeStage) []string {
	var out []string
	seen := map[string]bool{}
	for _, s := range list {
		if s.Reached != nil && s.Reached.URL != "" && !seen[s.Reached.URL] {
			seen[s.Reached.URL] = true
			out = append(out, s.Reached.URL)
		}
	}
	return out
}

// keptURLDecisions drops the decisions about addresses no stage reads any more.
func keptURLDecisions(list []MergeStage, in []MergeURLDecision) []MergeURLDecision {
	named := map[string]bool{}
	for _, u := range stageURLs(list) {
		named[u] = true
	}
	var out []MergeURLDecision
	for _, d := range in {
		if named[d.URL] && (d.State == URLApproved || d.State == URLDenied) {
			out = append(out, d)
		}
	}
	return out
}

// URLState is where the Operator's approval of the address stands: approved, denied or pending.
func (q MergeQueue) URLState(u string) string {
	for _, d := range q.Definition.URLDecisions {
		if d.URL == u {
			return d.State
		}
	}
	return URLPending
}

// PendingURLs are the addresses of the queue's stages that wait for the Operator's answer.
func (q MergeQueue) PendingURLs() []string {
	var out []string
	for _, u := range stageURLs(q.Definition.StageList) {
		if q.URLState(u) == URLPending {
			out = append(out, u)
		}
	}
	return out
}

// URLWithHash is the address of one of the queue's stages whose hash is h, "" when none is.
func (q MergeQueue) URLWithHash(h string) string {
	for _, u := range stageURLs(q.Definition.StageList) {
		if URLHash(u) == h {
			return u
		}
	}
	return ""
}

// DecideMergeQueueURL stores the Operator's answer about an address one of the queue's stages reads. The caller has checked that the answer is the Operator's.
func (s *Store) DecideMergeQueueURL(ctx context.Context, id int64, u, state, by string) (*MergeQueue, error) {
	if state != URLApproved && state != URLDenied {
		return nil, errors.New("an address is approved or denied")
	}
	cur, err := s.stored(ctx, id)
	if err != nil || cur == nil {
		return nil, err
	}
	d := cur.Definition
	found := false
	for _, x := range stageURLs(d.StageList) {
		found = found || x == u
	}
	if !found {
		return nil, ErrURLNotInQueue
	}
	kept := []MergeURLDecision{{URL: u, State: state, By: by, At: time.Now().UTC().Format(timefmt.Layout)}}
	for _, x := range d.URLDecisions {
		if x.URL != u {
			kept = append(kept, x)
		}
	}
	d.URLDecisions = keptURLDecisions(d.StageList, kept)
	def, err := json.Marshal(d)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE merge_queues SET definition=?, updated_at=? WHERE id=?`, string(def), time.Now().UTC().Format(timefmt.Layout), id); err != nil {
		return nil, err
	}
	return s.GetMergeQueue(ctx, id)
}
