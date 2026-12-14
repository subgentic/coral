package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/store"
)

// #11417: a question an agent asked the Operator (post --ask, or wait --operator) is listed for their Needs you; one asked of someone else is not; the Operator's reply closes it; only the person reads it.

func operatorAsksRig(t *testing.T) (*BoardHandler, *board.Store) {
	t.Helper()
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	t.Cleanup(h.WaitBackground)
	return h, bs
}

func readOperatorAsks(t *testing.T, h *BoardHandler, mod func(*http.Request) *http.Request) (int, []map[string]any, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/operator-asks", nil)
	if mod != nil {
		req = mod(req)
	}
	w := httptest.NewRecorder()
	h.OperatorAsks(w, req)
	var rows []map[string]any
	var body map[string]any
	if w.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &rows))
	} else {
		_ = json.Unmarshal(w.Body.Bytes(), &body)
	}
	return w.Code, rows, body
}

// asPerson is the dashboard's own request.
func asPerson(r *http.Request) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashCookie))
}

func TestOperatorAsksListsWhatAgentsAskedTheOperatorAndTheirReplyClosesIt(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Lead", "Dev"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	_, err := bs.Subscribe(ctx, "team", "Operator", "Operator", "", nil, "all")
	require.NoError(t, err)
	ask := func(from, text string) *board.Message {
		q, err := bs.PostMessage(ctx, "team", from, text, nil)
		require.NoError(t, err)
		if to, err := bs.AskTargets(ctx, "team", from, q.Content); err == nil {
			require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
		}
		return q
	}
	toOp := ask("Lead", "@Operator which of the two designs do we ship? \u202eevil")
	ask("Lead", "@Dev which parser do we keep?") // another member's: never in the Operator's list

	code, rows, _ := readOperatorAsks(t, h, asPerson)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, rows, 1, "only the question to the Operator")
	assert.Equal(t, "ask", rows[0]["kind"])
	assert.Equal(t, "team", rows[0]["board"])
	assert.Equal(t, "Lead", rows[0]["asker"])
	assert.EqualValues(t, toOp.ID, rows[0]["id"])
	assert.Contains(t, rows[0]["text"], "which of the two designs")
	assert.NotContains(t, rows[0]["text"], "\u202e", "the text is cleaned")
	assert.Equal(t, []any{}, rows[0]["buttons"], "a question with no buttons says so (an empty list), so the page need not read the list again to find out (#26312)")

	// an operator wait is in the same list
	_, err = bs.RegisterWait(ctx, "team", "Dev", "claude-x", board.WaitOperator, "", "may I delete the old table?", time.Hour)
	require.NoError(t, err)
	_, rows, _ = readOperatorAsks(t, h, asPerson)
	require.Len(t, rows, 2)
	assert.Equal(t, "wait", rows[1]["kind"])
	assert.Equal(t, "Dev", rows[1]["asker"])
	assert.Equal(t, "may I delete the old table?", rows[1]["text"])

	// the Operator's reply closes both: a reply_to the question answers it, and any post of theirs ends the wait
	reply, err := bs.PostMessage(ctx, "team", "Operator", "@Lead the second one", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", reply.ID, toOp.ID))
	_, err = bs.PostMessage(ctx, "team", "Operator", "@Dev yes, delete it", nil)
	require.NoError(t, err)
	_, err = bs.ResolveMatchingMessageWaits(ctx, "team", "Operator", "@Dev yes, delete it") // what the post route does after a post
	require.NoError(t, err)
	_, rows, _ = readOperatorAsks(t, h, asPerson)
	assert.Empty(t, rows, "answered: the list no longer has them")
}

