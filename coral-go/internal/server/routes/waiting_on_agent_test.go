package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// #19916: GET /api/waiting-on-agent lists what the Operator answered or commented that an agent has not acted on yet, for Inbox tab 2.

func readWaiting(t *testing.T, h *BoardHandler, person bool) (int, []map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/waiting-on-agent", nil)
	if person {
		req = asPerson(req)
	}
	w := httptest.NewRecorder()
	h.WaitingOnAgent(w, req)
	var body struct {
		Items []map[string]any `json:"items"`
	}
	if w.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	}
	return w.Code, body.Items
}

func TestWaitingOnAgentListsTheOperatorsAnswerUntilTheAskerPostsAgain(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Dev", "Backend Dev", "", nil, "all")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Lead", "Lead", "", nil, "all")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Operator", "Operator", "", nil, "all")
	require.NoError(t, err)
	post := func(from, text string, replyTo int64) *board.Message {
		m, err := bs.PostMessage(ctx, "team", from, text, nil)
		require.NoError(t, err)
		if replyTo > 0 {
			require.NoError(t, bs.RecordReply(ctx, "team", m.ID, replyTo))
		}
		return m
	}
	ask := func(from, text string) *board.Message {
		q := post(from, text, 0)
		to, err := bs.AskTargets(ctx, "team", from, q.Content)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
		return q
	}
	q1 := ask("Dev", "@Operator ship Friday or Thursday?\nmore detail on the second line")
	q2 := ask("Dev", "@Operator unanswered question")
	q3 := ask("Lead", "@Operator which parser?")
	q4 := ask("Lead", "@Dev not the Operator's") // another member's question
	_ = q2
	_ = q4
	long := strings.Repeat("word ", 100)
	post("Operator", long, q1.ID)
	post("Operator", "the second parser", q3.ID)
	post("Lead", "thanks, on it", 0) // Lead acted after the Operator's answer

	code, items := readWaiting(t, h, true)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, items, 1, "the unanswered question, the one the asker acted on and the one asked of another member are not waiting")
	it := items[0]
	assert.Equal(t, "answered_ask", it["kind"])
	assert.Equal(t, "ask-"+itoa(q1.ID), it["id"])
	assert.Equal(t, "team", it["board"])
	assert.Equal(t, map[string]any{"name": "Dev", "role": "Backend Dev", "session_id": ""}, it["agent"])
	assert.Equal(t, "@Operator ship Friday or Thursday?", it["title"], "the ask's first line")
	words := it["operator_words"].(string)
	assert.LessOrEqual(t, len([]rune(words)), waitingWordsMax, "the Operator's words are cut")
	assert.True(t, strings.HasSuffix(words, "…"))
	_, perr := time.Parse(time.RFC3339, it["since"].(string))
	assert.NoError(t, perr)
	assert.Nil(t, it["goal"])
	assert.Nil(t, it["task"])
	assert.Nil(t, it["artifact"])
	assert.Nil(t, it["thread_id"])

	post("Dev", "got it, thanks", 0) // the asker acts: the row leaves
	_, items = readWaiting(t, h, true)
	assert.Empty(t, items)
}

