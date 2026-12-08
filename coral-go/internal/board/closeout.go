package board

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"

	"github.com/subgentic/coral/internal/clitext"
)

// The close-out of an ask (goal #382, task #24682): when the goal an ask started closes, one summary goes to the Operator's Needs you and to the callback_url the ask named, and the team sleeps. This file is the
// summary: what the goal's tasks did, the pull request and commit links they carry, and the rule warnings, built from what the board already keeps.

const (
	closeoutMaxTasks    = 100
	closeoutMaxLinks    = 5
	closeoutMaxWarnings = 50
)

// Closeout is the summary of one handled ask. It is also the JSON the callback carries, so it holds nothing that must stay on this computer (no folder, no secret, no callback address) and every text in it is
// cleaned of terminal control and cut to a length.
type Closeout struct {
	IntakeID string `json:"intake_id"`
	Source   string `json:"source"`
	AskID    string `json:"ask_id,omitempty"`
	Playbook string `json:"playbook"`
	// PlaybookHash is the SHA-256 of the file that took the ask, as it was when the ask came (#24816): the report names the exact version, not only the name.
	PlaybookHash string         `json:"playbook_hash,omitempty"`
	Team         string         `json:"team"`
	Goal         CloseoutGoal   `json:"goal"`
	Tasks        []CloseoutTask `json:"tasks"`
	// TasksTotal is how many tasks the goal has when more than closeoutMaxTasks are listed.
	TasksTotal int `json:"tasks_total"`
	// TasksDone is how many of all the goal's tasks (not only the listed ones) are completed (#24816).
	TasksDone        int               `json:"tasks_done"`
	RuleWarnings     []CloseoutWarning `json:"rule_warnings"`
	RuleWarningCount int               `json:"rule_warning_count"`
	// Waivers are the rules the Operator waived on this ask's tasks, with their reasons (#24790): the ask's record of its overrides.
	Waivers []CloseoutWaiver `json:"waivers"`
}

// CloseoutWaiver is one waived rule.
type CloseoutWaiver struct {
	TaskID int64  `json:"task_id"`
	Rule   string `json:"rule"`
	Reason string `json:"reason"`
	By     string `json:"by"`
}

// CloseoutGoal is the goal as it closed.
type CloseoutGoal struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	State    string `json:"state"` // done or dropped
	Reason   string `json:"reason"`
	ClosedBy string `json:"closed_by,omitempty"`
}

// CloseoutTask is one task of the goal, with the evidence it carries.
type CloseoutTask struct {
	ID           int64    `json:"id"`
	Title        string   `json:"title"`
	Status       string   `json:"status"`
	Outcome      string   `json:"outcome,omitempty"`
	PullRequests []string `json:"pull_requests,omitempty"`
	Commits      []string `json:"commits,omitempty"`
}

// CloseoutWarning is a rule a task missed and has not met since.
type CloseoutWarning struct {
	TaskID  int64  `json:"task_id"`
	Rule    string `json:"rule"`
	Missing string `json:"missing"`
}

func closeoutText(s string, max int) string {
	s = strings.Join(strings.Fields(clitext.Clean(s)), " ")
	if r := []rune(s); len(r) > max {
		return string(r[:max-1]) + "…"
	}
	return s
}

