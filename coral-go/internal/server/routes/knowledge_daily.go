package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/robfig/cron/v3"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
)

// The routes of a team's daily knowledge (#13928), under /api/teams/detail/{name}/daily-knowledge (a path of its own: it cannot be taken for an agent named "daily" on the knowledge routes):
//
//	GET  .../daily-knowledge                the switch, the last run, the next one and the waiting candidate with a diff against the live files
//	PUT  .../daily-knowledge                {enabled: bool, cron_expr?, timezone?}: the team's switch. Off by default; on takes the cron the team chose and makes a workflow (one knowledge step) and the job that runs it
//	PUT  .../daily-knowledge/auto-apply     {enabled: bool}: whether a daily update is applied by itself (off by default)
//	POST .../daily-knowledge/accept         the waiting candidate becomes the live knowledge (the replaced files are kept for one revert)
//	POST .../daily-knowledge/revert         the last accepted update is taken back
//
// The writes are the owner's alone through the Hub and a person's alone locally; an agent's token is refused (they change what every agent of the team is told at its start).

var knowledgeSwitchMu sync.Mutex // the switch route and the job's own toggle read and write the one enabled flag under this

type dailyFileDiff struct {
	File      string `json:"file"`
	Diff      string `json:"diff,omitempty"`
	TooBig    bool   `json:"too_big,omitempty"`
	Unchanged bool   `json:"unchanged,omitempty"`
	NewChars  int    `json:"new_chars"`
	IsNew     bool   `json:"is_new,omitempty"` // no live file yet
}

func (h *SessionsHandler) knowledgePerson(w http.ResponseWriter, r *http.Request) (team string, ok bool) {
	if refuseNonOwner(w, r) {
		return "", false
	}
	if !humanInputCaller(r) {
		writeError(w, http.StatusForbidden, "operator_only", "only the person at this computer can change what a team's knowledge says or whether it is distilled daily")
		return "", false
	}
	team = chi.URLParam(r, "name")
	if !background.ValidKnowledgeTeam(team) {
		errBadRequest(w, "invalid team name")
		return "", false
	}
	return team, true
}

func (h *SessionsHandler) knowledgeJobOf(ctx context.Context, team string) *store.ScheduledJob {
	jobs, err := store.NewScheduleStore(h.db).ListScheduledJobs(ctx, false)
	if err != nil {
		return nil
	}
	for i := range jobs {
		if (jobs[i].JobType == "knowledge" || jobs[i].JobType == "workflow") && jobs[i].TeamName == team { // a team's job: the workflow job its switch makes, or the older knowledge job
			return &jobs[i]
		}
	}
	return nil
}

// candidateVisible says the caller may read the waiting candidate and its diff: the person at this computer, and through Coral Hub the owner alone. The candidate is text distilled from transcripts and not yet
// reviewed by anyone, so a Hub viewer or grantee (who may see the switch and the last run) and an agent's token never get it.
func candidateVisible(r *http.Request) bool {
	if agentCaller(r) {
		return false
	}
	if cloud.Tunneled(r) {
		return hubOwnerRequest(r).owner
	}
	return true
}

