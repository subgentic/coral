package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/timefmt"
)

// Task #30181 (goal #533, design #30174): a worker's request for the Operator's authorization, scoped to its worker, action, destination and files (by content hash), decided only through DecideAuthRequest and
// consumed once per item through ConsumeAuthItem.
//
// What this does and does not guarantee (Security M1): a consumed item is the WORKER'S OWN REPORT that it is about to act inside an approved scope. Coral records it and refuses a second use; it cannot stop a worker from
// acting without calling it. The only enforcement of what a process may do is the tool-level permission check of the agent's own provider, which this never touches or overrides.
//
// Every state change except pending -> approved/denied is a move toward an end (M9): only DecideAuthRequest can approve. Times are compared as fixed-width strings of the server's clock (timefmt.Layout, M3).

const (
	AuthPending     = "pending"
	AuthApproved    = "approved"
	AuthDenied      = "denied"
	AuthExpired     = "expired"
	AuthWithdrawn   = "withdrawn"   // the ask was closed or the worker took the request back
	AuthInvalidated = "invalidated" // the worker's session ended or was replaced
	AuthConsumed    = "consumed"    // every item was used

	AuthDefaultPending = time.Hour
	AuthMaxPending     = 24 * time.Hour
	AuthDefaultValid   = 30 * time.Minute
	AuthMaxValid       = 4 * time.Hour
	AuthMaxPerWorker   = 3  // pending requests one worker may hold
	AuthMaxItems       = 20 // files in one request
	AuthSummaryMax     = 300
	AuthNameMax        = 255
	AuthDestinationMax = 200

	AuthDecisionKind = "auth" // operator_decisions.kind
	// AuthCloser is who closes the ask of a request when it is decided, so the question leaves Needs you. That closing is not a withdrawal: the closed checks and the close hooks skip it.
	AuthCloser       = "Coral authorization"
	ActorAuthRequest = "auth_request"
)

var (
	ErrAuthInvalid       = errors.New("invalid authorization request")
	ErrAuthNotFound      = errors.New("authorization request not found")
	ErrAuthTooMany       = errors.New("too many pending authorization requests for this worker")
	ErrAuthNotPending    = errors.New("this request is not pending")
	ErrAuthExpired       = errors.New("this request has expired")
	ErrAuthScopeChanged  = errors.New("the scope changed")
	ErrAuthClosed        = errors.New("the question for this request is closed")
	ErrAuthNotApproved   = errors.New("this request is not approved")
	ErrAuthWrongCaller   = errors.New("only the worker that made the request may use it")
	ErrAuthScopeMismatch = errors.New("the action, destination or file is not the one approved")
	ErrAuthConsumed      = errors.New("this item was already used")
	ErrAuthNotVerified   = errors.New("the decision is not a verified Operator decision")
)

