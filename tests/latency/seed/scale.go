package main

// The 1,000-agent scale profiles (goal #501, N12, task #29004): the same data from the same seed, every time.
//
//	-profile small    94 registered,   33 awake   (the shape of 2026-12-23)
//	-profile medium 1000 registered,  100 awake   (the target)
//	-profile large  5000 registered,  100 awake   (finds sudden drops; reported only)
//
// Teams: one big team (a fifth of the agents, at most 200), the rest in teams of 20. Per agent: 30 board tasks, 370 board messages, 100 events and 10 personal tasks, at the
// Medium size; Small gets the same per agent, Large keeps Medium's totals (30,000 tasks, 370,000 messages) so seeding stays minutes, not hours. Transcripts run from 100 KB
// to -bigmb (80), a few big ones and many small, picked by the seed. Awake agents get a real tmux session when -tmux is set.

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

type profile struct {
	Registered, Awake int
}

var profiles = map[string]profile{
	"small":  {94, 33},
	"medium": {1000, 100},
	"large":  {5000, 100},
}

// scaleCounts are the totals for a profile.
func scaleCounts(p profile) (tasks, messages int) {
	n := p.Registered
	if n > 1000 {
		n = 1000
	}
	return 30 * n, 370 * n
}

type scaleTargets struct {
	Profile     string   `json:"profile"`
	Seed        int64    `json:"seed"`
	DataDir     string   `json:"data_dir"`
	ProjectsDir string   `json:"projects_dir"`
	Socket      string   `json:"socket"`
	Teams       []string `json:"team_ids"`
	BigTeam     string   `json:"big_team_id"`
	Registered  int      `json:"registered"`
	Awake       int      `json:"awake"`
	Tasks       int      `json:"board_tasks"`
	Messages    int      `json:"board_messages"`
	Events      int      `json:"events"`
	Personal    int      `json:"personal_tasks"`
	TranscriptB int64    `json:"transcript_bytes"`
}

type scaleOpts struct {
	name              string
	seed              int64
	dataDir, projects string
	socket, tmux      string
	useTmux           bool
	bigMB             int
	out               string
}