// A question to the Operator shows even when they have not posted on that board yet (they are not a member of it until their first post).
func TestOperatorAsksShowsAQuestionOnABoardTheOperatorHasNotPostedOn(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	q, err := bs.PostMessage(ctx, "other", "Lead", "@Operator may I proceed?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "other", q, []string{"Operator"}))
	_, rows, _ := readOperatorAsks(t, h, asPerson)
	require.Len(t, rows, 1)
	assert.Equal(t, "other", rows[0]["board"])
}

func TestOperatorAsksCutsAVeryLongQuestionAndSaysSo(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator "+strings.Repeat("long ", 2000), nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
	_, rows, _ := readOperatorAsks(t, h, asPerson)
	require.Len(t, rows, 1)
	assert.Equal(t, true, rows[0]["cut"])
	assert.LessOrEqual(t, len(rows[0]["text"].(string)), operatorAskTextMax)
}

func TestOperatorAsksIsTheOperatorsAloneNotAnAgentsNorAScripts(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator is this fine?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
	for name, mod := range map[string]func(*http.Request) *http.Request{
		"an agent's token":          func(r *http.Request) *http.Request { r.Header.Set(store.SessionTokenHeader, "tok"); return r },
		"a caller with no identity": nil,
	} {
		code, rows, body := readOperatorAsks(t, h, mod)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "operator_only", body["code"], name)
		assert.Empty(t, rows, name)
	}
}

// #11417: a question the Operator answered elsewhere (chat, an artifact comment) is closed by hand, by the asker, the Operator or the orchestrator, with a note; nobody else; it leaves every list.
func TestAnAskAnsweredElsewhereIsClosedByTheAskerTheOperatorOrTheOrchestratorOnly(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []struct{ id, title string }{{"Lead", "Lead Developer"}, {"Dev", "Developer"}, {"Orch", "Orchestrator"}, {"Other", "QA"}} {
		_, err := bs.Subscribe(ctx, "team", who.id, who.title, "", nil, "all")
		require.NoError(t, err)
	}
	ask := func() int64 {
		q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
		return q.ID
	}
	closeAsk := func(id int64, who, note string) (int, map[string]any) {
		body, _ := json.Marshal(map[string]any{"subscriber_id": who, "note": note})
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/asks/x/close", strings.NewReader(string(body)))
		if who == "Operator" {
			req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
		} else {
			req = withActor(req, Actor{Kind: ActorToken, Name: who, Session: "claude-" + who}) // the verified caller: what the body claims is ignored
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(id))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	open := func() int {
		_, rows, _ := readOperatorAsks(t, h, asPerson)
		return len(rows)
	}

	id := ask()
	require.Equal(t, 1, open())
	code, out := closeAsk(id, "Other", "answered in chat")
	assert.Equal(t, http.StatusForbidden, code, "another member may not close it")
	assert.Equal(t, "not_allowed", out["code"])
	assert.Equal(t, 1, open())
	code, _ = closeAsk(id, "Lead", "  ")
	assert.Equal(t, http.StatusBadRequest, code, "a note is required: say where it was answered")
	code, _ = closeAsk(99999, "Lead", "answered in chat")
	assert.Equal(t, http.StatusNotFound, code)
	code, out = closeAsk(id, "Lead", "the operator answered in the chat")
	assert.Equal(t, http.StatusOK, code, "the asker")
	assert.Equal(t, "Lead", out["closed_by"])
	assert.Equal(t, 0, open(), "closed: it leaves the Operator's list")
	asks, err := bs.OpenAsks(ctx, "team", time.Now())
	require.NoError(t, err)
	assert.Empty(t, asks, "and the health check's open asks")

	for _, who := range []string{"Operator", "Orch"} {
		id := ask()
		code, _ = closeAsk(id, who, "answered in an artifact comment")
		assert.Equal(t, http.StatusOK, code, who)
		assert.Equal(t, 0, open(), who)
	}
	// the ask says it was closed, by whom and why
	m, err := bs.GetMessageByID(ctx, "team", id)
	require.NoError(t, err)
	require.NotNil(t, m.Ask)
	assert.True(t, m.Ask.Closed)
	assert.Equal(t, "Lead", m.Ask.ClosedBy)
	assert.Equal(t, "the operator answered in the chat", m.Ask.ClosedNote)
	assert.True(t, m.Ask.Answered)
}

// Security's SHOULD on #11417: the caller is the verified actor, whatever the body claims. A token that names itself the Operator or the asker is still who its token says, and a caller nothing backs is refused.
func TestCloseAskTrustsTheVerifiedActorAndNeverTheClaim(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []struct{ id, title string }{{"Lead", "Lead Developer"}, {"Other", "QA"}} {
		_, err := bs.Subscribe(ctx, "team", who.id, who.title, "", nil, "all")
		require.NoError(t, err)
	}
	q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
	call := func(actor *Actor, claim string) int {
		body, _ := json.Marshal(map[string]any{"subscriber_id": claim, "note": "answered in chat"})
		req := httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(string(body)))
		if actor != nil {
			req = withActor(req, *actor)
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(q.ID))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		return w.Code
	}
	open := func() int { _, rows, _ := readOperatorAsks(t, h, asPerson); return len(rows) }
	assert.Equal(t, http.StatusForbidden, call(&Actor{Kind: ActorToken, Name: "Other", Session: "claude-other"}, "Operator"), "a token that claims to be the Operator is the member its token says")
	assert.Equal(t, http.StatusForbidden, call(&Actor{Kind: ActorToken, Name: "Other", Session: "claude-other"}, "Lead"), "and one that claims to be the asker")
	assert.Equal(t, http.StatusForbidden, call(nil, "Operator"), "a request no identity backs is refused, whatever it names")
	assert.Equal(t, http.StatusForbidden, call(&Actor{Kind: ActorClaimed}, "Lead"), "a claimed actor too")
	assert.Equal(t, 1, open(), "nothing was closed")
	assert.Equal(t, http.StatusOK, call(&Actor{Kind: ActorToken, Name: "Lead", Session: "claude-lead"}, "Other"), "the asker's own token closes it, whatever it claims")
	assert.Equal(t, 0, open())
}

