package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

func mergesGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := gitutil.Command(context.Background(), dir, args...)
	cmd.Env = append(cmd.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=a", "GIT_AUTHOR_EMAIL=a@example.invalid", "GIT_COMMITTER_NAME=c", "GIT_COMMITTER_EMAIL=c@example.invalid")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	return string(out)
}

func mergesCommit(t *testing.T, dir, file string) string {
	t.Helper()
	require.NoError(t, os.WriteFile(filepath.Join(dir, file), []byte(file), 0o644))
	mergesGit(t, dir, "add", file)
	mergesGit(t, dir, "commit", "-q", "-m", "work on "+file)
	out := mergesGit(t, dir, "rev-parse", "HEAD")
	return out[:len(out)-1]
}

type mergesEnv struct {
	srv  *httptest.Server
	h    *MergesHandler
	bs   *board.Store
	ss   *store.SessionStore
	repo string
	h    *MergesHandler
}

// queue makes a queue over the env's repository (or over dir), naming the teams it covers ("" none: every team that works there).
func (e *mergesEnv) queue(t *testing.T, name, dir string, teams ...string) int64 {
	t.Helper()
	q, err := e.bs.CreateMergeQueue(context.Background(), board.MergeQueue{Name: name, Repo: dir, Teams: teams, CreatedBy: "Operator"})
	require.NoError(t, err)
	return q.ID
}

// mergesApprove makes an approved task on the board whose author submitted head (it may be empty).
func (e *mergesEnv) approve(t *testing.T, title, head string) int64 {
	return e.approveOn(t, "mt", title, head)
}

func (e *mergesEnv) approveOn(t *testing.T, project, title, head string) int64 {
	t.Helper()
	ctx := context.Background()
	for name, role := range map[string]string{"lead": "Orchestrator", "worker": "Developer", "rev": "QA"} {
		_, _ = e.bs.Subscribe(ctx, project, name, role, project+name+"-session", nil, "all")
	}
	task, err := e.bs.CreateTask(ctx, project, title, "", "medium", "lead", "worker")
	require.NoError(t, err)
	_, err = e.bs.ClaimTask(ctx, project, "worker", task.ID)
	require.NoError(t, err)
	_, err = e.bs.SubmitCompletionReviewAtHead(ctx, project, task.ID, "worker", "done", "", "review pending", nil, nil, "", head)
	require.NoError(t, err)
	_, _, err = e.bs.HandToOrchestrator(ctx, project, task.ID, "worker")
	require.NoError(t, err)
	_, _, err = e.bs.DelegateReview(ctx, project, task.ID, "lead", []string{"rev"})
	require.NoError(t, err)
	_, err = e.bs.ApproveReview(ctx, project, task.ID, "rev", "", 0)
	require.NoError(t, err)
	return task.ID
}

func newMergesEnv(t *testing.T, withRepo bool) *mergesEnv {
	t.Helper()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	e := &mergesEnv{bs: bs, ss: store.NewSessionStore(db)}
	if withRepo {
		dir, err := filepath.EvalSymlinks(t.TempDir())
		require.NoError(t, err)
		e.repo = dir
		mergesGit(t, dir, "init", "-q", "-b", "main")
	}
	h := NewMergesHandler(bs, e.ss)
	e.h = h
	r := chi.NewRouter()
	r.Get("/api/merges", h.Merges)
	e.srv = httptest.NewServer(r)
	t.Cleanup(e.srv.Close)
	return e
}

type mergesReply struct {
	Queue       *mergesQueue       `json:"queue"`
	Queues      []mergesQueueRef   `json:"queues"`
	Next        string             `json:"next_version"`
	Groups      []mergesGroup      `json:"releases"`
	Rows        []mergesRow        `json:"rows"`
	Capped      bool               `json:"capped"`
	StageCounts []mergesStageCount `json:"stage_counts"`
}

