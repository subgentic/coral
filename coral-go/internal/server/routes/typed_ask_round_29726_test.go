package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/tunnel"
)

type ownerLabelKey struct{}

// asEnrolledOwner makes the machine's recorded owner label whatever the request says it is for, so a test can have two Hub users each be "the owner" (the route needs a recorded label, so in life one account is admitted
// per owner path; the scope in the submission namespace is the second line behind that).
func asEnrolledOwner(t *testing.T) {
	t.Helper()
	old := routekit.HubOwnerLabel
	routekit.HubOwnerLabel = func(ctx context.Context) (string, error) {
		l, _ := ctx.Value(ownerLabelKey{}).(string)
		return l, nil
	}
	t.Cleanup(func() { routekit.HubOwnerLabel = old })
}

// Task #29726 (Hub #384185): the optional round of a typed answer (expected_round), and a typed answer's submission ids scoped to the Hub user on the owner path.

// answerRaw answers as the Operator on the local dashboard with a raw JSON body.
func answerRaw(t *testing.T, c *clickRig, ask int64, payload string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("POST", fmt.Sprintf("/api/board/clk/asks/%d/answer", ask), strings.NewReader(payload))
	r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
	return serveAnswer(c, ask, r)
}

func serveAnswer(c *clickRig, ask int64, r *http.Request) *httptest.ResponseRecorder {
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", "clk")
	rc.URLParams.Add("messageID", fmt.Sprint(ask))
	w := httptest.NewRecorder()
	c.h.AnswerOperatorAsk(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc)))
	return w
}

func roundOf(t *testing.T, c *clickRig, ask int64) int64 {
	t.Helper()
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	require.NotNil(t, q.Ask)
	return q.Ask.Round
}

func TestTheAskCarriesItsRoundAndAReopenMovesIt(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	assert.Equal(t, int64(0), roundOf(t, c, ask), "never reopened: round 0 (absent in the JSON)")
	q, err := c.bs.GetMessageByID(context.Background(), "clk", ask)
	require.NoError(t, err)
	raw, _ := json.Marshal(q.Ask)
	assert.NotContains(t, string(raw), `"round"`, "round 0 is left out of the payload")

	require.Equal(t, 200, answerWith(t, c.h, ask, "Yes", "d1", false).Code)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	r1 := roundOf(t, c, ask)
	assert.Greater(t, r1, int64(0))
	q, _ = c.bs.GetMessageByID(context.Background(), "clk", ask)
	raw, _ = json.Marshal(q.Ask)
	assert.Contains(t, string(raw), fmt.Sprintf(`"round":%d`, r1))

	require.Equal(t, 200, answerWith(t, c.h, ask, "No", "d2", false).Code)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	assert.Greater(t, roundOf(t, c, ask), r1, "every reopen is a new round")
}

func TestARetainedSubmissionReplaysAfterAReopenWhateverRoundItNames(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	w1 := answerRaw(t, c, ask, `{"content":"Yes","submission_id":"keep-1","expected_round":0}`)
	require.Equal(t, 200, w1.Code, w1.Body.String())
	orig := messageID(t, w1)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	before := len(c.messages())
	w := answerRaw(t, c, ask, `{"content":"Yes","submission_id":"keep-1","expected_round":0}`)
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, orig, messageID(t, w), "the original receipt, although the round named is no longer current")
	assert.Equal(t, before, len(c.messages()), "zero writes")
	assert.Equal(t, 1, repliesTo(t, c, ask))
	assert.Equal(t, 1, decisionsOf(t, c, ask))
}

