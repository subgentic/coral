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

// SetKnowledgeScheduler gives the scheduler the body of a knowledge job, and starts the one pass that switches off the nightly jobs the server made by itself before #25602; the pass ends with ctx (the server's own
// background context), so it leaves nothing running. No team gets a job without a person's switch.
func (h *SessionsHandler) SetKnowledgeScheduler(ctx context.Context, s *background.JobScheduler) {
	s.SetKnowledgeRunFn(h.runKnowledgeJob)
	go func() {
		defer safego.Recover("routes/knowledge jobs")
		t := time.NewTimer(2 * time.Minute)
		defer t.Stop()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		h.SwitchOffAutoKnowledgeJobs(ctx)
	}()
}

// SetKnowledgeWorkflowRunner gives the workflow runner the body of a "knowledge" step: the same distilling a knowledge job does.
func (h *SessionsHandler) SetKnowledgeWorkflowRunner(wr *background.WorkflowRunner) {
	wr.SetKnowledgeRunFn(h.runKnowledgeTeam)
}

// SwitchOffAutoKnowledgeJobs is the upgrade step of #25602: a nightly job the server made by itself (the team's mark says so) that nobody edited since (still on, its cron the server's own, its last change its
// creation) is switched off, never deleted, and the team's settings say why. A job a person made or edited keeps running as it is; a job already off is only un-marked. It returns the teams it switched off.
func (h *SessionsHandler) SwitchOffAutoKnowledgeJobs(ctx context.Context) []string {
	if h.db == nil || h.cfg == nil {
		return nil
	}
	ss := store.NewScheduleStore(h.db)
	jobs, err := ss.ListScheduledJobs(ctx, false)
	if err != nil {
		return nil
	}
	var off []string
	knowledgeSwitchMu.Lock()
	defer knowledgeSwitchMu.Unlock()
	for _, job := range jobs {
		team := job.TeamName
		if job.JobType != "knowledge" || !background.ValidKnowledgeTeam(team) || !background.KnowledgeJobSeeded(h.cfg.CoralDir(), team) {
			continue
		}
		untouched := job.Enabled == 1 && job.UpdatedAt == job.CreatedAt && job.CronExpr == background.NewKnowledgeJob(team).CronExpr
		if !untouched {
			_ = background.FinishKnowledgeJobSeed(h.cfg.CoralDir(), team, "") // a person's job now: kept as it is
			continue
		}
		if _, err := ss.UpdateScheduledJob(ctx, job.ID, map[string]interface{}{"enabled": 0}); err != nil {
			continue // tried again at the next start
		}
		_ = background.FinishKnowledgeJobSeed(h.cfg.CoralDir(), team, background.KnowledgeJobAutoOffReason)
		off = append(off, team)
	}
	return off
}

// TeamHasKnowledgeToDistill says a team of this computer exists (a saved team with members, or a board with live agents): the check a knowledge job's creation makes.
func (h *SessionsHandler) TeamHasKnowledgeToDistill(ctx context.Context, name string) bool {
	return background.ValidKnowledgeTeam(name) && h.teamStore != nil && h.teamExists(ctx, name)
}

func (h *SessionsHandler) runKnowledgeJob(ctx context.Context, job store.ScheduledJob, _ int64) background.AutoResult {
	return h.runKnowledgeTeam(ctx, job.TeamName)
}

// runKnowledgeTeam distills one team's knowledge: the body of a knowledge job and of a workflow's knowledge step.
func (h *SessionsHandler) runKnowledgeTeam(ctx context.Context, team string) background.AutoResult {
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