// sessionOn puts a live agent of a team in dir.
func (e *mergesEnv) sessionOn(t *testing.T, team, dir, id string) {
	t.Helper()
	require.NoError(t, e.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: id, AgentName: "w-" + team, AgentType: "claude", WorkingDir: dir, BoardName: &team}))
}

func (e *mergesEnv) read(t *testing.T, query string) (int, mergesReply) {
	t.Helper()
	resp, err := http.Get(e.srv.URL + "/api/merges" + query)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out mergesReply
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func TestMergesSaysLandedUnlandedAndReleased(t *testing.T) {
	e := newMergesEnv(t, true)
	released := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "tag", "v2.1.29")
	landed := mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	side := mergesCommit(t, e.repo, "c.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	e.approve(t, "released work", released)
	e.approve(t, "landed work", landed)
	e.approve(t, "side work", side)
	e.queue(t, "Main", e.repo, "mt")

	code, got := e.read(t, "")
	require.Equal(t, 200, code)
	require.NotNil(t, got.Queue)
	assert.Equal(t, "main", got.Queue.Repository.Branch)
	assert.True(t, got.Queue.Repository.Available)
	assert.Equal(t, "v2.1.30", got.Next, "the next version is the latest release tag with its patch raised")
	require.Len(t, got.Rows, 3)
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	assert.Equal(t, "yes", by["released work"].Landed.State)
	assert.Equal(t, mergesRelease{State: "released", Version: "v2.1.29"}, by["released work"].Release)
	assert.Equal(t, "yes", by["landed work"].Landed.State)
	assert.Equal(t, mergesRelease{State: "next", Version: "v2.1.30"}, by["landed work"].Release, "landed, in no tag yet: the next version")
	assert.Equal(t, "no", by["side work"].Landed.State, "a commit that is not on main is not landed")
	assert.Equal(t, "none", by["side work"].Release.State)
	assert.Equal(t, "worker", by["landed work"].Author)
	require.Len(t, by["landed work"].Reviewers, 1)
	assert.Equal(t, "approved", by["landed work"].Reviewers[0].Verdict)
	assert.Equal(t, "mt", by["landed work"].Board)
	var order []string
	for _, g := range got.Groups {
		order = append(order, g.State+" "+g.Version)
	}
	assert.Equal(t, []string{"next v2.1.30", "released v2.1.29", "none "}, order, "the next version first, then the released, then not landed")
}

func TestMergesIsUnknownNotNoWhenGitCannotAnswer(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "a.txt")
	e.approve(t, "no commit named", "")
	e.approve(t, "commit missing here", "0123456789abcdef0123456789abcdef01234567")
	e.queue(t, "Main", e.repo, "mt")
	_, got := e.read(t, "")
	require.Len(t, got.Rows, 2)
	for _, r := range got.Rows {
		assert.Equal(t, "unknown", r.Landed.State, r.Title)
		assert.NotEmpty(t, r.Landed.Error, r.Title)
		assert.Equal(t, "unknown", r.Release.State, r.Title)
	}

	none := newMergesEnv(t, false)
	none.approve(t, "anything", "0123456789abcdef0123456789abcdef01234567")
	none.queue(t, "Elsewhere", filepath.Join(t.TempDir(), "missing"), "mt") // a folder that is no repository
	code, got := none.read(t, "")
	require.Equal(t, 200, code, "git trouble is per row, never a failed read")
	assert.False(t, got.Queue.Repository.Available)
	assert.NotEmpty(t, got.Queue.Repository.Reason)
	assert.Equal(t, "unknown", got.Rows[0].Landed.State)
	assert.NotEmpty(t, got.Rows[0].Landed.Error)
}