func TestAStaleRoundWithoutARetainedSubmissionIsRefusedAndWritesNothing(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	require.Equal(t, 200, answerRaw(t, c, ask, `{"content":"Yes","submission_id":"old-1","expected_round":0}`).Code)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	before := len(c.messages())
	replies, decisions := repliesTo(t, c, ask), decisionsOf(t, c, ask)
	// the submission row of the earlier answer is not there for this id (a pruned one reads the same: no row for the id)
	w := answerRaw(t, c, ask, `{"content":"a late retry of the earlier draft","submission_id":"pruned-away","expected_round":0}`)
	assert.Equal(t, 409, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"stale_round"`)
	assert.NotContains(t, w.Body.String(), "late retry", "nothing of any answer comes back")
	// without a submission id too
	w = answerRaw(t, c, ask, `{"content":"again","expected_round":0}`)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"stale_round"`)
	assert.Equal(t, before, len(c.messages()), "zero writes")
	assert.Equal(t, replies, repliesTo(t, c, ask))
	assert.Equal(t, decisions, decisionsOf(t, c, ask))
	// and the stale refusal took no submission id: the same id with the current round answers
	cur := roundOf(t, c, ask)
	w = answerRaw(t, c, ask, fmt.Sprintf(`{"content":"Now yes","submission_id":"pruned-away","expected_round":%d}`, cur))
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, replies+1, repliesTo(t, c, ask))
}

