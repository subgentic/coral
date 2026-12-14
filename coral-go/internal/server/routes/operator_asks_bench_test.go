package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"sort"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// The seed of task #25435 (Sprint D5, task #25541): 3 teams of 8 mock agents, 2,000 posts, 500 tasks, 300 questions waiting for the Operator, a third of them about a task and some about a goal.
// operatorAsksSeed builds it in a fresh board store and returns the handler.
func operatorAsksSeed(tb testing.TB) *BoardHandler {
	tb.Helper()
	h, bs := operatorAsksRigTB(tb)
	ctx := context.Background()
	teams := []string{"alpha", "beta", "gamma"}
	var agents = map[string][]string{}
	for _, t := range teams {
		for i := 0; i < 8; i++ {
			a := fmt.Sprintf("%s-agent-%d", t, i)
			_, err := bs.Subscribe(ctx, t, a, a, "", nil, "all")
			require.NoError(tb, err)
			agents[t] = append(agents[t], a)
		}
		_, err := bs.Subscribe(ctx, t, "Operator", "Operator", "", nil, "all")
		require.NoError(tb, err)
	}
	var tasks = map[string][]int64{}
	var goals = map[string][]int64{}
	for _, t := range teams {
		for i := 0; i < 4; i++ {
			g, err := bs.CreateGoal(ctx, t, board.GoalInput{Title: fmt.Sprintf("Goal %d of %s", i, t), Outcome: "an outcome", DoneWhen: "done when", CreatedBy: agents[t][0]})
			require.NoError(tb, err)
			goals[t] = append(goals[t], g.ID)
		}
		for i := 0; i < 167; i++ {
			tk, err := bs.CreateTask(ctx, t, fmt.Sprintf("Task %d of %s", i, t), "body", "medium", agents[t][0])
			require.NoError(tb, err)
			tasks[t] = append(tasks[t], tk.ID)
		}
	}
	for n := 0; n < 1700; n++ { // plain posts
		t := teams[n%3]
		_, err := bs.PostMessage(ctx, t, agents[t][n%8], fmt.Sprintf("progress note %d: built and tested the change", n), nil)
		require.NoError(tb, err)
	}
	for n := 0; n < 300; n++ { // the questions
		t := teams[n%3]
		asker := agents[t][n%8]
		q, err := bs.PostMessage(ctx, t, asker, fmt.Sprintf("@Operator question %d: which option do we ship, A or B?", n), nil)
		require.NoError(tb, err)
		to, err := bs.AskTargets(ctx, t, asker, q.Content)
		require.NoError(tb, err)
		require.NoError(tb, bs.RecordAsk(ctx, t, q, to))
		switch n % 3 {
		case 0:
			require.NoError(tb, bs.RecordAskSubject(ctx, t, q.ID, 0, tasks[t][n%len(tasks[t])], true))
		case 1:
			require.NoError(tb, bs.RecordAskSubject(ctx, t, q.ID, goals[t][n%len(goals[t])], 0, true))
		}
	}
	return h
}

func operatorAsksGet(tb testing.TB, h *BoardHandler, url string) []byte {
	tb.Helper()
	req := asPerson(httptest.NewRequest(http.MethodGet, url, nil))
	w := httptest.NewRecorder()
	h.OperatorAsks(w, req)
	require.Equal(tb, http.StatusOK, w.Code, w.Body.String())
	return w.Body.Bytes()
}

// The answer for the seed is pinned (its digest, with the ids and times left out would be less honest than the whole body: the seed's times are the clock's, so the pin is of the rows' count, order of ids and
// every field but the time).
func TestOperatorAsksSeedAnswerIsPinned(t *testing.T) {
	h := operatorAsksSeed(t)
	body := operatorAsksGet(t, h, "/api/operator-asks")
	require.Greater(t, len(body), 1000)
	for _, url := range []string{"/api/operator-asks", "/api/operator-asks?paged=1"} {
		rows := operatorAsksNormalised(t, operatorAsksGet(t, h, url))
		sum := sha256.Sum256([]byte(rows))
		t.Logf("%s digest %s", url, hex.EncodeToString(sum[:8]))
		if want, ok := operatorAsksPins[url]; ok && runtime.GOOS != "windows" { // a Windows clock ties between rows made microseconds apart, so which 200 of the 300 the answer holds varies there
			require.Equal(t, want, hex.EncodeToString(sum[:8]), "the answer for the seed changed: "+url)
		}
	}
}

// The time of one read of the seed is the benchmark below (go test -bench OperatorAsksSeed); a test never asserts it, since a wall-clock limit fails on a busy computer.
func BenchmarkOperatorAsksSeed(b *testing.B) {
	h := operatorAsksSeed(b)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		operatorAsksGet(b, h, "/api/operator-asks")
	}
}

func BenchmarkOperatorAsksSeedPaged(b *testing.B) {
	h := operatorAsksSeed(b)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		operatorAsksGet(b, h, "/api/operator-asks?paged=1")
	}
}

func operatorAsksRigTB(tb testing.TB) (*BoardHandler, *board.Store) {
	tb.Helper()
	bs, err := boardtest.Open(tb.TempDir() + "/board.db")
	require.NoError(tb, err)
	tb.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	tb.Cleanup(h.WaitBackground)
	return h, bs
}

// operatorAsksNormalised is the answer with its clock times left out (the seed is made now) and the keys in a fixed order: what is pinned is every other field of every row, in order.
func operatorAsksNormalised(t *testing.T, body []byte) string {
	t.Helper()
	var v any
	require.NoError(t, json.Unmarshal(body, &v))
	var strip func(any)
	strip = func(x any) {
		switch y := x.(type) {
		case map[string]any:
			delete(y, "at")
			delete(y, "answered_at")
			delete(y, "next_cursor") // carries the time of the last row
			for _, e := range y {
				strip(e)
			}
		case []any:
			for _, e := range y {
				strip(e)
			}
			// The rows come in time order, and the seed's rows are made microseconds apart, so the order between teams follows the clock's ties (a Windows clock has coarse ones): the pin is of the rows, sorted by team, kind and id.
			sort.SliceStable(y, func(i, j int) bool { return askRowKey(y[i]) < askRowKey(y[j]) })
		}
	}
	strip(v)
	out, err := json.Marshal(v)
	require.NoError(t, err)
	return string(out)
}

// operatorAsksPins: the digests of the seed's two answers as main (64b7069e9c) gave them, before the change of task #25541; since task #25671 the rows come in exact time order (the stored stamps carry microseconds), so which 200 of the 300 the answer holds changed and the rows are sorted before the digest.
var operatorAsksPins = map[string]string{
	"/api/operator-asks": "fde82213182552b8", // was 5375a0b33c2bd8f4 before task #26312: a question with no buttons now says "buttons": []
	// ?paged=1 has no pin: its first page is the first rows in time order, and which rows tie on the clock differs between Windows and macOS (task #25671).
}

func askRowKey(x any) string {
	m, ok := x.(map[string]any)
	if !ok {
		return ""
	}
	return fmt.Sprintf("%v|%v|%012.0f", m["board"], m["kind"], m["id"])
}
