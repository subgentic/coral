package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #30181 B2: the routes of scoped, single-use authorization requests and their security matrix.

const (
	arTeam = "arteam"
	arH1   = "1111111111111111111111111111111111111111111111111111111111111111"
	arH2   = "2222222222222222222222222222222222222222222222222222222222222222"
)

type arRig struct {
	t  *testing.T
	h  *BoardHandler
	bs *board.Store
}

func newARRig(t *testing.T) *arRig {
	h, bs := operatorAsksRig(t)
	return &arRig{t: t, h: h, bs: bs}
}

func (a *arRig) call(handler http.HandlerFunc, method, path, body string, id string, mod func(*http.Request) *http.Request) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("project", arTeam)
	if id != "" {
		rc.URLParams.Add("id", id)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
	if mod != nil {
		req = mod(req)
	}
	w := httptest.NewRecorder()
	handler(w, req)
	return w
}

func arAgent(name, sid string) func(*http.Request) *http.Request {
	return func(r *http.Request) *http.Request {
		r = withActor(r, Actor{Kind: ActorToken, Name: name, Session: "agent-" + sid})
		return r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: sid, SessionName: "agent-" + sid}))
	}
}

func (a *arRig) create(who func(*http.Request) *http.Request, body string) *httptest.ResponseRecorder {
	return a.call(a.h.CreateAuthRequest, "POST", "/api/board/"+arTeam+"/auth-requests", body, "", who)
}

const arBody = `{"action":"upload_attachments","destination":"https://Concur.Example.com/receipts?a=1","summary":"attach 2 receipts","items":[{"sha256":"` + arH1 + `","name":"a.pdf","size":10},{"sha256":"` + arH2 + `","name":"b.pdf","size":20}]}`

func arMap(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	var m map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &m), w.Body.String())
	return m
}

func (a *arRig) made(t *testing.T) (id int64, digest string) {
	w := a.create(arAgent("Worker", "s1"), arBody)
	require.Equal(t, 201, w.Code, w.Body.String())
	m := arMap(t, w)
	return int64(m["id"].(float64)), m["scope_digest"].(string)
}

func (a *arRig) decide(id int64, digest, decision string, who func(*http.Request) *http.Request) *httptest.ResponseRecorder {
	return a.call(a.h.DecideAuthRequest, "POST", "/x", `{"decision":"`+decision+`","scope_digest":"`+digest+`"}`, strconv.FormatInt(id, 10), who)
}

func (a *arRig) consume(id int64, body string, who func(*http.Request) *http.Request) *httptest.ResponseRecorder {
	return a.call(a.h.ConsumeAuthRequest, "POST", "/x", body, strconv.FormatInt(id, 10), who)
}

func consumeBody(item string) string {
	return `{"action":"upload_attachments","destination":"https://concur.example.com/receipts","item_sha256":"` + item + `"}`
}

func TestAWorkerCreatesARequestAndTheServerOwnsTheScope(t *testing.T) {
	a := newARRig(t)
	w := a.create(arAgent("Worker", "s1"), arBody)
	require.Equal(t, 201, w.Code, w.Body.String())
	m := arMap(t, w)
	assert.Equal(t, "Worker", m["worker"], "the worker is the token's, never the body's")
	assert.Equal(t, "https://concur.example.com/receipts", m["destination"], "normalised")
	assert.Equal(t, board.AuthScopeDigest(arTeam, "Worker", "upload_attachments", "https://concur.example.com/receipts", []string{arH1, arH2}), m["scope_digest"])
	assert.NotContains(t, w.Body.String(), "worker_session")
	// it is a question to the Operator, in fixed words
	id := int64(m["message_id"].(float64))
	msg, err := a.bs.GetMessageByID(context.Background(), arTeam, id)
	require.NoError(t, err)
	require.NotNil(t, msg.Ask)
	assert.Contains(t, msg.Content, "This text is not the decision")
	assert.NotContains(t, msg.Content, "attach 2 receipts", "the worker's own words are on the card, not in the question")
	for _, leak := range []string{"upload_attachments", "concur", "2 item", m["scope_digest"].(string)[:12]} {
		assert.NotContains(t, msg.Content, leak, "no scope in the generic board message: a viewer reads it")
	}
	// a body that names another worker changes nothing
	w = a.create(arAgent("Worker", "s1"), strings.Replace(arBody, `"action"`, `"worker":"Orchestrator","action"`, 1))
	assert.Equal(t, 201, w.Code)
	assert.Equal(t, "Worker", arMap(t, w)["worker"])
}