var (
	authActionRE = regexp.MustCompile(`^[a-z][a-z0-9_.-]{1,47}$`)
	authSystemRE = regexp.MustCompile(`^[a-z0-9._-]{1,64}$`)
	authSHARE    = regexp.MustCompile(`^[a-f0-9]{64}$`)
	authIDRE     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// AuthItem is one file of a request: the content hash is what is bound; the name and size are the worker's claim, shown and never decided on (M6).
type AuthItem struct {
	SHA256     string `json:"sha256" db:"item_sha256"`
	Name       string `json:"name" db:"name"`
	Size       int64  `json:"size" db:"size"`
	ConsumedAt string `json:"consumed_at,omitempty" db:"consumed_at"`
}

// AuthRequest is a request as the server holds it.
type AuthRequest struct {
	ID            int64      `json:"id" db:"id"`
	Board         string     `json:"board" db:"board_id"`
	MessageID     int64      `json:"message_id,omitempty" db:"message_id"`
	Worker        string     `json:"worker" db:"worker"`
	WorkerSession string     `json:"-" db:"worker_session"`
	Action        string     `json:"action" db:"action"`
	Destination   string     `json:"destination" db:"destination"`
	ScopeDigest   string     `json:"scope_digest" db:"scope_digest"`
	Summary       string     `json:"summary,omitempty" db:"summary"`
	State         string     `json:"state" db:"state"`
	PendingTTLS   int64      `json:"pending_ttl_s" db:"ttl_s"`
	ValidTTLS     int64      `json:"valid_ttl_s" db:"valid_s"`
	CreatedAt     string     `json:"created_at" db:"created_at"`
	ExpiresAt     string     `json:"expires_at" db:"expires_at"`
	DecidedAt     string     `json:"decided_at,omitempty" db:"decided_at"`
	ValidUntil    string     `json:"valid_until,omitempty" db:"valid_until"`
	DecisionID    int64      `json:"decision_id,omitempty" db:"decision_id"`
	EndedWhy      string     `json:"ended_why,omitempty" db:"ended_why"`
	Items         []AuthItem `json:"items"`
	// Decision is read from operator_decisions at read time: verified_operator and answered_by are derived from the stored provenance, never stored here (M1/M4).
	Decision *OperatorDecision `json:"decision,omitempty"`
}

// NonDefaultTTL reports whether the request carries a lifetime other than the default, so the card can say so plainly (D4).
func (r *AuthRequest) NonDefaultTTL() bool {
	return r.PendingTTLS != int64(AuthDefaultPending/time.Second) || r.ValidTTLS != int64(AuthDefaultValid/time.Second)
}

// AuthCreate is what a worker asks for. Worker, WorkerSession and Board come from the authenticated caller, never from the body.
type AuthCreate struct {
	Board, Worker, WorkerSession string
	Action, Destination, Summary string
	Items                        []AuthItem
	PendingTTL, ValidTTL         time.Duration // 0: the default
}

func (s *Store) ensureAuthRequestsSchema(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS operator_auth_requests (
			id INTEGER PRIMARY KEY AUTOINCREMENT, board_id TEXT NOT NULL, message_id INTEGER NOT NULL DEFAULT 0,
			worker TEXT NOT NULL, worker_session TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, destination TEXT NOT NULL,
			scope_digest TEXT NOT NULL, scope_json TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', state TEXT NOT NULL,
			ttl_s INTEGER NOT NULL, valid_s INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
			decided_at TEXT NOT NULL DEFAULT '', valid_until TEXT NOT NULL DEFAULT '', decision_id INTEGER NOT NULL DEFAULT 0, ended_why TEXT NOT NULL DEFAULT '')`,
		`CREATE INDEX IF NOT EXISTS operator_auth_requests_board ON operator_auth_requests(board_id, state, id)`,
		`CREATE INDEX IF NOT EXISTS operator_auth_requests_worker ON operator_auth_requests(board_id, worker, state)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS operator_auth_requests_message ON operator_auth_requests(board_id, message_id) WHERE message_id > 0`,
		`CREATE TABLE IF NOT EXISTS operator_auth_items (
			request_id INTEGER NOT NULL, item_sha256 TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0,
			consumed_at TEXT NOT NULL DEFAULT '', consume_id TEXT NOT NULL DEFAULT '', receipt TEXT NOT NULL DEFAULT '',
			PRIMARY KEY (request_id, item_sha256))`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// ValidAuthAction reports whether a is in the action grammar.
func ValidAuthAction(a string) bool { return authActionRE.MatchString(a) }

// NormalizeAuthDestination returns the canonical destination: for a URL, scheme://host[:port]/path with a lower-case ASCII host, no userinfo, query or fragment (M5); otherwise a plain system name. A host with a
// byte outside ASCII (so no mixed scripts and no look-alikes), a control or space character, an empty host or a scheme other than http or https is refused, never cleaned into something else.
func NormalizeAuthDestination(d string) (string, error) {
	bad := func(why string) (string, error) { return "", fmt.Errorf("%w: destination %s", ErrAuthInvalid, why) }
	if d == "" || len(d) > 4*AuthDestinationMax {
		return bad("is empty or too long")
	}
	for i := 0; i < len(d); i++ {
		if c := d[i]; c < 0x21 || c > 0x7e {
			return bad("has a character outside printable ASCII")
		}
	}
	if !strings.Contains(d, "://") {
		if !authSystemRE.MatchString(d) {
			return bad("is neither a URL nor a plain system name (a-z, 0-9, . _ -)")
		}
		return d, nil
	}
	u, err := url.Parse(d)
	if err != nil {
		return bad("is not a valid URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return bad("scheme must be http or https")
	}
	host := strings.ToLower(u.Hostname())
	if host == "" || strings.ContainsAny(host, " %\\") {
		return bad("has no valid host")
	}
	var out string
	if strings.Contains(host, ":") { // an IPv6 literal keeps its brackets
		out = scheme + "://[" + host + "]"
		if p := u.Port(); p != "" {
			out += ":" + p
		}
	} else {
		out = scheme + "://" + host
		if p := u.Port(); p != "" {
			out += ":" + p
		}
	}
	path := u.EscapedPath()
	if path != "" && path != "/" {
		out += path
	}
	if len(out) > AuthDestinationMax {
		return bad("is too long")
	}
	return out, nil
}

// authScopeJSON is the canonical scope: fixed key order, no spaces, the item hashes sorted and unique. Names and sizes are not in it (M6).
func authScopeJSON(board, worker, action, destination string, hashes []string) string {
	h := append([]string(nil), hashes...)
	sort.Strings(h)
	var b strings.Builder
	q := func(s string) string { j, _ := json.Marshal(s); return string(j) }
	b.WriteString(`{"action":` + q(action) + `,"board":` + q(board) + `,"destination":` + q(destination) + `,"items":[`)
	for i, x := range h {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(q(x))
	}
	b.WriteString(`],"v":1,"worker":` + q(worker) + `}`)
	return b.String()
}

// AuthScopeDigest is the digest everyone compares: the hex SHA-256 of the canonical scope.
func AuthScopeDigest(board, worker, action, destination string, hashes []string) string {
	sum := sha256.Sum256([]byte(authScopeJSON(board, worker, action, destination, hashes)))
	return hex.EncodeToString(sum[:])
}

func authLine(s string, max int) string {
	s = clitext.CleanName(strings.Join(strings.Fields(s), " "))
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max])
	}
	return s
}

func authTTL(d, def, max time.Duration) (time.Duration, error) {
	if d == 0 {
		return def, nil
	}
	if d < time.Minute || d > max {
		return 0, fmt.Errorf("%w: a lifetime is between 1 minute and %s", ErrAuthInvalid, max)
	}
	return d, nil
}

// CreateAuthRequest validates and stores a request, computing the scope and its digest itself. A pending request of the same worker for the same action and destination is withdrawn (the newer one replaces it);
// a worker holds at most AuthMaxPerWorker pending requests.
func (s *Store) CreateAuthRequest(ctx context.Context, in AuthCreate, now time.Time) (*AuthRequest, error) {
	if in.Board == "" || in.Worker == "" {
		return nil, fmt.Errorf("%w: a request needs a team and a worker", ErrAuthInvalid)
	}
	if !ValidAuthAction(in.Action) {
		return nil, fmt.Errorf("%w: action is a lower-case word: a-z, 0-9, . _ - (2 to 48 characters)", ErrAuthInvalid)
	}
	dest, err := NormalizeAuthDestination(in.Destination)
	if err != nil {
		return nil, err
	}
	if len(in.Items) > AuthMaxItems {
		return nil, fmt.Errorf("%w: at most %d files", ErrAuthInvalid, AuthMaxItems)
	}
	seen := map[string]bool{}
	items := make([]AuthItem, 0, len(in.Items))
	for _, it := range in.Items {
		h := strings.ToLower(it.SHA256)
		if !authSHARE.MatchString(h) {
			return nil, fmt.Errorf("%w: a file needs its 64-character sha256", ErrAuthInvalid)
		}
		if seen[h] {
			return nil, fmt.Errorf("%w: the same file is listed twice", ErrAuthInvalid)
		}
		seen[h] = true
		size := it.Size
		if size < 0 {
			size = 0
		}
		items = append(items, AuthItem{SHA256: h, Name: authLine(it.Name, AuthNameMax), Size: size})
	}
	hashes := make([]string, 0, len(items))
	for _, it := range items {
		hashes = append(hashes, it.SHA256)
	}
	if len(items) == 0 { // an action with no files has one implicit item: the scope itself
		items = append(items, AuthItem{SHA256: AuthScopeDigest(in.Board, in.Worker, in.Action, dest, nil), Name: "(the action itself)"})
	}
	pendingTTL, err := authTTL(in.PendingTTL, AuthDefaultPending, AuthMaxPending)
	if err != nil {
		return nil, err
	}
	validTTL, err := authTTL(in.ValidTTL, AuthDefaultValid, AuthMaxValid)
	if err != nil {
		return nil, err
	}
	scope := authScopeJSON(in.Board, in.Worker, in.Action, dest, hashes)
	digest := AuthScopeDigest(in.Board, in.Worker, in.Action, dest, hashes)
	created := timefmt.Format(now)

	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE operator_auth_requests SET state = ?, ended_why = 'replaced by a newer request' WHERE board_id = ? AND worker = ? AND action = ? AND destination = ? AND state = ?`,
		AuthWithdrawn, in.Board, in.Worker, in.Action, dest, AuthPending); err != nil {
		return nil, err
	}
	var n int
	if err := tx.GetContext(ctx, &n, `SELECT count(*) FROM operator_auth_requests WHERE board_id = ? AND worker = ? AND state = ? AND expires_at > ?`, in.Board, in.Worker, AuthPending, created); err != nil {
		return nil, err
	}
	if n >= AuthMaxPerWorker {
		return nil, ErrAuthTooMany
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO operator_auth_requests (board_id, worker, worker_session, action, destination, scope_digest, scope_json, summary, state, ttl_s, valid_s, created_at, expires_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, in.Board, in.Worker, in.WorkerSession, in.Action, dest, digest, scope, authLine(in.Summary, AuthSummaryMax), AuthPending,
		int64(pendingTTL/time.Second), int64(validTTL/time.Second), created, timefmt.Format(now.Add(pendingTTL)))
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	for _, it := range items {
		if _, err := tx.ExecContext(ctx, `INSERT INTO operator_auth_items (request_id, item_sha256, name, size) VALUES (?,?,?,?)`, id, it.SHA256, it.Name, it.Size); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.closeEndedAuthAsks(ctx, in.Board) // the request this one replaced leaves Needs you (#30498)
	s.inboxChanged()
	return s.GetAuthRequest(ctx, in.Board, id, now)
}

// SetAuthRequestMessage links the request to the ask post that shows it in Needs you.
func (s *Store) SetAuthRequestMessage(ctx context.Context, board string, id, messageID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE operator_auth_requests SET message_id = ? WHERE board_id = ? AND id = ? AND message_id = 0`, messageID, board, id)
	s.inboxChanged()
	return err
}

// sweepAuth moves requests whose clock ran out to expired. It only ever moves toward an end.
func (s *Store) sweepAuth(ctx context.Context, board string, now time.Time) {
	t := timefmt.Format(now)
	var due int
	// the Needs you reads call this too (#30498): a read finds nothing to do almost always, and then takes no write
	if err := s.reader().GetContext(ctx, &due, `SELECT count(*) FROM (SELECT 1 FROM operator_auth_requests WHERE board_id = ? AND ((state = ? AND expires_at <= ?) OR (state = ? AND valid_until <= ?)) LIMIT 1)`, board, AuthPending, t, AuthApproved, t); err == nil && due == 0 {
		return
	}
	_, _ = s.db.ExecContext(ctx, `UPDATE operator_auth_requests SET state = ?, ended_why = 'not decided in time' WHERE board_id = ? AND state = ? AND expires_at <= ?`, AuthExpired, board, AuthPending, t)
	_, _ = s.db.ExecContext(ctx, `UPDATE operator_auth_requests SET state = ?, ended_why = 'not used in time' WHERE board_id = ? AND state = ? AND valid_until <= ?`, AuthExpired, board, AuthApproved, t)
	s.closeEndedAuthAsks(ctx, board)
}

const authCols = `id, board_id, message_id, worker, worker_session, action, destination, scope_digest, summary, state, ttl_s, valid_s, created_at, expires_at, decided_at, valid_until, decision_id, ended_why`

// GetAuthRequest reads one request with its items and its decision. Expiry is applied first.
func (s *Store) GetAuthRequest(ctx context.Context, board string, id int64, now time.Time) (*AuthRequest, error) {
	s.sweepAuth(ctx, board, now)
	var r AuthRequest
	if err := s.db.GetContext(ctx, &r, `SELECT `+authCols+` FROM operator_auth_requests WHERE board_id = ? AND id = ?`, board, id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrAuthNotFound
		}
		return nil, err
	}
	if err := s.fillAuth(ctx, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Store) fillAuth(ctx context.Context, r *AuthRequest) error {
	r.Items = []AuthItem{}
	if err := s.db.SelectContext(ctx, &r.Items, `SELECT item_sha256, name, size, consumed_at FROM operator_auth_items WHERE request_id = ? ORDER BY item_sha256`, r.ID); err != nil {
		return err
	}
	if r.DecisionID > 0 {
		var d OperatorDecision
		if err := s.db.GetContext(ctx, &d, `SELECT id, board_id, kind, subject, round, asked_by, provenance, channel, value, answer, at, decided_by FROM operator_decisions WHERE id = ?`, r.DecisionID); err == nil {
			d.classify()
			r.Decision = &d
		}
	}
	return nil
}

// ListAuthRequests returns a team's requests in one state ("" for pending), newest first, up to limit.
func (s *Store) ListAuthRequests(ctx context.Context, board, state string, limit int, now time.Time) ([]AuthRequest, error) {
	if state == "" {
		state = AuthPending
	}
	if limit < 1 || limit > 100 {
		limit = 50
	}
	s.sweepAuth(ctx, board, now)
	var rows []AuthRequest
	if err := s.db.SelectContext(ctx, &rows, `SELECT `+authCols+` FROM operator_auth_requests WHERE board_id = ? AND state = ? ORDER BY id DESC LIMIT ?`, board, state, limit); err != nil {
		return nil, err
	}
	for i := range rows {
		if err := s.fillAuth(ctx, &rows[i]); err != nil {
			return nil, err
		}
	}
	return rows, nil
}

// AuthDecide is one decision: Decision is "approve" or "deny"; Digest is the scope digest the person was shown; Provenance is the server's own reading of who decided (operatorDecisionProvenance), possibly
// "hub_collaborator:<id>" (D3: a server collaborator may decide, and is recorded as such, never as the Operator).
type AuthDecide struct {
	Board      string
	ID         int64
	Decision   string
	Digest     string
	Provenance string
	Channel    string
}

// DecideAuthRequest records the decision and moves pending -> approved or denied in one transaction, and only if the request is still pending, unexpired, of this scope digest and its question is not closed. It is
// the only way to reach approved (M9).
func (s *Store) DecideAuthRequest(ctx context.Context, in AuthDecide, now time.Time) (*AuthRequest, error) {
	if in.Decision != "approve" && in.Decision != "deny" {
		return nil, fmt.Errorf("%w: decision is approve or deny", ErrAuthInvalid)
	}
	switch splitProv(in.Provenance) {
	case "dashboard_session", "hub_owner", "local_unauthenticated", "hub_collaborator":
	default:
		return nil, ErrAuthNotVerified
	}
	s.sweepAuth(ctx, in.Board, now)
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var r AuthRequest
	if err := tx.GetContext(ctx, &r, `SELECT `+authCols+` FROM operator_auth_requests WHERE board_id = ? AND id = ?`, in.Board, in.ID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrAuthNotFound
		}
		return nil, err
	}
	switch {
	case r.State == AuthExpired:
		return nil, ErrAuthExpired
	case r.State != AuthPending:
		return nil, ErrAuthNotPending
	case r.ScopeDigest != in.Digest:
		return nil, ErrAuthScopeChanged
	}
	if r.MessageID > 0 {
		var closed int
		if err := tx.GetContext(ctx, &closed, `SELECT count(*) FROM board_ask_closed WHERE project = ? AND message_id = ? AND closed_by <> ?`, in.Board, r.MessageID, AuthCloser); err != nil {
			return nil, err
		}
		if closed > 0 {
			return nil, ErrAuthClosed
		}
	}
	prov, by := splitProvenance(in.Provenance)
	value := in.Decision
	d := &OperatorDecision{Board: in.Board, Kind: AuthDecisionKind, Subject: fmt.Sprint(r.ID), Round: r.ScopeDigest, AskedBy: r.Worker, Provenance: prov, Channel: orDefault(in.Channel, "auth_card"),
		Value: value, Answer: authAnswerText(&r), At: timefmt.Format(now), DecidedBy: by}
	if err := insertOperatorDecision(ctx, tx, d); err != nil {
		return nil, err
	}
	state, valid := AuthDenied, ""
	if in.Decision == "approve" {
		state, valid = AuthApproved, timefmt.Format(now.Add(time.Duration(r.ValidTTLS)*time.Second))
	}
	res, err := tx.ExecContext(ctx, `UPDATE operator_auth_requests SET state = ?, decision_id = ?, decided_at = ?, valid_until = ? WHERE board_id = ? AND id = ? AND state = ? AND scope_digest = ? AND expires_at > ?`,
		state, d.ID, d.At, valid, in.Board, in.ID, AuthPending, in.Digest, timefmt.Format(now))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, ErrAuthNotPending
	}
	if r.MessageID > 0 { // the question leaves Needs you; the closing is ours and is not a withdrawal
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO board_ask_closed (message_id, project, closed_by, note, closed_at) VALUES (?, ?, ?, ?, ?)`, r.MessageID, in.Board, AuthCloser, "decided in the authorization card", d.At); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.inboxChanged()
	return s.GetAuthRequest(ctx, in.Board, in.ID, now)
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func splitProv(p string) string { prov, _ := splitProvenance(p); return prov }

// authAnswerText is the canonical words the server stores as the decision's answer: built from validated fields only.
func authAnswerText(r *AuthRequest) string {
	return fmt.Sprintf("request %d: %s may %s, scope %s, to %s", r.ID, r.Worker, r.Action, r.ScopeDigest[:12], r.Destination)
}

// AuthConsume is one use: the caller (worker and session) comes from the authenticated identity, never from the body (M4).
type AuthConsume struct {
	Board, Caller, CallerSession string
	ID                           int64
	Action, Destination, ItemSHA string
	Digest                       string
	ConsumeID                    string // optional: a retry with the same id gets the same receipt
}

// AuthReceipt is the result of a consume.
type AuthReceipt struct {
	Receipt   string `json:"receipt"`
	Remaining int    `json:"remaining"`
	Replayed  bool   `json:"replayed,omitempty"`
	State     string `json:"state"`
}

// ConsumeAuthItem uses one item of an approved request, once. It checks everything again from the stored record: the caller is the worker (and the same session), the request is approved and unexpired, the decision is
// a stored decision of a person (verified Operator or a server collaborator), and action, destination, digest and item hash all equal the stored ones. The item is marked by one UPDATE whose row count decides.
func (s *Store) ConsumeAuthItem(ctx context.Context, in AuthConsume, now time.Time) (*AuthReceipt, error) {
	if in.ConsumeID != "" && !authIDRE.MatchString(in.ConsumeID) {
		return nil, fmt.Errorf("%w: consume_id is 1 to 64 letters, digits, - or _", ErrAuthInvalid)
	}
	item := strings.ToLower(in.ItemSHA)
	if !authSHARE.MatchString(item) {
		return nil, fmt.Errorf("%w: item_sha256 is the file's 64-character sha256", ErrAuthInvalid)
	}
	s.sweepAuth(ctx, in.Board, now)
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var r AuthRequest
	if err := tx.GetContext(ctx, &r, `SELECT `+authCols+` FROM operator_auth_requests WHERE board_id = ? AND id = ?`, in.Board, in.ID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrAuthNotFound
		}
		return nil, err
	}
	if in.Caller == "" || r.Worker != in.Caller || (r.WorkerSession != "" && r.WorkerSession != in.CallerSession) {
		return nil, ErrAuthWrongCaller
	}
	var it struct {
		ConsumedAt string `db:"consumed_at"`
		ConsumeID  string `db:"consume_id"`
		Receipt    string `db:"receipt"`
	}
	if err := tx.GetContext(ctx, &it, `SELECT consumed_at, consume_id, receipt FROM operator_auth_items WHERE request_id = ? AND item_sha256 = ?`, r.ID, item); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrAuthScopeMismatch
		}
		return nil, err
	}
	remaining := func() (int, error) {
		var n int
		err := tx.GetContext(ctx, &n, `SELECT count(*) FROM operator_auth_items WHERE request_id = ? AND consumed_at = ''`, r.ID)
		return n, err
	}
	if it.ConsumedAt != "" { // a retry of the same use gets the same receipt; any other second use is refused
		if in.ConsumeID != "" && in.ConsumeID == it.ConsumeID {
			n, err := remaining()
			if err != nil {
				return nil, err
			}
			return &AuthReceipt{Receipt: it.Receipt, Remaining: n, Replayed: true, State: r.State}, nil
		}
		return nil, ErrAuthConsumed
	}
	switch r.State {
	case AuthApproved:
	case AuthExpired:
		return nil, ErrAuthExpired
	default:
		return nil, ErrAuthNotApproved
	}
	if r.ValidUntil <= timefmt.Format(now) {
		return nil, ErrAuthExpired
	}
	if r.MessageID > 0 {
		var closed int
		if err := tx.GetContext(ctx, &closed, `SELECT count(*) FROM board_ask_closed WHERE project = ? AND message_id = ? AND closed_by <> ?`, in.Board, r.MessageID, AuthCloser); err != nil {
			return nil, err
		}
		if closed > 0 {
			return nil, ErrAuthClosed
		}
	}
	var d OperatorDecision
	if err := tx.GetContext(ctx, &d, `SELECT id, board_id, kind, subject, round, asked_by, provenance, channel, value, answer, at, decided_by FROM operator_decisions WHERE id = ? AND kind = ? AND board_id = ?`, r.DecisionID, AuthDecisionKind, in.Board); err != nil {
		return nil, ErrAuthNotVerified
	}
	d.classify()
	if d.Value != "approve" || d.Subject != fmt.Sprint(r.ID) || d.Round != r.ScopeDigest || !(d.Verified || d.VerifiedCollaborator) {
		return nil, ErrAuthNotVerified
	}
	if in.Action != r.Action || in.Destination != r.Destination || (in.Digest != "" && in.Digest != r.ScopeDigest) {
		return nil, ErrAuthScopeMismatch
	}
	receipt := fmt.Sprintf("auth-%d-%s", r.ID, item[:12])
	res, err := tx.ExecContext(ctx, `UPDATE operator_auth_items SET consumed_at = ?, consume_id = ?, receipt = ? WHERE request_id = ? AND item_sha256 = ? AND consumed_at = ''
		AND EXISTS (SELECT 1 FROM operator_auth_requests q WHERE q.id = ? AND q.state = ? AND q.valid_until > ?)`,
		timefmt.Format(now), in.ConsumeID, receipt, r.ID, item, r.ID, AuthApproved, timefmt.Format(now))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, ErrAuthConsumed
	}
	left, err := remaining()
	if err != nil {
		return nil, err
	}
	state := AuthApproved
	if left == 0 {
		state = AuthConsumed
		if _, err := tx.ExecContext(ctx, `UPDATE operator_auth_requests SET state = ? WHERE id = ? AND state = ?`, AuthConsumed, r.ID, AuthApproved); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.inboxChanged()
	return &AuthReceipt{Receipt: receipt, Remaining: left, State: state}, nil
}