// BuildCloseout is the summary of an intake whose goal closed.
func (s *Store) BuildCloseout(ctx context.Context, in Intake) (*Closeout, error) {
	g, err := s.GetGoal(ctx, in.BoardID, in.GoalID)
	if err != nil {
		return nil, err
	}
	c := &Closeout{IntakeID: in.ID, Source: closeoutText(in.Source, 40), AskID: closeoutText(in.ExtID, 100), Playbook: closeoutText(in.Playbook, 40), PlaybookHash: closeoutText(in.PlaybookHash, 64), Team: s.boardLabelOf(ctx, in.BoardID),
		Goal:  CloseoutGoal{ID: g.ID, Title: closeoutText(g.Title, 200), State: g.State, Reason: closeoutText(g.ClosedReason, 500), ClosedBy: closeoutText(g.ClosedBy, 80)},
		Tasks: []CloseoutTask{}, RuleWarnings: []CloseoutWarning{}, Waivers: []CloseoutWaiver{}}
	var ids []int64
	if err := s.reader().SelectContext(ctx, &ids, `SELECT id FROM board_tasks WHERE board_id = ? AND goal_id = ? ORDER BY id`, in.BoardID, in.GoalID); err != nil {
		return nil, err
	}
	c.TasksTotal = len(ids)
	for _, id := range ids {
		t, err := s.getTaskByID(ctx, in.BoardID, id)
		if err != nil || t.Workflow.ReviewOf > 0 { // a review task is the reviewer's part of its parent, not a piece of the ask's work
			c.TasksTotal--
			continue
		}
		if t.Status == "completed" {
			c.TasksDone++
		}
		if len(c.Tasks) >= closeoutMaxTasks {
			continue
		}
		ct := CloseoutTask{ID: t.ID, Title: closeoutText(t.Title, 200), Status: t.Status, Outcome: t.Workflow.Outcome}
		ct.PullRequests, ct.Commits = taskEvidenceLinks(t.Workflow, ptrString(t.CompletionMessage))
		c.Tasks = append(c.Tasks, ct)
	}
	ws, err := s.GoalRuleWarnings(ctx, in.BoardID, in.GoalID)
	if err != nil {
		return nil, err
	}
	c.RuleWarningCount = len(ws)
	for _, w := range ws {
		if len(c.RuleWarnings) < closeoutMaxWarnings {
			c.RuleWarnings = append(c.RuleWarnings, CloseoutWarning{TaskID: w.TaskID, Rule: w.Rule, Missing: closeoutText(w.Missing, 200)})
		}
	}
	if wv, err := s.GoalRuleWaivers(ctx, in.BoardID, in.GoalID); err == nil {
		for _, w := range wv {
			if len(c.Waivers) < closeoutMaxWarnings {
				c.Waivers = append(c.Waivers, CloseoutWaiver{TaskID: w.TaskID, Rule: w.Rule, Reason: closeoutText(w.Reason, 200), By: closeoutText(w.WaivedBy, 80)})
			}
		}
	}
	return c, nil
}

func ptrString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (s *Store) boardLabelOf(ctx context.Context, boardID string) string {
	var label string
	if err := s.reader().GetContext(ctx, &label, `SELECT label FROM boards WHERE id = ?`, boardID); err != nil || label == "" {
		return closeoutText(boardID, 80)
	}
	return closeoutText(label, 80)
}

// taskEvidenceLinks are the pull request links (http or https only) and the commits a task carries, each kind at most closeoutMaxLinks, in the order found. It reads what 1b's rules read: rows, candidate, message.
func taskEvidenceLinks(w TaskWorkflow, message string) (prs, commits []string) {
	seenPR, seenC := map[string]bool{}, map[string]bool{}
	addPR := func(l string) {
		l = strings.TrimSpace(l)
		if u, err := url.Parse(l); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || len(l) > 300 || seenPR[l] || len(prs) >= closeoutMaxLinks {
			return
		}
		seenPR[l] = true
		prs = append(prs, closeoutText(l, 300))
	}
	addCommit := func(sha string) {
		sha = strings.ToLower(strings.TrimSpace(sha))
		if commitRe.MatchString(sha) && !seenC[sha] && len(commits) < closeoutMaxLinks {
			seenC[sha] = true
			commits = append(commits, sha)
		}
	}
	rows := evidenceRows(w)
	for _, r := range rows {
		for _, text := range []string{r.URI, r.Content} {
			for _, l := range prLinkRe.FindAllString(text, -1) {
				addPR(l)
			}
		}
		if r.Kind == PatchKind || r.Kind == landedCommitKind {
			addCommit(r.Revision)
		}
	}
	texts := []string{message}
	if w.CompletionReview != nil {
		texts = append(texts, w.CompletionReview.Message)
		addCommit(w.CompletionReview.CandidateRevision)
	}
	for _, t := range texts {
		for _, l := range prLinkRe.FindAllString(t, -1) {
			addPR(l)
		}
	}
	addCommit(w.CandidateRevision)
	return prs, commits
}

