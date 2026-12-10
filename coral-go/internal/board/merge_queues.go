package board

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A merge queue is a Coral-wide definition (task #24505, goal #378), not a team's: it watches one repository and branch, takes the approved changes of the teams that work in that repository (or a chosen list of
// them), and carries the words its view shows. None exists until the Operator asks for one. This file is the stored definition and its reads; who may create or edit one is the handler's rule (#24505).

// MergeQueueDefinition is the words of a queue: plain labels only, never markup.
type MergeQueueDefinition struct {
	Markers     map[string]MergeMarker `json:"markers,omitempty"` // latest recorded commit for each marker check
	Description string                 `json:"description"`
	Columns     map[string]string      `json:"columns"` // task, change, stage
	Stages      map[string]string      `json:"stages"`  // waiting, landed, released, unknown
	// StageList is the queue's own stages in order (slice 5). None stored means the default template; an older build ignores the field and reads a plain Merges queue.
	StageList []MergeStage `json:"stage_list,omitempty"`
	// ReleaseBranch is the user's own naming rule for a release's branch ("release/{version}"); with it, naming a release fills in its branch. Never a guess: no rule and no branch means the release has none.
	ReleaseBranch string `json:"release_branch,omitempty"`
	// MatchTrailer lets a Coral-Task: <team>#<id> trailer on a commit of the branch say that commit is the task's. Off by default: anyone who can commit can write one.
	MatchTrailer bool `json:"match_trailer,omitempty"`
	// URLDecisions are the Operator's answers about the addresses the url checks read (slice 13), each for exactly one text. Set only by Coral: on the Operator's own edit, or by the Operator's click in Needs you.
	URLDecisions []MergeURLDecision `json:"url_decisions,omitempty"`
}

// DefaultMergeQueueDefinition is the wording a queue has until its definition says otherwise.
func DefaultMergeQueueDefinition() MergeQueueDefinition {
	return MergeQueueDefinition{Columns: map[string]string{"task": "Task", "change": "Change", "stage": "Stage"},
		Stages: map[string]string{"waiting": "Waiting", "landed": "Landed", "released": "Released", "unknown": "Unknown"}}
}

// MergeQueue is one queue.
type MergeQueue struct {
	ID         int64                `json:"id"`
	Name       string               `json:"name"`
	Repo       string               `json:"repo"`   // a folder in the repository it watches
	Branch     string               `json:"branch"` // "" is the repository's default branch
	Teams      []string             `json:"teams"`  // the teams that feed it; empty means every team whose agents work in the repository
	Movers     []string             `json:"movers"` // who may move an item between stages: "operator", "orchestrator" or an agent's name; empty means the Operator and Orchestrators
	Definition MergeQueueDefinition `json:"definition"`
	CreatedBy  string               `json:"created_by"`
	CreatedAt  string               `json:"created_at"`
	UpdatedAt  string               `json:"updated_at"`
}

func (s *Store) initMergeQueues(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS merge_queues (
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '',
		teams TEXT NOT NULL DEFAULT '[]', movers TEXT NOT NULL DEFAULT '[]', definition TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
	return err
}

// MergeQueueStageKeys and MergeQueueColumnKeys are the only words a definition may set.
var (
	MergeQueueStageKeys  = []string{"waiting", "landed", "released", "unknown"}
	MergeQueueColumnKeys = []string{"task", "change", "stage"}
)

// ErrMergeQueueInvalid wraps a refusal of what a caller sent: the text says what to fix.
var ErrMergeQueueInvalid = errors.New("invalid merge queue")

func invalidQueue(msg string) error { return fmt.Errorf("%w: %s", ErrMergeQueueInvalid, msg) }

func plainList(what string, in []string, max int) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		if !ValidLabel(v, 120) {
			return nil, invalidQueue(what + ": " + v + " is not a plain name")
		}
		seen[v] = true
		out = append(out, v)
	}
	if len(out) > max {
		return nil, invalidQueue(what + ": at most " + strconv.Itoa(max) + " names")
	}
	return out, nil
}

func plainWords(what string, in map[string]string, keys []string) (map[string]string, error) {
	out := map[string]string{}
	for k, v := range in {
		if !slices.Contains(keys, k) {
			return nil, invalidQueue(what + ": " + k + " is not one of " + strings.Join(keys, ", "))
		}
		v = strings.TrimSpace(v)
		if v == "" || !ValidLabel(v, 40) {
			return nil, invalidQueue(what + ": the word for " + k + " must be plain text of 1 to 40 characters")
		}
		out[k] = v
	}
	return out, nil
}