// #11552: the Operator's Ignore on a question is a close, and its Undo is an undo of that close: the question is open again, the same caller rules apply, and neither way posts anything to the board.
func TestAClosedAskIsOpenedAgainByUndoAndNothingIsPosted(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []struct{ id, title string }{{"Lead", "Lead Developer"}, {"Other", "QA"}} {
		_, err := bs.Subscribe(ctx, "team", who.id, who.title, "", nil, "all")
		require.NoError(t, err)
	}
	q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
	tunneled := false
	call := func(who string, body map[string]any) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/asks/x/close", strings.NewReader(string(raw)))
		if tunneled {
			req.Header.Set("X-Coral-Via-Tunnel", "1") // a request the Hub's connector executed
		}
		if who == "Operator" {
			req = asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"}))
		} else {
			req = withActor(req, Actor{Kind: ActorToken, Name: who, Session: "claude-" + who})
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(q.ID))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	open := func() int { _, rows, _ := readOperatorAsks(t, h, asPerson); return len(rows) }
	posts := func() int { m, err := bs.ListMessages(ctx, "team", 100, 0, 0); require.NoError(t, err); return len(m) }
	before := posts()

	code, _ := call("Operator", map[string]any{"note": "Dismissed by the operator"})
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, 0, open())
	code, out := call("Other", map[string]any{"undo": true})
	assert.Equal(t, http.StatusForbidden, code, "another member may not undo a close")
	assert.Equal(t, "not_allowed", out["code"])
	assert.Equal(t, 0, open())
	code, out = call("Lead", map[string]any{"undo": true})
	assert.Equal(t, http.StatusForbidden, code, "the agent that asked may not reopen a question the Operator ignored")
	assert.Equal(t, "owner_only", out["code"])
	assert.Equal(t, 0, open())
	tunneled = true
	code, out = call("Operator", map[string]any{"undo": true})
	assert.Equal(t, http.StatusForbidden, code, "a request that came through the Hub is not the owner's unless it is stamped as the owner: a grantee cannot reopen it")
	assert.Equal(t, "owner_only", out["code"])
	assert.Equal(t, 0, open())
	tunneled = false
	code, out = call("Operator", map[string]any{"undo": true})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["reopened"])
	assert.Equal(t, 1, open(), "open again")
	code, out = call("Operator", map[string]any{"undo": true})
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["reopened"], "undoing what is not closed changes nothing")
	m, err := bs.GetMessageByID(ctx, "team", q.ID)
	require.NoError(t, err)
	assert.False(t, m.Ask.Closed)
	assert.Equal(t, before, posts(), "close and undo post nothing")
}