// closeEndedAuthAsks closes the question of every request that is no longer waiting (replaced, expired, withdrawn, invalidated), so it leaves Needs you and the unread count with its card
// (task #30498). The closer is AuthCloser: that closing is not a withdrawal. A question that anyone else closed keeps its closer (INSERT OR IGNORE).
func (s *Store) closeEndedAuthAsks(ctx context.Context, board string) {
	q := `INSERT OR IGNORE INTO board_ask_closed (message_id, project, closed_by, note, closed_at)
		SELECT message_id, board_id, ?, 'the authorization request ended', ? FROM operator_auth_requests WHERE message_id > 0 AND state <> ?`
	args := []any{AuthCloser, nowUTC(), AuthPending}
	if board != "" {
		q += ` AND board_id = ?`
		args = append(args, board)
	}
	if res, err := s.db.ExecContext(ctx, q, args...); err == nil {
		if n, _ := res.RowsAffected(); n > 0 {
			s.inboxChanged()
		}
	}
}

// closeAuth moves matching pending or approved requests to an end state; it can never move toward approved (M9).
func (s *Store) closeAuth(ctx context.Context, state, why, where string, args ...any) (int64, error) {
	q := `UPDATE operator_auth_requests SET state = ?, ended_why = ? WHERE state IN (?, ?) AND ` + where
	a := append([]any{state, why, AuthPending, AuthApproved}, args...)
	res, err := s.db.ExecContext(ctx, q, a...)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		s.closeEndedAuthAsks(ctx, "")
		s.inboxChanged()
	}
	return n, nil
}

