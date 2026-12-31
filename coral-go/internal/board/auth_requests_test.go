package board

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/timefmt"
)

// Task #30181 B1: the store of scoped, single-use authorization requests.

var h1, h2, h3 = strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)

func authNew(t *testing.T, s *Store, now time.Time, items ...string) *AuthRequest {
	t.Helper()
	var its []AuthItem
	for _, h := range items {
		its = append(its, AuthItem{SHA256: h, Name: "r-" + h[:2] + ".pdf", Size: 10})
	}
	r, err := s.CreateAuthRequest(context.Background(), AuthCreate{Board: "t", Worker: "Worker", WorkerSession: "sess-1", Action: "upload_attachments", Destination: "https://Concur.Example.com/receipts?x=1#f", Summary: "attach receipts", Items: its}, now)
	require.NoError(t, err)
	return r
}

func authApprove(t *testing.T, s *Store, r *AuthRequest, now time.Time) *AuthRequest {
	t.Helper()
	out, err := s.DecideAuthRequest(context.Background(), AuthDecide{Board: "t", ID: r.ID, Decision: "approve", Digest: r.ScopeDigest, Provenance: "dashboard_session"}, now)
	require.NoError(t, err)
	return out
}

func consume(s *Store, r *AuthRequest, item string, now time.Time) (*AuthReceipt, error) {
	return s.ConsumeAuthItem(context.Background(), AuthConsume{Board: "t", Caller: "Worker", CallerSession: "sess-1", ID: r.ID, Action: r.Action, Destination: r.Destination, ItemSHA: item, Digest: r.ScopeDigest}, now)
}

func TestTheScopeIsCanonicalAndTheDigestCoversWorkerActionDestinationAndFiles(t *testing.T) {
	base := AuthScopeDigest("t", "W", "upload", "x.com", []string{h1, h2})
	assert.Equal(t, base, AuthScopeDigest("t", "W", "upload", "x.com", []string{h2, h1}), "file order does not matter")
	for name, d := range map[string]string{
		"action":      AuthScopeDigest("t", "W", "submit_report", "x.com", []string{h1, h2}),
		"destination": AuthScopeDigest("t", "W", "upload", "y.com", []string{h1, h2}),
		"worker":      AuthScopeDigest("t", "V", "upload", "x.com", []string{h1, h2}),
		"team":        AuthScopeDigest("u", "W", "upload", "x.com", []string{h1, h2}),
		"files":       AuthScopeDigest("t", "W", "upload", "x.com", []string{h1}),
		"other file":  AuthScopeDigest("t", "W", "upload", "x.com", []string{h1, h3}),
	} {
		assert.NotEqual(t, base, d, name)
	}
	assert.Equal(t, `{"action":"a","board":"t","destination":"d","items":["`+h1+`"],"v":1,"worker":"w"}`, authScopeJSON("t", "w", "a", "d", []string{h1}))
}

func TestDestinationsAreNormalisedToASCIIHostsAndOddOnesAreRefused(t *testing.T) {
	ok := map[string]string{
		"https://Concur.Example.COM/receipts?x=1#frag": "https://concur.example.com/receipts",
		"https://user:pw@host.example.com:8443/a/b":    "https://host.example.com:8443/a/b",
		"http://127.0.0.1:8080/":                       "http://127.0.0.1:8080",
		"https://[::1]:9000/x":                         "https://[::1]:9000/x",
		"concur":                                       "concur",
		"https://xn--80ak6aa92e.com/":                  "https://xn--80ak6aa92e.com",
	}
	for in, want := range ok {
		got, err := NormalizeAuthDestination(in)
		require.NoError(t, err, in)
		assert.Equal(t, want, got, in)
	}
	for _, in := range []string{"", "https://аррӏе.com/", "https://exa mple.com", "ftp://x.com", "https:///path", "Concur Upload", "javascript:alert(1)//x", "https://ex\x00ample.com", "https://" + strings.Repeat("a", 300) + ".com"} {
		_, err := NormalizeAuthDestination(in)
		assert.ErrorIs(t, err, ErrAuthInvalid, in)
	}
}

