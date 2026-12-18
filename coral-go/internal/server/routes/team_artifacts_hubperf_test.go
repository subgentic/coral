package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime/pprof"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// hubShapes are the small tagged reads the Coral Hub sends for one computer (task #27807, Hub task #27577): Needs you's two (for review, new comments) and Saved's.
var hubShapes = map[string]string{
	"for-review-count": "tag=for%20review&waiting=1&muted=0&versions=newest&limit=1",
	"for-review-rows":  "tag=for%20review&versions=newest&limit=50",
	"new-comments":     "tag=new%20comments&versions=newest&limit=50",
	"saved":            "tag=saved&versions=newest&limit=50",
}

func percentile(d []time.Duration, p float64) time.Duration {
	s := append([]time.Duration(nil), d...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	return s[int(float64(len(s)-1)*p)]
}

// TestHubShapesTiming prints p50/p95 of each Hub query shape on a wide install (50 teams of 4 agents with 200 uploads each, 2 busy teams, 1,200 chats on no team), quiet and with an artifact write
// before every read. Set CORAL_PERF=1; the numbers are what the task's before/after compares.
func TestHubShapesTiming(t *testing.T) {
	if os.Getenv("CORAL_PERF") == "" {
		t.Skip("set CORAL_PERF=1 for the Hub query timing (task #27807)")
	}
	srv, h, coralDir := heavyServer(t)
	seedHeavyUser(t, h, coralDir)
	seedWideUser(t, h, coralDir)
	const reads = 30
	if path := os.Getenv("CORAL_PERF_PROFILE"); path != "" { // a CPU profile of the reads alone, not of the seeding
		f, err := os.Create(path)
		if err == nil {
			_ = pprof.StartCPUProfile(f)
			defer pprof.StopCPUProfile()
		}
	}
	for _, name := range []string{"for-review-count", "for-review-rows", "new-comments", "saved"} {
		q := hubShapes[name]
		cold := timeHeavy(t, srv, q)
		var quiet, busy []time.Duration
		for range reads {
			quiet = append(quiet, timeHeavy(t, srv, q))
		}
		for i := range reads {
			h.bs.NoteArtifactsChanged(fmt.Sprintf("wide-team-%02d", i%50)) // an upload on some team moved the revision
			busy = append(busy, timeHeavy(t, srv, q))
		}
		t.Logf("%-17s cold %v | quiet p50 %v p95 %v | write before each read p50 %v p95 %v", name, cold.Round(time.Millisecond),
			percentile(quiet, .5).Round(time.Millisecond), percentile(quiet, .95).Round(time.Millisecond),
			percentile(busy, .5).Round(time.Millisecond), percentile(busy, .95).Round(time.Millisecond))
	}
}

// task #27807: the rows' order is found on positions and is the order the rows' own stable sort gave, ties and the task-id rule included.
func TestSortedNewestFirstIsTheStableSortOfTheRows(t *testing.T) {
	for seed := range 20 {
		var rows []teamArtifact
		for i := range 400 {
			var task int64
			if (i*7+seed)%3 == 0 {
				task = int64(i%5 + 1)
			}
			rows = append(rows, teamArtifact{ID: fmt.Sprintf("id%03d", (i*13+seed)%97), TaskID: task, Name: fmt.Sprintf("n%d", i), CreatedAt: fmt.Sprintf("2026-10-09T10:%02d:00Z", (i+seed)%7)})
		}
		want := append([]teamArtifact(nil), rows...)
		slices.SortStableFunc(want, func(a, b teamArtifact) int {
			if a.CreatedAt != b.CreatedAt {
				return strings.Compare(b.CreatedAt, a.CreatedAt)
			}
			if a.TaskID == 0 && b.TaskID == 0 {
				return strings.Compare(a.ID, b.ID)
			}
			return 0
		})
		require.Equal(t, want, sortedNewestFirst(append([]teamArtifact(nil), rows...)), "seed %d", seed)
	}
}

// task #27807: a write is visible on the next read, for the Hub's own query shape and for a plain list: the upload a team's agent made after the kept answer was built shows, and the count moves by it.
func TestAWriteShowsOnTheNextHubRead(t *testing.T) {
	srv, h, coralDir := heavyServer(t)
	const sid = "0000abcd-0000-4000-8000-00000000abcd"
	_, err := h.bs.Subscribe(context.Background(), "write-team", "Agent", "Agent", "claude-"+sid, nil, "all")
	require.NoError(t, err)
	upload := func(n int) {
		dir := uploadsDir(coralDir, sid)
		require.NoError(t, os.MkdirAll(dir, 0o755))
		sum := sha256.Sum256([]byte(fmt.Sprintf("write-%d", n)))
		id := hex.EncodeToString(sum[:])
		rec, _ := json.Marshal(agentUploadRecord{agentArtifactMeta: agentArtifactMeta{Name: fmt.Sprintf("file-%d.md", n), MediaType: "text/markdown", Size: 10, Digest: "sha256:" + id}, CreatedAt: fmt.Sprintf("2026-10-09T10:%02d:00Z", n)})
		require.NoError(t, os.WriteFile(filepath.Join(dir, id+".json"), rec, 0o644))
		h.bs.NoteArtifactsChanged("write-team")
	}
	read := func(q string) (all int, names []string) {
		resp, err := http.Get(srv.URL + "/api/team-artifacts?" + q)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var body struct {
			All       int `json:"all"`
			Artifacts []struct {
				Name string `json:"name"`
			} `json:"artifacts"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&body))
		for _, a := range body.Artifacts {
			names = append(names, a.Name)
		}
		return body.All, names
	}
	for _, q := range []string{hubShapes["for-review-count"], hubShapes["saved"], "versions=newest&limit=50", "limit=1"} {
		for n := range 3 {
			upload(n)
		}
		before, _ := read(q)
		upload(10 + len(q)) // a distinct file per query
		after, names := read(q)
		require.Equal(t, before+1, after, "the count after a write, query %q", q)
		if q == "versions=newest&limit=50" {
			require.Contains(t, names, fmt.Sprintf("file-%d.md", 10+len(q)), "the new file is in the list, query %q", q)
		}
	}
}