// #11860 (Beta #10): a question says which team it is on by the team's name, not its internal board id; `board` stays the id (the routes take it), `board_label` is what the panel shows. A board with no
// name of its own has no label, and the page then falls back to the id.
func TestOperatorAsksCarryTheTeamsNameBesideItsBoardID(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	b, err := bs.CreateBoard(ctx, "Sprout team", "Operator")
	require.NoError(t, err)
	q, err := bs.PostMessage(ctx, b.ID, "Lead", "@Operator may I proceed?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, b.ID, q, []string{"Operator"}))
	_, rows, _ := readOperatorAsks(t, h, asPerson)
	require.Len(t, rows, 1)
	assert.Equal(t, b.ID, rows[0]["board"], "the id is still the id")
	assert.Equal(t, "Sprout team", rows[0]["board_label"], "and the team's name rides with it")
	w, err := bs.RegisterWait(ctx, b.ID, "Dev", "claude-x", board.WaitOperator, "", "may I delete it?", time.Hour)
	require.NoError(t, err)
	_ = w
	_, rows, _ = readOperatorAsks(t, h, asPerson)
	for _, r := range rows {
		assert.Equal(t, "Sprout team", r["board_label"], "a wait carries it too")
	}
}

// #13147: the agent that asked takes its own question back ("withdrawn by <who>"), the board's orchestrator may too, the Operator and any other member may not (the Operator ignores one); it leaves the Operator's list
// and the health check's open asks, and what the ask says is the withdrawal.
func TestTheAskerWithdrawsItsOwnQuestionAndNoOneElseButTheOrchestrator(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []struct{ id, title string }{{"Lead", "Lead Developer"}, {"Orch", "Orchestrator"}, {"Other", "QA"}} {
		_, err := bs.Subscribe(ctx, "team", who.id, who.title, "", nil, "all")
		require.NoError(t, err)
	}
	ask := func() int64 {
		q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
		return q.ID
	}
	withdraw := func(id int64, who, note string) (int, map[string]any) {
		body, _ := json.Marshal(map[string]any{"subscriber_id": who, "withdraw": true, "note": note})
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/asks/x/close", strings.NewReader(string(body)))
		if who == "Operator" {
			req = asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"}))
		} else {
			req = withActor(req, Actor{Kind: ActorToken, Name: who, Session: "claude-" + who})
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(id))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	open := func() int { _, rows, _ := readOperatorAsks(t, h, asPerson); return len(rows) }

	id := ask()
	require.Equal(t, 1, open())
	for _, who := range []string{"Other", "Operator"} {
		code, out := withdraw(id, who, "")
		assert.Equal(t, http.StatusForbidden, code, who)
		assert.Equal(t, "not_allowed", out["code"], who)
	}
	assert.Equal(t, 1, open(), "a refused withdraw closed nothing")
	code, out := withdraw(id, "Lead", "") // no reason needed
	assert.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, true, out["withdrawn"])
	assert.Equal(t, 0, open(), "it leaves the Operator's list")
	asks, err := bs.OpenAsks(ctx, "team", time.Now())
	require.NoError(t, err)
	assert.Empty(t, asks, "and the health check's open asks")
	m, err := bs.GetMessageByID(ctx, "team", id)
	require.NoError(t, err)
	require.NotNil(t, m.Ask)
	assert.True(t, m.Ask.Closed)
	assert.Equal(t, "Lead", m.Ask.ClosedBy)
	assert.Equal(t, "withdrawn by Lead", m.Ask.ClosedNote)

	id2 := ask() // the orchestrator, with a reason
	code, _ = withdraw(id2, "Orch", "asked again with the fix in #5")
	assert.Equal(t, http.StatusOK, code)
	m, err = bs.GetMessageByID(ctx, "team", id2)
	require.NoError(t, err)
	assert.Equal(t, "withdrawn by Orch: asked again with the fix in #5", m.Ask.ClosedNote)
	assert.Equal(t, 0, open())
	code, _ = withdraw(99999, "Lead", "")
	assert.Equal(t, http.StatusNotFound, code)
}

// #15078 (the Beta walk): an agent asked, then asked again ("ignore my earlier questions"), and the old question stayed in Needs you as if it were current. The older question of an agent that has asked again on
// the team is marked superseded; the newest is not, another agent's is not, a wait never is, and nothing is closed.
func TestOperatorAsksMarksAnOlderQuestionOfTheSameAskerSuperseded(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Lead", "Dev", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	ask := func(from, text string) *board.Message {
		q, err := bs.PostMessage(ctx, "team", from, text, nil)
		require.NoError(t, err)
		to, err := bs.AskTargets(ctx, "team", from, q.Content)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
		return q
	}
	old1 := ask("Lead", "@Operator which designs do you want?")
	old2 := ask("Lead", "@Operator and which colour?")
	other := ask("Dev", "@Operator may I delete the table?")
	newest := ask("Lead", "@Operator ignore my earlier questions: here is the plan, approve?")
	_, err := bs.RegisterWait(ctx, "team", "Lead", "claude-x", board.WaitOperator, "", "waiting on you", time.Hour)
	require.NoError(t, err)

	code, rows, _ := readOperatorAsks(t, h, asPerson)
	require.Equal(t, http.StatusOK, code)
	got := map[float64]bool{}
	for _, r := range rows {
		if r["kind"] == "ask" {
			v, _ := r["superseded"].(bool)
			got[r["id"].(float64)] = v
		} else {
			assert.Nil(t, r["superseded"], "a wait is never superseded")
		}
	}
	assert.Equal(t, map[float64]bool{float64(old1.ID): true, float64(old2.ID): true, float64(other.ID): false, float64(newest.ID): false}, got, "only the older questions of the agent that asked again; all four are still listed")
}

