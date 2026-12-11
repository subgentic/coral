package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
)

// IntakeCloseout does the close-out of the asks that POST /api/intake started (goal #382, task #24682). A goal's close marks its intake (board.CloseGoalBy), whoever closed it; this worker then does three things
// for each, once each: the summary to Needs you (a question to the Operator about the goal), the signed callback to the callback_url the ask named (tried up to callbackMaxTries times with backoff, the tries kept
// on the intake row so a restart goes on where it was), and the team's sleep by the same path as the Sleep button. Nothing is deleted. The steps are independent: a callback that keeps failing does not hold the
// team awake, and a team that cannot be put to sleep does not hold the summary back.
type IntakeCloseout struct {
	sess   *SessionsHandler
	bs     *board.Store
	sender *callbackSender
	now    func() time.Time
}

// NewIntakeCloseout makes the worker.
func NewIntakeCloseout(sess *SessionsHandler, bs *board.Store) *IntakeCloseout {
	return &IntakeCloseout{sess: sess, bs: bs, sender: newCallbackSender(callbackLoopbackAllowed()), now: time.Now}
}

const intakeCloseoutEvery = 20 * time.Second

// Run does a pass now and then every intakeCloseoutEvery until ctx ends.
func (c *IntakeCloseout) Run(ctx context.Context) {
	t := time.NewTicker(intakeCloseoutEvery)
	defer t.Stop()
	for {
		c.Pass(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Pass does every close-out step that is due.
func (c *IntakeCloseout) Pass(ctx context.Context) {
	now := c.now().UTC()
	due, err := c.bs.PendingCloseouts(ctx, now.UTC().Format(timefmt.Layout))
	if err != nil {
		slog.Warn("[intake] the close-outs could not be listed", "error", err)
		return
	}
	for _, in := range due {
		if ctx.Err() != nil {
			return
		}
		c.closeOut(ctx, in, now)
	}
}

func (c *IntakeCloseout) closeOut(ctx context.Context, in board.Intake, now time.Time) {
	var summary *board.Closeout
	build := func() *board.Closeout {
		if summary == nil {
			s, err := c.bs.BuildCloseout(ctx, in)
			if err != nil {
				slog.Warn("[intake] the summary could not be built", "intake", in.ID, "error", err)
				return nil
			}
			summary = s
		}
		return summary
	}
	if in.NeedsYouAt == "" {
		if ok, err := c.bs.ClaimCloseoutStep(ctx, in.ID, board.StepNeedsYou); err == nil && ok {
			if s := build(); s == nil {
				c.bs.ReleaseCloseoutStep(ctx, in.ID, board.StepNeedsYou)
			} else if _, err := c.bs.PostCloseoutAsk(ctx, in, s); err != nil {
				slog.Warn("[intake] the summary was not put in Needs you", "intake", in.ID, "error", err)
				c.bs.ReleaseCloseoutStep(ctx, in.ID, board.StepNeedsYou)
			} else if c.sess != nil && c.sess.boardHandler != nil && c.sess.boardHandler.notifyFn != nil {
				c.sess.boardHandler.notifyFn(in.BoardID)
			}
		}
	}
	if in.CallbackURL != "" && (in.CallbackState == "" || in.CallbackState == "retry") && !dueLater(in.CallbackNextAt, now) {
		if s := build(); s != nil {
			c.callback(ctx, in, s, now)
		}
	}
	if in.SleptAt == "" {
		if ok, err := c.bs.ClaimCloseoutStep(ctx, in.ID, board.StepSleep); err == nil && ok {
			if c.sess == nil {
				c.bs.ReleaseCloseoutStep(ctx, in.ID, board.StepSleep)
				return
			}
			status, out := c.sess.sleepTeam(ctx, in.BoardID)
			switch {
			case status == http.StatusOK:
			case status == http.StatusNotFound: // nobody is awake on it: nothing to put to sleep
			default:
				msg, _ := out["error"].(string)
				slog.Warn("[intake] the team could not be put to sleep", "intake", in.ID, "error", msg)
				c.bs.ReleaseCloseoutStep(ctx, in.ID, board.StepSleep)
			}
			c.sess.kickWS()
		}
	}
}

// dueLater is whether a next-try time is after now ("" is due).
func dueLater(next string, now time.Time) bool {
	if next == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, next)
	return err == nil && t.After(now)
}

// callbackBody is what the callback carries.
type callbackBody struct {
	Event string `json:"event"`
	*board.Closeout
}

func (c *IntakeCloseout) callback(ctx context.Context, in board.Intake, s *board.Closeout, now time.Time) {
	body, err := json.Marshal(callbackBody{Event: "ask.closed", Closeout: s})
	if err != nil {
		_ = c.bs.RecordCallbackAttempt(ctx, in.ID, "failed", "", "the summary could not be made into a message")
		return
	}
	if in.Secret == "" { // an ask from before the secret existed was never closed out: this is not a state to reach, but a callback is never sent unsigned
		_ = c.bs.RecordCallbackAttempt(ctx, in.ID, "failed", "", "the ask has no secret to sign with")
		return
	}
	err = c.sender.send(ctx, in.CallbackURL, in.Secret, in.ID, body)
	switch {
	case err == nil:
		_ = c.bs.RecordCallbackAttempt(ctx, in.ID, "sent", "", "")
	case in.CallbackAttempts+1 >= callbackMaxTries:
		reason := clitext.Clean(err.Error())
		_ = c.bs.RecordCallbackAttempt(ctx, in.ID, "failed", "", reason)
		names := c.bs.BoardMentionNames(ctx, in.BoardID)
		c.bs.PostIntakeNote(ctx, in.BoardID, fmt.Sprintf("[Coral] The callback of intake %s failed %d times and is given up: %s.", in.ID, callbackMaxTries, board.DefuseMentions(reason, names)))
	default:
		wait := callbackBackoff[min(in.CallbackAttempts, len(callbackBackoff)-1)]
		_ = c.bs.RecordCallbackAttempt(ctx, in.ID, "retry", now.Add(wait).UTC().Format(timefmt.Layout), clitext.Clean(err.Error()))
	}
}

// SetClock sets the clock the backoff reads (tests).
func (c *IntakeCloseout) SetClock(now func() time.Time) { c.now, c.sender.now = now, now }

// AllowLoopbackCallbacks lets the callback go to an address on this computer (tests); the server turns it on from CORAL_INTAKE_CALLBACK_LOOPBACK.
func (c *IntakeCloseout) AllowLoopbackCallbacks() {
	c.sender = newCallbackSender(true)
	c.sender.now = c.now
}
