// Package hubowner is the signed owner stamp of the self-hosted hub (#11378, gap A): how a Coral that a hub reaches with its API key can tell that a request is from a PERSON signed in at the hub, so
// Approve, Request changes, the change-request send and Ignore (and Undo) of a question (which refuse a bare API key, or do not count it as the person's, because a script holds that) work through coral --hub.
//
// The hub signs a request it forwards when the person behind it is signed in at the hub (the hub's own identity layer decided that: a dashboard session, never an API key or an agent token). The remote
// verifies the stamp with a secret that only a human act put on it: the hub's own SSH session or the remote's own command line wrote a 0600 file, never an HTTP route an API key can call. The stamp binds
// the remote's id, a purpose, the method, the path and query as sent, the SHA-256 of the body, a time and a nonce, so it cannot be moved to another machine, route, body or moment.
//
// Threat model, in plain words (#11378, Security's notes):
//   - The remote's own agents are trusted at the level of the OS user Coral runs as. An agent that runs as that user can read the secret file, as it can read the API key file; the stamp does not stand
//     between an agent and the computer it runs on. What it stands between is the NETWORK: a script or another computer that holds the hub's API key.
//   - With sign-in off at the HUB, the hub's own local programs count as its owner (the identity layer calls this computer's same-origin browser a person), so they can have a decision signed. Sign-in at
//     the hub is what makes "the person signed in" mean one person.
//   - Replacing the secret is a person's act at the remote (coral hub-owner-secret, which refuses inside an agent's session). Every time the file is written or replaced the remote logs one warning and its
//     health answer carries the file's time, so a silent rotation shows.
//   - A stamp covers one request for one of the routes below, for 30 seconds, once: a captured stamp is dead after that, after a restart of the remote, and for any other body, route, query or computer.

package hubowner

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Header is the request header that carries the stamp. Anything a browser sends under this name is dropped by the hub's header allowlist; the remote refuses it from any caller that is not the hub's key.
const Header = "X-Coral-Hub-Owner"

// Purpose is bound into every MAC: a stamp is for one purpose and no other use of the same secret can be mistaken for it.
const Purpose = "coral-hub-owner-v1"

// MaxBody is the largest body a stamp covers; a request with a bigger one is not stamped (and refused by the remote if it carries a stamp).
const MaxBody = 64 << 10

// Skew is how far a stamp's time may be from the remote's clock, either way.
const Skew = 30 * time.Second

// secretBytes is the length of a secret, hex-encoded in its file and on the wire between the hub and the human act.
const secretBytes = 32

// RoutesVersion is the generation of the allowlist below: 1 is the first eight routes, 2 (#13694) adds every Operator click that writes an Activity row and the decisions that need a person, 3 (#13757) the Markdown editor's save and the model switch, 4 (#13802) Send to agent with the diff, 5 (#13834) the done-state of a "Goal looks done" row, 6 (#13910) the Operator's opened version of a file, 7 (#15380) the Hub's read of a computer's Needs you, 8 (#15697) pause and resume of an agent's notices, 9 (#15708) the person-only reads of audit group 4, 10 (#15713) the manager's private mark on an artifact, 11 (#15715) a team import from a folder on the computer, 12 (#15717) a team's daily-knowledge writes, 13 (#15720) the delete of ended agents' terminal logs, 14 (#15729) the acknowledgement of artifact retention, 15 (#15729) the delete of unlisted received files, 18 (#26554) typed Needs you answers on personal machines. A remote says in
// its health answer which generation it accepts; a hub stamps a route only when the remote's generation is at least the route's (a stamp on a route an older remote does not list is refused 403, where an
// unstamped call still goes through as a key caller). The remote still checks every stamp against its own list, so a wrong number gets a 403 and never more power.
const RoutesVersion = 18

type route struct {
	pattern string
	since   int // the RoutesVersion that added it
}