func TestCreateAndConsumeAndWithdrawRefuseEveryoneButTheWorkersOwnToken(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	cases := map[string]func(*http.Request) *http.Request{
		"the person's dashboard": asPerson,
		"no caller kind":         func(r *http.Request) *http.Request { return r },
		"an API key":             func(r *http.Request) *http.Request { r.Header.Set("X-API-Key", "k"); return asPerson(r) },
		"through Coral Hub (agent)": func(r *http.Request) *http.Request {
			r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
			return arAgent("Worker", "s1")(r)
		},
		"an agent with no member name": arAgent("", "s1"),
		"a custom check": func(r *http.Request) *http.Request {
			r = withActor(r, Actor{Kind: ActorToken, Name: "Worker", Session: "x", ViaCheck: "chk"})
			return r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "s1"}))
		},
	}
	for name, who := range cases {
		assert.Equal(t, 403, a.create(who, arBody).Code, "create: "+name)
		assert.Equal(t, 403, a.consume(id, consumeBody(arH1), who).Code, "consume: "+name)
		assert.Equal(t, 403, a.call(a.h.WithdrawAuthRequest, "POST", "/x", "{}", strconv.FormatInt(id, 10), who).Code, "withdraw: "+name)
	}
	// nothing moved
	req, err := a.bs.GetAuthRequest(context.Background(), arTeam, id, time.Now())
	require.NoError(t, err)
	assert.Equal(t, board.AuthPending, req.State)
	_ = digest
}

func TestOnlyAPersonCanDecideAndNeverAnAgentTokenACLISignatureOrAnAPIKey(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	bad := map[string]func(*http.Request) *http.Request{
		"the worker itself": arAgent("Worker", "s1"),
		"the Orchestrator":  arAgent("Orchestrator", "s2"),
		"a CLI signature": func(r *http.Request) *http.Request {
			return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerCLISigned))
		},
		"an API key":             func(r *http.Request) *http.Request { r.Header.Set("X-API-Key", "k"); return asPerson(r) },
		"a session token header": func(r *http.Request) *http.Request { r.Header.Set(store.SessionTokenHeader, "t"); return asPerson(r) },
		"a bearer":               func(r *http.Request) *http.Request { r.Header.Set("Authorization", "Bearer x"); return asPerson(r) },
		"no caller kind":         func(r *http.Request) *http.Request { return r },
	}
	for name, who := range bad {
		w := a.decide(id, digest, "approve", who)
		assert.Equal(t, 403, w.Code, name+": "+w.Body.String())
		assert.NotContains(t, w.Body.String(), digest, name+": no scope data in the body")
		assert.NotContains(t, w.Body.String(), "concur", name)
	}
	req, _ := a.bs.GetAuthRequest(context.Background(), arTeam, id, time.Now())
	assert.Equal(t, board.AuthPending, req.State, "nothing was written")
	// the person's session decides
	w := a.decide(id, digest, "approve", asPerson)
	require.Equal(t, 200, w.Code, w.Body.String())
	m := arMap(t, w)
	assert.Equal(t, "approved", m["state"])
	assert.Equal(t, "operator", m["decision"].(map[string]any)["answered_by"])
}