// NeedsYouText is the summary as the one Needs you item: a question to the Operator that tells what was done and is closed once read. defuse makes each quoted part unable to tag a member of the team.
func (c *Closeout) NeedsYouText(defuse func(string) string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "@Operator [Coral] Ask handled: %q (from %s, playbook %s%s). Goal #%d closed as %s: %s\n", defuse(c.Goal.Title), defuse(c.Source), defuse(c.Playbook), hashNote(c.PlaybookHash), c.Goal.ID, c.Goal.State, defuse(c.Goal.Reason))
	fmt.Fprintf(&b, "Tasks: %d of %d completed.\n", c.TasksDone, c.TasksTotal)
	var prs, commits []string
	for _, t := range c.Tasks {
		prs = append(prs, t.PullRequests...)
		commits = append(commits, t.Commits...)
	}
	sort.Strings(prs)
	sort.Strings(commits)
	if len(prs) > 0 {
		b.WriteString("Pull requests: " + defuse(strings.Join(uniqueStrings(prs), ", ")) + "\n")
	}
	if len(commits) > 0 {
		b.WriteString("Commits: " + strings.Join(uniqueStrings(commits), ", ") + "\n")
	}
	if c.RuleWarningCount > 0 {
		fmt.Fprintf(&b, "Rule warnings: %d open.", c.RuleWarningCount)
		for i, w := range c.RuleWarnings {
			if i == 5 {
				b.WriteString(" …")
				break
			}
			fmt.Fprintf(&b, " Task #%d: %s.", w.TaskID, defuse(w.Missing))
		}
		b.WriteString("\n")
	} else {
		b.WriteString("Rule warnings: none.\n")
	}
	for _, w := range c.Waivers {
		fmt.Fprintf(&b, "Waived by %s: task #%d %s (%s).\n", defuse(w.By), w.TaskID, w.Rule, defuse(w.Reason))
	}
	if c.IntakeID != "" {
		b.WriteString("The ask's page: coral://asks/" + c.IntakeID + "\n") // Automations > Asks draws it as a link to the page (task #24794)
	}
	b.WriteString("The team is put to sleep; nothing is deleted. Close this once you have read it.")
	return b.String()
}

func uniqueStrings(in []string) []string {
	var out []string
	for i, s := range in {
		if i == 0 || s != in[i-1] {
			out = append(out, s)
		}
	}
	return out
}

// PostCloseoutAsk puts the summary in Needs you: a system question to the Operator about the goal, as the clash and approval questions are. It returns the message's id.
func (s *Store) PostCloseoutAsk(ctx context.Context, in Intake, c *Closeout) (int64, error) {
	names := s.BoardMentionNames(ctx, in.BoardID)
	text := c.NeedsYouText(func(v string) string { return DefuseMentions(clitext.Clean(v), names) })
	msg, err := s.PostSystemDefusedMessage(ctx, in.BoardID, "Coral", text, nil)
	if err != nil {
		return 0, err
	}
	if err := s.RecordAsk(ctx, in.BoardID, msg, []string{OperatorName}); err != nil {
		return 0, err
	}
	_ = s.RecordAskSubject(ctx, in.BoardID, msg.ID, in.GoalID, 0, true)
	return msg.ID, nil
}

// hashNote is " version <first 12 of the hash>" for a report that names the playbook's hash, nothing for an ask recorded before the hash was kept.
func hashNote(h string) string {
	if h == "" {
		return ""
	}
	if len(h) > 12 {
		h = h[:12]
	}
	return " version " + h
}