// clean checks a queue's fields and returns it trimmed.
func (q MergeQueue) clean() (MergeQueue, error) {
	q.Name, q.Repo, q.Branch = strings.TrimSpace(q.Name), strings.TrimSpace(q.Repo), strings.TrimSpace(q.Branch)
	if !ValidLabel(q.Name, 80) || q.Name == "" {
		return q, invalidQueue("a queue needs a plain name of at most 80 characters")
	}
	if q.Repo == "" || !filepath.IsAbs(q.Repo) || !ValidLabel(q.Repo, 1024) {
		return q, invalidQueue("a queue needs the absolute path of a folder in the repository it watches")
	}
	if q.Branch != "" && !ValidLabel(q.Branch, 120) {
		return q, invalidQueue("the branch is not a plain name")
	}
	var err error
	if q.Teams, err = plainList("teams", q.Teams, 100); err != nil {
		return q, err
	}
	if q.Movers, err = plainList("movers", q.Movers, 50); err != nil {
		return q, err
	}
	d := q.Definition
	if d.Description = strings.TrimSpace(d.Description); !ValidLabel(d.Description, 300) {
		return q, invalidQueue("the description must be plain text of at most 300 characters")
	}
	if d.Columns, err = plainWords("columns", d.Columns, MergeQueueColumnKeys); err != nil {
		return q, err
	}
	if d.Stages, err = plainWords("stages", d.Stages, MergeQueueStageKeys); err != nil {
		return q, err
	}
	if d.StageList, err = cleanStageList(d.StageList); err != nil {
		return q, err
	}
	if d.ReleaseBranch = strings.TrimSpace(d.ReleaseBranch); d.ReleaseBranch != "" && (!strings.Contains(d.ReleaseBranch, "{version}") || !ValidBranchName(strings.ReplaceAll(d.ReleaseBranch, "{version}", "v1.2.3"))) {
		return q, invalidQueue("release_branch is a rule like release/{version}: a branch name with {version} in it")
	}
	d.URLDecisions = keptURLDecisions(d.StageList, d.URLDecisions)
	q.Definition = d
	return q, nil
}

// CheckMergeQueue says whether a queue would be stored as it is, and stores nothing: the same checks CreateMergeQueue and UpdateMergeQueue make (coral-board queues check, task #24849).
func CheckMergeQueue(q MergeQueue) error {
	_, err := q.clean()
	return err
}

// MaxMergeQueues bounds how many queues exist: a queue is something the Operator asked for.
const MaxMergeQueues = 20

// CreateMergeQueue stores a queue and returns it with its id. The caller has checked who may.
func (s *Store) CreateMergeQueue(ctx context.Context, q MergeQueue) (*MergeQueue, error) {
	q, err := q.clean()
	if err != nil {
		return nil, err
	}
	if n, err := s.ListMergeQueues(ctx); err == nil && len(n) >= MaxMergeQueues {
		return nil, invalidQueue("there are already " + strconv.Itoa(MaxMergeQueues) + " queues")
	}
	teams, _ := json.Marshal(q.Teams)
	movers, _ := json.Marshal(q.Movers)
	def, err := json.Marshal(q.Definition)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(timefmt.Layout)
	res, err := s.db.ExecContext(ctx, `INSERT INTO merge_queues (name, repo, branch, teams, movers, definition, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
		q.Name, q.Repo, q.Branch, string(teams), string(movers), string(def), q.CreatedBy, now, now)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GetMergeQueue(ctx, id)
}

// MergeQueuePatch is an edit: a nil field is left as it is. A words map changes those keys only; an empty word clears that key back to its default.
type MergeQueuePatch struct {
	Name, Repo, Branch, Description *string
	Teams, Movers                   *[]string
	Columns, Stages                 map[string]string
	StageList                       *[]MergeStage // nil leaves it; an empty list goes back to the default template
	ReleaseBranch                   *string       // nil leaves it; "" clears the rule
	MatchTrailer                    *bool
}

// UpdateMergeQueue edits queue id and returns it; (nil, nil) when there is no such queue. The caller has checked who may.
func (s *Store) UpdateMergeQueue(ctx context.Context, id int64, p MergeQueuePatch) (*MergeQueue, error) {
	cur, err := s.stored(ctx, id)
	if err != nil || cur == nil {
		return nil, err
	}
	q := *cur
	if p.Name != nil {
		q.Name = *p.Name
	}
	if p.Repo != nil {
		q.Repo = *p.Repo
	}
	if p.Branch != nil {
		q.Branch = *p.Branch
	}
	if p.Description != nil {
		q.Definition.Description = *p.Description
	}
	if p.Teams != nil {
		q.Teams = *p.Teams
	}
	if p.Movers != nil {
		q.Movers = *p.Movers
	}
	merge := func(dst, in map[string]string) map[string]string {
		if dst == nil {
			dst = map[string]string{}
		}
		for k, v := range in {
			if strings.TrimSpace(v) == "" {
				delete(dst, k)
				continue
			}
			dst[k] = v
		}
		return dst
	}
	if p.StageList != nil {
		q.Definition.StageList = *p.StageList
	}
	if p.ReleaseBranch != nil {
		q.Definition.ReleaseBranch = *p.ReleaseBranch
	}
	if p.MatchTrailer != nil {
		q.Definition.MatchTrailer = *p.MatchTrailer
	}
	q.Definition.Columns = merge(q.Definition.Columns, p.Columns)
	q.Definition.Stages = merge(q.Definition.Stages, p.Stages)
	if q, err = q.clean(); err != nil {
		return nil, err
	}
	teams, _ := json.Marshal(q.Teams)
	movers, _ := json.Marshal(q.Movers)
	def, err := json.Marshal(q.Definition)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE merge_queues SET name=?, repo=?, branch=?, teams=?, movers=?, definition=?, updated_at=? WHERE id=?`,
		q.Name, q.Repo, q.Branch, string(teams), string(movers), string(def), time.Now().UTC().Format(timefmt.Layout), id); err != nil {
		return nil, err
	}
	return s.GetMergeQueue(ctx, id)
}