func TestTheCurrentRoundAnswersAndAnUnkeyedClientIsUnchanged(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	require.Equal(t, 200, answerRaw(t, c, ask, `{"content":"Yes","submission_id":"r0","expected_round":0}`).Code)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	cur := roundOf(t, c, ask)
	require.Equal(t, 200, answerRaw(t, c, ask, fmt.Sprintf(`{"content":"Round two","submission_id":"r1","expected_round":%d}`, cur)).Code)
	// an answered question is still refused as before, with the current round named
	w := answerRaw(t, c, ask, fmt.Sprintf(`{"content":"Third","submission_id":"r2","expected_round":%d}`, cur))
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"already_answered"`)

	// an older client: no submission id, no round, on a reopened question
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	require.Equal(t, 200, operatorAnswerReq(t, c, ask, "Unkeyed").Code)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))
	assert.Equal(t, 200, answerRaw(t, c, ask, `{"content":"Keyed, no round","submission_id":"k-only"}`).Code)
}

func TestAMalformedRoundIsRefusedAndNullOrAbsentIsNotSent(t *testing.T) {
	c := newClickRig(t)
	ask, _ := c.ask()
	before := len(c.messages())
	for _, bad := range []string{`"0"`, `-1`, `1.5`, `1e3`, `true`, `[]`, `{}`, `"abc"`, `01`, `99999999999999999999`} {
		w := answerRaw(t, c, ask, fmt.Sprintf(`{"content":"Yes","submission_id":"m1","expected_round":%s}`, bad))
		assert.Equal(t, 400, w.Code, "expected_round %s: %s", bad, w.Body.String())
	}
	assert.Equal(t, before, len(c.messages()), "nothing was written by any of them")
	assert.Equal(t, 200, answerRaw(t, c, ask, `{"content":"Yes","submission_id":"m2","expected_round":null}`).Code, "null is as absent")
}

// The Hub user on the owner path scopes submission ids (a personal computer's owner carries the Hub user the connector vouches for).
func ownerAnswer(t *testing.T, c *clickRig, ask int64, content, sid, user string) *httptest.ResponseRecorder {
	t.Helper()
	path := fmt.Sprintf("/api/board/clk/asks/%d/answer", ask)
	r0 := hubReq(t, "POST", path, tunnel.HubRoleOwner, user)
	r := httptest.NewRequest("POST", path, strings.NewReader(fmt.Sprintf(`{"content":%q,"submission_id":%q}`, content, sid)))
	r.Header = r0.Header.Clone()
	r = r.WithContext(context.WithValue(context.WithValue(r.Context(), callerKindKey{}, callerHub), ownerLabelKey{}, user))
	return serveAnswer(c, ask, r)
}

func TestTwoHubUsersOnTheOwnerPathDoNotShareASubmissionNamespace(t *testing.T) {
	withRecord(t, "personal", "", nil)
	asEnrolledOwner(t)
	c := newClickRig(t)
	c.h.hubOperatorAllowed = func(*http.Request) bool { return true } // the owner's answer is the Operator's, as on a Hub-linked computer
	ask, _ := c.ask()
	w1 := ownerAnswer(t, c, ask, "Yes, private words", "shared-id", "hub-user-1111aaaa")
	require.Equal(t, 200, w1.Code, w1.Body.String())
	orig := messageID(t, w1)
	// the same user retrying: replay
	w := ownerAnswer(t, c, ask, "Yes, private words", "shared-id", "hub-user-1111aaaa")
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, orig, messageID(t, w))
	// another user with the same id and words: the plain 409, no replay, nothing of the first
	w = ownerAnswer(t, c, ask, "Yes, private words", "shared-id", "hub-user-2222bbbb")
	assert.Equal(t, 409, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"already_answered"`)
	assert.NotContains(t, w.Body.String(), "private")
	assert.NotContains(t, w.Body.String(), fmt.Sprint(int64(orig)))
	// and with other words it is not a key_reuse either (that would tell them the id exists)
	w = ownerAnswer(t, c, ask, "Other words", "shared-id", "hub-user-2222bbbb")
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"already_answered"`)
	assert.NotContains(t, w.Body.String(), "key_reuse")
	assert.Equal(t, 1, repliesTo(t, c, ask))
}

// Upgrade: a row written before this task carries the bare caller "hub_owner". A retained retry of it by the owner path's Hub user replays; another user's does not match a row scoped to someone else.
func TestARowWrittenBeforeTheUpgradeStillReplaysForTheOwnerPathAndOnlyForIt(t *testing.T) {
	withRecord(t, "personal", "", nil)
	asEnrolledOwner(t)
	c := newClickRig(t)
	c.h.hubOperatorAllowed = func(*http.Request) bool { return true }
	ask, _ := c.ask()
	// the pre-upgrade shape: the owner path's answer, written by the old code under the bare caller "hub_owner" (a row of this code is "hub_owner:<user>", rewritten here to what the old code stored)
	w1 := ownerAnswer(t, c, ask, "Yes", "old-row", "hub-user-1111aaaa")
	require.Equal(t, 200, w1.Code, w1.Body.String())
	orig := messageID(t, w1)
	res, err := c.bs.Writer().ExecContext(context.Background(), `UPDATE board_ask_submissions SET caller='hub_owner' WHERE submission_id='old-row'`)
	require.NoError(t, err)
	n, _ := res.RowsAffected()
	require.Equal(t, int64(1), n)
	require.NoError(t, c.bs.ReopenAskAnswer(context.Background(), "clk", ask))

	before := len(c.messages())
	w := ownerAnswer(t, c, ask, "Yes", "old-row", "hub-user-1111aaaa")
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Equal(t, orig, messageID(t, w), "a retained pre-upgrade retry replays after the reopen, nothing written")
	assert.Equal(t, before, len(c.messages()))
	// different words on the legacy row: key_reuse, as for any caller of that row
	w = ownerAnswer(t, c, ask, "Not the same", "old-row", "hub-user-1111aaaa")
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"key_reuse"`)
	// a collaborator is not the owner path: never matched to the legacy row
	w = answerWith(t, c.h, ask, "Yes", "old-row", true)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), `"already_answered"`)
	assert.Equal(t, 1, repliesTo(t, c, ask))
}

// In life one account is the owner of a computer: any other Hub user on the owner path is refused before an answer is read, with nothing of the first user's answer.
func TestAnotherHubUserThanTheEnrolledOwnerIsRefusedWithNothingLeaked(t *testing.T) {
	withRecord(t, "personal", "", nil)
	withLabel(t, "hub-user-1111aaaa", nil)
	c := newClickRig(t)
	c.h.hubOperatorAllowed = func(*http.Request) bool { return true }
	ask, _ := c.ask()
	require.Equal(t, 200, ownerAnswer(t, c, ask, "Yes, private words", "id-1", "hub-user-1111aaaa").Code)
	w := ownerAnswer(t, c, ask, "Yes, private words", "id-1", "hub-user-2222bbbb")
	assert.Equal(t, 403, w.Code, w.Body.String())
	assert.NotContains(t, w.Body.String(), "private")
	assert.Equal(t, 1, repliesTo(t, c, ask))
}