func TestMergesHasNoQueueUntilOneIsMadeAndNoDefault(t *testing.T) {
	e := newMergesEnv(t, true)
	e.approve(t, "approved work", mergesCommit(t, e.repo, "a.txt"))
	code, got := e.read(t, "")
	assert.Equal(t, 200, code)
	assert.Nil(t, got.Queue, "no queue is made for a team: only one the Operator asked for")
	assert.Empty(t, got.Queues)
	assert.Empty(t, got.Rows, "and no rows without a queue")
	resp, err := http.Get(e.srv.URL + "/api/merges")
	require.NoError(t, err)
	defer resp.Body.Close()
	var raw map[string]json.RawMessage
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&raw))
	assert.JSONEq(t, "null", string(raw["queue"]))
	assert.JSONEq(t, "[]", string(raw["queues"]))
	assert.JSONEq(t, "[]", string(raw["rows"]))
}

func TestMergesOneQueueTakesApprovedTasksFromTwoTeams(t *testing.T) {
	e := newMergesEnv(t, true)
	a := mergesCommit(t, e.repo, "a.txt")
	b := mergesCommit(t, e.repo, "b.txt")
	e.approveOn(t, "alpha", "alpha work", a)
	e.approveOn(t, "beta", "beta work", b)
	e.approveOn(t, "gamma", "other repo's work", "0123456789abcdef0123456789abcdef01234567")
	e.sessionOn(t, "alpha", e.repo, "0000002a-3864-4864-8864-00000000002a")
	e.sessionOn(t, "beta", e.repo, "0000002b-3864-4864-8864-00000000002b")
	other := t.TempDir()
	mergesGit(t, other, "init", "-q", "-b", "main")
	e.sessionOn(t, "gamma", other, "0000002c-3864-4864-8864-00000000002c")
	id := e.queue(t, "Main", e.repo) // no teams named: every team whose agents work in the repository
	_, got := e.read(t, "?queue="+strconv.FormatInt(id, 10))
	require.NotNil(t, got.Queue)
	assert.Equal(t, []string{"alpha", "beta"}, got.Queue.CoveredTeams, "gamma works in another repository")
	teams := map[string]string{}
	for _, r := range got.Rows {
		teams[r.Title] = r.Board
		assert.Equal(t, "yes", r.Landed.State)
	}
	assert.Equal(t, map[string]string{"alpha work": "alpha", "beta work": "beta"}, teams)

	named := e.queue(t, "Only beta", e.repo, "beta") // a chosen list of teams
	_, got = e.read(t, "?queue="+strconv.FormatInt(named, 10))
	require.Len(t, got.Rows, 1)
	assert.Equal(t, "beta", got.Rows[0].Board)
	assert.Len(t, got.Queues, 2, "every queue is listed for a picker")
}

func TestMergesUnknownQueueIs404(t *testing.T) {
	e := newMergesEnv(t, true)
	e.queue(t, "Main", e.repo)
	for _, q := range []string{"?queue=99", "?queue=abc"} {
		code, _ := e.read(t, q)
		assert.Equal(t, http.StatusNotFound, code, q)
	}
}

func TestMergesIgnoresTasksNotApproved(t *testing.T) {
	e := newMergesEnv(t, true)
	head := mergesCommit(t, e.repo, "a.txt")
	ctx := context.Background()
	for name, role := range map[string]string{"lead": "Orchestrator", "worker": "Developer", "rev": "QA"} {
		_, err := e.bs.Subscribe(ctx, "mt", name, role, name+"-s", nil, "all")
		require.NoError(t, err)
	}
	task, err := e.bs.CreateTask(ctx, "mt", "still in review", "", "medium", "lead", "worker")
	require.NoError(t, err)
	_, err = e.bs.ClaimTask(ctx, "mt", "worker", task.ID)
	require.NoError(t, err)
	_, err = e.bs.SubmitCompletionReviewAtHead(ctx, "mt", task.ID, "worker", "done", "", "review pending", nil, nil, "", head)
	require.NoError(t, err)
	e.queue(t, "Main", e.repo, "mt")
	_, got := e.read(t, "")
	assert.Empty(t, got.Rows, "a task in review is not an approved merge")
}

