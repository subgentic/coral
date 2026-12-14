package routes

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
)

// The review.required team setting (task #26306, the Operator's ask): with it on, `task complete` of a task whose result names commits or patches is refused and the author is told to use `task submit-review`, so code is not
// closed without a review. Off by default. A review task, a task with no code in its result, a failed outcome and a cancellation are not touched. The Operator or an Orchestrator may complete anyway with --skip-review "why":
// the reason is added to the completion note, like --skip-test-rules; a worker's --skip-review is refused.

// resultNamesCode says whether a completion's result offers code: a commit artifact or a SHA in a revision, a patch or diff file, or a SHA or a patch link in the message. what is a fixed phrase, never the agent's text.
func resultNamesCode(message string, artifacts []board.TaskArtifact) (what string, ok bool) {
	for _, a := range artifacts {
		name := strings.ToLower(a.Name + " " + a.URI)
		switch {
		case strings.EqualFold(a.Kind, "commit"):
			return "a commit", true
		case a.Revision != "" && shaOnlyRe(a.Revision):
			return "a commit", true
		case strings.HasSuffix(strings.TrimSpace(strings.ToLower(a.Name)), ".patch") || strings.HasSuffix(strings.TrimSpace(strings.ToLower(a.Name)), ".diff") || strings.Contains(name, ".patch ") || strings.Contains(strings.ToLower(a.MediaType), "diff") || strings.Contains(strings.ToLower(a.MediaType), "patch"):
			return "a patch", true
		}
	}
	return background.CommitMention(message)
}

// shaOnlyRe is a full or short commit id: 7 to 40 hex characters and nothing else.
func shaOnlyRe(s string) bool {
	if len(s) < 7 || len(s) > 40 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F') {
			return false
		}
	}
	return true
}

// reviewRequiredGate decides a completion under review.required. It answers the message to store (the skip reason added when a manager skipped) and whether the completion may go on; a refusal is already written.
func (h *BoardHandler) reviewRequiredGate(w http.ResponseWriter, ctx context.Context, project string, taskID int64, actor string, message *string, outcome string, artifacts []board.TaskArtifact, skipReason string, person bool) (*string, bool) {
	skipReason = strings.TrimSpace(skipReason)
	if skipReason != "" && !h.isTaskPlanner(ctx, project, actor) { // a worker cannot say it, whether or not the rule is on
		errForbidden(w, "only the Operator or an Orchestrator may complete with --skip-review")
		return nil, false
	}
	if !h.bs.GetHealthSettings(ctx, project).Review.Required || (outcome != "" && outcome != "success") {
		return message, true
	}
	if task, err := h.bs.GetTask(ctx, project, taskID); err == nil && task != nil && task.Workflow.ReviewOf != 0 {
		return message, true // a review task is itself the review
	}
	text := ""
	if message != nil {
		text = *message
	}
	what, code := resultNamesCode(text, artifacts)
	if !code || (person && skipReason == "") {
		return message, true // no code; or the Operator at the dashboard, who is the one the rule is set for
	}
	if skipReason != "" {
		noted := strings.TrimRight(text, "\n")
		if noted != "" {
			noted += "\n"
		}
		noted += "Review skipped by " + actor + ": " + skipReason
		return &noted, true
	}
	writeError(w, http.StatusConflict, "review_required", "this team requires a review before code is closed, and the result names "+what+": use `coral-board task submit-review "+strconv.FormatInt(taskID, 10)+" --head <sha> ...` instead of `task complete`. The Operator or an Orchestrator can complete it anyway with --skip-review \"why\".")
	return nil, false
}
