package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/playbook"
	"github.com/subgentic/coral/internal/safefs"
)

// POST /api/intake (goal #382, task #24680, slice 1a): one plain form an outside source (the Operator, a script with an API key, later a connector) posts an ask to. The ask is matched against the playbooks of
// the computer's teams' repositories (.coral/playbooks/<name>.yaml, or Coral's own playbooks folder); the first that takes it starts a Coding Team on a new board, opens a goal from the ask and fills the
// Orchestrator's brief from it.
//
// Threat model (also in the commit):
//  1. Who may call: the dashboard's session or this install's API key, nothing else. An agent token is refused at the identity layer (operatorOnlyRoutes) and again here, a request with no credential is
//     refused even with strict local auth off, and the route is not offered through Coral Hub (a Hub request is refused here and has no tunnel row).
//  2. Abuse by volume: the body is capped (intakeMaxBody), every field has a length and a character rule, and a bucket limits asks to intakeBurst at once and one every intakeEvery after that, whoever calls.
//     A starting team is a handful of CLI processes, so the same id posted twice starts one team (the unique (source, id) row is taken before anything starts).
//  3. The ask is untrusted text, and what it says reaches an agent that can run commands. It is cleaned of control characters, never placed bare in the brief (playbook.Brief quotes it, every line, and says it is
//     data), never read for a folder, a command, a team name or a model (those come from the playbook file and the server), and the playbook is chosen by the ask's fields only, as plain string matches.
//  4. The playbook file is the repository's: Coral reads it as data (YAML into a fixed struct, unknown fields refused, size and count capped, links not followed). It chooses a template from a fixed list; it
//     cannot name a command. Its folder is the repository it sits in, or a team.dir that must exist and is launched as any folder the Operator launches in (the folder-trust question is the dashboard's, as
//     for any launch: this route does not trust a folder).
//  5. callback_url is stored and never called in this slice (the report-back, 1c, calls it): http or https only, no credentials in it, at most intakeMaxURL characters.
type IntakeHandler struct {
	sess    *SessionsHandler
	bs      *board.Store
	limiter *intakeLimiter
	// loopbackCallbacks: a callback_url on this computer is accepted (CORAL_INTAKE_CALLBACK_LOOPBACK=1); otherwise https only.
	loopbackCallbacks bool
}

// NewIntakeHandler is the handler of POST /api/intake.
func NewIntakeHandler(sess *SessionsHandler, bs *board.Store) *IntakeHandler {
	return &IntakeHandler{sess: sess, bs: bs, limiter: newIntakeLimiter(time.Now), loopbackCallbacks: callbackLoopbackAllowed()}
}

const (
	intakeMaxBody    = 64 << 10
	intakeMaxTitle   = 200
	intakeMaxText    = 16000
	intakeMaxID      = 100
	intakeMaxURL     = 500
	intakeMaxLabels  = 20
	intakeMaxLabel   = 60
	intakeMaxSev     = 40
	intakeMaxRoots   = 200
	intakeBurst      = 5
	intakeEvery      = 10 * time.Second
	intakeDoneWhen   = "The Operator confirms the ask is handled"
	intakeCreatedFor = "intake"
)

var intakeSourceRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,39}$`)

// intakeRequest is the plain form. text is the ask's body; body is accepted as the same field.
type intakeRequest struct {
	Source      string   `json:"source"`
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Text        string   `json:"text"`
	Body        string   `json:"body"`
	Labels      []string `json:"labels"`
	Label       string   `json:"label"`
	Severity    string   `json:"severity"`
	Link        string   `json:"link"`
	CallbackURL string   `json:"callback_url"`
}

// intakeLimiter is one token bucket for the whole route: a team is expensive, so the budget is the computer's, not each caller's.
type intakeLimiter struct {
	mu     sync.Mutex
	tokens float64
	at     time.Time
	now    func() time.Time
}

func newIntakeLimiter(now func() time.Time) *intakeLimiter {
	return &intakeLimiter{tokens: intakeBurst, at: now(), now: now}
}

// take spends a token, or says how long until there is one.
func (l *intakeLimiter) take() (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.tokens += now.Sub(l.at).Seconds() / intakeEvery.Seconds()
	if l.tokens > intakeBurst {
		l.tokens = intakeBurst
	}
	l.at = now
	if l.tokens >= 1 {
		l.tokens--
		return true, 0
	}
	return false, time.Duration((1 - l.tokens) * float64(intakeEvery))
}

func intakeRefuse(w http.ResponseWriter, status int, code, msg string) {
	writeErrorWith(w, status, msg, map[string]any{"ok": false, "code": code})
}

// Post answers POST /api/intake.
func (h *IntakeHandler) Post(w http.ResponseWriter, r *http.Request) {
	if cloud.Tunneled(r) {
		intakeRefuse(w, http.StatusForbidden, "not_offered_through_hub", "intake is not offered through Coral Hub")
		return
	}
	if !operatorOrKeyCaller(r) {
		intakeRefuse(w, http.StatusForbidden, "operator_only", "an ask is posted from the dashboard or with this Coral's API key (Authorization: Bearer <key>); an agent cannot post one")
		return
	}
	if h.bs == nil || h.sess == nil {
		intakeRefuse(w, http.StatusServiceUnavailable, "unavailable", "the message board is not running")
		return
	}
	var req intakeRequest
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, intakeMaxBody))
	if err == nil {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields() // a field the form does not have is refused, never ignored: nothing a caller sends reaches a folder, a command or a model
		err = dec.Decode(&req)
	}
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			intakeRefuse(w, http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("the ask is larger than %d KB", intakeMaxBody>>10))
			return
		}
		intakeRefuse(w, http.StatusBadRequest, "invalid_json", "the body must be one JSON object with source, title and the other fields of the form: "+firstWords(err.Error()))
		return
	}
	ask, callback, field, msg := cleanIntake(req)
	if msg != "" {
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{"ok": false, "code": "invalid_ask", "field": field})
		return
	}

	if callback != "" {
		if m := callbackURLProblem(callback, h.loopbackCallbacks); m != "" {
			writeErrorWith(w, http.StatusBadRequest, "callback_url "+m, map[string]any{"ok": false, "code": "invalid_ask", "field": "callback_url"})
			return
		}
	}

	// The budget is spent by an ask that is well formed, before any folder is read or team started: a malformed one costs the server a parse of at most intakeMaxBody bytes.
	if ok, wait := h.limiter.take(); !ok {
		secs := int(wait.Seconds()) + 1
		httputil.WriteActionLimitBody(w, secs, map[string]any{"ok": false, "code": "rate_limited", "error": fmt.Sprintf("asks are taken %d at once and then one every %d s: retry in %d s", intakeBurst, int(intakeEvery.Seconds()), secs)})
		return
	}
	ctx := r.Context()
	pbs, problems := h.loadPlaybooks(ctx)
	pb := playbook.First(pbs, ask)
	who := intakeCreatedFor + ":" + ask.Source
	postedWith := "api_key" // the ask's page says how it came (task #24794)
	if humanInputCaller(r) {
		postedWith = "dashboard"
	}
	if pb == nil {
		resp := map[string]any{"ok": false, "code": "no_playbook", "error": "no playbook takes this ask; nothing was started"}
		// Kept, so Automations > Asks lists it under No playbook (task #24794): no team, no goal, no secret; the reply says nothing more than before, plus the row's id.
		if row, err := h.bs.RecordNoPlaybookIntake(ctx, board.Intake{Source: ask.Source, ExtID: ask.ID, Title: ask.Title, Link: ask.Link, Labels: labelsJSON(ask.Labels), PostedWith: postedWith, CreatedBy: who}); err != nil {
			slog.Warn("[intake] the ask no playbook took was not recorded", "error", err)
		} else if row != nil && row.State == board.IntakeNoPlaybook {
			resp["intake_id"] = row.ID
		}
		if len(problems) > 0 {
			resp["playbook_problems"] = problemsFor(r, problems)
			resp["error"] = "no playbook takes this ask; nothing was started (some playbook files could not be read: see playbook_problems)"
		}
		writeJSON(w, http.StatusUnprocessableEntity, resp)
		return
	}

	row, err := h.bs.ReserveIntake(ctx, board.Intake{Source: ask.Source, ExtID: ask.ID, Title: ask.Title, Link: ask.Link, Labels: labelsJSON(ask.Labels), Playbook: pb.Name, PlaybookHash: pb.Hash, PlaybookFile: playbookLabel(pb), Rules: rulesJSON(pb), CallbackURL: callback, PostedWith: postedWith, CreatedBy: who})
	if errors.Is(err, board.ErrIntakeExists) {
		if row.State != board.IntakeStarted {
			intakeRefuse(w, http.StatusConflict, "in_progress", "this ask is still being started; post again in a moment to read its team and goal")
			return
		}
		writeJSON(w, http.StatusOK, intakeReply(row, h.sess.boardLabel(row.BoardID), true, nil, nil, ""))
		return
	}
	if err != nil {
		slog.Warn("[intake] could not record the ask", "error", err)
		intakeRefuse(w, http.StatusInternalServerError, "store_failed", "the ask could not be recorded")
		return
	}

	// The goal, the require-a-goal setting, the intake's rules and the started note are made after the team's board exists and before any agent starts (#25124): a fast Orchestrator that runs
	// goal list or adds a task at once finds all of them. A launch that fails after that takes the board, its goal and the intake back, so the same ask can be posted again.
	var goal *board.Goal
	prepared := ""
	prepare := func(pctx context.Context, boardID string, members []string) error {
		prepared = boardID
		if rerr := pb.Review.CheckReviewMembers(members); rerr != nil { // the playbook's review: block names who reviews: they must be the team's members (task #26306)
			return errors.New(rerr.Error())
		}
		g, gerr := h.bs.CreateGoal(pctx, boardID, board.GoalInput{
			Title: ask.Title, Outcome: truncateRunes(pb.Brief(ask), board.MaxGoalOutcome), DoneWhen: intakeDoneWhen, CreatedBy: who,
		})
		if gerr != nil {
			slog.Warn("[intake] the team's goal was not made", "board", boardID, "error", gerr)
			return errors.New("the goal could not be made: " + firstWords(gerr.Error()))
		}
		goal = g
		if ferr := h.bs.FinishIntake(pctx, row.ID, boardID, g.ID); ferr != nil {
			slog.Warn("[intake] the intake row was not finished", "intake", row.ID, "error", ferr)
			return errors.New("the ask could not be recorded against its team")
		}
		// A team an ask started requires every task to be on a goal (the board's own require-a-goal setting), and a task made with none goes on the ask's goal (#24815).
		on := true
		if _, uerr := h.bs.UpdateBoardSettings(pctx, boardID, board.BoardSettingsUpdate{RequireGoal: &on}); uerr != nil {
			slog.Warn("[intake] the team's require-a-goal setting was not turned on", "board", boardID, "error", uerr)
		}
		if rerr := h.applyPlaybookReview(pctx, boardID, pb.Review); rerr != nil { // the playbook's review: block becomes the team's own review settings (task #26306)
			slog.Warn("[intake] the team's review settings were not applied", "board", boardID, "error", rerr)
			return errors.New("the playbook's review settings could not be applied")
		}
		// The members have not joined yet, so their names are added to the board's own: the "Name:" form of a mention in the ask's text is defused for them too.
		names := append(h.bs.BoardMentionNames(pctx, boardID), members...)
		h.bs.PostIntakeNote(context.WithoutCancel(pctx), boardID, startedNote(pb, ask, row.ID, func(v string) string { // the team's board says which file took the ask
			return board.DefuseMentions(clitext.Clean(v), names)
		}))
		return nil
	}
	boardID, label, status, failure := h.startTeam(r, pb, ask, row.ID, prepare)
	if failure != nil {
		bg := context.WithoutCancel(ctx)
		if prepared == "" {
			_ = h.bs.DropIntake(bg, row.ID) // nothing started: the same ask can be posted again
		} else {
			// The board was made, and its goal and note with it, then the launch failed: all of it is taken back, so the ask can be posted again and no goal is left behind.
			if derr := h.bs.DeleteProject(bg, prepared); derr != nil {
				slog.Warn("[intake] the board of a team that did not start was not removed", "board", prepared, "error", derr)
			}
			_ = h.bs.DeleteIntake(bg, row.ID)
			failure["goal_dropped"] = true
			if code, _ := failure["code"].(string); code == launchPrepareFailed {
				failure["code"] = "goal_failed"
			}
		}
		writeJSON(w, status, failure)
		return
	}
	row.BoardID, row.GoalID, row.State = boardID, goal.ID, board.IntakeStarted
	path := ""
	if showPaths(r) {
		path = pb.File
	}
	reply := intakeReply(row, label, false, pb.Notes, problemsFor(r, problems), path)
	if callback != "" {
		reply["callback_secret"] = row.Secret // told once, here: the callback is signed with it and no read returns it again
	}
	writeJSON(w, http.StatusCreated, reply)
}

// showPaths says whether a reply may carry a folder or file path of this computer: only to the Operator and to API-key callers (the route admits no one else today); a connector that is added later gets
// names and reasons, never a path, unless it passes this test. Every path in a reply goes through here.
func showPaths(r *http.Request) bool { return operatorOrKeyCaller(r) && !cloud.Tunneled(r) }

// problemsFor is the playbook problems with each file as a path for a caller who may see paths, and as the file's own name for anyone else.
func problemsFor(r *http.Request, problems []playbook.Problem) []playbook.Problem {
	if showPaths(r) {
		return problems
	}
	out := make([]playbook.Problem, len(problems))
	for i, p := range problems {
		out[i] = playbook.Problem{File: filepath.Base(p.File), Reason: strings.ReplaceAll(p.Reason, filepath.Dir(p.File), "")}
	}
	return out
}

// playbookLabel names the file that took the ask without a folder path: ".coral/playbooks/<name>.yaml" in the team's repository, or "<name>.yaml" in Coral's own playbooks folder.
func playbookLabel(pb *playbook.Playbook) string {
	if pb.Dir != "" {
		return playbook.SubDir + "/" + pb.Name + ".yaml"
	}
	return "Coral playbooks folder: " + pb.Name + ".yaml"
}

// labelsJSON keeps the ask's labels (already cleaned and counted by cleanIntake) as a JSON array; none is "".
func labelsJSON(labels []string) string {
	if len(labels) == 0 {
		return ""
	}
	b, err := json.Marshal(labels)
	if err != nil {
		return ""
	}
	return string(b)
}

func rulesJSON(pb *playbook.Playbook) string {
	open := pb.IsWorkflowOpen()
	if !pb.Rules.Active() && !open { // nothing to enforce and nothing an Orchestrator may add to
		return ""
	}
	r := boardRules(pb.Rules)
	r.Workflow, r.WorkflowOpen = pb.WorkflowText, open
	b, err := json.Marshal(r)
	if err != nil {
		return ""
	}
	return string(b)
}

// boardRules is the playbook's task rules as the board stores them.
func boardRules(in playbook.Rules) board.PlaybookRules {
	return board.PlaybookRules{Reviewers: in.Reviewers, Evidence: in.Evidence, Level: in.Level, ReviewersLevel: in.ReviewersLevel, EvidenceLevel: in.EvidenceLevel, EvidenceLevels: in.EvidenceLevels, Needs: boardNeeds(in.Needs), ReviewersFrom: in.ReviewersFrom, By: boardBy(in.By), AskOperator: boardAsk(in.AskOperator), CloseOnDone: in.CloseOnDone}
}

// boardAsk is the playbook's Operator sign-off as the board stores it.
func boardAsk(in *playbook.AskOperator) *board.AskOperatorRule {
	if in == nil {
		return nil
	}
	return &board.AskOperatorRule{Level: in.Level}
}

// boardBy is the playbook's by rules as the board stores them.
func boardBy(in []playbook.By) []board.ByRule {
	var out []board.ByRule
	for _, b := range in {
		out = append(out, board.ByRule{On: b.On, Who: b.Who, Level: b.Level})
	}
	return out
}

// boardNeeds is the playbook's field checks as the board stores them.
func boardNeeds(in []playbook.Need) []board.NeedRule {
	var out []board.NeedRule
	for _, n := range in {
		out = append(out, board.NeedRule{Field: n.Field, Check: n.Check, On: n.On, Level: n.Level})
	}
	return out
}

// startedNote is the line the new team's board gets: which playbook file took the ask, its version, and each task rule that applies with its real level.
func startedNote(pb *playbook.Playbook, ask playbook.Ask, intakeID string, defuse func(string) string) string {
	msg := fmt.Sprintf("[Coral] Started from an ask (%s, intake %s) by playbook %q, file %s, version %s.", defuse(ask.Source), intakeID, defuse(pb.Name), defuse(playbookLabel(pb)), pb.Hash[:min(12, len(pb.Hash))])
	if pb.Rules.Active() {
		var parts []string
		if pb.Rules.Reviewers > 0 && pb.Rules.ReviewersAt() != playbook.LevelOff {
			parts = append(parts, fmt.Sprintf("%d distinct approving reviewers (%s)", pb.Rules.Reviewers, ruleLevelWords(pb.Rules.ReviewersAt())))
		}
		for _, kind := range pb.Rules.Evidence {
			if lv := pb.Rules.EvidenceKindAt(kind); lv != playbook.LevelOff {
				parts = append(parts, fmt.Sprintf("evidence %s (%s)", defuse(kind), ruleLevelWords(lv)))
			}
		}
		for _, n := range pb.Rules.Needs {
			if lv := pb.Rules.NeedAt(n); lv != playbook.LevelOff {
				parts = append(parts, fmt.Sprintf("%s %s on %s (%s)", defuse(n.Field), defuse(n.Check), defuse(n.On), ruleLevelWords(lv)))
			}
		}
		for _, b := range pb.Rules.By {
			if lv := pb.Rules.ByAt(b); lv != playbook.LevelOff {
				parts = append(parts, fmt.Sprintf("only %s may do %s (%s)", defuse(strings.Join(b.Who, " or ")), defuse(b.On), ruleLevelWords(lv)))
			}
		}
		if lv := pb.Rules.AskAt(); pb.Rules.AskOperator != nil && lv != playbook.LevelOff {
			parts = append(parts, fmt.Sprintf("the Operator approves a task before it completes (%s)", ruleLevelWords(lv)))
		}
		if pb.Rules.CloseOnDone {
			parts = append(parts, "the goal closes when every task of it is complete")
		}
		msg += " Task rules for this goal's tasks: " + strings.Join(parts, "; ") + "."
	}
	return msg
}

// ruleLevelWords says what a level does to a task's move.
func ruleLevelWords(level string) string {
	if level == playbook.LevelRequire {
		return "required: a move that misses it is refused until it is met or the Operator waives it"
	}
	return "warn: a miss is recorded on the task and the goal, nothing is refused"
}

func intakeReply(in *board.Intake, label string, duplicate bool, notes []string, problems []playbook.Problem, path string) map[string]any {
	resp := map[string]any{"ok": true, "intake_id": in.ID, "team": label, "board_id": in.BoardID, "board_label": label, "goal_id": in.GoalID, "playbook": in.Playbook, "playbook_hash": in.PlaybookHash, "playbook_file": in.PlaybookFile, "duplicate": duplicate}
	if path != "" {
		resp["playbook_path"] = path
	}
	if len(notes) > 0 {
		resp["notes"] = notes
	}
	if len(problems) > 0 {
		resp["playbook_problems"] = problems
	}
	return resp
}

// cleanIntake checks the form and returns the ask the matcher and the brief use, the callback_url, and (when refused) the field and why. Control characters are removed from every text.
func cleanIntake(req intakeRequest) (ask playbook.Ask, callback, field, msg string) {
	one := func(name, s string, max int) (string, string) {
		s = strings.TrimSpace(clitext.Clean(s))
		if strings.ContainsAny(s, "\r\n") {
			return "", name + " must be one line"
		}
		if len([]rune(s)) > max {
			return "", fmt.Sprintf("%s is longer than %d characters", name, max)
		}
		return s, ""
	}
	var m string
	if ask.Source, m = one("source", strings.ToLower(req.Source), 40); m != "" {
		return ask, "", "source", m
	}
	if !intakeSourceRE.MatchString(ask.Source) {
		return ask, "", "source", "source is required: a short word (letters, digits, - _ .) such as pagerduty"
	}
	if ask.ID, m = one("id", req.ID, intakeMaxID); m != "" {
		return ask, "", "id", m
	}
	if ask.Title, m = one("title", req.Title, intakeMaxTitle); m != "" {
		return ask, "", "title", m
	}
	if ask.Title == "" {
		return ask, "", "title", "title is required"
	}
	text := req.Text
	if text == "" {
		text = req.Body
	} else if req.Body != "" && req.Body != req.Text {
		return ask, "", "body", "text and body are the same field: send one"
	}
	ask.Text = strings.TrimSpace(clitext.Clean(text))
	if len([]rune(ask.Text)) > intakeMaxText {
		return ask, "", "text", fmt.Sprintf("text is longer than %d characters", intakeMaxText)
	}
	if ask.Severity, m = one("severity", req.Severity, intakeMaxSev); m != "" {
		return ask, "", "severity", m
	}
	labels := append([]string(nil), req.Labels...)
	if req.Label != "" {
		labels = append(labels, req.Label)
	}
	if len(labels) > intakeMaxLabels {
		return ask, "", "labels", fmt.Sprintf("at most %d labels", intakeMaxLabels)
	}
	for _, l := range labels {
		v, m := one("a label", l, intakeMaxLabel)
		if m != "" {
			return ask, "", "labels", m
		}
		if v != "" {
			ask.Labels = append(ask.Labels, v)
		}
	}
	if ask.Link, m = one("link", req.Link, intakeMaxURL); m != "" {
		return ask, "", "link", m
	}
	if ask.Link != "" {
		if m = webURLProblem(ask.Link); m != "" {
			return ask, "", "link", "link " + m
		}
	}
	if callback, m = one("callback_url", req.CallbackURL, intakeMaxURL); m != "" {
		return ask, "", "callback_url", m
	}
	if callback != "" {
		if m = webURLProblem(callback); m != "" {
			return ask, "", "callback_url", "callback_url " + m
		}
	}
	return ask, callback, "", ""
}

// webURLProblem says why s is not an http or https address without credentials ("" when it is).
func webURLProblem(s string) string {
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "must be an http or https address"
	}
	if u.User != nil {
		return "must not carry a user name or password"
	}
	return ""
}

// loadPlaybooks reads every playbook the computer has: Coral's own folder (<data folder>/playbooks) first, then <repo>/.coral/playbooks of each team's folder, in name order. A team in a worktree is
// the same repository as its source, so it is left out.
func (h *IntakeHandler) loadPlaybooks(ctx context.Context) ([]*playbook.Playbook, []playbook.Problem) {
	var all []*playbook.Playbook
	var problems []playbook.Problem
	add := func(dir, repo string) {
		if playbooksFolderLeaves(dir, repo) { // a link in the folder's path that leads out of the repository (or the data folder) reads nothing (Security's MUST, task #26443)
			problems = append(problems, playbook.Problem{File: dir, Reason: "the playbooks folder is a link that leaves the repository"})
			return
		}
		pbs, probs := playbook.Load(dir)
		for _, p := range pbs {
			if err := p.CheckTemplate(h.templateNames(ctx)); err != nil { // an unknown team.template makes the file invalid, naming the valid ones (#25118)
				probs = append(probs, playbook.Problem{File: p.File, Reason: err.Error()})
				continue
			}
			p.Dir = repo
			if members, ok := h.templateAgents(ctx, p.Team.Template, ""); ok { // models and capabilities against the template's seats; a repository's playbook may only narrow (#25142)
				if err := p.CheckMembers(playbookMembers(members)); err != nil {
					probs = append(probs, playbook.Problem{File: p.File, Reason: err.Error()})
					continue
				}
				if err := p.CheckRoles(workerNames(h.templateRoles(ctx, p.Team.Template)), playbookMembers(members)); err != nil {
					probs = append(probs, playbook.Problem{File: p.File, Reason: err.Error()})
					continue
				}
			}
			all = append(all, p)
		}
		problems = append(problems, probs...)
	}
	add(filepath.Join(h.sess.cfg.CoralDir(), "playbooks"), "")
	roots := map[string]bool{}
	if h.sess.teamStore != nil {
		teams, err := h.sess.teamStore.ListTeams(ctx, "")
		if err != nil {
			slog.Warn("[intake] the teams could not be listed", "error", err)
		}
		for _, t := range teams {
			if t.IsWorktree != 0 || t.WorkingDir == "" || !filepath.IsAbs(t.WorkingDir) {
				continue
			}
			roots[filepath.Clean(t.WorkingDir)] = true
		}
	}
	dirs := make([]string, 0, len(roots))
	for d := range roots {
		dirs = append(dirs, d)
	}
	sort.Strings(dirs)
	if len(dirs) > intakeMaxRoots {
		dirs = dirs[:intakeMaxRoots]
	}
	for _, d := range dirs {
		add(filepath.Join(d, filepath.FromSlash(playbook.SubDir)), d)
	}
	return all, problems
}

// playbooksFolderLeaves reports a playbooks folder whose real place is not where its path says: it resolves the folder and its base with safefs.Resolve (EvalSymlinks, and Windows junctions too) and requires the folder to be exactly <resolved base>/<the folder's path under the base>, compared as cleaned
// paths and not by prefix, so a link in .coral or in playbooks itself, or in any part above it, cannot lead the loader out. base is the repository, or "" for Coral's own folder, whose base is its data folder (the folder above playbooks).
// A folder that is not there is not a link (nothing is read from it), so it passes; any other resolve error refuses.
func playbooksFolderLeaves(dir, repo string) bool {
	base := repo
	if base == "" {
		base = filepath.Dir(dir)
	}
	rel, err := filepath.Rel(base, dir)
	if err != nil {
		return true
	}
	realDir, err := safefs.Resolve(dir)
	if err != nil {
		return !errors.Is(err, fs.ErrNotExist)
	}
	realBase, err := safefs.Resolve(base)
	if err != nil {
		return true
	}
	return filepath.Clean(realDir) != filepath.Join(filepath.Clean(realBase), rel)
}

// captureWriter takes a handler's answer so a route can read what another route said.
type captureWriter struct {
	h      http.Header
	status int
	body   bytes.Buffer
}

func (c *captureWriter) Header() http.Header { return c.h }
func (c *captureWriter) WriteHeader(code int) {
	if c.status == 0 {
		c.status = code
	}
}
func (c *captureWriter) Write(b []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	return c.body.Write(b)
}

// startTeam starts the Coding Team for the ask through the launch-team route itself, so every check and record of a launch applies and nothing is built twice. On success it returns the board's id and label;
// otherwise the status and body to answer with.
func (h *IntakeHandler) startTeam(r *http.Request, pb *playbook.Playbook, ask playbook.Ask, intakeID string, prepare func(ctx context.Context, boardID string, members []string) error) (boardID, label string, status int, failure map[string]any) {
	dir := pb.Team.Dir
	if dir != "" && pb.Dir != "" && !playbook.InsideRepo(pb.Dir, dir) {
		// A playbook that lives in a repository is that repository's to write: it can choose a folder inside it, not any folder of the computer. Only Coral's own playbooks folder may name any folder.
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_dir_outside_repo", "playbook": pb.Name, "playbook_file": playbookLabel(pb),
			"error": "team.dir of a playbook in a repository must be a folder inside that repository"}
	}
	if dir == "" {
		dir = pb.Dir
	}
	if dir == "" {
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_no_folder", "playbook": pb.Name,
			"error": "this playbook is in Coral's own playbooks folder and names no team.dir: it needs a folder to start the team in"}
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_folder_missing", "playbook": pb.Name, "playbook_file": playbookLabel(pb), "error": "the playbook's folder is not there" + pathNote(r, dir)}
	}
	agents, ok := h.templateAgents(r.Context(), pb.Team.Template, pb.Brief(ask))
	if t, made := h.AgentMadeTemplate(r.Context(), pb.Team.Template); !ok && made && !t.Approved { // an agent-made template starts nothing until the Operator approves its exact agents (task #26535)
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_template_unapproved", "playbook": pb.Name, "playbook_file": playbookLabel(pb),
			"error": "team.template names a template an agent made, and the Operator has not approved it yet: approve it on the Playbooks page, then ask again"}
	}
	if !ok {
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_template_missing", "playbook": pb.Name, "playbook_file": playbookLabel(pb),
			"error": "team.template names a team template this computer no longer has; it has: " + strings.Join(h.templateSlugs(r.Context()), ", ")}
	}
	// The members are read again here, as they are now: a saved template edited since the load cannot come out wider than the file was checked for (#25143).
	if err := pb.CheckNarrow(playbookMembers(agents)); err != nil {
		return "", "", http.StatusUnprocessableEntity, map[string]any{"ok": false, "code": "playbook_widens", "playbook": pb.Name, "playbook_file": playbookLabel(pb), "error": err.Error()}
	}
	agents = applyPlaybookMembers(pb, agents)
	roles := teamRoles(pb, h.templateRoles(r.Context(), pb.Team.Template), firstNonEmptyType(pb.Team.AgentType))
	for i := range roles {
		if roles[i].WorkingDir == "" {
			roles[i].WorkingDir = dir // a role with no folder of its own works in the team's (the launch route needs one)
		}
	}
	req := launchTeamRequest{
		BoardName:  intakeBoardName(pb.Name, ask.ID, intakeID),
		NewBoard:   true,
		WorkingDir: dir,
		AgentType:  pb.Team.AgentType,
		Agents:     agents,
	}
	req.WorkingMode = &struct {
		Mode               string `json:"mode"`
		DependencyGuidance bool   `json:"dependency_guidance"`
		CustomInstructions string `json:"custom_instructions"`
		AsksAreTasks       bool   `json:"asks_are_tasks"`
	}{Mode: "task_queue"}
	js, err := json.Marshal(req)
	if err != nil {
		return "", "", http.StatusInternalServerError, map[string]any{"ok": false, "code": "launch_failed", "error": "the team's request could not be made"}
	}
	var memberNames []string
	for _, m := range agents {
		memberNames = append(memberNames, m.Name)
	}
	lctx := context.WithValue(r.Context(), launchBeforeAgentsKey{}, func(pctx context.Context, boardID string) error {
		if err := h.seedRoles(pctx, boardID, roles); err != nil { // the roles are on the board before the first agent starts: its prompt lists them (#25143)
			slog.Warn("[intake] the team's roles were not saved", "board", boardID, "error", err)
			return errors.New("the team's roles could not be saved")
		}
		return prepare(pctx, boardID, memberNames)
	})
	lr := r.Clone(context.WithValue(lctx, teamLedKey{}, true)) // an ask started this team: its Orchestrator leads it on its own (#25132)
	lr.Body = io.NopCloser(bytes.NewReader(js))
	lr.ContentLength = int64(len(js))
	lr.Header = r.Header.Clone()
	lr.Header.Set("Content-Type", "application/json")
	cw := &captureWriter{h: http.Header{}}
	h.sess.LaunchTeam(cw, lr)
	var out map[string]any
	_ = json.Unmarshal(cw.body.Bytes(), &out)
	if cw.status != http.StatusOK || out["ok"] != true {
		msg, _ := out["error"].(string)
		if msg == "" {
			msg = "the team did not start"
		}
		code, _ := out["code"].(string)
		if code == "" {
			code = "launch_failed"
		}
		st := cw.status
		if st < 400 {
			st = http.StatusBadGateway
		}
		return "", "", st, map[string]any{"ok": false, "code": code, "playbook": pb.Name, "error": msg}
	}
	boardID, _ = out["board_id"].(string)
	label, _ = out["board_label"].(string)
	if boardID == "" {
		return "", "", http.StatusInternalServerError, map[string]any{"ok": false, "code": "launch_failed", "error": "the team started but its board is not known"}
	}
	return boardID, label, http.StatusOK, nil
}

var boardNameJunk = regexp.MustCompile(`[^a-z0-9]+`)

// intakeBoardName is the new team's name: the playbook's name and the ask's id when it is a plain word, else the intake's own id, so a team's name never comes from free text the caller chose.
func intakeBoardName(playbookName, askID, intakeID string) string {
	tail := strings.Trim(boardNameJunk.ReplaceAllString(strings.ToLower(askID), "-"), "-")
	if tail == "" || len(tail) > 24 {
		tail = strings.TrimPrefix(intakeID, "in-")
		if tail == "" {
			tail = uuid.NewString()[:8]
		}
	}
	name := playbookName + "-" + tail
	if len(name) > 63 {
		name = name[:63]
	}
	return strings.TrimRight(name, "-_")
}

// pathNote is ": <path>" for a caller who may see paths, nothing for anyone else.
func pathNote(r *http.Request, path string) string {
	if showPaths(r) {
		return ": " + path
	}
	return ""
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}

func firstWords(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return truncateRunes(s, 200)
}

// playbookMembers are a template's seats as the playbook's checks read them.
func playbookMembers(members []launchTeamAgent) []playbook.Member {
	out := make([]playbook.Member, 0, len(members))
	for _, m := range members {
		pm := playbook.Member{Name: m.Name}
		if m.Capabilities != nil {
			pm.Allow, pm.Deny = m.Capabilities.Allow, m.Capabilities.Deny
		}
		out = append(out, pm)
	}
	return out
}

// applyPlaybookMembers puts the playbook's team.models and team.capabilities on the members that name them (#25142). A name that is no member was noted at load and is ignored here.
func applyPlaybookMembers(pb *playbook.Playbook, members []launchTeamAgent) []launchTeamAgent {
	for i := range members {
		if m := pb.ModelOf(members[i].Name); m != "" {
			members[i].Model = m
		}
		if len(pb.Team.Capabilities) == 0 {
			continue
		}
		// A member whose template names no capabilities (a saved one) has the launch's default: a deny of the playbook's still applies to it, as the list it adds to (#25143).
		var have agent.Capabilities
		if members[i].Capabilities != nil {
			have = *members[i].Capabilities
		}
		allow, deny := pb.Narrowed(playbook.Member{Name: members[i].Name, Allow: have.Allow, Deny: have.Deny})
		if len(allow) > 0 || len(deny) > 0 {
			members[i].Capabilities = &agent.Capabilities{Allow: allow, Deny: deny}
		}
	}
	return members
}

func workerNames(ws []board.Worker) []string {
	out := make([]string, 0, len(ws))
	for _, w := range ws {
		out = append(out, w.Name)
	}
	return out
}

// firstNonEmptyType is the agent type a role a playbook defines takes when it names none: the playbook's team type, else Claude.
func firstNonEmptyType(t string) string {
	if t == "" || t == "terminal" {
		return "claude"
	}
	return t
}
