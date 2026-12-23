package routes

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/safego"
)

// The Operator's answer to an agent's question wakes the asker if it was put to sleep after it asked (#19901): the answer is a board post that tags the asker, and a post never wakes a manual sleeper, so the answer sat
// unread (as the send-back of #19897 did). Only the Operator's own typed answer reaches here (the caller checked), and an archived agent is not woken: it is gone. The wake runs in the background: the answer does not
// wait for the agent's input box.
func (h *BoardHandler) wakeAskerForOperator(project, asker string) {
	if h.operatorWaker == nil || h.bs == nil || asker == "" {
		return
	}
	sub, err := h.bs.GetProjectSubscription(context.Background(), project, asker)
	if err != nil || sub == nil {
		return
	}
	sid := naming.SessionIDFromName(sub.SessionName)
	if sid == "" {
		return
	}
	go func() {
		defer safego.Recover("ask-answer-wake")
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()
		if !h.operatorWaker(ctx, sid) {
			slog.Info("[ask answer] the asker was not woken (it is archived, or could not start)", "board", project, "asker", asker)
		}
	}()
}

// typeAnswerToAsker types the Operator's answer from Needs you into the agent that asked (task #28082), so its chat shows it: until now the
// agent got only the board's "unread messages" nudge. Only the asker's own question is typed, only into its own live session on this team,
// and a failure is logged (the answer is on the board either way).
func (h *BoardHandler) typeAnswerToAsker(project, asker, question, answer string, byCollab bool) {
	if h.terminal == nil || h.bs == nil || asker == "" || strings.EqualFold(asker, board.OperatorName) {
		return
	}
	sub, err := h.bs.GetProjectSubscription(context.Background(), project, asker)
	if err != nil || sub == nil || sub.SessionName == "" {
		return
	}
	text := typedBoardAskAnswer(question, answer)
	if byCollab {
		text = typedBoardAskAnswerByCollaborator(question, answer)
	}
	h.goBG(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := h.sendAutomated(ctx, project, sub.SessionName, text); err != nil {
			slog.Info("[ask answer] the answer was not typed into the asker", "board", project, "asker", asker, "error", err)
		}
	})
}