func seedScale(ctx context.Context, ss *store.SessionStore, ts *store.TaskStore, bs *board.Store, o scaleOpts) {
	p, ok := profiles[o.name]
	if !ok {
		fatal("unknown -profile " + o.name + " (small, medium, large)")
	}
	rng := rand.New(rand.NewSource(o.seed))
	nTasks, nMsgs := scaleCounts(p)
	workRoot := filepath.Join(o.dataDir, "work")
	must(os.MkdirAll(workRoot, 0o755))

	// teams: one big team, the rest of 20
	big := p.Registered / 5
	if big > 200 {
		big = 200
	}
	sizes := []int{big}
	for left := p.Registered - big; left > 0; left -= 20 {
		sizes = append(sizes, min(20, left))
	}
	t := scaleTargets{Profile: o.name, Seed: o.seed, DataDir: o.dataDir, ProjectsDir: o.projects, Socket: o.socket, Registered: p.Registered, Awake: p.Awake}
	if !o.useTmux {
		t.Awake = 0
	}
	type member struct{ sub, session string }
	var teams [][]member
	idx := 0
	nBigTranscripts := max(1, p.Registered/200)
	for ti, size := range sizes {
		label := fmt.Sprintf("team%03d", ti)
		b, err := bs.CreateBoard(ctx, label, "Operator")
		must(err)
		t.Teams = append(t.Teams, b.ID)
		if ti == 0 {
			t.BigTeam = b.ID
		}
		var ms []member
		for j := 0; j < size; j++ {
			id := deterministicUUID(rng)
			name := fmt.Sprintf("agent%04d", idx)
			workdir := filepath.Join(workRoot, name)
			must(os.MkdirAll(workdir, 0o755))
			bytes := transcriptSize(rng, idx, nBigTranscripts, int64(o.bigMB)*1024*1024)
			tp := transcriptPath(o.projects, workdir, id)
			must(os.MkdirAll(filepath.Dir(tp), 0o755))
			writeTranscript(tp, bytes)
			t.TranscriptB += bytes

			awake := idx < p.Awake && o.useTmux // with no terminals, an "awake" agent would be resumed by the server through its CLI: it is seeded asleep
			sleeping := 1
			if awake {
				sleeping = 0
			}
			bn, backend := b.ID, "tmux"
			dn := fmt.Sprintf("Dev-%04d", idx)
			must(ss.RegisterLiveSession(ctx, &store.LiveSession{
				SessionID: id, AgentType: "claude", AgentName: name, WorkingDir: workdir, DisplayName: &dn,
				BoardName: &bn, Backend: &backend, IsSleeping: sleeping, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano),
			}))
			sn := "claude-" + id
			_, err := bs.Subscribe(ctx, b.ID, dn, "Developer", sn, nil, "")
			must(err)
			if awake && o.useTmux {
				runTmux(o.tmux, o.socket, "new-session", "-d", "-s", sn, "-c", workdir, "sleep 1000000")
			}
			// 100 events (the table keeps 500 per agent) and 10 personal tasks
			for e := 0; e < 100; e++ {
				typ := []string{"tool_use", "stop", "tool_use", "tool_use", "notification"}[e%5]
				_, err := ts.InsertAgentEvent(ctx, &store.AgentEvent{AgentName: name, SessionID: &id, EventType: typ, Summary: fmt.Sprintf("event %d", e)})
				must(err)
				t.Events++
			}
			for k := 0; k < 10; k++ {
				_, err := ts.CreateAgentTask(ctx, name, fmt.Sprintf("Personal task %d", k), &id, &dn)
				must(err)
				t.Personal++
			}
			ms = append(ms, member{dn, sn})
			idx++
		}
		teams = append(teams, ms)
		fmt.Printf("[seed] team %s: %d agents\n", label, size)
	}

	// board tasks and messages, spread over the teams in proportion to their size
	for ti, ms := range teams {
		share := float64(len(ms)) / float64(p.Registered)
		tk, mg := int(share*float64(nTasks)), int(share*float64(nMsgs))
		for i := 0; i < tk; i++ {
			who := ms[rng.Intn(len(ms))].sub
			_, err := bs.CreateTask(ctx, t.Teams[ti], fmt.Sprintf("Task %d", i), "seeded task body", []string{"low", "medium", "high"}[i%3], "Operator", who)
			must(err)
			t.Tasks++
		}
		for i := 0; i < mg; i++ {
			from := ms[rng.Intn(len(ms))].sub
			_, err := bs.PostMessage(ctx, t.Teams[ti], from, fmt.Sprintf("Message %d: status update on the shared work, nothing blocked.", i), nil)
			must(err)
			t.Messages++
		}
		if ti%10 == 0 {
			fmt.Printf("[seed] board %s: %d tasks, %d messages so far\n", t.Teams[ti][:8], t.Tasks, t.Messages)
		}
	}
	data, _ := json.MarshalIndent(t, "", "  ")
	must(os.WriteFile(o.out, data, 0o644))
	fmt.Printf("[seed] %s: %d agents (%d awake) in %d teams, %d tasks, %d messages, %d events, %d personal tasks, %d MB of transcripts -> %s\n",
		o.name, t.Registered, t.Awake, len(t.Teams), t.Tasks, t.Messages, t.Events, t.Personal, t.TranscriptB>>20, o.out)
}

// transcriptSize: the first few agents get the big transcripts, a tenth get 1 to 10 MB, the rest 100 KB to 1 MB.
func transcriptSize(rng *rand.Rand, i, nBig int, bigBytes int64) int64 {
	switch {
	case i < nBig:
		return bigBytes
	case rng.Intn(10) == 0:
		return int64(1+rng.Intn(10)) << 20
	default:
		return int64(100+rng.Intn(900)) << 10
	}
}

// deterministicUUID draws a version-4 UUID from the seeded generator, so the same seed names the same agents.
func deterministicUUID(rng *rand.Rand) string {
	var b [16]byte
	for i := range b {
		b[i] = byte(rng.Intn(256))
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return uuid.UUID(b).String()
}
