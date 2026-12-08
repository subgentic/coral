package routes

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/playbook"
)

// A team's workflow steps (task #25149, design #25133 section 7):
//
//	GET  /api/board/{project}/playbook/steps                       -> {"open": bool, "level": "...", "steps": [{"n": 1, "step": "{ on: ..., ... }"}]}
//	POST /api/board/{project}/playbook/steps {op: "add"|"remove", step, at, subscriber_id}   -> the same, after the change
//
// The Operator may always edit; an active registered Orchestrator of the team may only when the playbook is open (workflow_open: true, the default for a playbook in Coral's own folder; a file in a repository is
// locked unless it says so). The change is for this team alone: the playbook file and every other team are untouched. It applies from the next move of a task, is posted to the team's board, and is read again whole
// by the playbook parser, so a step that does not parse changes nothing.

var stepsEditMu sync.Mutex // one edit at a time: the stored steps are read, changed and written back

var stepsWords = plannerWords{
	counter:      "playbook-steps",
	operatorOnly: "only the Operator or an active registered orchestrator may change a team's workflow steps",
	notPlanner:   "only the Operator or this team's Orchestrator may change its workflow steps",
}

func stepsReply(tw *board.TeamWorkflow, notes []string) (map[string]any, error) {
	texts, err := playbook.StepTexts(tw.Rules.Workflow)
	if err != nil {
		return nil, err
	}
	steps := make([]map[string]any, 0, len(texts))
	for i, t := range texts {
		steps = append(steps, map[string]any{"n": i + 1, "step": t})
	}
	out := map[string]any{"open": tw.Rules.WorkflowOpen, "level": tw.Rules.Level, "steps": steps}
	if len(notes) > 0 {
		out["notes"] = notes
	}
	return out, nil
}

// ListPlaybookSteps answers GET .../playbook/steps.
func (h *BoardHandler) ListPlaybookSteps(w http.ResponseWriter, r *http.Request) {
	tw, err := h.bs.TeamWorkflow(r.Context(), urlParam(r, "project"))
	if errors.Is(err, board.ErrNoTeamWorkflow) {
		errNotFound(w, err.Error())
		return
	} else if err != nil {
		errInternalServer(w, "could not read the team's steps")
		return
	}
	out, err := stepsReply(tw, nil)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// EditPlaybookSteps answers POST .../playbook/steps.
func (h *BoardHandler) EditPlaybookSteps(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	project := urlParam(r, "project")
	var body struct {
		Op           string `json:"op"`
		Step         string `json:"step"`
		At           int    `json:"at"`
		SubscriberID string `json:"subscriber_id"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	actor, ok := h.plannerActor(w, r, project, body.SubscriberID, stepsWords)
	if !ok {
		return
	}
	ctx := r.Context()
	if !callerActor(r).IsOperator() { // an agent is the member its own token names, never the name the body claims, and must be this team's Orchestrator
		name, member := callerActor(r).Member()
		if !member || h.bs.RequireTaskReviewer(ctx, project, name) != nil {
			errForbidden(w, stepsWords.notPlanner)
			return
		}
		actor = name
	}
	stepsEditMu.Lock()
	defer stepsEditMu.Unlock()
	tw, err := h.bs.TeamWorkflow(ctx, project)
	if errors.Is(err, board.ErrNoTeamWorkflow) {
		errNotFound(w, err.Error())
		return
	} else if err != nil {
		errInternalServer(w, "could not read the team's steps")
		return
	}
	if !tw.Rules.WorkflowOpen && !callerActor(r).IsOperator() {
		writeError(w, http.StatusForbidden, "workflow_locked", "this team's playbook locks its steps (workflow_open is false): only the Operator can change them")
		return
	}
	step := strings.TrimSpace(clitext.Clean(body.Step))
	before, _ := playbook.StepTexts(tw.Rules.Workflow)
	text, rules, notes, err := playbook.EditWorkflow(tw.Rules.Workflow, body.Op, step, body.At)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	after, _ := playbook.StepTexts(text)
	added := append([]string(nil), tw.Rules.AddedSteps...)
	if body.Op == "remove" {
		gone := before[body.At-1] // EditWorkflow accepted At, so it is in range
		i := slices.Index(added, gone)
		if i < 0 && !callerActor(r).IsOperator() { // an agent removes only what an agent added: the playbook's own steps (the Operator's approval gates) stay
			writeError(w, http.StatusForbidden, "step_locked", "this step is part of the playbook, not added by an Orchestrator: only the Operator can remove it")
			return
		}
		if i >= 0 {
			added = slices.Delete(added, i, i+1)
		}
	} else if i := firstDifference(before, after); i < len(after) {
		if callerActor(r).IsOperator() { // a step the Operator adds is the Operator's: an agent cannot take it down, and a twin an agent added earlier becomes the Operator's too
			if k := slices.Index(added, after[i]); k >= 0 {
				added = slices.Delete(added, k, k+1)
			}
		} else if slices.Contains(before, after[i]) { // a copy of a step already there would let the agent remove the original by its text
			writeError(w, http.StatusConflict, "step_exists", "that step is already in the workflow")
			return
		} else {
			added = append(added, after[i])
		}
	}
	now := boardRules(rules)
	now.Workflow, now.WorkflowOpen, now.AddedSteps = text, tw.Rules.WorkflowOpen, added
	if err := h.bs.SetTeamWorkflow(ctx, tw, now); err != nil {
		if errors.Is(err, board.ErrWorkflowChanged) {
			writeError(w, http.StatusConflict, "changed", err.Error())
			return
		}
		errInternalServer(w, "could not keep the new steps")
		return
	}
	what := fmt.Sprintf("added the step %s", step)
	if body.Op == "remove" {
		what = fmt.Sprintf("removed step %d", body.At)
	}
	names := h.bs.BoardMentionNames(ctx, project)
	h.bs.PostIntakeNote(ctx, project, "[Coral] "+board.DefuseMentions(clitext.Clean(actor), names)+" "+board.DefuseMentions(clitext.Clean(what), names)+" in this team's workflow. It applies from the next move of a task; the playbook file is unchanged.")
	updated := &board.TeamWorkflow{IntakeID: tw.IntakeID, Rules: now}
	out, err := stepsReply(updated, notes)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// firstDifference is the index of the first step that differs, or len(a) when b only adds steps at the end.
func firstDifference(a, b []string) int {
	for i := range a {
		if i >= len(b) || a[i] != b[i] {
			return i
		}
	}
	return len(a)
}