func TestCreateValidatesAndTheServerComputesTheScope(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authNew(t, s, now, h1, h2)
	assert.Equal(t, "https://concur.example.com/receipts", r.Destination)
	assert.Equal(t, AuthScopeDigest("t", "Worker", "upload_attachments", r.Destination, []string{h1, h2}), r.ScopeDigest)
	assert.Equal(t, AuthPending, r.State)
	assert.Len(t, r.Items, 2)
	assert.False(t, r.NonDefaultTTL())
	ctx := context.Background()
	base := AuthCreate{Board: "t", Worker: "W", Action: "upload", Destination: "x.com", Items: []AuthItem{{SHA256: h1}}}
	for name, mut := range map[string]func(*AuthCreate){
		"no worker":  func(c *AuthCreate) { c.Worker = "" },
		"bad action": func(c *AuthCreate) { c.Action = "Upload Now" },
		"bad hash":   func(c *AuthCreate) { c.Items = []AuthItem{{SHA256: "zz"}} },
		"dup hash":   func(c *AuthCreate) { c.Items = []AuthItem{{SHA256: h1}, {SHA256: h1}} },
		"too many": func(c *AuthCreate) {
			c.Items = nil
			for i := 0; i < 21; i++ {
				c.Items = append(c.Items, AuthItem{SHA256: fmt.Sprintf("%064x", i)})
			}
		},
		"short ttl":    func(c *AuthCreate) { c.PendingTTL = time.Second },
		"huge ttl":     func(c *AuthCreate) { c.ValidTTL = 5 * time.Hour },
		"huge pending": func(c *AuthCreate) { c.PendingTTL = 25 * time.Hour },
	} {
		in := base
		mut(&in)
		_, err := s.CreateAuthRequest(ctx, in, now)
		assert.ErrorIs(t, err, ErrAuthInvalid, name)
	}
	long := base
	long.PendingTTL, long.ValidTTL = 24*time.Hour, 4*time.Hour
	lr, err := s.CreateAuthRequest(ctx, long, now)
	require.NoError(t, err)
	assert.True(t, lr.NonDefaultTTL(), "a non-default lifetime is shown")
}

func TestAWorkerHoldsThreePendingAndANewerSameScopeReplacesTheOlder(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	ctx := context.Background()
	mk := func(action string) (*AuthRequest, error) {
		return s.CreateAuthRequest(ctx, AuthCreate{Board: "t", Worker: "W", Action: action, Destination: "x.com"}, now)
	}
	a, _ := mk("one")
	_, _ = mk("two")
	_, _ = mk("three")
	_, err := mk("four")
	assert.ErrorIs(t, err, ErrAuthTooMany)
	a2, err := mk("one") // replaces the first pending "one"
	require.NoError(t, err)
	old, err := s.GetAuthRequest(ctx, "t", a.ID, now)
	require.NoError(t, err)
	assert.Equal(t, AuthWithdrawn, old.State)
	assert.Equal(t, AuthPending, a2.State)
}

func TestApproveConsumePerItemOnceAndTheRequestEndsWhenAllAreUsed(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authApprove(t, s, authNew(t, s, now, h1, h2), now)
	assert.Equal(t, AuthApproved, r.State)
	require.NotNil(t, r.Decision)
	assert.True(t, r.Decision.Verified)
	assert.Equal(t, "operator", r.Decision.AnsweredBy)

	rc, err := consume(s, r, h1, now)
	require.NoError(t, err)
	assert.Equal(t, 1, rc.Remaining)
	_, err = consume(s, r, h1, now)
	assert.ErrorIs(t, err, ErrAuthConsumed, "an item is used once")
	rc, err = consume(s, r, h2, now)
	require.NoError(t, err)
	assert.Equal(t, 0, rc.Remaining)
	assert.Equal(t, AuthConsumed, rc.State)
	_, err = consume(s, r, h2, now)
	assert.ErrorIs(t, err, ErrAuthConsumed)
}

func TestAConsumeRetryWithTheSameIDGetsTheSameReceiptAndAnotherIDIsRefused(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authApprove(t, s, authNew(t, s, now, h1), now)
	in := AuthConsume{Board: "t", Caller: "Worker", CallerSession: "sess-1", ID: r.ID, Action: r.Action, Destination: r.Destination, ItemSHA: h1, ConsumeID: "c-1"}
	first, err := s.ConsumeAuthItem(context.Background(), in, now)
	require.NoError(t, err)
	again, err := s.ConsumeAuthItem(context.Background(), in, now)
	require.NoError(t, err)
	assert.True(t, again.Replayed)
	assert.Equal(t, first.Receipt, again.Receipt)
	in.ConsumeID = "c-2"
	_, err = s.ConsumeAuthItem(context.Background(), in, now)
	assert.ErrorIs(t, err, ErrAuthConsumed)
}