// routes are the ONLY routes a stamp is made for or accepted on: the Operator's decisions and clicks that need a person. Keyed "METHOD pattern"; a {name} matches one segment. The list grows only in the tiers
// of #13694 (Security): A, the clicks that write an Activity row; B, the person-gated decisions outside the Activity table. Comment and goal images stay out (a body over MaxBody is never stamped), and
// neverStamped in hubowner_test.go names what must never be here (code and settings of the computer itself).
// documentRoutes are the self-hosted document flow (#25444). A verified
// per-Hub stamp is required; a request key or managed Hub label is not one.
// Private drafts use the install owner's existing identity (Operator decision).
var documentRoutes = []route{
	{"GET /api/artifacts/{hex64}", 17},
	{"GET /api/artifacts/{hex64}/meta", 17},
	{"GET /api/artifacts/{hex64}/comments", 17},
	{"POST /api/artifacts/{hex64}/comments", 17},
	{"PATCH /api/artifacts/{hex64}/comments/{cid}", 17},
	{"DELETE /api/artifacts/{hex64}/comments/{cid}", 17},
	{"POST /api/artifacts/{hex64}/comments/{cid}/resolve", 17},
	{"POST /api/artifacts/{hex64}/comments/{cid}/reopen", 17},
	{"PUT /api/artifacts/{hex64}/comments/lock", 17},
	{"DELETE /api/artifacts/{hex64}/comments/lock", 17},
	{"GET /api/artifacts/{hex64}/review-drafts", 17},
	{"POST /api/artifacts/{hex64}/review-drafts", 17},
	{"PATCH /api/artifacts/{hex64}/review-drafts/{cid}", 17},
	{"DELETE /api/artifacts/{hex64}/review-drafts/{cid}", 17},
	{"POST /api/artifacts/{hex64}/review-drafts/send", 17},
	{"GET /api/review-drafts/counts", 17},
}