// stored is queue id with only the words it stores (no defaults filled in), or (nil, nil).
func (s *Store) stored(ctx context.Context, id int64) (*MergeQueue, error) {
	qs, err := s.mergeQueuesRaw(ctx, `WHERE id = ?`, false, id)
	if err != nil || len(qs) == 0 {
		return nil, err
	}
	return &qs[0], nil
}

// GetMergeQueue is queue id, or (nil, nil) when there is none.
func (s *Store) GetMergeQueue(ctx context.Context, id int64) (*MergeQueue, error) {
	qs, err := s.mergeQueues(ctx, `WHERE id = ?`, id)
	if err != nil || len(qs) == 0 {
		return nil, err
	}
	return &qs[0], nil
}

// ListMergeQueues lists every queue, oldest first.
func (s *Store) ListMergeQueues(ctx context.Context) ([]MergeQueue, error) {
	return s.mergeQueues(ctx, ``)
}

func (s *Store) mergeQueues(ctx context.Context, where string, args ...any) ([]MergeQueue, error) {
	return s.mergeQueuesRaw(ctx, where, true, args...)
}

func (s *Store) mergeQueuesRaw(ctx context.Context, where string, defaults bool, args ...any) ([]MergeQueue, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT id, name, repo, branch, teams, movers, definition, created_by, created_at, updated_at FROM merge_queues `+where+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MergeQueue{}
	for rows.Next() {
		var q MergeQueue
		var teams, movers, def string
		if err := rows.Scan(&q.ID, &q.Name, &q.Repo, &q.Branch, &teams, &movers, &def, &q.CreatedBy, &q.CreatedAt, &q.UpdatedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(teams), &q.Teams); err != nil || q.Teams == nil {
			q.Teams = []string{}
		}
		if err := json.Unmarshal([]byte(movers), &q.Movers); err != nil || q.Movers == nil {
			q.Movers = []string{}
		}
		q.Definition = MergeQueueDefinition{Columns: map[string]string{}, Stages: map[string]string{}}
		if defaults {
			q.Definition = DefaultMergeQueueDefinition()
		}
		var d MergeQueueDefinition
		if json.Unmarshal([]byte(def), &d) == nil { // the stored words replace the defaults one by one: a queue that names only its stages keeps the default columns
			q.Definition.Description = d.Description
			for k, v := range d.Columns {
				q.Definition.Columns[k] = v
			}
			for k, v := range d.Stages {
				q.Definition.Stages[k] = v
			}
			q.Definition.StageList = d.StageList
			q.Definition.ReleaseBranch, q.Definition.MatchTrailer = d.ReleaseBranch, d.MatchTrailer
			q.Definition.Markers = d.Markers
			q.Definition.URLDecisions = d.URLDecisions
		}
		out = append(out, q)
	}
	return out, rows.Err()
}