func TestMergesQueueCarriesItsDefinitionWithDefaultsFilledIn(t *testing.T) {
	e := newMergesEnv(t, true)
	q, err := e.bs.CreateMergeQueue(context.Background(), board.MergeQueue{Name: "Release train", Repo: e.repo, Definition: board.MergeQueueDefinition{Stages: map[string]string{"waiting": "In line"}}})
	require.NoError(t, err)
	_, got := e.read(t, "?queue="+strconv.FormatInt(q.ID, 10))
	assert.Equal(t, "Release train", got.Queue.Name)
	assert.Equal(t, "In line", got.Queue.Definition.Stages["waiting"])
	assert.Equal(t, "Landed", got.Queue.Definition.Stages["landed"], "a word the queue does not set keeps its default")
	assert.Equal(t, "Task", got.Queue.Definition.Columns["task"])
}

func TestMergesARebasedOrCherryPickedApprovalIsLandedAsTheCommitOnMain(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "base.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	approved := mergesCommit(t, e.repo, "feature.txt") // the head the reviewers approved
	mergesGit(t, e.repo, "checkout", "-q", "main")
	mergesGit(t, e.repo, "cherry-pick", approved) // landed as another commit, before the tag
	before := mergesGit(t, e.repo, "rev-parse", "HEAD")
	before = before[:len(before)-1]
	mergesGit(t, e.repo, "tag", "v2.1.29")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side2", "main")
	approved2 := mergesCommit(t, e.repo, "second.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	mergesCommit(t, e.repo, "moved-on.txt")
	mergesGit(t, e.repo, "cherry-pick", approved2) // landed after the tag
	after := mergesGit(t, e.repo, "rev-parse", "HEAD")
	after = after[:len(after)-1]
	e.approve(t, "cherry picked before the tag", approved)
	e.approve(t, "cherry picked after the tag", approved2)
	e.queue(t, "Main", e.repo, "mt")

	code, got := e.read(t, "")
	require.Equal(t, 200, code)
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	r := by["cherry picked before the tag"]
	assert.Equal(t, "yes", r.Landed.State, "a change that landed under another commit is landed")
	assert.Equal(t, before, r.Landed.AsSHA, "and the row says which commit of main it is")
	assert.Equal(t, mergesRelease{State: "released", Version: "v2.1.29"}, r.Release, "its release is that of the commit it landed as")
	r = by["cherry picked after the tag"]
	assert.Equal(t, "yes", r.Landed.State)
	assert.Equal(t, after, r.Landed.AsSHA)
	assert.Equal(t, mergesRelease{State: "next", Version: "v2.1.30"}, r.Release)
}

func TestMergesIsRefusedToAHubCallerWhoIsNotTheOwner(t *testing.T) {
	e := newMergesEnv(t, true)
	req, err := http.NewRequest("GET", e.srv.URL+"/api/merges", nil)
	require.NoError(t, err)
	req.Header.Set(tunnel.ViaHeader, "1") // what the connector stamps on a request that came through the Hub: no owner mark
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	assert.Equal(t, "owner_only", out["code"])
}

// Task #24671: a batch planned for a release groups its waiting and landed-not-tagged changes under it; a tag that holds a change wins, the planned one or another.
func TestMergesGroupsAPlannedReleaseAndGitWins(t *testing.T) {
	e := newMergesEnv(t, true)
	old := mergesCommit(t, e.repo, "a.txt")
	mergesGit(t, e.repo, "tag", "v2.1.29")
	tagged := mergesCommit(t, e.repo, "t.txt")
	mergesGit(t, e.repo, "tag", "v2.1.31")
	landed := mergesCommit(t, e.repo, "b.txt")
	mergesGit(t, e.repo, "checkout", "-q", "-b", "side")
	waiting := mergesCommit(t, e.repo, "c.txt")
	mergesGit(t, e.repo, "checkout", "-q", "main")
	ids := map[string]int64{
		"old": e.approve(t, "old", old), "tagged": e.approve(t, "tagged", tagged), "landed": e.approve(t, "landed", landed),
		"waiting": e.approve(t, "waiting", waiting), "free": e.approve(t, "free", ""),
	}
	qid := e.queue(t, "Main", e.repo, "mt")
	ctx := context.Background()
	b, err := e.bs.StartMergeBatch(ctx, qid, "Orchestrator", "", "v2.1.32")
	require.NoError(t, err)
	assert.Equal(t, "v2.1.32", b.Release)
	_, err = e.bs.AddToMergeBatch(ctx, qid, b.Number, []int64{ids["old"], ids["tagged"], ids["landed"], ids["waiting"]}, "", "Orchestrator")
	require.NoError(t, err)

	code, got := e.read(t, "")
	require.Equal(t, 200, code)
	by := map[string]mergesRow{}
	for _, r := range got.Rows {
		by[r.Title] = r
	}
	assert.Equal(t, mergesRelease{State: "released", Version: "v2.1.29"}, by["old"].Release, "another tag holds it: the real one")
	assert.Equal(t, mergesRelease{State: "released", Version: "v2.1.31"}, by["tagged"].Release, "a tag holds it: git wins over the plan")
	assert.Equal(t, mergesRelease{State: "planned", Version: "v2.1.32"}, by["landed"].Release, "on the branch, in no tag: planned")
	assert.Equal(t, mergesRelease{State: "planned", Version: "v2.1.32"}, by["waiting"].Release, "waiting: planned")
	assert.Equal(t, "unknown", by["free"].Release.State, "no batch, no plan (no commit named: git cannot say)")
	assert.Equal(t, "v2.1.32", by["landed"].Batch.Release)
	var order []string
	for _, g := range got.Groups {
		order = append(order, g.State+" "+g.Version)
	}
	assert.Equal(t, []string{"planned v2.1.32", "released v2.1.31", "released v2.1.29", "unknown "}, order, "the planned release above the tags and above not in a release")

	// clearing the plan puts them back
	_, err = e.bs.SetMergeBatchRelease(ctx, qid, b.Number, "")
	require.NoError(t, err)
	_, got = e.read(t, "")
	for _, r := range got.Rows {
		assert.NotEqual(t, "planned", r.Release.State)
	}
}

// A tag commit made at the given committer date (RFC 3339), for a view that hides what was approved before the newest release.
func mergesCommitAt(t *testing.T, dir, file, when string) string {
	t.Helper()
	require.NoError(t, os.WriteFile(filepath.Join(dir, file), []byte(file), 0o644))
	mergesGit(t, dir, "add", file)
	cmd := gitutil.Command(context.Background(), dir, "commit", "-q", "-m", "release "+file)
	cmd.Env = append(cmd.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=a", "GIT_AUTHOR_EMAIL=a@example.invalid", "GIT_COMMITTER_NAME=c", "GIT_COMMITTER_EMAIL=c@example.invalid", "GIT_COMMITTER_DATE="+when, "GIT_AUTHOR_DATE="+when)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	return mergesGit(t, dir, "rev-parse", "HEAD")
}

// #24759 (the Operator): the Queue shows only what was approved after the newest release tag the repository knows. Older approvals are history: no ancestry or patch search runs for them, so a page full of
// them cannot time out into rows that all read Unknown. A row someone acted on (here, put in a batch) stays.
func TestMergesHidesWhatWasApprovedBeforeTheNewestReleaseAndSearchesNothingForIt(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "a.txt")
	// The newest release was made an hour from now: everything approved in this test is older than it.
	mergesCommitAt(t, e.repo, "r.txt", time.Now().Add(time.Hour).UTC().Format(time.RFC3339))
	mergesGit(t, e.repo, "tag", "v2.1.29")
	bogus := "0123456789abcdef0123456789abcdef01234567" // not in the repository: a search for it would say Unknown
	e.approve(t, "shipped long ago", bogus)
	kept := e.approve(t, "acted on", bogus)
	qid := e.queue(t, "Main", e.repo, "mt")
	ctx := context.Background()
	b, err := e.bs.StartMergeBatch(ctx, qid, "Orchestrator", "", "v2.1.30")
	require.NoError(t, err)
	_, err = e.bs.AddToMergeBatch(ctx, qid, b.Number, []int64{kept}, "", "Orchestrator")
	require.NoError(t, err)

	resp, err := http.Get(e.srv.URL + "/api/merges")
	require.NoError(t, err)
	defer resp.Body.Close()
	var got struct {
		Rows   []mergesRow `json:"rows"`
		Before string      `json:"hidden_before"`
		Hidden int         `json:"hidden"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&got))
	require.Len(t, got.Rows, 1)
	assert.Equal(t, "acted on", got.Rows[0].Title)
	assert.Equal(t, "v2.1.29", got.Before)
	assert.Equal(t, 1, got.Hidden)

	// With the release in the past, the same approvals are after it and shown.
	e2 := newMergesEnv(t, true)
	mergesCommit(t, e2.repo, "a.txt")
	mergesCommitAt(t, e2.repo, "r.txt", time.Now().Add(-time.Hour).UTC().Format(time.RFC3339))
	mergesGit(t, e2.repo, "tag", "v2.1.29")
	e2.approve(t, "after the release", bogus)
	e2.queue(t, "Main", e2.repo, "mt")
	_, shown := e2.read(t, "")
	require.Len(t, shown.Rows, 1)
	assert.Equal(t, "after the release", shown.Rows[0].Title)
}

// Task #24937 (the Operator's Queue showed 165 rows "Unknown: the repository could not be read in time; try again"): a request that runs out of time says "Checking…" for the rows it did not reach, a background
// pass reads them, and the next refresh places every one. Here the request has no time at all.
func TestMergesRowsOutOfTimeSayCheckingAndArePlacedOnTheNextRefresh(t *testing.T) {
	e := newMergesEnv(t, true)
	mergesCommit(t, e.repo, "a.txt")
	var landed, notLanded int
	for i := 0; i < 24; i++ {
		name := fmt.Sprintf("w%02d", i)
		if i%3 == 2 { // never lands
			mergesGit(t, e.repo, "checkout", "-q", "-b", name)
			head := mergesCommit(t, e.repo, name+".txt")
			mergesGit(t, e.repo, "checkout", "-q", "main")
			e.approve(t, name, head)
			notLanded++
			continue
		}
		head := mergesCommit(t, e.repo, name+".txt")
		e.approve(t, name, head)
		landed++
	}
	e.queue(t, "Main", e.repo, "mt")
	e.h.wait = time.Nanosecond
	_, first := e.read(t, "")
	require.Len(t, first.Rows, 24)
	for _, r := range first.Rows {
		assert.Equal(t, "unknown", r.Landed.State, r.Title)
		assert.NotContains(t, r.Landed.Error, "try again", r.Title)
		assert.True(t, r.Checking, r.Title)
		require.NotNil(t, r.Waiting, r.Title)
		assert.Equal(t, "Checking…", r.Waiting.Text, r.Title)
	}
	e.h.wait = 4 * time.Second
	require.Eventually(t, func() bool {
		_, got := e.read(t, "")
		n := 0
		for _, r := range got.Rows {
			if !r.Checking && (r.Landed.State == "yes" || r.Landed.State == "no") {
				n++
			}
		}
		return n == 24
	}, 60*time.Second, 200*time.Millisecond, "every row is placed within a few refreshes")
	_, got := e.read(t, "")
	yes, no := 0, 0
	for _, r := range got.Rows {
		if r.Landed.State == "yes" {
			yes++
		} else {
			no++
		}
	}
	assert.Equal(t, landed, yes)
	assert.Equal(t, notLanded, no)
}