// DocumentRoute is the exact document surface on which a verified self-hosted
// owner stamp may stand for the install owner. Other owner gates do not use it.
func DocumentRoute(method, path string) bool {
	if documentSince(method, path) > 0 {
		return true
	}
	// Existing generation-one comment send; recognition remains digest-bounded.
	seg := strings.Split(path, "/")
	return method == "POST" && len(seg) == 7 && seg[1] == "api" && seg[2] == "artifacts" && lowerHex64(seg[3]) && seg[4] == "comments" && seg[5] != "" && seg[6] == "send"
}
func lowerHex64(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
func documentSince(method, path string) int {
	for _, r := range documentRoutes {
		if routeMatches(r, method, path) {
			return r.since
		}
	}
	return 0
}
func routeMatches(r route, method, path string) bool {
	m, p, _ := strings.Cut(r.pattern, " ")
	if m != method {
		return false
	}
	ps, segs := strings.Split(p, "/"), strings.Split(path, "/")
	if len(ps) != len(segs) {
		return false
	}
	for i, p := range ps {
		if p == "{hex64}" {
			if !lowerHex64(segs[i]) {
				return false
			}
		} else if strings.HasPrefix(p, "{") {
			if segs[i] == "" {
				return false
			}
		} else if p != segs[i] {
			return false
		}
	}
	return true
}

var routes = []route{
	{"POST /api/board/{project}/asks/{messageID}/answer", 18}, // #26554: the owner’s typed Needs you answer; no agent or grantee may stamp one
	{"POST /api/board/{project}/artifacts/{id}/review", 1},
	{"POST /api/artifacts/{id}/comments/{cid}/send", 1},
	{"POST /api/sessions/live/{name}/send", 1},              // #13456: the owner's own message to an agent through the hub: a person's input on the remote, not automation
	{"POST /api/board/{project}/proposals/{id}/approve", 1}, // #13454: the owner's decision on a team's proposed goal or task, made at the hub: a person's act on the remote
	{"POST /api/board/{project}/proposals/{id}/reject", 1},
	{"POST /api/board/{project}/asks/{messageID}/close", 1}, // Ignore, and Undo of an Ignore, of a question in Needs you (#13462)
	{"POST /api/board/{project}/goals/{id}/driver", 1},      // #13517: the owner's change of who drives a goal
	{"POST /api/board/{project}/goals/{id}/move", 1},        // #13517: and the move of a goal to another team

	// Tier A (#13694): the Operator's clicks that write an Activity row on the remote (routes/activity_routes.go and the handlers' own rows).
	{"POST /api/board/{project}/tasks", 2},
	{"POST /api/board/{project}/tasks/{id}/complete", 2},
	{"POST /api/board/{project}/tasks/{id}/cancel", 2},
	{"POST /api/board/{project}/tasks/{id}/publish", 2},
	{"PATCH /api/board/{project}/tasks/{id}", 2},
	{"PATCH /api/board/{project}/tasks/{id}/amend", 2},
	{"PUT /api/board/{project}/tasks/{id}/goal", 2},
	{"POST /api/board/{project}/tasks/{id}/reassign", 2},
	{"POST /api/board/{project}/tasks/{id}/nudge", 2},
	{"POST /api/board/{project}/tasks/{id}/reminder", 2},
	{"DELETE /api/board/{project}/tasks/{id}/reminder", 2},
	{"POST /api/board/{project}/tasks/{id}/park", 2},
	{"DELETE /api/board/{project}/tasks/{id}/park", 2},
	{"POST /api/board/{project}/tasks/{id}/release", 2},
	{"POST /api/board/{project}/tasks/{id}/approve", 2},
	{"POST /api/board/{project}/tasks/{id}/reject", 2},
	{"POST /api/board/{project}/tasks/{id}/send-back", 2},
	{"POST /api/board/{project}/tasks/{id}/reply", 2},
	{"POST /api/board/{project}/messages", 2},
	{"POST /api/sessions/live/{name}/answer-prompt", 2},
	{"POST /api/sessions/live/{name}/dismiss-wait", 2},
	{"POST /api/sessions/live/{name}/waiting/dismiss", 2},
	{"POST /api/sessions/live/{name}/waiting/send", 2},
	{"PUT /api/artifacts/{id}/star", 2},
	{"DELETE /api/artifacts/{id}/star", 2},
	{"PUT /api/artifacts/{id}/keep", 2},
	{"DELETE /api/artifacts/{id}/keep", 2},
	{"PUT /api/artifacts/{id}/trust-preview", 2}, // #14730: the owner turns a file's scripts on for one version, and off again
	{"DELETE /api/artifacts/{id}/trust-preview", 2},
	{"DELETE /api/artifacts/{id}", 2},
	{"DELETE /api/artifacts/series/{series_id}", 2},
	{"POST /api/board/{project}/operator-artifacts", 2},
	{"PUT /api/board/{project}/artifacts/{id}/review", 2},
	{"DELETE /api/board/{project}/artifacts/{id}/review", 2},
	{"PUT /api/board/{project}/artifacts/{id}/tags", 2},
	{"POST /api/saved", 2},
	{"PATCH /api/saved/{id}", 2},
	{"DELETE /api/saved/{id}", 2},
	{"PATCH /api/sessions/history/{sessionID}/flags", 2},
	{"POST /api/workflows/runs/{runID}/seen", 2},
	{"POST /api/scheduled/runs/{runID}/seen", 2},
	{"POST /api/sessions/record-agents", 2},
	{"POST /api/board/{project}/goals", 2},
	{"PATCH /api/board/{project}/goals/{id}", 2},
	{"POST /api/board/{project}/goals/{id}/close", 2},
	{"POST /api/board/{project}/goal-requests/{id}/accept", 2},
	{"POST /api/board/{project}/goal-requests/{id}/decline", 2},
	// Tier B: the person-gated decisions outside the Activity table.
	{"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim", 2},
	{"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle", 2},
	{"POST /api/board/{project}/operator-artifacts/message", 2},
	// Generation 3 (#13757): the Markdown editor's save (a new version of a file). Its expected_latest digest is in the query, which the stamp binds; a body over MaxBody is refused by the hub, never sent unstamped.
	{"POST /api/board/{project}/artifacts/{id}/edit", 3},
	{"POST /api/sessions/live/{name}/model", 3}, // #13761 (Security): the chat box's model and thinking-level switch: a person's own choice on their own agent; the value typed passed ValidModelValue / validateAgentModel / ValidThinking
	// Generation 4 (#13802, ships after generation 3): Send to agent with the diff. The body is the recipients' names, which the stamp binds; a body over MaxBody is refused by the hub.
	{"POST /api/board/{project}/artifacts/{id}/edit/send", 4},
	// Generation 5 (#13834, Security: exactly one route, and a released generation never gains one): Not yet, Dismiss, Undo and Mark read or unread on a goal-looks-done row. The body is one word of a closed set; the remote builds the saved entry itself.
	{"POST /api/board/{project}/goals/{goalID}/done-state", 5},
	// Generation 6 (#13910, Security: exactly one route): the Operator opened a version of a series (the row's "New version"). No body is read; the machine works the series and version out from its own records.
	{"POST /api/artifacts/{id}/opened", 6},
	// Generation 7 (#15380, Security: exactly one route, a read): a Hub reads each computer's Needs you (counts and cleaned lines) as the owner signed in at the Hub, for the real sign-in session only.
	{"GET /api/needs-you", 7},
	// Generation 8 (#15697, Security: exactly two routes): the Operator pauses and resumes Coral's notices to one agent from the Hub. A small body (the agent's name, a session id and a length), nothing that runs or changes code or settings; the remote names the target itself.
	{"POST /api/sessions/live/{name}/notices/pause", 8},
	{"POST /api/sessions/live/{name}/notices/resume", 8},
	// Generation 9 (#15708, the Operator's choice of audit group 4, #205666; reads only, one tier at a time): what the Operator reads at a remote computer from the Hub's dashboard and the remote refuses a key for (person-only reads). No body, nothing that changes the computer; the writes of the group are later generations, each with its own review.
	{"GET /api/activity", 9},
	{"GET /api/analytics/inbox-vs-chat", 9},
	{"GET /api/analytics/resource-queue", 9},
	{"GET /api/artifacts", 9},
	{"GET /api/artifacts/resolve", 9},
	{"GET /api/artifacts/{id}/private", 9},
	{"GET /api/artifacts/{id}/readers", 9},
	{"GET /api/artifacts/{id}/trust-preview", 9},
	{"GET /api/board/{project}/reminder", 9},
	{"GET /api/filesystem/trust-probe", 9},
	{"GET /api/operator-asks", 9},
	{"GET /api/sessions/live/{name}/loaded-skills", 9},
	{"GET /api/sessions/live/{name}/mcp-servers", 9},
	{"GET /api/system/terminal-logs", 9},
	{"GET /api/thread", 9},
	{"GET /api/threads", 9},
	// Generation 10 (#15713, Security: exactly one route, the first write of audit group 4): the owner marks an artifact private to the manager, or clears the mark, from the Hub. Reason: the owner manages who reads their files (a guide never reads a private one) and has no other way to do it on a remote computer. A body of one boolean (capped at 1 KB by the route); the remote checks the artifact itself.
	{"PUT /api/artifacts/{id}/private", 10},
	// Generation 11 (#15715, Security: exactly one route, the second write of audit group 4): the owner imports a team definition from a folder on the remote computer, from the Hub's Teams page. It only READS: it returns the parsed team and writes nothing. The folder is named by the owner in the body (the stamp binds it, 64 KB cap) and the REMOTE bounds it exactly as for a person at that computer: an absolute local path, not the root, the home folder or a parent of it, not a dot-folder or a sensitive one (.ssh, .aws, credentials), no symlink followed, files of 256 KiB at most, agents/ at 50. No stamp changes those bounds.
	{"POST /api/teams/import", 11},
	// Generation 12 (#15717, Security: one route family, the third write tier of audit group 4): the owner runs a team's daily knowledge from the Hub: the switch, whether a daily update applies by itself, and accepting or taking back the waiting update. Bodies: {enabled}, {enabled}, {candidate, confirm_held}, {previous}: ids and booleans only, so a Hub request names no text and no path; the remote writes the team's own knowledge files only from the candidate it distilled itself (a candidate a newer run replaced is 409, nothing written; a held one needs confirm_held). The remote's own gate is unchanged: a person (the stamp) only, never an agent.
	{"PUT /api/teams/detail/{name}/daily-knowledge", 12},
	{"PUT /api/teams/detail/{name}/daily-knowledge/auto-apply", 12},
	{"POST /api/teams/detail/{name}/daily-knowledge/accept", 12},
	{"POST /api/teams/detail/{name}/daily-knowledge/revert", 12},
	// Generation 13 (#15720, Security: exactly one route, the fourth write tier of audit group 4): the owner deletes the terminal logs of ended agents on the computer, from the Hub's Settings. Body: the count and size the owner was shown (4 KB cap), nothing else. It deletes only what the remote itself finds: a file named exactly <agent type>_coral_<session id>.log in the logs folder whose session the database says is stopped, not asleep and not archived, removed by exact name inside that folder and asked again just before each removal; if the count or size differ from what was shown nothing is deleted (409). Nothing in a Hub request names a file, so it cannot reach a live session's log or any other file.
	{"POST /api/system/terminal-logs/delete-ended", 13},
	// Generation 14 (#15729, exactly one route, the fifth write tier of audit group 4): the owner acknowledges the dry run Settings showed for artifact retention, from the Hub, so the job may start. No body is read; the remote stamps its own clock into its own setting, and answers 400 if retention is off. Nothing a Hub request carries can change what retention removes: the number of days and the kinds are separate settings, written by other routes this list does not cover.
	{"POST /api/artifacts/retention/ack", 14},
	// Generation 15 (#15729, exactly one route, the last write tier of audit group 4): the owner deletes received files no board lists, from the Hub. Body: up to 100 ids, each a 64-digit hex digest (64 KB cap); no path is read. A file goes only if the remote finds, under the digest's lock, that it is still a received file waiting for a message whose every receipt has expired, no board lists it, nothing durable links it, no agent uploaded the same bytes and the Operator did not keep it; anything else is skipped with the reason and left alone. A file an agent or a board still uses cannot be reached by naming it.
	{"POST /api/artifacts/received/unlisted/delete", 15},
	// Generation 16 (#21285, Security: four routes, reads only): the owner's saved messages and the skills (and the approval view of one), read at a remote computer from the Hub. They are private text and what the owner decides
	// on, so a read with the Hub's key alone is warned about now (KeyReadNoticeHeader) and refused in a later release (#21252): the owner signed in at the Hub reads them with a stamp.
	{"GET /api/saved", 16},
	{"GET /api/saved/{id}/message", 16},
	{"GET /api/skills", 16},
	{"GET /api/skills/{id}", 16},
}

// KeyReadNoticeHeader is how a remote says that it served a private read to the Hub's API key with no owner stamp, which a later release refuses (#21285). Its value is one of KeyReadKinds.
const KeyReadNoticeHeader = "X-Coral-Owner-Stamp-Needed"

// KeyReadKinds are the reads the notice names; a Hub shows only a value from this list, never a remote's own words.
var KeyReadKinds = []string{"saved", "skills"}

// MustBeSigned reports whether a request is one whose words are the person's own and become automation on the remote when no stamp goes with it: the owner's message to an agent (#13456) and, since
// #13694, every widened route (Security: a body over MaxBody is not a normal click, and a refusal never sends the Operator's act with a lesser identity). The hub refuses such a request that is too big
// to stamp with a clear answer instead of sending it unstamped. path is the decoded path without its query.
func MustBeSigned(method, path string) bool {
	if !Allowed(method, path) {
		return false
	}
	return strings.HasPrefix(strings.Trim(path, "/"), "api/sessions/live/") || since(method, path) > 1
}

// TooLong is the hub's refusal of a stamped request whose body is over MaxBody (it is never sent unstamped): the code and the sentence, in the words of what the person was doing. An agent message and an
// editor's save are told apart by their route; the editor's words say where the file CAN be saved (#13757).
func TooLong(method, path string) (code, sentence string) {
	if strings.HasSuffix(strings.Trim(path, "/"), "/edit") {
		return "hub_file_too_large", "This file is too large to save through the Hub (the limit is 64 KB): save it on the computer itself, or shorten it."
	}
	return "hub_message_too_long", "This message is too long to send through the Hub (the limit is 64 KB): shorten it or send it as a file."
}

// Routes lists the allowlist, for census tests on both sides.
func Routes() []string {
	out := make([]string, len(routes)+len(documentRoutes))
	for i, r := range routes {
		out[i] = r.pattern
	}
	for i, r := range documentRoutes {
		out[len(routes)+i] = r.pattern
	}
	return out
}

// AllowedAt is Allowed for a remote that accepts the allowlist of generation version (its health answer's number): a route added after that is not stamped for it.
func AllowedAt(method, path string, version int) bool {
	s := since(method, path)
	return s > 0 && s <= version
}

// since is the generation that added the route a request is on (0: not on the list).
func since(method, path string) int {
	if n := documentSince(method, path); n > 0 {
		return n
	}
	if method == "GET" && path == "/api/skills/search" {
		return 0 // the $skill menu is never through the Hub (#12676): a fixed word the {id} entry would otherwise admit
	}
	segs := strings.Split(strings.Trim(path, "/"), "/")
	for _, r := range routes {
		m, p, _ := strings.Cut(r.pattern, " ")
		if m != method {
			continue
		}
		ps := strings.Split(strings.Trim(p, "/"), "/")
		if len(ps) != len(segs) {
			continue
		}
		ok := true
		for i := range ps {
			if strings.HasPrefix(ps[i], "{") {
				ok = ok && segs[i] != ""
			} else {
				ok = ok && ps[i] == segs[i]
			}
		}
		if ok {
			return r.since
		}
	}
	return 0
}

// Allowed reports whether a request is on the allowlist. path is the decoded path without its query.
func Allowed(method, path string) bool { return since(method, path) > 0 }

// NewSecret makes a secret: 32 random bytes as 64 lower-case hex digits.
func NewSecret() (string, error) {
	b := make([]byte, secretBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// ValidSecret reports whether s is a secret as NewSecret makes one.
func ValidSecret(s string) bool {
	if len(s) != secretBytes*2 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil && s == strings.ToLower(s)
}

// ValidRemoteID is the id the hub knows the remote by (1 to 32 lower case letters, digits and dashes).
func ValidRemoteID(id string) bool {
	if id == "" || len(id) > 32 {
		return false
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
			return false
		}
	}
	return true
}

// mac is the stamp's MAC over everything it binds.
func mac(secret, remoteID, method, target string, body []byte, ts int64, nonce string) []byte {
	bodySum := sha256.Sum256(body)
	m := hmac.New(sha256.New, []byte(secret))
	fmt.Fprintf(m, "%s\n%s\n%s\n%s\n%d\n%s\n%s", Purpose, remoteID, method, target, ts, nonce, hex.EncodeToString(bodySum[:]))
	return m.Sum(nil)
}

// Target is the path and query as the remote will see them (the escaped path, a "?", the raw query; no "?" for an empty query), the one string the stamp binds.
func Target(u *url.URL) string {
	t := u.EscapedPath()
	if u.RawQuery != "" {
		t += "?" + u.RawQuery
	}
	return t
}

// Sign makes the stamp for a request: the header value "v1.<time>.<nonce>.<mac>". The caller has already decided the person is signed in and that the route is allowed.
func Sign(secret, remoteID, method, target string, body []byte, now time.Time) (string, error) {
	if !ValidSecret(secret) || !ValidRemoteID(remoteID) {
		return "", errors.New("hubowner: no secret or remote id to sign with")
	}
	if len(body) > MaxBody {
		return "", errors.New("hubowner: the body is too large to stamp")
	}
	n := make([]byte, 16)
	if _, err := rand.Read(n); err != nil {
		return "", err
	}
	nonce := hex.EncodeToString(n)
	ts := now.Unix()
	return "v1." + strconv.FormatInt(ts, 10) + "." + nonce + "." + hex.EncodeToString(mac(secret, remoteID, method, target, body, ts, nonce)), nil
}

// Verifier checks stamps on the remote. It remembers the nonces it has accepted (for twice the skew), refuses a stamp older than the process start, and holds the secret and the remote id the human act
// installed. The zero value accepts nothing.
type Verifier struct {
	Secret   string
	RemoteID string
	// Start is when this process started: a stamp made before it is refused, so a stamp captured before a restart is dead after it.
	Start time.Time
	// Now is the clock (a test pins it); nil is time.Now.
	Now func() time.Time

	mu   sync.Mutex
	seen map[string]time.Time
}

// Errors of Verify. The text is for the log; the remote answers every one the same way.
var (
	ErrNoSecret  = errors.New("hubowner: no secret installed")
	ErrMalformed = errors.New("hubowner: the stamp is malformed")
	ErrStale     = errors.New("hubowner: the stamp is too old, too new, or from before this process started")
	ErrReplay    = errors.New("hubowner: the stamp was already used")
	ErrRoute     = errors.New("hubowner: this route does not take a stamp")
	ErrBad       = errors.New("hubowner: the stamp does not match this request")
	ErrBody      = errors.New("hubowner: the body is too large for a stamp")
)

// Verify checks the header value value against the request as the remote received it: method, the decoded path (for the allowlist), the target (escaped path and query, as Target gives) and the body.
// It returns nil only for a stamp that was made for exactly this request, now, once.
func (v *Verifier) Verify(value, method, decodedPath, target string, body []byte) error {
	if !ValidSecret(v.Secret) || !ValidRemoteID(v.RemoteID) {
		return ErrNoSecret
	}
	if !Allowed(method, decodedPath) {
		return ErrRoute
	}
	if len(body) > MaxBody {
		return ErrBody
	}
	parts := strings.Split(value, ".")
	if len(parts) != 4 || parts[0] != "v1" || len(parts[2]) != 32 || len(parts[3]) != 64 {
		return ErrMalformed
	}
	ts, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || strconv.FormatInt(ts, 10) != parts[1] {
		return ErrMalformed
	}
	nonce := parts[2]
	if _, err := hex.DecodeString(nonce); err != nil || nonce != strings.ToLower(nonce) {
		return ErrMalformed
	}
	got, err := hex.DecodeString(parts[3])
	if err != nil {
		return ErrMalformed
	}
	now := time.Now()
	if v.Now != nil {
		now = v.Now()
	}
	at := time.Unix(ts, 0)
	if d := now.Sub(at); d > Skew || d < -Skew || at.Before(v.Start.Truncate(time.Second)) {
		return ErrStale
	}
	if subtle.ConstantTimeCompare(got, mac(v.Secret, v.RemoteID, method, target, body, ts, nonce)) != 1 {
		return ErrBad
	}
	// only a stamp that verified is remembered, so a forger cannot fill the table; it is bounded by what the hub itself signs in two skews
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.seen == nil {
		v.seen = map[string]time.Time{}
	}
	for n, t := range v.seen {
		if now.Sub(t) > 2*Skew {
			delete(v.seen, n)
		}
	}
	if _, dup := v.seen[nonce]; dup {
		return ErrReplay
	}
	if len(v.seen) >= 4096 {
		return ErrReplay // more verified stamps than a person can make in a minute: refuse rather than grow
	}
	v.seen[nonce] = now
	return nil
}