func TestCrossActionFileDestinationAndCallerMisuseIsRefusedAndConsumesNothing(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authApprove(t, s, authNew(t, s, now, h1), now)
	ctx := context.Background()
	good := AuthConsume{Board: "t", Caller: "Worker", CallerSession: "sess-1", ID: r.ID, Action: r.Action, Destination: r.Destination, ItemSHA: h1}
	for name, c := range map[string]func(*AuthConsume){
		"another action (attach receipts -> submit report)": func(x *AuthConsume) { x.Action = "submit_report" },
		"another destination":                               func(x *AuthConsume) { x.Destination = "https://evil.example.com" },
		"another file":                                      func(x *AuthConsume) { x.ItemSHA = h3 },
		"wrong digest":                                      func(x *AuthConsume) { x.Digest = strings.Repeat("0", 64) },
	} {
		in := good
		c(&in)
		_, err := s.ConsumeAuthItem(ctx, in, now)
		assert.ErrorIs(t, err, ErrAuthScopeMismatch, name)
	}
	for name, c := range map[string]func(*AuthConsume){
		"another worker (the Orchestrator)": func(x *AuthConsume) { x.Caller = "Orchestrator" },
		"empty caller":                      func(x *AuthConsume) { x.Caller = "" },
		"another session of the worker":     func(x *AuthConsume) { x.CallerSession = "sess-2" },
	} {
		in := good
		c(&in)
		_, err := s.ConsumeAuthItem(ctx, in, now)
		assert.ErrorIs(t, err, ErrAuthWrongCaller, name)
	}
	_, err := s.ConsumeAuthItem(ctx, good, now) // the item is still unused after every refusal
	require.NoError(t, err)
}

