package routes

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/store"
)

// The body of a "knowledge" job (#13928): the daily distilling of a team's knowledge, run by the scheduler in the server. No agent is started.

// SetKnowledgeScheduler gives the scheduler the body of a knowledge job, and starts the loop that makes every awake team's job; the loop ends when ctx does (the server's own background context), so it leaves nothing running.
func (h *SessionsHandler) SetKnowledgeScheduler(ctx context.Context, s *background.JobScheduler) {
	s.SetKnowledgeRunFn(h.runKnowledgeJob)
	go func() { // every awake team gets its nightly job without anyone switching it on (#23785)
		defer safego.Recover("routes/knowledge jobs")
		wait := func(d time.Duration) bool { // false when ctx ended first
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-ctx.Done():
				return false
			case <-t.C:
				return true
			}
		}
		if !wait(2 * time.Minute) {
			return
		}
		for {
			h.EnsureKnowledgeJobs(ctx)
			if !wait(6 * time.Hour) {
				return
			}
		}
	}()
}

// EnsureKnowledgeJobs makes the nightly knowledge job of every awake team that has none and never had one made by the server. A job a person deleted is not made again; one they switched off stays off. It returns the teams it made a job for.
func (h *SessionsHandler) EnsureKnowledgeJobs(ctx context.Context) []string {
	if h.ss == nil || h.db == nil {
		return nil
	}
	names, err := h.ss.GetAwakeBoardNames(ctx)
	if err != nil {
		return nil
	}
	var made []string
	ss := store.NewScheduleStore(h.db)
	for _, team := range names {
		if !h.TeamHasKnowledgeToDistill(ctx, team) || background.KnowledgeJobSeeded(h.cfg.CoralDir(), team) {
			continue
		}
		knowledgeSwitchMu.Lock()
		if h.knowledgeJobOf(ctx, team) == nil {
			nj := background.NewKnowledgeJob(team)
			if _, err := ss.CreateScheduledJob(ctx, &nj); err == nil {
				_ = background.MarkKnowledgeJobSeeded(h.cfg.CoralDir(), team)
				made = append(made, team)
			}
		} else {
			_ = background.MarkKnowledgeJobSeeded(h.cfg.CoralDir(), team)
		}
		knowledgeSwitchMu.Unlock()
	}
	return made
}

// TeamHasKnowledgeToDistill says a team of this computer exists (a saved team with members, or a board with live agents): the check a knowledge job's creation makes.
func (h *SessionsHandler) TeamHasKnowledgeToDistill(ctx context.Context, name string) bool {
	return background.ValidKnowledgeTeam(name) && h.teamStore != nil && h.teamExists(ctx, name)
}

func (h *SessionsHandler) runKnowledgeJob(ctx context.Context, job store.ScheduledJob, _ int64) background.AutoResult {
	team := job.TeamName
	if team == "" || !h.TeamHasKnowledgeToDistill(ctx, team) {
		return background.AutoResult{State: "failed", Reason: "the team was not found", Code: background.AutoCodeNoTeam}
	}
	settings, err := h.ss.GetSettingsForCLI(ctx)
	if err != nil {
		return background.AutoResult{State: "failed", Reason: "Coral's settings could not be read", Code: background.AutoCodeFailed}
	}
	agentType := h.knowledgeAgentType(ctx, team)
	var cli *background.AutoCLI
	a := &background.AutoKnowledge{
		SS: h.ss, TS: h.teamStore, CoralDir: h.cfg.CoralDir(),
		// The CLI is found and its sign-in checked on the first call, not before: a run with nothing new makes no call and asks nothing of the CLI.
		Call: func(ctx context.Context, system, content string) (string, error) {
			if cli == nil {
				c, err := background.NewAutoCLI(ctx, settings, agentType)
				if err != nil {
					return "", err
				}
				cli = c
			}
			return cli.Call(ctx, system, content)
		},
		LockWait: 40 * time.Minute, CallGap: 3 * time.Second,
		ApplyAutomatically: func(t string) bool { return h.knowledgeAutoApply(ctx, t) },
	}
	return a.Run(ctx, team)
}

// knowledgeAgentType is the agent CLI a team's distilling uses: the type the team was launched with, else its first agent's, and Claude when that type cannot distill yet.
func (h *SessionsHandler) knowledgeAgentType(ctx context.Context, team string) string {
	supported := func(t string) bool {
		for _, s := range background.AutoKnowledgeAgentTypes() {
			if s == t {
				return true
			}
		}
		return false
	}
	if t, _ := h.teamStore.GetTeam(ctx, team); t != nil && t.ConfigJSON != "" {
		var cfg struct {
			AgentType string `json:"agent_type"`
		}
		if json.Unmarshal([]byte(t.ConfigJSON), &cfg) == nil && supported(strings.TrimSpace(cfg.AgentType)) {
			return strings.TrimSpace(cfg.AgentType)
		}
	}
	if rows, err := h.ss.GetBoardSessions(ctx, team); err == nil {
		for _, s := range rows {
			if supported(s.AgentType) {
				return s.AgentType
			}
		}
	}
	return at.Claude
}

// knowledgeAutoApply is the team's switch for applying a daily update by itself (background.AutoApplyDefault until the Operator sets it).
func (h *SessionsHandler) knowledgeAutoApply(_ context.Context, team string) bool {
	return background.AutoApplyOn(h.cfg.CoralDir(), team)
}