// DailyKnowledgeStatus answers GET .../daily-knowledge.
func (h *SessionsHandler) DailyKnowledgeStatus(w http.ResponseWriter, r *http.Request) {
	team := chi.URLParam(r, "name")
	if !background.ValidKnowledgeTeam(team) {
		errBadRequest(w, "invalid team name")
		return
	}
	ctx := r.Context()
	out := map[string]any{"team": team, "enabled": false, "job": false, "auto_apply": background.AutoApplyOn(h.cfg.CoralDir(), team)}
	if job := h.knowledgeJobOf(ctx, team); job != nil {
		out["job"], out["job_id"], out["enabled"] = true, job.ID, job.Enabled == 1
		out["cron_expr"], out["timezone"] = job.CronExpr, job.Timezone
		if job.PausedReason != "" {
			out["paused_reason"] = job.PausedReason
		}
		if run, err := store.NewScheduleStore(h.db).GetLastRunForJob(ctx, job.ID); err == nil && run != nil {
			last := map[string]any{"status": run.Status, "started_at": run.StartedAt, "finished_at": run.FinishedAt, "trigger": run.TriggerType}
			if run.ExitReason != nil {
				last["reason"] = *run.ExitReason
			}
			if run.ErrorCode != nil {
				last["code"] = *run.ErrorCode
			}
			out["last_run"] = last
		}
		if sch, err := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow).Parse(job.CronExpr); err == nil {
			loc := time.UTC
			if l, err := time.LoadLocation(job.Timezone); err == nil {
				loc = l
			}
			out["next_run_at"] = sch.Next(time.Now().In(loc)).UTC().Format(time.RFC3339)
		}
	}
	if why := background.KnowledgeJobOffReason(h.cfg.CoralDir(), team); why != "" && out["enabled"] == false {
		out["job_off_reason"] = why
	}
	if why := background.AutoApplyOffReason(h.cfg.CoralDir(), team); why != "" {
		out["auto_apply_off_reason"] = why
	}
	if id := background.PreviousID(h.cfg.CoralDir(), team); id != "" {
		out["previous"] = map[string]any{"id": id} // what a revert would put back
	}
	st := background.ReadAutoState(h.cfg.CoralDir(), team)
	if st.LastRunAt != "" {
		out["last_distilled_at"], out["approx_tokens"], out["calls"] = st.LastRunAt, st.ApproxTokens, st.Calls
	}
	if cand, err := background.ReadCandidate(h.cfg.CoralDir(), team); err == nil && cand != nil && !candidateVisible(r) {
		out["candidate_waiting"] = true // the switch, the last run and that one waits: its words are unreviewed transcript text, the owner's to read (Security's SHOULD on #13928)
	} else if err == nil && cand != nil {
		names := make([]string, 0, len(cand.Files))
		for n := range cand.Files {
			names = append(names, n)
		}
		sort.Strings(names)
		files := make([]dailyFileDiff, 0, len(names))
		for _, n := range names {
			f := cand.Files[n]
			d := dailyFileDiff{File: n, NewChars: len(f.New), IsNew: f.Live == ""}
			hunks, ok := unifiedHunks(f.Live, f.New)
			switch {
			case !ok:
				d.TooBig = true
			case hunks == "":
				d.Unchanged = true
			default:
				d.Diff = hunks
			}
			files = append(files, d)
		}
		out["candidate"] = map[string]any{"id": background.CandidateID(h.cfg.CoralDir(), team), "created_at": cand.Meta.CreatedAt, "held": cand.Meta.Held, "held_reason": cand.Meta.HeldReason, "approx_tokens": cand.Meta.ApproxTokens, "files": files}
	}
	writeJSON(w, http.StatusOK, out)
}

type enabledBody struct {
	Enabled *bool `json:"enabled"`
}

// strictEnabled reads the body {enabled: bool} and nothing else.
func strictEnabled(w http.ResponseWriter, r *http.Request) (bool, bool) {
	var b enabledBody
	if err := decodeJSONStrict(r, &b); err != nil || b.Enabled == nil {
		errBadRequest(w, `the body is {"enabled": true} or {"enabled": false} and nothing else`)
		return false, false
	}
	return *b.Enabled, true
}

type switchBody struct {
	Enabled  *bool  `json:"enabled"`
	CronExpr string `json:"cron_expr"`
	Timezone string `json:"timezone"`
}

// minKnowledgeGap is the shortest gap between two runs a team may choose: each run reads new transcripts and calls the model, so a cron that fires every minute would spend without end.
const minKnowledgeGap = time.Hour

// knowledgeCronError is why a team's chosen cron is refused ("" when it is fine): it must parse, fire at most once an hour, and name a time zone this computer knows.
func knowledgeCronError(expr, tz string) string {
	sch, err := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow).Parse(expr)
	if err != nil {
		return "Invalid cron expression: " + expr
	}
	if msg := jobTimezoneError(tz); msg != "" {
		return msg
	}
	loc := time.UTC
	if l, err := time.LoadLocation(tz); err == nil && tz != "" {
		loc = l
	}
	t := time.Date(2026, 1, 1, 0, 0, 0, 0, loc)
	for i := 0; i < 48; i++ {
		next := sch.Next(t)
		if next.IsZero() {
			break
		}
		if after := sch.Next(next); !after.IsZero() && after.Sub(next) < minKnowledgeGap {
			return "a team's knowledge is distilled at most once an hour: choose a cron that runs less often"
		}
		t = next
	}
	return ""
}

