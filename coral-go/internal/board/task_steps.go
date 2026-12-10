package board

import (
	"context"
	"database/sql"
	"errors"
	"github.com/subgentic/coral/internal/timefmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// A task's steps (task #25366, slice (b) of who-sent-what): what happened to a task and when, one row per step: created, assigned, claimed, sent for review, approved, rejected, sent back, reopened, completed,
// cancelled. Before this a task kept only its text versions and its review rounds, so its history could not say who assigned it or when it was finished. The table keeps the step and its actor's name only;
// WHO it was, when the actor is a person, is the one who-did-it store's (record_actors, kind ActorTaskStep, Detail the step's id), written through noteActor in the same transaction. Additive: a task made before
// this has no rows, and its history is rebuilt from what it kept (TaskSteps).

// The step kinds.
const (
	StepCreated   = "created"
	StepEdited    = "edited"    // a text edit, read from task_versions (never written here); Detail: the fields it changed; Note: the new priority when only that changed
	StepAssigned  = "assigned"  // Detail: the new assignee ("" for unassigned)
	StepClaimed   = "claimed"   // the actor took it
	StepSubmitted = "submitted" // sent for review; Detail: the commit named, when there is one
	StepApproved  = "approved"  // a reviewer's approval; Note: what they said
	StepRejected  = "rejected"  // a reviewer's rejection; Note: what they said
	StepSentBack  = "sent_back" // returned to its author from review (the size guard); Note: why
	StepReopened  = "reopened"  // an approved or finished task returned to its author; Note: why
	StepCompleted = "completed"
	StepCancelled = "cancelled"
)

// ActorTaskStep is the who-did-it kind of a task step: Ref the task id, Detail the step's id.
const ActorTaskStep = "task_step"

// stepNoteMax: a step keeps the start of its note, enough for a line in the history; the full text stays where it was written (the round, the completion message).
const stepNoteMax = 280

// TaskStep is one step of a task's history. Person is the opaque key of the person who took it (PersonKey, PersonLocal), "" for an agent, Coral, or a step from before people were kept.
type TaskStep struct {
	ID     int64  `json:"id,omitempty"`
	Kind   string `json:"kind"`
	Actor  string `json:"actor,omitempty"`
	Detail string `json:"detail,omitempty"`
	Note   string `json:"note,omitempty"`
	At     string `json:"at"`
	Person string `json:"person,omitempty"`
}

func (s *Store) ensureTaskStepsSchema(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS task_steps (
		id       INTEGER PRIMARY KEY AUTOINCREMENT,
		board_id TEXT NOT NULL,
		task_id  INTEGER NOT NULL,
		kind     TEXT NOT NULL,
		actor    TEXT NOT NULL DEFAULT '',
		detail   TEXT NOT NULL DEFAULT '',
		note     TEXT NOT NULL DEFAULT '',
		at       TEXT NOT NULL
	)`); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_task_steps_task ON task_steps(board_id, task_id, id)`)
	return err
}

// stepExec is what a step is written through: a transaction of the change it records, or the store's database.
type stepExec interface {
	actorExec
}

func clipNote(note string) string {
	note = strings.TrimSpace(note)
	if len(note) <= stepNoteMax {
		return note
	}
	cut := stepNoteMax
	for cut > 0 && !utf8Start(note[cut]) {
		cut--
	}
	return strings.TrimSpace(note[:cut]) + "…"
}

func utf8Start(b byte) bool { return b&0xC0 != 0x80 }