func TestAHubViewerAGuestAndAnUnenrolledHubUserCannotDecideOrList(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	withLabel(t, "hub-user-1234abcd", nil)
	hubCtx := func(r *http.Request) *http.Request {
		return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerHub))
	}
	for _, role := range []string{"viewer", "guest", "grantee", ""} {
		who := func(r *http.Request) *http.Request {
			h := hubReq(t, r.Method, r.URL.Path, role, "hub-user-90e57000")
			r.Header = h.Header
			return hubCtx(r)
		}
		w := a.decide(id, digest, "approve", who)
		assert.Equal(t, 403, w.Code, "decide as "+role+": "+w.Body.String())
		assert.NotContains(t, w.Body.String(), digest)
		w = a.call(a.h.ListAuthRequests, "GET", "/api/board/"+arTeam+"/auth-requests", "", "", who)
		assert.Equal(t, 403, w.Code, "list as "+role)
		assert.NotContains(t, w.Body.String(), "concur")
	}
	req, _ := a.bs.GetAuthRequest(context.Background(), arTeam, id, time.Now())
	assert.Equal(t, board.AuthPending, req.State)
}

func TestTheHubOwnerAndAServerCollaboratorDecideAndAreRecordedAsWhoTheyAre(t *testing.T) {
	a := newARRig(t)
	withLabel(t, "hub-user-1234abcd", nil)
	hubCtx := func(r *http.Request) *http.Request {
		return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerHub))
	}
	owner := func(r *http.Request) *http.Request {
		h := hubReq(t, r.Method, "/api/board/"+arTeam+"/auth-requests/1/decide", "owner", "hub-user-1234abcd")
		r.Header = h.Header
		return hubCtx(r)
	}
	collab := func(r *http.Request) *http.Request {
		h := collabReq(t, r.Method, "/api/board/"+arTeam+"/auth-requests/1/decide", collabOne)
		r.Header = h.Header
		return hubCtx(r)
	}
	for name, c := range map[string]struct {
		who      func(*http.Request) *http.Request
		by       string
		verified bool
	}{"the Hub owner": {owner, "operator", true}, "a server collaborator": {collab, "collaborator", false}} {
		id, digest := a.made(t)
		w := a.call(a.h.DecideAuthRequest, "POST", "/api/board/"+arTeam+"/auth-requests/"+strconv.FormatInt(id, 10)+"/decide", `{"decision":"approve","scope_digest":"`+digest+`"}`, strconv.FormatInt(id, 10), c.who)
		require.Equal(t, 200, w.Code, name+": "+w.Body.String())
		d := arMap(t, w)["decision"].(map[string]any)
		assert.Equal(t, c.by, d["answered_by"], name)
		assert.Equal(t, c.verified, d["verified_operator"], name)
		// the worker sees the verified fields and no collaborator id
		wv := a.call(a.h.GetAuthRequest, "GET", "/x", "", strconv.FormatInt(id, 10), arAgent("Worker", "s1"))
		require.Equal(t, 200, wv.Code)
		assert.NotContains(t, wv.Body.String(), collabOne, name)
		assert.NotContains(t, wv.Body.String(), "decided_by")
		assert.NotContains(t, wv.Body.String(), "decision_id")
	}
}

func TestDecideRefusesAChangedDigestADecidedRequestAndTheGenericAnswerPaths(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	w := a.decide(id, strings.Repeat("0", 64), "approve", asPerson)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), "scope_changed")
	assert.Equal(t, 400, a.decide(id, digest, "maybe", asPerson).Code)

	// the question of a request cannot be answered with words or a reply
	w = a.create(arAgent("Worker", "s1"), strings.Replace(arBody, "upload_attachments", "other_action", 1))
	require.Equal(t, 201, w.Code)
	ask := int64(arMap(t, w)["message_id"].(float64))
	post := a.call(a.h.PostMessage, "POST", "/api/board/"+arTeam+"/messages", `{"content":"Yes, go ahead","reply_to":`+strconv.FormatInt(ask, 10)+`}`, "", asPerson)
	assert.Equal(t, 409, post.Code, post.Body.String())
	assert.Contains(t, post.Body.String(), "scoped_request")
	ans := a.call(a.h.AnswerOperatorAsk, "POST", "/x", `{"content":"Yes"}`, "", func(r *http.Request) *http.Request {
		rc := chi.RouteContext(r.Context())
		rc.URLParams.Add("messageID", strconv.FormatInt(ask, 10))
		return asPerson(r)
	})
	assert.Equal(t, 409, ans.Code, ans.Body.String())

	require.Equal(t, 200, a.decide(id, digest, "approve", asPerson).Code)
	w = a.decide(id, digest, "approve", asPerson)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), "already_decided")
}