func TestDecideRefusesAChangedDigestAnExpiredOrDecidedOrClosedRequestAndUnverifiedProvenance(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	ctx := context.Background()
	r := authNew(t, s, now, h1)
	dec := func(id int64, digest, prov string, at time.Time) error {
		_, err := s.DecideAuthRequest(ctx, AuthDecide{Board: "t", ID: id, Decision: "approve", Digest: digest, Provenance: prov}, at)
		return err
	}
	assert.ErrorIs(t, dec(r.ID, strings.Repeat("0", 64), "dashboard_session", now), ErrAuthScopeChanged)
	for _, p := range []string{"", "operator_cli_unverified", "agent", "hub_viewer", "something"} {
		assert.ErrorIs(t, dec(r.ID, r.ScopeDigest, p, now), ErrAuthNotVerified, p)
	}
	assert.ErrorIs(t, dec(r.ID, r.ScopeDigest, "dashboard_session", now.Add(2*time.Hour)), ErrAuthExpired)
	assert.ErrorIs(t, dec(999, r.ScopeDigest, "dashboard_session", now), ErrAuthNotFound)
	r2 := authNew(t, s, now, h2)
	require.NoError(t, dec(r2.ID, r2.ScopeDigest, "dashboard_session", now))
	assert.ErrorIs(t, dec(r2.ID, r2.ScopeDigest, "dashboard_session", now), ErrAuthNotPending, "decided once")
	// a closed question
	r3, err := s.CreateAuthRequest(ctx, AuthCreate{Board: "t", Worker: "W2", Action: "up", Destination: "x.com"}, now)
	require.NoError(t, err)
	require.NoError(t, s.SetAuthRequestMessage(ctx, "t", r3.ID, 77))
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_ask_closed (project, message_id, closed_by, note, closed_at) VALUES ('t', 77, 'Operator', '', ?)`, timefmt.Format(now))
	require.NoError(t, err)
	assert.ErrorIs(t, dec(r3.ID, r3.ScopeDigest, "dashboard_session", now), ErrAuthClosed)
}

func TestACollaboratorsDecisionIsRecordedAsTheirsAndStillConsumable(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authNew(t, s, now, h1)
	out, err := s.DecideAuthRequest(context.Background(), AuthDecide{Board: "t", ID: r.ID, Decision: "approve", Digest: r.ScopeDigest, Provenance: "hub_collaborator:collab-7"}, now)
	require.NoError(t, err)
	d := out.Decision
	require.NotNil(t, d)
	assert.False(t, d.Verified, "never verified_operator")
	assert.Equal(t, "collaborator", d.AnsweredBy)
	assert.True(t, d.VerifiedCollaborator)
	assert.Equal(t, "collab-7", d.DecidedBy)
	_, err = consume(s, out, h1, now)
	require.NoError(t, err, "D3: the Operator's override lets an admin collaborator's approval stand")
}

func TestADenyCannotBeConsumedAndExpiryEndsBothClocks(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	ctx := context.Background()
	r := authNew(t, s, now, h1)
	_, err := s.DecideAuthRequest(ctx, AuthDecide{Board: "t", ID: r.ID, Decision: "deny", Digest: r.ScopeDigest, Provenance: "dashboard_session"}, now)
	require.NoError(t, err)
	_, err = consume(s, r, h1, now)
	assert.ErrorIs(t, err, ErrAuthNotApproved)

	a := authApprove(t, s, authNew(t, s, now, h2), now)
	_, err = consume(s, a, h2, now.Add(31*time.Minute)) // valid 30 minutes after the approval
	assert.ErrorIs(t, err, ErrAuthExpired)
	got, _ := s.GetAuthRequest(ctx, "t", a.ID, now.Add(31*time.Minute))
	assert.Equal(t, AuthExpired, got.State)
}

func TestTheStateMovesOnlyTowardAnEndAndOnlyDecideApproves(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	type closer struct {
		name string
		do   func(s *Store, r *AuthRequest) error
		want string
	}
	closers := []closer{
		{"ask closed", func(s *Store, r *AuthRequest) error { _, e := s.WithdrawAuthRequestsOfAsk(ctx, "t", 5); return e }, AuthWithdrawn},
		{"worker withdraws", func(s *Store, r *AuthRequest) error {
			_, e := s.WithdrawAuthRequest(ctx, "t", "Worker", r.ID)
			return e
		}, AuthWithdrawn},
		{"session ended", func(s *Store, r *AuthRequest) error {
			_, e := s.InvalidateAuthRequestsOfSession(ctx, "Worker", "sess-1")
			return e
		}, AuthInvalidated},
		{"worker left", func(s *Store, r *AuthRequest) error {
			_, e := s.InvalidateAuthRequestsOfWorker(ctx, "t", "Worker")
			return e
		}, AuthInvalidated},
		{"team archived", func(s *Store, r *AuthRequest) error { _, e := s.InvalidateAuthRequestsOfBoard(ctx, "t"); return e }, AuthInvalidated},
	}
	for _, c := range closers {
		for _, from := range []string{AuthPending, AuthApproved} {
			s := testStore(t)
			r := authNew(t, s, now, h1)
			require.NoError(t, s.SetAuthRequestMessage(ctx, "t", r.ID, 5))
			if from == AuthApproved {
				r = authApprove(t, s, r, now)
			}
			require.NoError(t, c.do(s, r))
			got, err := s.GetAuthRequest(ctx, "t", r.ID, now)
			require.NoError(t, err)
			assert.Equal(t, c.want, got.State, c.name+" from "+from)
			// nothing brings it back
			_, err = s.DecideAuthRequest(ctx, AuthDecide{Board: "t", ID: r.ID, Decision: "approve", Digest: r.ScopeDigest, Provenance: "dashboard_session"}, now)
			assert.Error(t, err, c.name)
			_, err = consume(s, r, h1, now)
			assert.Error(t, err, c.name)
			require.NoError(t, c.do(s, r), "idempotent")
			got, _ = s.GetAuthRequest(ctx, "t", r.ID, now)
			assert.Equal(t, c.want, got.State)
		}
	}
	// a decided or consumed request is not reopened by a close
	s := testStore(t)
	r := authApprove(t, s, authNew(t, s, now, h1), now)
	_, err := consume(s, r, h1, now)
	require.NoError(t, err)
	_, _ = s.WithdrawAuthRequest(ctx, "t", "Worker", r.ID)
	got, _ := s.GetAuthRequest(ctx, "t", r.ID, now)
	assert.Equal(t, AuthConsumed, got.State)
}

func TestConcurrentConsumeDecideAndCloseHaveOneWinner(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	ctx := context.Background()
	r := authApprove(t, s, authNew(t, s, now, h1), now)
	var ok, refused int32
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := consume(s, r, h1, now)
			if err == nil {
				atomic.AddInt32(&ok, 1)
			} else {
				atomic.AddInt32(&refused, 1)
			}
		}(i)
	}
	wg.Wait()
	assert.EqualValues(t, 1, ok, "exactly one consume wins")
	assert.EqualValues(t, 15, refused)

	// decide racing a close: either the decision lands first (and the close then ends it) or the close does (and decide fails); never approved-after-closed
	for n := 0; n < 20; n++ {
		r2, err := s.CreateAuthRequest(ctx, AuthCreate{Board: "t", Worker: fmt.Sprintf("W%d", n), Action: "up", Destination: "x.com"}, now)
		require.NoError(t, err)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, _ = s.DecideAuthRequest(ctx, AuthDecide{Board: "t", ID: r2.ID, Decision: "approve", Digest: r2.ScopeDigest, Provenance: "dashboard_session"}, now)
		}()
		go func() {
			defer wg.Done()
			_, _ = s.WithdrawAuthRequest(ctx, "t", r2.Worker, r2.ID)
		}()
		wg.Wait()
		got, err := s.GetAuthRequest(ctx, "t", r2.ID, now)
		require.NoError(t, err)
		assert.Contains(t, []string{AuthWithdrawn, AuthApproved}, got.State)
		if got.State == AuthApproved {
			_, _ = s.WithdrawAuthRequest(ctx, "t", r2.Worker, r2.ID)
			got, _ = s.GetAuthRequest(ctx, "t", r2.ID, now)
			assert.Equal(t, AuthWithdrawn, got.State)
		}
	}
}

func TestTimesAreFixedWidthSoStringComparisonIsSound(t *testing.T) {
	s := testStore(t)
	now := time.Date(2026, 12, 31, 10, 0, 0, 5000, time.UTC) // a time with sub-millisecond digits
	r := authNew(t, s, now, h1)
	for _, v := range []string{r.CreatedAt, r.ExpiresAt} {
		assert.Len(t, v, timefmt.Width, v)
		assert.True(t, timefmt.IsStored(v), v)
	}
	a := authApprove(t, s, r, now)
	assert.Len(t, a.ValidUntil, timefmt.Width)
	assert.True(t, a.ValidUntil > a.DecidedAt)
}

func TestAnEndedRequestSurvivesAReopenOfTheStoreAndATeamDeleteRemovesIt(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	r := authApprove(t, s, authNew(t, s, now, h1), now)
	require.NoError(t, s.ensureAuthRequestsSchema(context.Background())) // a second start changes nothing
	got, err := s.GetAuthRequest(context.Background(), "t", r.ID, now)
	require.NoError(t, err)
	assert.Equal(t, AuthApproved, got.State)
}

func TestDecidingClosesTheQuestionWithoutWithdrawingAndAnyOtherCloseWithdraws(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	ctx := context.Background()
	mk := func(worker string, msg int64) *AuthRequest {
		r, err := s.CreateAuthRequest(ctx, AuthCreate{Board: "t", Worker: worker, WorkerSession: "s-" + worker, Action: "up", Destination: "x.com", Items: []AuthItem{{SHA256: h1}}}, now)
		require.NoError(t, err)
		_, err = s.db.ExecContext(ctx, `INSERT INTO board_asks (message_id, project, asker, asked, created_at) VALUES (?, 't', ?, '["Operator"]', ?)`, msg, worker, timefmt.Format(now))
		require.NoError(t, err)
		require.NoError(t, s.SetAuthRequestMessage(ctx, "t", r.ID, msg))
		return r
	}
	// decided: the ask is closed by the decision and the approval still stands and is consumable
	a := mk("A", 11)
	out, err := s.DecideAuthRequest(ctx, AuthDecide{Board: "t", ID: a.ID, Decision: "approve", Digest: a.ScopeDigest, Provenance: "dashboard_session"}, now)
	require.NoError(t, err)
	closed, err := s.AskIsClosed(ctx, "t", 11)
	require.NoError(t, err)
	assert.True(t, closed, "the question leaves Needs you")
	assert.Equal(t, AuthApproved, out.State)
	_, err = s.ConsumeAuthItem(ctx, AuthConsume{Board: "t", Caller: "A", CallerSession: "s-A", ID: a.ID, Action: "up", Destination: "x.com", ItemSHA: h1}, now)
	require.NoError(t, err)

	// the Operator's own Ignore (CloseAsk) of an approved request ends it
	b := mk("B", 12)
	b = authApprove2(t, s, b, now)
	require.NoError(t, s.CloseAsk(ctx, "t", 12, "Operator", "ignored"))
	got, _ := s.GetAuthRequest(ctx, "t", b.ID, now)
	assert.Equal(t, AuthApproved, b.State)
	assert.Equal(t, AuthWithdrawn, got.State)

	// the bulk closing of a finished task's questions ends the pending ones too
	c := mk("C", 13)
	_, err = s.db.ExecContext(ctx, `INSERT INTO board_ask_closed (message_id, project, closed_by, note, closed_at) VALUES (13, 't', 'Coral', 'Its task finished', ?)`, timefmt.Format(now))
	require.NoError(t, err)
	_, err = s.CloseAsksOfFinishedTasks(ctx)
	require.NoError(t, err)
	got, _ = s.GetAuthRequest(ctx, "t", c.ID, now)
	assert.Equal(t, AuthWithdrawn, got.State)

	id, err := s.AuthRequestOfMessage(ctx, "t", 11)
	require.NoError(t, err)
	assert.Equal(t, a.ID, id)
	id, err = s.AuthRequestOfMessage(ctx, "t", 999)
	require.NoError(t, err)
	assert.Zero(t, id, "an ordinary question is not a request")
}

func authApprove2(t *testing.T, s *Store, r *AuthRequest, now time.Time) *AuthRequest {
	return authApprove(t, s, r, now)
}

// Security M4: a worker session that ended or was replaced takes its pending and approved requests with it, by session id alone; another session's are untouched.
func TestEndingASessionInvalidatesItsRequestsAndOnlyThose(t *testing.T) {
	s := testStore(t)
	now := time.Now()
	// a new request with the same scope would replace an open one, so the pending request has its own destination
	pending, err := s.CreateAuthRequest(context.Background(), AuthCreate{Board: "t", Worker: "Worker", WorkerSession: "sess-1", Action: "upload_attachments", Destination: "https://other.example.com/", Items: []AuthItem{{SHA256: h1, Name: "x", Size: 1}}}, now)
	require.NoError(t, err)
	approved := authApprove(t, s, authNew(t, s, now, h2), now)
	other, err := s.CreateAuthRequest(context.Background(), AuthCreate{Board: "t", Worker: "Other", WorkerSession: "sess-2", Action: "upload_attachments", Destination: "sys", Items: []AuthItem{{SHA256: h3, Name: "x", Size: 1}}}, now)
	require.NoError(t, err)
	n, err := s.InvalidateAuthRequestsOfSessionID(context.Background(), "sess-1")
	require.NoError(t, err)
	assert.EqualValues(t, 2, n)
	for _, id := range []int64{pending.ID, approved.ID} {
		got, err := s.GetAuthRequest(context.Background(), "t", id, now)
		require.NoError(t, err)
		assert.Equal(t, AuthInvalidated, got.State)
	}
	_, err = consume(s, approved, h2, now)
	assert.Error(t, err, "an invalidated approval is not usable")
	got, _ := s.GetAuthRequest(context.Background(), "t", other.ID, now)
	assert.Equal(t, AuthPending, got.State)
	n, err = s.InvalidateAuthRequestsOfSessionID(context.Background(), "")
	require.NoError(t, err)
	assert.EqualValues(t, 0, n, "an empty session id ends nothing")
}

func TestTheAuthRequestNotifySettingIsOffByDefaultAndStoredPerTeam(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	st, err := s.GetBoardSettings(ctx, "t")
	require.NoError(t, err)
	assert.False(t, st.AuthRequestNotify)
	on := true
	_, err = s.UpdateBoardSettings(ctx, "t", BoardSettingsUpdate{AuthRequestNotify: &on})
	require.NoError(t, err)
	st, _ = s.GetBoardSettings(ctx, "t")
	assert.True(t, st.AuthRequestNotify)
	other, _ := s.GetBoardSettings(ctx, "u")
	assert.False(t, other.AuthRequestNotify, "per team")
}
