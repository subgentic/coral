package board

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// A merge queue is a Coral-wide definition (task #24505, goal #378), not a team's: it watches one repository and branch, takes the approved changes of the teams that work in that repository (or a chosen list of
// them), and carries the words its view shows. None exists until the Operator asks for one. This file is the stored definition and its reads; who may create or edit one is the handler's rule (#24505).

// MergeQueueDefinition is the words of a queue: plain labels only, never markup.
type MergeQueueDefinition struct {
	Description string            `json:"description"`
	Columns     map[string]string `json:"columns"` // task, change, stage
	Stages      map[string]string `json:"stages"`  // waiting, landed, released, unknown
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
	Definition MergeQueueDefinition `json:"definition"`
	CreatedBy  string               `json:"created_by"`
	CreatedAt  string               `json:"created_at"`
	UpdatedAt  string               `json:"updated_at"`
}

func (s *Store) initMergeQueues(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS merge_queues (
		id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '',
		teams TEXT NOT NULL DEFAULT '[]', definition TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
	return err
}

// CreateMergeQueue stores a queue and returns it with its id. The caller has checked who may.
func (s *Store) CreateMergeQueue(ctx context.Context, q MergeQueue) (*MergeQueue, error) {
	q.Name, q.Repo, q.Branch = strings.TrimSpace(q.Name), strings.TrimSpace(q.Repo), strings.TrimSpace(q.Branch)
	if !ValidLabel(q.Name, 80) || q.Name == "" {
		return nil, errors.New("a queue needs a plain name of at most 80 characters")
	}
	if q.Repo == "" {
		return nil, errors.New("a queue needs the repository folder it watches")
	}
	if q.Branch != "" && !ValidLabel(q.Branch, 120) {
		return nil, errors.New("the branch is not a plain name")
	}
	teams, err := json.Marshal(append([]string{}, q.Teams...))
	if err != nil {
		return nil, err
	}
	def, err := json.Marshal(q.Definition)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, `INSERT INTO merge_queues (name, repo, branch, teams, definition, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
		q.Name, q.Repo, q.Branch, string(teams), string(def), q.CreatedBy, now, now)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GetMergeQueue(ctx, id)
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
	rows, err := s.reader().QueryxContext(ctx, `SELECT id, name, repo, branch, teams, definition, created_by, created_at, updated_at FROM merge_queues `+where+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MergeQueue{}
	for rows.Next() {
		var q MergeQueue
		var teams, def string
		if err := rows.Scan(&q.ID, &q.Name, &q.Repo, &q.Branch, &teams, &def, &q.CreatedBy, &q.CreatedAt, &q.UpdatedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(teams), &q.Teams); err != nil || q.Teams == nil {
			q.Teams = []string{}
		}
		q.Definition = DefaultMergeQueueDefinition()
		var d MergeQueueDefinition
		if json.Unmarshal([]byte(def), &d) == nil { // the stored words replace the defaults one by one: a queue that names only its stages keeps the default columns
			q.Definition.Description = d.Description
			for k, v := range d.Columns {
				q.Definition.Columns[k] = v
			}
			for k, v := range d.Stages {
				q.Definition.Stages[k] = v
			}
		}
		out = append(out, q)
	}
	return out, rows.Err()
}