func TestConsumeIsOncePerItemAndRefusesAnyOtherActionFileDestinationOrWorker(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	worker := arAgent("Worker", "s1")
	// before the decision
	assert.Equal(t, 409, a.consume(id, consumeBody(arH1), worker).Code)
	require.Equal(t, 200, a.decide(id, digest, "approve", asPerson).Code)

	for name, body := range map[string]string{
		"attach receipts -> submit report": `{"action":"submit_report","destination":"https://concur.example.com/receipts","item_sha256":"` + arH1 + `"}`,
		"another destination":              `{"action":"upload_attachments","destination":"https://evil.example.com/receipts","item_sha256":"` + arH1 + `"}`,
		"another file":                     consumeBody(strings.Repeat("3", 64)),
		"a wrong digest":                   `{"action":"upload_attachments","destination":"https://concur.example.com/receipts","item_sha256":"` + arH1 + `","scope_digest":"` + strings.Repeat("0", 64) + `"}`,
	} {
		w := a.consume(id, body, worker)
		assert.Equal(t, 409, w.Code, name+": "+w.Body.String())
		assert.Contains(t, w.Body.String(), "scope_mismatch", name)
	}
	assert.Equal(t, 403, a.consume(id, consumeBody(arH1), arAgent("Orchestrator", "s2")).Code, "another agent")
	assert.Equal(t, 403, a.consume(id, consumeBody(arH1), arAgent("Worker", "s-other")).Code, "another session of the same name")

	w := a.consume(id, consumeBody(arH1), worker)
	require.Equal(t, 200, w.Code, w.Body.String())
	m := arMap(t, w)
	assert.Equal(t, true, m["consumed"])
	assert.EqualValues(t, 1, m["remaining"])
	assert.Contains(t, m["note"], "tool-level permission check", "M1: it is a record, not a permission")
	w = a.consume(id, consumeBody(arH1), worker)
	assert.Equal(t, 409, w.Code)
	assert.Contains(t, w.Body.String(), "already_consumed")
	require.Equal(t, 200, a.consume(id, consumeBody(arH2), worker).Code)
	assert.Equal(t, 409, a.consume(id, consumeBody(arH2), worker).Code)

	// the use is a row of the Activity, naming the worker, the host and the digest, never a file name
	rows, _, err := a.bs.ActivityPage(context.Background(), board.ActivityFilter{Limit: 20})
	require.NoError(t, err)
	var seen = map[string]int{}
	for _, r := range rows {
		seen[r.Action]++
		if r.Action == board.ActAuthConsume {
			assert.Equal(t, "Worker", r.Actor)
			assert.Contains(t, r.Note, "concur.example.com")
			assert.NotContains(t, r.Note+r.Title, "a.pdf")
		}
	}
	assert.Equal(t, 2, seen[board.ActAuthConsume])
	assert.Equal(t, 1, seen[board.ActAuthApprove])
}

func TestTheDecisionLeavesAFixedServerRecordNoticeAndTheAskLeavesNeedsYou(t *testing.T) {
	a := newARRig(t)
	id, digest := a.made(t)
	require.Equal(t, 200, a.decide(id, digest, "approve", asPerson).Code)
	msgs, err := a.bs.ListMessagesAfter(context.Background(), arTeam, 0, 50)
	require.NoError(t, err)
	var notice string
	for _, m := range msgs {
		if strings.HasPrefix(m.Content, "[Coral server record]") {
			notice = m.Content
			assert.Equal(t, "Coral", m.SubscriberID, "a name agents cannot post under (M7)")
		}
	}
	require.NotEmpty(t, notice)
	assert.Contains(t, notice, "coral-board auth show "+strconv.FormatInt(id, 10))
	assert.NotContains(t, notice, "a.pdf", "names are the worker's claim and stay out")
	for _, leak := range []string{"upload_attachments", "concur", "item(s)", digest[:12]} {
		assert.NotContains(t, notice, leak, "no scope in the notice a viewer reads")
	}
	// and the question is closed for Needs you
	req, _ := a.bs.GetAuthRequest(context.Background(), arTeam, id, time.Now())
	closed, err := a.bs.AskIsClosed(context.Background(), arTeam, req.MessageID)
	require.NoError(t, err)
	assert.True(t, closed)
}

