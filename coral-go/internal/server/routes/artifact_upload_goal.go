package routes

import (
	"context"
	"net/http"
	"strconv"
	"strings"
)

// uploadGoalFor is the goal an agent's upload is tied to (task #22824), 0 for none, or the plain-words reason it is refused.
//  1. --goal N (any upload): that goal of the uploader's own board. A goal that is not on the board is refused, so the number is never a claim about another team.
//  2. No --goal, and the upload's task has a goal (or the file is for a task that sets one): nothing here, the task's goal already groups the file.
//  3. No --goal and no goal-bearing task: the one active goal the agent drives. None or several: 0, never a guess. Nothing is refused for lacking a goal.
//
// The reads fail open: a store that cannot answer leaves the file as it was, with no goal.
func (h *SessionsHandler) uploadGoalFor(ctx context.Context, r *http.Request, taskID int64) (goalID int64, refused string) {
	owner, ok := VerifiedSession(ctx)
	if !ok || owner == nil || h.bs == nil {
		return 0, ""
	}
	sub, err := h.bs.GetSubscriptionBySessionName(ctx, owner.SessionName)
	if err != nil || sub == nil {
		return 0, ""
	}
	if asked := strings.TrimPrefix(strings.TrimSpace(r.URL.Query().Get("goal")), "#"); asked != "" {
		id, perr := strconv.ParseInt(asked, 10, 64)
		if perr != nil || id <= 0 {
			return 0, "--goal needs a goal number"
		}
		if g, gerr := h.bs.GetGoal(ctx, sub.Project, id); gerr != nil || g == nil {
			return 0, "--goal " + asked + ": that goal is not on this board"
		}
		return id, ""
	}
	if taskID > 0 {
		if goals, gerr := h.bs.TaskGoals(ctx, sub.Project, []int64{taskID}); gerr != nil || goals[taskID].ID > 0 {
			return 0, "" // the task's own goal groups the file (or the read failed: no guess)
		}
	}
	driven, derr := h.bs.ActiveGoalsDrivenBy(ctx, sub.Project, sub.SubscriberID)
	if derr != nil || len(driven) != 1 {
		return 0, ""
	}
	return driven[0], ""
}
