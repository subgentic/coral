package routes

import (
	"context"
	"fmt"
	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

// TaskHistory exposes only versions of the task on this board.
func (h *BoardHandler) TaskHistory(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	rows, err := h.bs.TaskHistory(r.Context(), urlParam(r, "project"), id)
	if err != nil {
		errNotFound(w, "task not found")
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

// TaskSteps is a task's history, oldest first (#25366): each step with its actor's name and, for a person, their opaque key (never a name: the dashboard looks the key up in /api/people).
func (h *BoardHandler) TaskSteps(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	rows, err := h.bs.TaskSteps(r.Context(), urlParam(r, "project"), id)
	if err != nil {
		errNotFound(w, "task not found")
		return
	}
	writeJSON(w, http.StatusOK, rows)
}
func (h *BoardHandler) requireTaskTextEditor(w http.ResponseWriter, r *http.Request, project string, t *board.Task, actor string) bool {
	if actor == "" {
		errBadRequest(w, "subscriber_id required")
		return false
	}
	if callerActor(r).IsOperator() {
		return true
	}
	if actor == "Operator" {
		return h.requireTaskPlanner(w, r, project, actor)
	}
	if h.isTaskPlanner(r.Context(), project, actor) {
		return true
	}
	errForbidden(w, "only Operator or an active registered orchestrator may change its title or priority, or restore task text")
	return false
}
func (h *BoardHandler) announceTaskTextEdit(ctx context.Context, project, editor string, before, task *board.Task) {
	rows, err := h.bs.TaskHistory(ctx, project, task.ID)
	if err != nil || len(rows) == 0 {
		return
	}
	var v *board.TaskVersion
	for i := range rows {
		if rows[i].Version == task.Version {
			v = &rows[i]
			break
		}
	}
	if v == nil {
		return
	} // a delayed announcement must describe its own version, never a newer edit
	keys := make([]string, 0, len(v.Changes))
	for k := range v.Changes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := []string{}
	for _, k := range keys {
		d := v.Changes[k]
		parts = append(parts, fmt.Sprintf("%s %q → %q", k, d.Before, d.After))
	}
	// Bounded diffs keep a long body/title from exceeding a board message limit.
	diff := h.noticeText(ctx, project, strings.Join(parts, "; "))
	if len([]rune(diff)) > 3000 {
		diff = string([]rune(diff)[:3000]) + "… (full diff: task history)"
	}
	targets := map[string]bool{}
	if who := taskAssignee(task); who != "" {
		targets[who] = true
	}
	{
		if task.Workflow.OriginalAuthor != "" {
			targets[task.Workflow.OriginalAuthor] = true
		}
		n := len(task.Workflow.ReviewRounds)
		if task.Status == "review_pending" && n > 0 {
			for _, me := range task.Workflow.ReviewRounds[n-1].Reviewers {
				targets[me.Reviewer] = true
			}
		}
	}
	mentions := []string{}
	for who := range targets {
		mentions = append(mentions, "@"+who)
	}
	sort.Strings(mentions)
	h.postNotice(ctx, project, fmt.Sprintf("%s Task #%d edited to v%d by %s: %s. Read coral-board task detail %d; older-version approvals do not complete this task.", strings.Join(mentions, " "), task.ID, v.Version, h.noticeText(ctx, project, editor), diff, task.ID))
}
func (h *BoardHandler) taskVersionRead(w http.ResponseWriter, r *http.Request, id int64) bool {
	raw := r.URL.Query().Get("version")
	if raw == "" {
		return false
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		errBadRequest(w, "version must be positive")
		return true
	}
	rows, err := h.bs.TaskHistory(r.Context(), urlParam(r, "project"), id)
	if err == nil {
		for _, v := range rows {
			if v.Version == n {
				writeJSON(w, http.StatusOK, v)
				return true
			}
		}
	}
	errNotFound(w, "task version not found")
	return true
}

// noticeText is text a task notice quotes (a title, a diff, an editor's name, a list of blockers) made unable to mention anyone on the board (#9231): cleaned of terminal control, then
// board.DefuseMentions, which breaks the "@name" and broadcast forms and the "Name:", "Name —" and "Name—" forms the board's mention matching also takes (the old "@" to "(at)" left the last three).
// Task text is quoted data, not an invitation to notify the members it names.
func (h *BoardHandler) noticeText(ctx context.Context, project, text string) string {
	return board.DefuseMentions(clitext.Clean(text), h.bs.BoardMentionNames(ctx, project))
}

// postNotice posts a task notice as Coral Task Queue (or, with from, as another reserved sender of Coral's own). Everything quoted in it went through noticeText: it is stored as given, because cleaning it again would remove the zero-width spaces that
// defuse it (the live @mentions of the people the notice is for are written by the caller from names it knows).
func (h *BoardHandler) postNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error) {
	sender := "Coral Task Queue"
	if len(from) > 0 && from[0] != "" { // a notice with its own reserved sender (the Chief's decision notice, #12171): still posted here, the one place that posts defused text (the notice census)
		sender = from[0]
	}
	return h.bs.PostSystemDefusedMessage(ctx, project, sender, content, nil)
}

// NoticeText and PostNotice are noticeText and postNotice for the health monitor, which posts a limit notice that quotes a task title (#21018).
func (h *BoardHandler) NoticeText(ctx context.Context, project, text string) string {
	return h.noticeText(ctx, project, text)
}
func (h *BoardHandler) PostNotice(ctx context.Context, project, sender, text string) (*board.Message, error) {
	return h.postNotice(ctx, project, text, sender)
}

// postWakingNotice is postNotice for a notice that asks the agents it names to act now: a review reopened for a new round, a review assigned. An agent parked in `coral-board wait` is inside a tool call with no end, so the line the
// notifier types is not read until the wait ends, and a reviewer sat 80 minutes with two resubmissions naming it (#19910). The notice ends the wait of each agent it tags, as an agent's own post that names it does. Every other notice
// leaves a wait alone: a `wait --task` or `--commit` is for something else, and an edit, a release or a goal notice that happens to tag its agent is no reason to cut it short (#19914).
func (h *BoardHandler) postWakingNotice(ctx context.Context, project, content string, from ...string) {
	h.postNotice(ctx, project, content, from...)
	sender := "Coral Task Queue"
	if len(from) > 0 && from[0] != "" {
		sender = from[0]
	}
	h.goBG(func() { h.resolveMessageWaits(project, sender, content) })
}

// quoteNotice puts text already made by noticeText in double quotes, escaping a backslash and a quote as %q does but leaving every other character as it is: %q would write the zero-width
// spaces that defuse a mention as the six characters \u200b.
func quoteNotice(text string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(text) + `"`
}