func TestWaitingOnAgentIsTheOperatorsAloneAndHasNoAnswersOfTheirsWhenClosed(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Dev", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	q, err := bs.PostMessage(ctx, "team", "Dev", "@Operator ok?", nil)
	require.NoError(t, err)
	to, _ := bs.AskTargets(ctx, "team", "Dev", q.Content)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
	a, err := bs.PostMessage(ctx, "team", "Operator", "yes", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", a.ID, q.ID))

	code, items := readWaiting(t, h, false)
	assert.Equal(t, http.StatusForbidden, code, "a request that is not the person's (an agent's or a script's) is refused")
	assert.Empty(t, items)

	_, items = readWaiting(t, h, true)
	require.Len(t, items, 1)
	require.NoError(t, bs.CloseAsk(ctx, "team", q.ID, "Operator", "answered in chat"))
	_, items = readWaiting(t, h, true)
	assert.Empty(t, items, "a question closed by hand is not waiting")
}

func TestWaitingOnAgentListsCommentsSentToAnAgentOldestFirstWithTheAnsweredAsks(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Dev", "Backend Dev", "claude-sess-live", nil, "all")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Operator", "", "", nil, "all")
	require.NoError(t, err)
	now := time.Now().UTC()
	h.SetWaitingComments(func(context.Context) ([]store.WaitingComment, error) {
		return []store.WaitingComment{
			{CommentID: 7, RootID: 7, ArtifactID: strings.Repeat("a", 64), Board: "team", AgentSession: "sess-1", AgentName: "Dev", Body: strings.Repeat("x", 400), Since: now.Add(-2 * time.Hour)},
		}, nil
	})
	q, err := bs.PostMessage(ctx, "team", "Dev", "@Operator pick one", nil)
	require.NoError(t, err)
	to, _ := bs.AskTargets(ctx, "team", "Dev", q.Content)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
	a, err := bs.PostMessage(ctx, "team", "Operator", "the first", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", a.ID, q.ID))

	code, items := readWaiting(t, h, true)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, items, 2)
	assert.Equal(t, "comment_sent", items[0]["kind"], "the comment is older than the answer: oldest first")
	assert.Equal(t, "cmt-7", items[0]["id"])
	assert.Equal(t, "answered_ask", items[1]["kind"])
	agent := items[0]["agent"].(map[string]any)
	assert.Equal(t, "Dev", agent["name"])
	assert.Equal(t, "Backend Dev", agent["role"])
	assert.Equal(t, "sess-live", agent["session_id"], "the live session of the agent on the board")
	assert.LessOrEqual(t, len([]rune(items[0]["operator_words"].(string))), waitingWordsMax)
	assert.Equal(t, "A file", items[0]["title"], "a file the team has no row for is still named")
}

// #19923: the list is capped at the oldest waitingOnAgentMax before any row is decorated, and a board with more answers than that reads only that many.
func TestWaitingOnAgentCapsAtTheOldestBeforeTheLookups(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Dev", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, "", "", nil, "all")
		require.NoError(t, err)
	}
	var qs []*board.Message
	for i := 0; i < waitingOnAgentMax+30; i++ { // every question first: the asker posting again would be the agent acting
		q, err := bs.PostMessage(ctx, "team", "Dev", "@Operator question "+itoa(int64(i)), nil)
		require.NoError(t, err)
		to, _ := bs.AskTargets(ctx, "team", "Dev", q.Content)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, to))
		qs = append(qs, q)
	}
	first := qs[0].ID
	for _, q := range qs {
		a, err := bs.PostMessage(ctx, "team", "Operator", "answer", nil)
		require.NoError(t, err)
		require.NoError(t, bs.RecordReply(ctx, "team", a.ID, q.ID))
	}
	code, items := readWaiting(t, h, true)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, items, waitingOnAgentMax)
	assert.Equal(t, "ask-"+itoa(first), items[0]["id"], "the oldest first")
}

// #20328: task completion is a system event, not an asker reply. The read must
// stop waiting immediately, without a background health sweep closing the ask.
func TestWaitingOnAgentDropsAnAnsweredAskWhenItsLinkedTaskFinishes(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, who := range []string{"Dev", "Operator"} {
		_, err := bs.Subscribe(ctx, "team", who, who, "", nil, "all")
		require.NoError(t, err)
	}
	task, err := bs.CreateTask(ctx, "team", "Write README", "", "medium", "Operator", "Dev")
	require.NoError(t, err)
	q, err := bs.PostMessage(ctx, "team", "Dev", "@Operator which tone?", nil)
	require.NoError(t, err)
	targets, err := bs.AskTargets(ctx, "team", "Dev", q.Content)
	require.NoError(t, err)
	require.NoError(t, bs.RecordAsk(ctx, "team", q, targets))
	require.NoError(t, bs.RecordAskSubject(ctx, "team", q.ID, 0, task.ID, true))
	a, err := bs.PostMessage(ctx, "team", "Operator", "Friendly", nil)
	require.NoError(t, err)
	require.NoError(t, bs.RecordReply(ctx, "team", a.ID, q.ID))
	_, items := readWaiting(t, h, true)
	require.Len(t, items, 1)
	_, err = bs.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	_, err = bs.CompleteTask(ctx, "team", task.ID, "Dev", nil)
	require.NoError(t, err)
	_, items = readWaiting(t, h, true)
	require.Empty(t, items, "a completed task is agent action even without a board reply")
	closed, err := bs.AskIsClosed(ctx, "team", q.ID)
	require.NoError(t, err)
	require.False(t, closed, "the projection stays read only")
}