// WithdrawAuthRequestsOfAsk ends the requests of a question that was closed or withdrawn.
func (s *Store) WithdrawAuthRequestsOfAsk(ctx context.Context, board string, messageID int64) (int64, error) {
	return s.closeAuth(ctx, AuthWithdrawn, "its question was closed", `board_id = ? AND message_id = ?`, board, messageID)
}

// withdrawAuthOfClosedAsks ends the requests whose question was closed by anyone but the decision itself (the bulk closing of finished tasks' questions).
func (s *Store) withdrawAuthOfClosedAsks(ctx context.Context) {
	_, _ = s.closeAuth(ctx, AuthWithdrawn, "its question was closed", `message_id > 0 AND EXISTS (SELECT 1 FROM board_ask_closed c WHERE c.project = operator_auth_requests.board_id AND c.message_id = operator_auth_requests.message_id AND c.closed_by <> ?)`, AuthCloser)
}

// AuthRequestOfMessage is the request an ask message carries, if it is one (0 for an ordinary question): the generic answer, button and reply paths refuse such a question.
func (s *Store) AuthRequestOfMessage(ctx context.Context, board string, messageID int64) (int64, error) {
	var id int64
	err := s.db.GetContext(ctx, &id, `SELECT id FROM operator_auth_requests WHERE board_id = ? AND message_id = ?`, board, messageID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

// WithdrawAuthRequest is the worker taking its own request back.
func (s *Store) WithdrawAuthRequest(ctx context.Context, board, worker string, id int64) (int64, error) {
	return s.closeAuth(ctx, AuthWithdrawn, "withdrawn by the worker", `board_id = ? AND worker = ? AND id = ?`, board, worker, id)
}

// InvalidateAuthRequestsOfSession ends every open request of a worker session that ended or was replaced (M4).
func (s *Store) InvalidateAuthRequestsOfSession(ctx context.Context, worker, session string) (int64, error) {
	return s.closeAuth(ctx, AuthInvalidated, "the worker's session ended or was replaced", `worker = ? AND worker_session = ? AND worker_session <> ''`, worker, session)
}

// InvalidateAuthRequestsOfSessionID ends every open request made from a session that ended or was replaced, by the session id alone (the session store knows no worker name) (M4).
func (s *Store) InvalidateAuthRequestsOfSessionID(ctx context.Context, session string) (int64, error) {
	if session == "" {
		return 0, nil
	}
	return s.closeAuth(ctx, AuthInvalidated, "the worker's session ended or was replaced", `worker_session = ?`, session)
}

// InvalidateAuthRequestsOfWorker ends every open request of a worker on a team whose seat was replaced or removed.
func (s *Store) InvalidateAuthRequestsOfWorker(ctx context.Context, board, worker string) (int64, error) {
	return s.closeAuth(ctx, AuthInvalidated, "the worker left the team or was replaced", `board_id = ? AND worker = ?`, board, worker)
}

// InvalidateAuthRequestsOfBoard ends every open request of a team that was archived or deleted.
func (s *Store) InvalidateAuthRequestsOfBoard(ctx context.Context, board string) (int64, error) {
	return s.closeAuth(ctx, AuthInvalidated, "the team was archived or deleted", `board_id = ?`, board)
}