// #15792: Reopen question on an ANSWERED question: undo with unanswer puts it back in the Operator's list, the thread's replies stay, only the Operator's (person's) call may do it, and nothing is posted.
func TestAnAnsweredAskIsOpenedAgainByUndoWithUnanswer(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Lead", "Lead Developer", "", nil, "all")
	require.NoError(t, err)
	q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
	reply, err := bs.PostMessage(ctx, "team", "Operator", "@Lead yes", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", reply.ID, q.ID))
	call := func(who string, body map[string]any) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/board/team/asks/x/close", strings.NewReader(string(raw)))
		if who == "Operator" {
			req = asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"}))
		} else {
			req = withActor(req, Actor{Kind: ActorToken, Name: who, Session: "claude-" + who})
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "team")
		rc.URLParams.Add("messageID", fmt.Sprint(q.ID))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.CloseAsk(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	open := func() int { _, rows, _ := readOperatorAsks(t, h, asPerson); return len(rows) }
	posts := func() int { m, err := bs.ListMessages(ctx, "team", 100, 0, 0); require.NoError(t, err); return len(m) }
	require.Equal(t, 0, open(), "answered: not in the list")
	before := posts()
	code, out := call("Lead", map[string]any{"undo": true, "unanswer": true})
	assert.Equal(t, http.StatusForbidden, code, "the asking agent may not reopen what the Operator answered")
	assert.Equal(t, "owner_only", out["code"])
	assert.Equal(t, 0, open())
	code, out = call("Operator", map[string]any{"undo": true, "unanswer": true})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["reopened"])
	assert.Equal(t, 1, open(), "the answered question is open again")
	assert.Equal(t, before, posts(), "and nothing was posted")
	_, err = bs.GetMessageByID(ctx, "team", reply.ID)
	assert.NoError(t, err, "the reply stays on the board")
}