func TestWhoMayReadAndWhatTheyReadAndTheWorkersSummaryIsRedacted(t *testing.T) {
	a := newARRig(t)
	w := a.create(arAgent("Worker", "s1"), strings.Replace(arBody, "attach 2 receipts", "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 here", 1))
	require.Equal(t, 201, w.Code, w.Body.String())
	id := int64(arMap(t, w)["id"].(float64))
	sid := strconv.FormatInt(id, 10)
	person := a.call(a.h.GetAuthRequest, "GET", "/x", "", sid, asPerson)
	require.Equal(t, 200, person.Code)
	assert.NotContains(t, person.Body.String(), "abcdefghijklmnopqrstuvwxyz0123456789", "the worker's words are redacted")
	pm := arMap(t, person)
	assert.Equal(t, "worker", pm["summary_by"])
	assert.Equal(t, false, pm["non_default_ttl"])
	assert.Equal(t, 200, a.call(a.h.GetAuthRequest, "GET", "/x", "", sid, arAgent("Worker", "s1")).Code)
	assert.Equal(t, 403, a.call(a.h.GetAuthRequest, "GET", "/x", "", sid, arAgent("Other", "s9")).Code, "another agent reads nothing")
	// a request with a longer lifetime says so on the card
	long := strings.Replace(arBody, `"action"`, `"ttl_s":86400,"valid_s":14400,"action"`, 1)
	w = a.create(arAgent("Worker", "s1"), strings.Replace(long, "upload_attachments", "long_action", 1))
	require.Equal(t, 201, w.Code, w.Body.String())
	lid := strconv.FormatInt(int64(arMap(t, w)["id"].(float64)), 10)
	assert.Equal(t, true, arMap(t, a.call(a.h.GetAuthRequest, "GET", "/x", "", lid, asPerson))["non_default_ttl"])
	// the list is the person's
	l := a.call(a.h.ListAuthRequests, "GET", "/x?state=pending", "", "", asPerson)
	require.Equal(t, 200, l.Code, l.Body.String())
	assert.Len(t, arMap(t, l)["requests"], 2)
	assert.Equal(t, 403, a.call(a.h.ListAuthRequests, "GET", "/x", "", "", arAgent("Worker", "s1")).Code)
}

func TestNoAuthRouteIsForwardedThroughTheTunnelExceptDecideAndTheList(t *testing.T) {
	const base = "/api/board/t/auth-requests"
	for _, c := range []struct {
		method, path string
		forwarded    bool
	}{
		{"POST", base, false}, {"POST", base + "/7/consume", false}, {"POST", base + "/7/withdraw", false}, {"GET", base + "/7", false},
		{"GET", base, true}, {"POST", base + "/7/decide", true},
	} {
		assert.Equal(t, c.forwarded, tunnel.AllowRequest(func() tunnel.Mode { return tunnel.TierLaunch })(c.method, c.path, ""), c.method+" "+c.path)
		for _, p := range tunnel.HubTargetPatterns {
			assert.NotContains(t, p, "auth-requests", "never a Hub target route")
		}
	}
	assert.True(t, tunnel.IsOwnerRoute("POST", base+"/7/decide"))
	assert.True(t, tunnel.IsOwnerRoute("GET", base))
	assert.Equal(t, tunnel.AskKindLocalOnly, tunnel.AskRouteKind("POST", base+"/7/decide"), "an added link never decides")
}