// knowledgeWorkflowName is a free workflow name for a team's distilling: letters, digits, "_" and "-" of the team name, a number added when it is taken.
func knowledgeWorkflowName(ctx context.Context, ws *store.WorkflowStore, team string) string {
	var b strings.Builder
	for _, r := range team {
		if r < 128 && (r == '-' || r == '_' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	base := "distill-knowledge-" + b.String()
	if len(base) > 80 {
		base = base[:80]
	}
	name := base
	for n := 2; n < 1000; n++ {
		if wf, _ := ws.GetWorkflowByName(ctx, name); wf == nil {
			return name
		}
		name = fmt.Sprintf("%s-%d", base, n)
	}
	return name
}

// SetDailyKnowledge answers PUT .../daily-knowledge {enabled, cron_expr?, timezone?}: the team's switch. Nothing distills until a person turns it on (#25602). On takes a cron the team chooses (refused when it
// does not parse, runs more than hourly or names an unknown time zone) and makes a workflow (one knowledge step, shown in Automations with its runs) and the scheduled job that runs it; turning it on again later keeps
// the cron unless a new one is given. Off switches the job and the workflow off, kept for the next time. A job the scheduler paused stays paused (409): a good run resumes it.
func (h *SessionsHandler) SetDailyKnowledge(w http.ResponseWriter, r *http.Request) {
	team, ok := h.knowledgePerson(w, r)
	if !ok {
		return
	}
	var b switchBody
	if err := decodeJSONStrict(r, &b); err != nil || b.Enabled == nil {
		errBadRequest(w, `the body is {"enabled": true, "cron_expr": "30 3 * * *", "timezone": "..."} or {"enabled": false}`)
		return
	}
	on := *b.Enabled
	if !on && (b.CronExpr != "" || b.Timezone != "") {
		errBadRequest(w, "a cron and a time zone go with enabled: true")
		return
	}
	ctx := r.Context()
	if !h.TeamHasKnowledgeToDistill(ctx, team) {
		errNotFound(w, "no such team on this computer")
		return
	}
	knowledgeSwitchMu.Lock()
	defer knowledgeSwitchMu.Unlock()
	ss := store.NewScheduleStore(h.db)
	ws := store.NewWorkflowStore(h.db)
	job := h.knowledgeJobOf(ctx, team)
	if on {
		cronExpr, tz := b.CronExpr, b.Timezone
		if job != nil {
			if cronExpr == "" {
				cronExpr = job.CronExpr
			}
			if tz == "" {
				tz = job.Timezone
			}
		}
		if cronExpr == "" {
			errBadRequest(w, "choose when it runs: 'cron_expr' is required to turn distilling on")
			return
		}
		if tz == "" {
			tz = "UTC"
		}
		if msg := knowledgeCronError(cronExpr, tz); msg != "" {
			errBadRequest(w, msg)
			return
		}
		if job != nil && job.Enabled == 0 && job.PausedReason != "" {
			writePausedKnowledge(w)
			return
		}
		switch {
		case job == nil:
			if err := h.makeKnowledgeWorkflowJob(ctx, ss, ws, team, cronExpr, tz); err != nil {
				errInternalServer(w, "could not make the job")
				return
			}
		default:
			fields := map[string]interface{}{"enabled": 1, "cron_expr": cronExpr, "timezone": tz}
			if _, err := ss.UpdateScheduledJob(ctx, job.ID, fields); err != nil {
				errInternalServer(w, "could not change the job")
				return
			}
			h.setKnowledgeWorkflowEnabled(ctx, ws, job, 1)
		}
		background.ClearKnowledgeJobOffReason(h.cfg.CoralDir(), team)
	} else if job != nil {
		if job.Enabled != 0 {
			if _, err := ss.UpdateScheduledJob(ctx, job.ID, map[string]interface{}{"enabled": 0}); err != nil {
				errInternalServer(w, "could not change the job")
				return
			}
		}
		h.setKnowledgeWorkflowEnabled(ctx, ws, job, 0)
	}
	h.DailyKnowledgeStatus(w, r)
}

// makeKnowledgeWorkflowJob makes the workflow of a team's distilling and the scheduled job that runs it; the workflow goes again when the job cannot be made.
func (h *SessionsHandler) makeKnowledgeWorkflowJob(ctx context.Context, ss *store.ScheduleStore, ws *store.WorkflowStore, team, cronExpr, tz string) error {
	steps, _ := json.Marshal([]map[string]any{{"name": "distill", "type": "knowledge", "team": team}})
	wf, err := ws.CreateWorkflow(ctx, &store.Workflow{
		Name:         knowledgeWorkflowName(ctx, ws, team),
		Description:  "Distills what the team's agents learned into its knowledge, when something new was said. A new version waits for a person to accept it unless the team turned on automatic updates; the replaced version is kept for a revert.",
		StepsJSON:    string(steps),
		MaxDurationS: int(45 * time.Minute / time.Second),
		Enabled:      1,
	})
	if err != nil {
		return err
	}
	job := store.ScheduledJob{
		Name:         "Distill team knowledge: " + team,
		Description:  "Runs the workflow " + wf.Name + ": distills what the team's agents learned into its knowledge.",
		CronExpr:     cronExpr,
		Timezone:     tz,
		AgentType:    "claude",
		JobType:      "workflow",
		WorkflowID:   &wf.ID,
		TeamName:     team,
		Enabled:      1,
		MaxDurationS: wf.MaxDurationS,
	}
	if _, err := ss.CreateScheduledJob(ctx, &job); err != nil {
		_ = ws.DeleteWorkflow(ctx, wf.ID)
		return err
	}
	return nil
}

// setKnowledgeWorkflowEnabled switches the workflow behind a team's job on or off (an older knowledge job has none).
func (h *SessionsHandler) setKnowledgeWorkflowEnabled(ctx context.Context, ws *store.WorkflowStore, job *store.ScheduledJob, enabled int) {
	if job.JobType == "workflow" && job.WorkflowID != nil {
		_, _ = ws.UpdateWorkflow(ctx, *job.WorkflowID, map[string]interface{}{"enabled": enabled})
	}
}

// SetDailyKnowledgeAutoApply answers PUT .../daily-knowledge/auto-apply.
func (h *SessionsHandler) SetDailyKnowledgeAutoApply(w http.ResponseWriter, r *http.Request) {
	team, ok := h.knowledgePerson(w, r)
	if !ok {
		return
	}
	on, ok := strictEnabled(w, r)
	if !ok {
		return
	}
	if err := background.SetAutoApply(h.cfg.CoralDir(), team, on); err != nil {
		errInternalServer(w, "could not save the switch")
		return
	}
	h.DailyKnowledgeStatus(w, r)
}

// AcceptDailyKnowledge answers POST .../daily-knowledge/accept {candidate: id, confirm_held?: bool}: the candidate the person was shown becomes the live knowledge (that is the person's decision). A candidate
// a newer run has replaced since is 409 candidate_changed and nothing is written; a held one needs confirm_held.
func (h *SessionsHandler) AcceptDailyKnowledge(w http.ResponseWriter, r *http.Request) {
	team, ok := h.knowledgePerson(w, r)
	if !ok {
		return
	}
	var b struct {
		Candidate   string `json:"candidate"`
		ConfirmHeld bool   `json:"confirm_held"`
	}
	if err := decodeJSONStrict(r, &b); err != nil || b.Candidate == "" {
		errBadRequest(w, `the body is {"candidate": "<the id the status gave>"} and, for a held candidate, "confirm_held": true`)
		return
	}
	switch err := background.AcceptShownCandidate(h.cfg.CoralDir(), team, b.Candidate, b.ConfirmHeld); {
	case err == nil:
	case errors.Is(err, background.ErrNoCandidate):
		writeError(w, http.StatusConflict, "no_candidate", "there is no candidate waiting for this team")
		return
	case errors.Is(err, background.ErrCandidateChanged):
		writeError(w, http.StatusConflict, "candidate_changed", "a newer run replaced the candidate you were shown: look at the new one")
		return
	case errors.Is(err, background.ErrHeldNeedsConfirm):
		writeError(w, http.StatusConflict, "held_needs_confirm", "this candidate is held for a person to look at: read why, and accept it with confirm_held")
		return
	default:
		errInternalServer(w, "could not apply the candidate")
		return
	}
	h.DailyKnowledgeStatus(w, r)
}

// RevertDailyKnowledge answers POST .../daily-knowledge/revert {previous: id}: the update the person was shown is taken back; another update accepted since is 409 candidate_changed.
func (h *SessionsHandler) RevertDailyKnowledge(w http.ResponseWriter, r *http.Request) {
	team, ok := h.knowledgePerson(w, r)
	if !ok {
		return
	}
	var b struct {
		Previous string `json:"previous"`
	}
	if err := decodeJSONStrict(r, &b); err != nil || b.Previous == "" {
		errBadRequest(w, `the body is {"previous": "<the id the status gave>"}`)
		return
	}
	switch err := background.RevertShownUpdate(h.cfg.CoralDir(), team, b.Previous); {
	case err == nil:
	case errors.Is(err, background.ErrNothingToRevert):
		writeError(w, http.StatusConflict, "nothing_to_revert", "there is no earlier version of this team's knowledge to go back to")
		return
	case errors.Is(err, background.ErrCandidateChanged):
		writeError(w, http.StatusConflict, "candidate_changed", "another update was accepted since you looked: look at the current state")
		return
	default:
		errInternalServer(w, "could not take the update back")
		return
	}
	h.DailyKnowledgeStatus(w, r)
}
