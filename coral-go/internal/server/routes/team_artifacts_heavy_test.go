package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"
)

// seedHeavyUser writes what the Operator's real Coral held when #20392 walked it: two teams of 11 agents, hundreds of task results and uploads per team, and 1,000 chats on no team with
// 20 uploads each (21,986 artifacts in all). Records are written directly so the seed takes a second, not a minute.
func seedHeavyUser(t *testing.T, h *BoardHandler, coralDir string) {
	t.Helper()
	write := func(sid string, n int) {
		dir := uploadsDir(coralDir, sid)
		require.NoError(t, os.MkdirAll(dir, 0o755))
		for u := range n {
			sum := sha256.Sum256([]byte(fmt.Sprintf("%s-%d", sid, u)))
			id := hex.EncodeToString(sum[:])
			rec, _ := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: fmt.Sprintf("file-%d.md", u), MediaType: "text/markdown", Size: 10, Digest: "sha256:" + id}, CreatedAt: fmt.Sprintf("2026-10-09T10:%02d:%02dZ", u%60, u/60)})
			require.NoError(t, os.WriteFile(filepath.Join(dir, id+".json"), rec, 0o644))
		}
		past := time.Now().Add(-time.Hour)
		_ = os.Chtimes(dir, past, past)
	}
	for _, team := range []string{"coral-go-team", "coral-hub"} {
		for a := range 11 {
			sid := fmt.Sprintf("%08x-%04x-4000-8000-%012x", len(team)*1000+a, a, a)
			_, err := h.bs.Subscribe(context.Background(), team, fmt.Sprintf("Agent %d", a), fmt.Sprintf("Agent %d", a), "claude-"+sid, nil, "all")
			require.NoError(t, err)
			write(sid, 400)
		}
	}
	for c := range 1000 {
		write(fmt.Sprintf("%08x-beef-4000-8000-%012x", c, c), 18)
	}
}

func heavyServer(t *testing.T) (*httptest.Server, *BoardHandler, string) {
	_, h := setupBoardTestServer(t)
	coralDir := t.TempDir()
	h.SetTaskArtifactWriter(coralDir, nil)
	r := chi.NewRouter()
	r.Get("/api/team-artifacts", h.ListAllTeamArtifacts)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, h, coralDir
}

var heavyQueries = map[string]string{
	"waiting-on-you": "tag=for%20review&waiting=1&muted=0&versions=newest&limit=1",
	"facets":         "facets=team&starred_first=true&versions=newest&limit=50",
	"saved":          "tag=saved&versions=newest&limit=50",
}

func timeHeavy(t *testing.T, srv *httptest.Server, q string) time.Duration {
	start := time.Now()
	resp, err := http.Get(srv.URL + "/api/team-artifacts?" + q)
	require.NoError(t, err)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode, "%s: %s", q, body)
	return time.Since(start)
}

func TestHeavyUserTeamArtifactsTiming(t *testing.T) {
	if os.Getenv("CORAL_PERF") == "" {
		t.Skip("set CORAL_PERF=1 for the heavy-user timing (#20396)")
	}
	srv, h, coralDir := heavyServer(t)
	seedHeavyUser(t, h, coralDir)
	for name, q := range heavyQueries {
		for _, team := range []string{"coral-go-team", ""} {
			full := q
			if team != "" {
				full += "&team=" + team
			}
			cold := timeHeavy(t, srv, full)
			warm := timeHeavy(t, srv, full)
			t.Logf("%-16s team=%-14q cold %v warm %v", name, team, cold.Round(time.Millisecond), warm.Round(time.Millisecond))
		}
	}
}

// #20396: the version key is the same for the same file and different for two that a separator could confuse.
func TestArtifactVersionKeyKeepsFilesApart(t *testing.T) {
	s := func(v string) *string { return &v }
	row := func(board, session, name string) *teamArtifact {
		return &teamArtifact{managed: "m", BoardID: board, SessionID: s(session), Name: name}
	}
	a := artifactVersionKey(row("b", "s", "n.md"))
	require.NotEmpty(t, a)
	require.Equal(t, a, artifactVersionKey(row("b", "s", "n.md")))
	for _, other := range []*teamArtifact{row("b", "s", "m.md"), row("c", "s", "n.md"), row("b", "t", "n.md"), row("bs", "", "n.md"), row("b", "s:n", ".md"), row("b|s", "", "n.md")} {
		require.NotEqual(t, a, artifactVersionKey(other))
	}
	require.NotEqual(t, artifactVersionKey(row("1:x", "", "y")), artifactVersionKey(row("1", "x1:", "y")), "a length prefix cannot be forged by the next part")
	require.Empty(t, artifactVersionKey(&teamArtifact{managed: "m", Name: "n.md"}), "no uploader, no file")
	require.Empty(t, artifactVersionKey(&teamArtifact{BoardID: "b", SessionID: s("s"), Name: "n.md"}), "a link is no version")
}