// noteStep records one step of a task and, when its actor is a person, who (noteActor). A failure is returned so the change it belongs to is rolled back with it: a step never says something that did not happen.
func noteStep(ctx context.Context, ex stepExec, boardID string, taskID int64, kind, actor, detail, note string) error {
	res, err := ex.ExecContext(ctx, `INSERT INTO task_steps (board_id, task_id, kind, actor, detail, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		boardID, taskID, kind, strings.TrimSpace(actor), detail, clipNote(note), time.Now().UTC().Format(timefmt.Layout))
	if err != nil {
		return err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return err
	}
	return noteActor(ctx, ex, boardID, ActorTaskStep, strconv.FormatInt(taskID, 10), strconv.FormatInt(id, 10), actor)
}

// noteEditStep keeps a text edit's place among the steps: kind edited, Detail the version. It writes no who-did-it row of its own: the version's ActorTaskEdit record says who (one store, one row per record).
// The first version is the task's creation, which has its own step.
func noteEditStep(ctx context.Context, ex stepExec, boardID string, taskID int64, version int, editor string) error {
	if version <= 1 {
		return nil
	}
	_, err := ex.ExecContext(ctx, `INSERT INTO task_steps (board_id, task_id, kind, actor, detail, note, at) VALUES (?, ?, ?, ?, ?, '', ?)`,
		boardID, taskID, StepEdited, strings.TrimSpace(editor), strconv.Itoa(version), time.Now().UTC().Format(timefmt.Layout))
	return err
}

// TaskSteps is a task's history, oldest first. A task made before steps were kept gets the steps that can be rebuilt from what it kept: its creation, its text edits, its review verdicts and its end, each marked
// with no id. A kept step is never doubled by a rebuilt one.
func (s *Store) TaskSteps(ctx context.Context, project string, id int64) ([]TaskStep, error) {
	t, err := s.getTaskByID(ctx, project, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && t == nil) {
		return nil, ErrTaskNotFound
	}
	if err != nil {
		return nil, err
	}
	var kept []TaskStep
	if err := s.reader().SelectContext(ctx, &kept, `SELECT id, kind, actor, detail, note, at FROM task_steps WHERE board_id = ? AND task_id = ? ORDER BY id`, project, id); err != nil {
		return nil, err
	}
	ref := strconv.FormatInt(id, 10)
	if made, aerr := s.ActorsOf(ctx, project, ActorTaskStep, ref); aerr == nil { // an unreadable table leaves the steps without people
		byStep := map[string]string{}
		for _, a := range made {
			byStep[a.Detail] = a.Person
		}
		for i := range kept {
			kept[i].Person = byStep[strconv.FormatInt(kept[i].ID, 10)]
		}
	}
	has := map[string]bool{}
	for _, st := range kept {
		has[st.Kind] = true
	}
	var created, edits, rebuilt []TaskStep
	if !has[StepCreated] {
		c := TaskStep{Kind: StepCreated, Actor: t.CreatedBy, At: t.CreatedAt}
		if made, err := s.ActorsOf(ctx, project, ActorTaskEdit, ref); err == nil {
			for _, a := range made {
				if a.Detail == "1" {
					c.Person = a.Person
				}
			}
		}
		created = append(created, c)
	}
	if versions, err := s.TaskHistory(ctx, project, id); err == nil { // what an edit changed and who made it are the version's: a kept edit step is filled from it, a version with no step (made before steps) becomes one
		byVersion := map[string]TaskVersion{}
		for _, v := range versions {
			byVersion[strconv.Itoa(v.Version)] = v
		}
		fill := func(st *TaskStep, v TaskVersion) {
			st.Detail, st.Person = changedFields(v.Changes), v.Person
			if c, ok := v.Changes["priority"]; ok && len(v.Changes) == 1 {
				st.Note = c.After // "changed the priority to high"
			}
		}
		placed := map[string]bool{}
		for i := range kept {
			if kept[i].Kind != StepEdited {
				continue
			}
			placed[kept[i].Detail] = true
			if v, ok := byVersion[kept[i].Detail]; ok {
				fill(&kept[i], v)
			}
		}
		for _, v := range versions {
			if v.Version <= 1 || len(v.Changes) == 0 || placed[strconv.Itoa(v.Version)] {
				continue
			}
			st := TaskStep{Kind: StepEdited, Actor: v.Editor, At: v.CreatedAt}
			fill(&st, v)
			edits = append(edits, st)
		}
	}
	if len(kept) == 0 { // the rest is rebuilt only for a task that has no kept step at all: one made before them
		if w, err := loadWorkflow(ctx, s.reader(), id); err == nil {
			for _, r := range w.ReviewRounds {
				for _, rv := range r.Reviewers {
					switch rv.State {
					case "approved":
						rebuilt = append(rebuilt, TaskStep{Kind: StepApproved, Actor: rv.Reviewer, Note: clipNote(rv.Note), At: rv.At})
					case "rejected":
						rebuilt = append(rebuilt, TaskStep{Kind: StepRejected, Actor: rv.Reviewer, Note: clipNote(rv.Note), At: rv.At})
					}
				}
			}
		}
		if t.CompletedAt != nil && *t.CompletedAt != "" {
			kind := StepCompleted
			if t.Status == "skipped" {
				kind = StepCancelled
			}
			by := ""
			if t.CompletedBy != nil {
				by = *t.CompletedBy
			}
			rebuilt = append(rebuilt, TaskStep{Kind: kind, Actor: by, At: *t.CompletedAt})
		}
	}
	// Ordered by the second each happened in (a text version keeps whole seconds, a step finer): within one second the order above holds, creation first, the kept steps in the order they were written.
	out := append(append(append(created, kept...), edits...), rebuilt...)
	sort.SliceStable(out, func(i, j int) bool { return stepTime(out[i].At).Before(stepTime(out[j].At)) })
	return out, nil
}

func stepTime(at string) time.Time {
	for _, f := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02T15:04:05"} {
		if t, err := time.Parse(f, at); err == nil {
			return t.Truncate(time.Second)
		}
	}
	return time.Time{}
}

// changedFields names the fields a text edit changed, in a fixed order: "priority", "title,body".
func changedFields(changes map[string]TaskTextChange) string {
	var out []string
	for _, f := range []string{"title", "body", "priority", "instructions"} {
		if _, ok := changes[f]; ok {
			out = append(out, f)
		}
	}
	return strings.Join(out, ",")
}