// #20430: a comment sent on version 2 of a file says "version 2" in Waiting on an agent, never "version 1".
func TestWaitingOnAgentSaysTheVersionTheCommentWasMadeOn(t *testing.T) {
	e := newReviewEnv(t, true)
	series := strings.Repeat("d", 32)
	up := uploadsDir(e.h.coralDir, "sA")
	require.NoError(t, os.MkdirAll(up, 0o700))
	for _, v := range []struct {
		digest string
		n      int
	}{{strings.Repeat("9", 64), 1}, {e.id, 2}} {
		rec, _ := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: "plan.md", MediaType: "text/markdown", Size: 9, Digest: "sha256:" + v.digest}, CreatedAt: "2026-11-06T09:00:00Z", Board: "alpha", SeriesID: series, Version: v.n})
		require.NoError(t, os.WriteFile(filepath.Join(up, v.digest+".json"), rec, 0o600))
	}
	require.NoError(t, writeSeriesIndex(e.h.coralDir, seriesIndex{ID: series, Board: "alpha", Versions: []seriesVersionRow{{Digest: strings.Repeat("9", 64), N: 1, Session: "sA"}, {Digest: e.id, N: 2, Session: "sA"}}}))
	e.h.SetWaitingComments(func(context.Context) ([]store.WaitingComment, error) {
		return []store.WaitingComment{{CommentID: 9, RootID: 9, ArtifactID: e.id, Board: "alpha", AgentSession: "sess-1", AgentName: "Alice", Body: "tighten this", Since: time.Now().UTC().Add(-time.Hour)}}, nil
	})
	code, items := readWaiting(t, e.h, true)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, items, 1)
	art, _ := items[0]["artifact"].(map[string]any)
	require.NotNil(t, art, "the file is named: %v", items[0])
	assert.EqualValues(t, 2, art["version"])
}

// #28453: comments sent on a deleted or archived board must not linger in Waiting on an agent;
// standalone comments (empty Board) and active-board comments remain listed.
func TestWaitingOnAgentSkipsCommentsFromDeletedOrArchivedBoards(t *testing.T) {
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, proj := range []string{"active-team", "archived-team", "deleted-team"} {
		_, err := bs.Subscribe(ctx, proj, "Dev", "Backend Dev", "", nil, "all")
		require.NoError(t, err)
	}
	require.NoError(t, bs.SetBoardArchived(ctx, "archived-team", true))
	require.NoError(t, bs.DeleteProject(ctx, "deleted-team"))

	now := time.Now().UTC()
	h.SetWaitingComments(func(context.Context) ([]store.WaitingComment, error) {
		return []store.WaitingComment{
			{CommentID: 1, RootID: 1, ArtifactID: strings.Repeat("1", 64), Board: "active-team", AgentName: "Dev", Body: "active", Since: now.Add(-4 * time.Hour)},
			{CommentID: 2, RootID: 2, ArtifactID: strings.Repeat("2", 64), Board: "archived-team", AgentName: "Dev", Body: "archived", Since: now.Add(-3 * time.Hour)},
			{CommentID: 3, RootID: 3, ArtifactID: strings.Repeat("3", 64), Board: "deleted-team", AgentName: "Dev", Body: "deleted", Since: now.Add(-2 * time.Hour)},
			{CommentID: 4, RootID: 4, ArtifactID: strings.Repeat("4", 64), Board: "", AgentName: "Dev", Body: "standalone", Since: now.Add(-1 * time.Hour)},
		}, nil
	})

	code, items := readWaiting(t, h, true)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, items, 2, "deleted and archived board comments are excluded while active and standalone comments stay")
	assert.Equal(t, "cmt-1", items[0]["id"])
	assert.Equal(t, "cmt-4", items[1]["id"])
}