// #20396: sorting with each key made once is the sort it replaced (the same order, ties kept in their place), for every order.
func TestSortedByKeyIsTheStableKeyOfSort(t *testing.T) {
	var rows []teamArtifact
	for i := range 300 {
		sid := fmt.Sprintf("s%d", i%7)
		sz := int64(i % 5)
		rows = append(rows, teamArtifact{ID: fmt.Sprintf("id%d", i%40), BoardID: fmt.Sprintf("b%d", i%3), Name: fmt.Sprintf("n%d.md", i%9), CreatedAt: fmt.Sprintf("2026-10-09T10:%02d:00Z", i%11), SessionID: &sid, Size: &sz, MediaType: []string{"text/markdown", "image/png"}[i%2], TaskID: int64(i % 4), index: i % 6})
	}
	for _, name := range teamArtifactSorts {
		want := append([]teamArtifact(nil), rows...)
		sort.SliceStable(want, func(i, j int) bool { return artifactAfter(name, keyOf(want[j]), keyOf(want[i])) })
		require.Equal(t, want, sortedByKey(append([]teamArtifact(nil), rows...), name), name)
	}
}

// #25824: the count the dashboard asks every tick, cold and then after a write moved the revision (what each tick used to walk again).
func TestHeavyUserCountAfterAWriteTiming(t *testing.T) {
	if os.Getenv("CORAL_PERF") == "" {
		t.Skip("set CORAL_PERF=1 for the count timing (#25824)")
	}
	srv, h, coralDir := heavyServer(t)
	seedHeavyUser(t, h, coralDir)
	seedWideUser(t, h, coralDir)
	q := heavyQueries["waiting-on-you"]
	cold := timeHeavy(t, srv, q)
	warm := timeHeavy(t, srv, q)
	h.bs.NoteArtifactsChanged("coral-go-team") // an upload moved the revision
	afterWrite := timeHeavy(t, srv, q)
	time.Sleep(time.Second) // the refresh, if it runs behind the answer, finishes
	t.Logf("count: cold %v warm %v after a write %v", cold.Round(time.Millisecond), warm.Round(time.Millisecond), afterWrite.Round(time.Millisecond))
}

// seedWideUser adds what the walk is bounded by: 50 teams of 4 agents with 200 uploads each (40,000) and 200 more chats on no team with 50 uploads each (10,000), on top of seedHeavyUser.
func seedWideUser(t *testing.T, h *BoardHandler, coralDir string) {
	t.Helper()
	write := func(sid string, n int) {
		dir := uploadsDir(coralDir, sid)
		require.NoError(t, os.MkdirAll(dir, 0o755))
		for u := range n {
			sum := sha256.Sum256([]byte(fmt.Sprintf("wide-%s-%d", sid, u)))
			id := hex.EncodeToString(sum[:])
			rec, _ := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: fmt.Sprintf("file-%d.md", u), MediaType: "text/markdown", Size: 10, Digest: "sha256:" + id}, CreatedAt: fmt.Sprintf("2026-10-09T10:%02d:%02dZ", u%60, u/60)})
			require.NoError(t, os.WriteFile(filepath.Join(dir, id+".json"), rec, 0o644))
		}
	}
	for tm := range 50 {
		team := fmt.Sprintf("wide-team-%02d", tm)
		for a := range 4 {
			sid := fmt.Sprintf("%08x-%04x-4000-8000-%012x", 70000+tm, a, a)
			_, err := h.bs.Subscribe(context.Background(), team, fmt.Sprintf("Agent %d", a), fmt.Sprintf("Agent %d", a), "claude-"+sid, nil, "all")
			require.NoError(t, err)
			write(sid, 200)
		}
	}
	for c := range 200 {
		write(fmt.Sprintf("%08x-feed-4000-8000-%012x", c, c), 50)
	}
}
