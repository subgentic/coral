package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jmoiron/sqlx"
)

var ErrPresetExists = errors.New("workflow preset already exists")
var presetIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)

type WorkflowPreset struct {
	ID                  string `json:"id" db:"id"`
	Name                string `json:"name" db:"name"`
	Description         string `json:"description"` // one line for the picker: what the mode means; built-ins only, a team's own presets have none
	Builtin             bool   `json:"builtin"`
	DefaultInstructions string `json:"default_instructions"`
	Instructions        string `json:"instructions" db:"instructions"`
	Overridden          bool   `json:"overridden"`
	// Author is who wrote the stored text (task #29462): "collab:<id>" for a server collaborator, empty for the owner, a built-in's default and any preset saved before this field (never migrated).
	Author string `json:"author,omitempty" db:"author"`
}

// presetAuthor is the author a preset write stores: the collaborator's name when the context carries one (WithStoredActor), else empty, the owner's.
func presetAuthor(ctx context.Context) string {
	if v, _ := ctx.Value(storedActorKey{}).(string); strings.HasPrefix(v, "collab:") {
		return v
	}
	return ""
}

// ensurePresetAuthor adds board_workflow_presets.author; rows from before it stay empty, the owner's.
func (s *Store) ensurePresetAuthor(ctx context.Context) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM pragma_table_info('board_workflow_presets') WHERE name = 'author'`); err != nil {
		return err
	}
	if n == 0 {
		_, err := s.db.ExecContext(ctx, `ALTER TABLE board_workflow_presets ADD COLUMN author TEXT NOT NULL DEFAULT ''`)
		return err
	}
	return nil
}

// taskQueueInstructions is the Task queue mode's guidance: how work moves through the queue and its reviews. It names no repository, folder, person or date, so it reads the same on any team.
const taskQueueInstructions = "Work from the task queue. Claim a task with coral-board task claim <id> before you start, work only on tasks you have claimed, and ask the orchestrator for a task rather than starting work that has none. " +
	"Before you hand work in, run the tests that cover what you changed and say which ones you ran. Hand it in with coral-board task submit-review <id> --reason \"what changed and what you ran\", then take your next task: do not wait for the review. Coral posts the \"in review\" line itself, so do not also post a ready message. " +
	"Reviewers claim their review task and answer with coral-board task approve <id> or coral-board task reject <id> --note \"why\". A review is a verdict on the named change, never a rewrite of it, and it cites only tests that were run and reviews that were posted. A rejected task returns to its author with the note: fix it and submit it again. " +
	"Post short updates: a one-line summary first, then numbered points, naming people with @Name; put long content (reports, logs, diffs) in an artifact (coral-agent artifact upload) and link it. If you are blocked, say what you need and from whom on the board. " +
	"Do not repeat a run \"to be sure\": note a flaky result that is unrelated to your change and move on."

func builtinWorkflowPresets() []WorkflowPreset {
	return []WorkflowPreset{
		{ID: "none", Name: "None", Description: "Agents get no extra guidance on where or how to work.", Builtin: true},
		{ID: "shared_checkout", Name: "Shared checkout", Description: "Everyone works in one checkout; agents coordinate who edits which files.", Builtin: true, Instructions: "In the shared checkout, coordinate file ownership, preserve teammates' changes, and commit only your task's work."},
		{ID: "worktrees", Name: "Worktrees", Description: "Each agent works in its own Git worktree and branch from the agreed base.", Builtin: true, Instructions: "Use an isolated Git worktree and branch from the agreed base; reuse your task's checkout if available. Leave teammates' checkouts untouched and publish the exact commit."},
		{ID: "merge_queue", Name: "Merge queue", Description: "Agents hand in patches for review; one role lands them with coral-board queue.", Builtin: true, Instructions: "Work in an isolated Git worktree from the agreed base. When your change is ready, attach it to your task as a patch with: coral-board task submit-review <id> --artifacts manifest.json. The manifest has one row of kind patch with its uri, its digest and the base commit it applies to. Answer review findings by attaching the next revision with coral-board task attach <id> --artifacts manifest.json, not by posting patch ids. Reviewers approve the exact digest. Do not land or push to the target branch yourself: whoever lands (the orchestrator, or the role this team names) reads coral-board queue, applies what it lists, and records it with coral-board task mark-landed. A patch that cannot be applied comes back to you with coral-board task send-back and a note."},
		{ID: "task_queue", Name: "Task queue", Description: "Agents work one claimed task at a time, hand it in for review, and take the next.", Builtin: true, Instructions: taskQueueInstructions}}
}
func builtinWorkflowPreset(id string) (WorkflowPreset, bool) {
	for _, p := range builtinWorkflowPresets() {
		if p.ID == id {
			p.DefaultInstructions = p.Instructions
			return p, true
		}
	}
	return WorkflowPreset{}, false
}
func loadWorkflowPreset(ctx context.Context, db sqlx.QueryerContext, project, id string) (WorkflowPreset, error) {
	if id == "" {
		id = "none"
	}
	p, builtin := builtinWorkflowPreset(id)
	var row struct {
		ID           string `db:"id"`
		Name         string `db:"name"`
		Instructions string `db:"instructions"`
		Author       string `db:"author"`
	}
	err := sqlx.GetContext(ctx, db, &row, "SELECT id,name,instructions,author FROM board_workflow_presets WHERE board_id=? AND id=?", project, id)
	if err == sql.ErrNoRows && builtin {
		return p, nil
	}
	if err != nil {
		if err == sql.ErrNoRows {
			return p, fmt.Errorf("unknown workflow preset %q", id)
		}
		return p, err
	}
	if !builtin {
		p.ID = row.ID
		p.Name = row.Name
	} else {
		p.Overridden = true
	}
	p.Instructions = row.Instructions
	p.Author = row.Author
	return p, nil
}
func (s *Store) ListWorkflowPresets(ctx context.Context, project string) ([]WorkflowPreset, error) {
	result := []WorkflowPreset{}
	for _, p := range builtinWorkflowPresets() {
		v, err := loadWorkflowPreset(ctx, s.db, project, p.ID)
		if err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	var rows []struct {
		ID           string `db:"id"`
		Name         string `db:"name"`
		Instructions string `db:"instructions"`
		Author       string `db:"author"`
	}
	if err := s.reader().SelectContext(ctx, &rows, "SELECT id,name,instructions,author FROM board_workflow_presets WHERE board_id=? ORDER BY id", project); err != nil {
		return nil, err
	}
	for _, row := range rows {
		if _, builtin := builtinWorkflowPreset(row.ID); !builtin {
			result = append(result, WorkflowPreset{ID: row.ID, Name: row.Name, Instructions: row.Instructions, Author: row.Author})
		}
	}
	return result, nil
}
func (s *Store) SaveWorkflowPreset(ctx context.Context, project, id, name, instructions string, create bool) (WorkflowPreset, error) {
	if !presetIDPattern.MatchString(id) {
		return WorkflowPreset{}, fmt.Errorf("preset id must be a lowercase slug of 1–64 characters, starting with a letter")
	}
	name = strings.TrimSpace(name)
	instructions = strings.TrimSpace(instructions)
	builtin, isBuiltin := builtinWorkflowPreset(id)
	if isBuiltin {
		if create {
			return WorkflowPreset{}, ErrPresetExists
		}
		name = builtin.Name
	}
	if len(name) == 0 || len(name) > 80 || len(instructions) > 4096 {
		return WorkflowPreset{}, fmt.Errorf("name must be 1–80 bytes and instructions at most 4096 UTF-8 bytes")
	}
	if create {
		res, err := s.db.ExecContext(ctx, "INSERT INTO board_workflow_presets(board_id,id,name,instructions,author) VALUES(?,?,?,?,?) ON CONFLICT(board_id,id) DO NOTHING", project, id, name, instructions, presetAuthor(ctx))
		if err != nil {
			return WorkflowPreset{}, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return WorkflowPreset{}, err
		}
		if n == 0 {
			return WorkflowPreset{}, ErrPresetExists
		}
	} else if isBuiltin {
		if _, err := s.db.ExecContext(ctx, "INSERT INTO board_workflow_presets(board_id,id,name,instructions,author) VALUES(?,?,?,?,?) ON CONFLICT(board_id,id) DO UPDATE SET instructions=excluded.instructions,author=excluded.author", project, id, name, instructions, presetAuthor(ctx)); err != nil {
			return WorkflowPreset{}, err
		}
	} else {
		res, err := s.db.ExecContext(ctx, "UPDATE board_workflow_presets SET name=?,instructions=?,author=? WHERE board_id=? AND id=?", name, instructions, presetAuthor(ctx), project, id)
		if err != nil {
			return WorkflowPreset{}, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return WorkflowPreset{}, err
		}
		if n == 0 {
			return WorkflowPreset{}, fmt.Errorf("unknown workflow preset %q", id)
		}
	}
	return loadWorkflowPreset(ctx, s.db, project, id)
}
func (s *Store) ResetWorkflowPreset(ctx context.Context, project, id string) (WorkflowPreset, error) {
	p, ok := builtinWorkflowPreset(id)
	if !ok {
		return p, fmt.Errorf("only built-in presets can be reset")
	}
	_, err := s.db.ExecContext(ctx, "DELETE FROM board_workflow_presets WHERE board_id=? AND id=?", project, id)
	return p, err
}
