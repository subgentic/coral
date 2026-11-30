package board

import (
	"context"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The reads behind the Reef page (task #22935): what happened on one board in a window, from what the board already stores. Read only. A post's text is read to find who it names and is never returned.

// ReefEvent is one thing that happened on the board. Kind: task.added, task.assigned, task.completed, review.requested, review.verdict, agent.launched, agent.restarted, agent.slept, agent.woke, post, crossboard.
type ReefEvent struct {
	Key     string // stable across reads: the source and its row, for the page to drop what it already has
	At      time.Time
	Kind    string
	Actor   string
	Target  string   // the agent a task or a lifecycle act is for; the reviewer of a verdict
	Task    int64    // the task, 0 for none
	Title   string   // the task's title, cut
	Verdict string   // approved or rejected
	To      []string // the members a post names
	Board   string   // crossboard: the other board's label
	Dir     string   // crossboard: inbound or outbound
}

const reefTitleMax = 80

func reefSecond(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

func reefParse(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.000000+00:00"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func reefCut(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return string(r)
}

// ReefEvents lists the board's events in [from, to), oldest first, at most limit+1 of them. members are the names a post is checked against for who it names.
func (s *Store) ReefEvents(ctx context.Context, project string, members []string, from, to time.Time, limit int) ([]ReefEvent, error) {
	if limit <= 0 {
		return nil, nil
	}
	lo, hi := reefSecond(from), reefSecond(to.Add(time.Second))
	cap := limit + 1 + 50
	var out []ReefEvent
	keep := func(e ReefEvent) {
		if !e.At.Before(from) && e.At.Before(to) {
			out = append(out, e)
		}
	}

	var tasks []struct {
		ID          int64   `db:"id"`
		Title       string  `db:"title"`
		Status      string  `db:"status"`
		CreatedBy   string  `db:"created_by"`
		AssignedTo  *string `db:"assigned_to"`
		CompletedBy *string `db:"completed_by"`
		CreatedAt   string  `db:"created_at"`
		ClaimedAt   *string `db:"claimed_at"`
		CompletedAt *string `db:"completed_at"`
	}
	// A task has up to three moments, each read on its own so the database bounds every one of them.
	for _, col := range []string{"created_at", "claimed_at", "completed_at"} {
		tasks = tasks[:0]
		if err := s.reader().SelectContext(ctx, &tasks, `SELECT id, title, status, created_by, assigned_to, completed_by, created_at, claimed_at, completed_at FROM board_tasks
			WHERE board_id = ? AND `+col+` >= ? AND `+col+` < ? ORDER BY `+col+` LIMIT ?`, project, lo, hi, cap); err != nil {
			return nil, err
		}
		for _, t := range tasks {
			who := ""
			if t.AssignedTo != nil {
				who = *t.AssignedTo
			}
			switch col {
			case "created_at":
				if at, ok := reefParse(t.CreatedAt); ok {
					keep(ReefEvent{Key: "t:" + reefID(t.ID) + ":added", At: at, Kind: "task.added", Actor: t.CreatedBy, Target: who, Task: t.ID, Title: reefCut(t.Title, reefTitleMax)})
				}
			case "claimed_at":
				if t.ClaimedAt != nil {
					if at, ok := reefParse(*t.ClaimedAt); ok {
						keep(ReefEvent{Key: "t:" + reefID(t.ID) + ":assigned", At: at, Kind: "task.assigned", Target: who, Task: t.ID, Title: reefCut(t.Title, reefTitleMax)})
					}
				}
			case "completed_at":
				if t.CompletedAt != nil {
					if at, ok := reefParse(*t.CompletedAt); ok {
						by := ""
						if t.CompletedBy != nil {
							by = *t.CompletedBy
						}
						keep(ReefEvent{Key: "t:" + reefID(t.ID) + ":done", At: at, Kind: "task.completed", Actor: by, Task: t.ID, Title: reefCut(t.Title, reefTitleMax), Verdict: t.Status})
					}
				}
			}
		}
	}

	// Reviews: the rounds a task went through are kept in its workflow data; the newest tasks that have any are read and the moments in the window are kept.
	var wf []struct {
		ID    int64  `db:"id"`
		Title string `db:"title"`
		Data  string `db:"data"`
	}
	if err := s.reader().SelectContext(ctx, &wf, `SELECT t.id AS id, t.title AS title, w.data AS data FROM board_tasks t JOIN task_workflows w ON w.task_id = t.id
		WHERE t.board_id = ? AND w.data LIKE '%"review_rounds"%' AND COALESCE(t.last_activity_at, t.created_at) >= ? ORDER BY t.id DESC LIMIT 500`, project, reefSecond(from.Add(-30*24*time.Hour))); err != nil {
		return nil, err
	}
	for _, w := range wf {
		var d struct {
			Rounds []struct {
				Round       int    `json:"round"`
				DelegatedBy string `json:"delegated_by"`
				DelegatedAt string `json:"delegated_at"`
				Reviewers   []struct {
					Reviewer string `json:"reviewer"`
					State    string `json:"state"`
					At       string `json:"at"`
				} `json:"reviewers"`
			} `json:"review_rounds"`
		}
		if json.Unmarshal([]byte(w.Data), &d) != nil {
			continue
		}
		for _, r := range d.Rounds {
			if at, ok := reefParse(r.DelegatedAt); ok {
				var names []string
				for _, rv := range r.Reviewers {
					names = append(names, rv.Reviewer)
				}
				keep(ReefEvent{Key: "t:" + reefID(w.ID) + ":review:" + reefID(int64(r.Round)), At: at, Kind: "review.requested", Actor: r.DelegatedBy, To: names, Task: w.ID, Title: reefCut(w.Title, reefTitleMax)})
			}
			for _, rv := range r.Reviewers {
				if (rv.State == "approved" || rv.State == "rejected") && rv.At != "" {
					if at, ok := reefParse(rv.At); ok {
						keep(ReefEvent{Key: "t:" + reefID(w.ID) + ":verdict:" + reefID(int64(r.Round)) + ":" + rv.Reviewer, At: at, Kind: "review.verdict", Actor: rv.Reviewer, Task: w.ID, Title: reefCut(w.Title, reefTitleMax), Verdict: rv.State})
					}
				}
			}
		}
	}

	// What was done to the board's agents: launched, restarted, put to sleep, woken.
	var life []struct {
		ID     int64  `db:"id"`
		Kind   string `db:"kind"`
		Actor  string `db:"actor"`
		Target string `db:"target"`
		At     string `db:"at"`
	}
	if err := s.reader().SelectContext(ctx, &life, `SELECT id, kind, actor, target, at FROM board_lifecycle_log WHERE project = ? AND status = 'ok' AND kind IN ('launch', 'restart', 'sleep', 'wake') AND at >= ? AND at < ? ORDER BY at LIMIT ?`, project, lo, hi, cap); err != nil {
		return nil, err
	}
	kinds := map[string]string{"launch": "agent.launched", "restart": "agent.restarted", "sleep": "agent.slept", "wake": "agent.woke"}
	for _, l := range life {
		if at, ok := reefParse(l.At); ok {
			keep(ReefEvent{Key: "l:" + reefID(l.ID), At: at, Kind: kinds[l.Kind], Actor: l.Actor, Target: l.Target})
		}
	}

	// Posts: who wrote, whom the text names (found here, never returned), and the posts that came from or went to another board.
	var posts []struct {
		ID      int64   `db:"id"`
		Sender  string  `db:"subscriber_id"`
		Content string  `db:"content"`
		At      string  `db:"created_at"`
		Ext     *string `db:"external_json"`
	}
	if err := s.reader().SelectContext(ctx, &posts, `SELECT id, subscriber_id, content, created_at, external_json FROM board_messages WHERE project = ? AND created_at >= ? AND created_at < ? ORDER BY id LIMIT ?`, project, lo, hi, cap); err != nil {
		return nil, err
	}
	for _, p := range posts {
		at, ok := reefParse(p.At)
		if !ok {
			continue
		}
		if p.Ext != nil && *p.Ext != "" && *p.Ext != "null" {
			var x struct {
				Direction  string `json:"direction"`
				Board      string `json:"board"`
				BoardLabel string `json:"board_label"`
			}
			if json.Unmarshal([]byte(*p.Ext), &x) == nil && (x.Direction == "inbound" || x.Direction == "outbound") {
				label := x.BoardLabel
				if label == "" {
					label = x.Board
				}
				keep(ReefEvent{Key: "m:" + reefID(p.ID), At: at, Kind: "crossboard", Actor: p.Sender, Board: reefCut(label, 40), Dir: x.Direction})
				continue
			}
		}
		keep(ReefEvent{Key: "m:" + reefID(p.ID), At: at, Kind: "post", Actor: p.Sender, To: reefNamed(p.Content, members, p.Sender)})
	}

	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].At.Equal(out[j].At) {
			return out[i].At.Before(out[j].At)
		}
		return out[i].Key < out[j].Key
	})
	if len(out) > limit+1 {
		out = out[:limit+1]
	}
	return out, nil
}

func reefID(n int64) string { return strconv.FormatInt(n, 10) }

// reefNamed is the members a post's text names with an @, in the order of the list, except the writer.
func reefNamed(content string, members []string, sender string) []string {
	low := strings.ToLower(content)
	var out []string
	for _, m := range members {
		if m == "" || strings.EqualFold(m, sender) {
			continue
		}
		needle := "@" + strings.ToLower(m)
		for i := 0; ; {
			j := strings.Index(low[i:], needle)
			if j < 0 {
				break
			}
			end := i + j + len(needle)
			if end >= len(low) || !(low[end] >= 'a' && low[end] <= 'z' || low[end] >= '0' && low[end] <= '9') { // @QA is not @QA Engineer
				out = append(out, m)
				break
			}
			i = end
		}
	}
	return out
}
