// Launching a team (moved out of sessions_launch.go, #5003; no behaviour change).

package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/coralnames"
	"github.com/subgentic/coral/internal/custommodes"
	"github.com/subgentic/coral/internal/logsafe"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentmodels"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/naming"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tracking"
)

// launchTeamAgent is one member of a team launch.
type launchTeamAgent struct {
	Name         string                 `json:"name"`
	Prompt       string                 `json:"prompt"`
	Capabilities *agent.Capabilities    `json:"capabilities"`
	AgentType    string                 `json:"agent_type"`
	Model        string                 `json:"model"`
	Thinking     string                 `json:"thinking"` // #4969
	Flags        []string               `json:"flags"`
	Tools        []string               `json:"tools"`
	MCPServers   json.RawMessage        `json:"mcpServers"` // refused: not supported (#3644)
	Hooks        map[string]interface{} `json:"hooks"`
	Knowledge    string                 `json:"knowledge"`
	// Skills are approved skills this member is told about besides the team's (#12023): ids from the Skills Store.
	Skills []string `json:"skills"`
	// PermissionMode names Default and nothing else (#10362): a member whose form says Default sends no flag, which is the same request as "nothing chosen" (the saved default, or Auto); this says it.
	PermissionMode string `json:"permission_mode"`
	// ReviewsOnly and ReviewAreas (#8957): the member takes review tasks only, and which areas it reviews (empty: every area). Applied when the member subscribes to the team's board.
	ReviewsOnly bool     `json:"reviews_only"`
	ReviewAreas []string `json:"review_areas"`
	// Reminders are the role's reminders (#21019): created for the member when a person launches the team, under the reminders' own limits.
	Reminders []templateReminder `json:"reminders"`
	// grantedMode is the mode the cap gave this member when an agent launched the team (#14336): never read from the request.
	grantedMode string `json:"-"`
}

// launchTeamRequest is a team launch's body.
// teamLedKey is the request context value only IntakeHandler.startTeam sets: the team it starts is led by its Orchestrator on its own (#25132). It is not part of the launch body, so no caller can ask for it.
type teamLedKey struct{}

func teamLedByIntake(ctx context.Context) bool { v, _ := ctx.Value(teamLedKey{}).(bool); return v }

type launchTeamRequest struct {
	BoardName         string            `json:"board_name"`
	BoardID           string            `json:"board_id"`         // relaunch on this board (#3536)
	NewBoard          bool              `json:"new_board"`        // create another board even if the name exists
	RenameOldBoard    bool              `json:"rename_old_board"` // relabel the one team with this name <name>-YYYY-MM-DD, then start the new one (#19724)
	WorkingDir        string            `json:"working_dir"`
	HomeFolderAsk     bool              `json:"home_folder_ask"`     // the page can answer the home-folder question (#13425)
	ConfirmHomeFolder bool              `json:"confirm_home_folder"` // the person said Launch anyway to the home-folder question (#13425)
	CreateDir         bool              `json:"create_dir"`          // the folder is the suggested <home>/Coral/<name>: make it (#11258)
	CreateNewFolder   bool              `json:"create_new_folder"`   // the folder is a new one the person chose inside an existing folder, and step 1 said Coral makes it (#12833)
	AgentType         string            `json:"agent_type"`
	Flags             []string          `json:"flags"`
	BoardServer       string            `json:"board_server"`
	Backend           string            `json:"backend"`
	BoardType         string            `json:"board_type"`
	Worktree          bool              `json:"worktree"`
	BaseBranch        string            `json:"base_branch"`
	Agents            []launchTeamAgent `json:"agents"`
	// Skills are approved skills every member is told about (#12023): ids from the Skills Store.
	Skills             []string `json:"skills"`
	TeamKnowledgeIndex string   `json:"team_knowledge_index"`
	// HealthMonitor true turns the team's health check on; false turns it OFF for a team that has no stored setting yet (a new team: the person unticked the box, and the default is on since #14091); absent, or false for a team
	// that already has a setting, leaves the team's setting as it is, so a relaunch never turns off a check the operator turned on.
	HealthMonitor *bool `json:"health_monitor"`
	// TrustFolder is the person's tick on an existing folder: "Trust this folder: its settings and tools can run" (#11889). A folder this launch makes is trusted without it; only the person's dashboard is heard.
	TrustFolder bool `json:"trust_folder"`
	WorkingMode *struct {
		Mode               string `json:"mode"`
		DependencyGuidance bool   `json:"dependency_guidance"`
		CustomInstructions string `json:"custom_instructions"`
		AsksAreTasks       bool   `json:"asks_are_tasks"`
	} `json:"working_mode"`
	WorkflowPresets []struct {
		ID           string `json:"id"`
		Name         string `json:"name"`
		Instructions string `json:"instructions"`
		Builtin      bool   `json:"builtin"`
	} `json:"workflow_presets"`
	// Workers are the team's roles: the agents its Orchestrator may launch for a task, saved on the board before the first member starts so its prompt lists them; RolesOnly turns the board's
	// roles_only on when the team has any (the New team dialog's Workers tab, task #25214, design #25133). Only the Operator sends them: an agent's token cannot write a team's workers.
	Workers   []board.Worker `json:"workers"`
	RolesOnly bool           `json:"roles_only"`
}

// launchBeforeAgentsKey carries, in a request's context, a func(ctx, boardID) error that LaunchTeam calls once the board and team record exist and before the first member starts (the intake's goal, #25124).
type launchBeforeAgentsKey struct{}

// launchPrepareFailed is the code of a launch stopped because that func failed.
const launchPrepareFailed = "launch_prepare_failed"

// LaunchTeam launches multiple agents on a shared message board: the board decided and the request checked
// before anything is written, then the template's knowledge, working mode and presets restored, the worktree
// and the team record made, and each named member launched (one member's failure is its entry's error).
// POST /api/sessions/launch-team
func (h *SessionsHandler) LaunchTeam(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	var body launchTeamRequest
	if !readJSON(w, r, &body) {
		return
	}
	r, collabF := withCollabFacts(r) // what a server collaborator's launch makes is told in its Activity row (#29436)
	if refuseCollabOverrides(w, r, collabTeamOverrides(body)) {
		return // a server collaborator's team is the computer's default and nothing more (#28585)
	}
	body.WorkingDir = expandLaunchHome(body.WorkingDir) // ~ is this computer's home, whichever computer's dashboard sent it (task #25983)
	for i := range body.Workers {
		body.Workers[i].WorkingDir = expandLaunchHome(body.Workers[i].WorkingDir)
	}
	// A team is a handful of agents; a launch-team that names hundreds would start that many CLI processes (an agent token may call
	// this, #4602). The larger ceiling on live sessions an agent token started is a separate setting.
	if len(body.Agents) > maxLaunchTeamAgents {
		writeErrorWith(w, http.StatusBadRequest, fmt.Sprintf("a team can have at most %d agents per launch", maxLaunchTeamAgents), map[string]any{"code": "too_many_agents", "max": maxLaunchTeamAgents})
		return
	}
	linked := linkedLaunch(r.Context())
	if !linked && refuseAgentNewTeam(w, r, body.BoardID, body.BoardName, body.BoardServer, body.NewBoard, body.RenameOldBoard) { // before anything is made or renamed
		return
	}
	if h.refuseAgentLaunchOverLimit(w, r, len(body.Agents)) {
		return
	}
	if (len(body.Workers) > 0 || body.RolesOnly) && !callerActor(r).IsOperator() {
		writeError(w, http.StatusForbidden, "operator_only", "only the Operator can give a team its workers")
		return
	}
	if msg := checkLaunchWorkers(body.Workers); msg != "" { // the workers are checked before anything is written: a bad one is the person's to fix, not one to leave out
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{"field": "workers", "code": "bad_worker"})
		return
	}
	// Every skill the launch names is checked before anything is written: approved ones only, the same refusal for a pending, removed or unknown one.
	for i, ids := range append([][]string{body.Skills}, memberSkills(body.Agents)...) {
		if _, serr := h.resolveSkillIDs(r.Context(), ids); serr != nil {
			who := "the team"
			if i > 0 {
				who = fmt.Sprintf("agent %q", body.Agents[i-1].Name)
			}
			writeErrorWith(w, http.StatusBadRequest, who+": "+serr.Error(), map[string]any{"field": "skills"})
			return
		}
	}
	for _, a := range body.Agents {
		if mcpGiven(a.MCPServers) {
			errBadRequest(w, fmt.Sprintf("agent %q: %s", a.Name, errMCPNotSupported))
			return
		}
		if _, custom := custommodes.IDOf(a.PermissionMode); custom && agentCaller(r) { // #15950: only the Operator picks a custom mode; an agent may not start a less-restricted agent
			errBadRequest(w, fmt.Sprintf("agent %q: an agent cannot start another agent in a custom permission mode", a.Name))
			return
		} else if a.PermissionMode != "" && a.PermissionMode != "default" && !custom {
			errBadRequest(w, fmt.Sprintf("agent %q: permission_mode can only be \"default\" or a custom mode's \"custom:<id>\"; any other mode is sent as the CLI's own flags", a.Name))
			return
		}
		if a.ReviewsOnly || len(a.ReviewAreas) > 0 {
			if cloud.Tunneled(r) {
				errBadRequest(w, fmt.Sprintf("agent %q: the review settings are not offered through Coral Hub", a.Name))
				return
			}
			if agentCaller(r) { // an agent may start agents on its own team: one it made reviews-only could take and approve its own pooled review
				errForbidden(w, fmt.Sprintf("agent %q: only the Operator sets review settings", a.Name))
				return
			}
			if _, aerr := board.NormalizeReviewAreas(a.ReviewAreas); aerr != nil {
				errBadRequest(w, fmt.Sprintf("agent %q: %s", a.Name, strings.TrimPrefix(aerr.Error(), board.ErrReviewArea.Error()+": ")))
				return
			}
		}
	}
	// A team in a git worktree is an experimental feature, off unless the person turned it on (#12746): a request for one, from any page or agent, is refused while it is off, before anything is written.
	if body.Worktree {
		st, err := h.ss.GetSettings(r.Context())
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		if !setreg.Bool(st, setreg.LaunchInWorktree) {
			errBadRequest(w, WorktreeLaunchOffMessage)
			return
		}
	}
	// Through the Coral Hub, a team with any member that skips permission prompts needs the owner's local switch, checked
	// before anything is written or started (#126 F4). A member that is exactly one of the owner's saved templates may keep
	// its allow rules, tools and hooks; its flags are checked all the same.
	if dialogLaunch(r) { // a launch from the dashboard's own dialog waits for the notice when any member would start in the new default (#14353)
		settings, _ := h.ss.GetSettings(r.Context())
		if h.refuseUnseenDisclosure(w, r, teamUsesNewDefault(body, settings)) {
			return
		}
	}
	if cloud.Tunneled(r) {
		settings, err := h.ss.GetSettings(r.Context())
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		if refuseHubSkip(w, r, h.ss, teamAsksToSkip(body, settings, h.customFlagsOf(r.Context()))) {
			return
		}
	}
	// Which board the team joins or starts (#3536), decided before anything is written
	// (knowledge files, working mode, presets, worktrees, the teams row). From here on
	// body.BoardName is the board's id.
	// The base branch reaches git: never an option, and checked before anything is created
	// (#3601, weak site W24).
	if body.Worktree && body.BaseBranch != "" {
		if err := gitutil.ValidRef(body.BaseBranch); err != nil {
			errBadRequest(w, "base_branch: "+err.Error())
			return
		}
	}
	if body.Worktree && h.refuseCollabWorktree(w, r, body.WorkingDir, body.BaseBranch) { // a server collaborator's team worktree: an existing branch as its base, under the cap (#29436)
		return
	}
	if collabF != nil {
		collabF.skills = len(body.Skills)
		for _, a := range body.Agents {
			collabF.skills += len(a.Skills)
		}
		if body.Worktree {
			collabF.worktree = "team"
		}
	}
	boardCreated := false // this request made the board (and so takes it back if nobody starts)
	if body.BoardName != "" || body.BoardID != "" {
		key, created, ok := h.launchBoardWith(w, r, body.BoardID, body.BoardName, body.NewBoard, body.RenameOldBoard)
		if !ok {
			return
		}
		body.BoardName = key
		boardCreated = created
	}
	if h.refuseAgentLaunchWhileAccessOff(w, r, body.BoardName, body.BoardServer, boardCreated) {
		h.rollBackTeamLaunch(context.WithoutCancel(r.Context()), body, 0, "", false, boardCreated)
		return
	}
	if h.refuseAgentLaunchRolesOnly(w, r, body.BoardName, body.BoardServer, boardCreated) {
		h.rollBackTeamLaunch(context.WithoutCancel(r.Context()), body, 0, "", false, boardCreated)
		return
	}
	// An agent on a team whose grant is on starts agents in that team's folders, wherever they are placed (#13891, #13903).
	if !linked && h.refuseAgentLaunchOutsideTeam(w, r, body.WorkingDir) { // a linked launch may use any folder that passed linkedTeamFolder (#27313)
		h.rollBackTeamLaunch(context.WithoutCancel(r.Context()), body, 0, "", false, boardCreated)
		return
	}
	h.restoreTeamTemplate(r.Context(), &body)

	memberTypes, skippedMembers := teamMemberTypes(body)
	attempt := tracking.StartLaunch(tracking.KindTeam, tracking.TeamProvider(memberTypes), h.launchBackendLabel(body.Backend), len(body.Agents), false)
	// A launch refused before anything started takes back the board this request made, so fixing the field and launching again with the same name goes through (#6701, UI/UX's #6723).
	takeBoardBack := func() {
		h.rollBackTeamLaunch(context.WithoutCancel(r.Context()), body, 0, "", false, boardCreated)
	}
	refuse := func(category, msg string) {
		attempt.Finish(tracking.OutcomeFailure, category, 0, len(body.Agents))
		takeBoardBack()
		errBadRequest(w, msg)
	}
	if msg, category := checkTeamRequestFor(body); msg != "" {
		refuse(category, msg)
		return
	}
	if askAboutHomeFolder(w, r, body.WorkingDir, body.HomeFolderAsk, body.ConfirmHomeFolder) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailHomeFolderAsked, 0, len(body.Agents))
		takeBoardBack() // the question comes before anything is made: the board a new name made goes again
		return
	}
	if msg := homePathRefusal(body.WorkingDir); msg != "" { // before a record or a worktree is made from it (#27003)
		refuse(tracking.FailWorkdirUnavailable, msg)
		return
	}
	msg, madeDir := createTeamDirReport(body.WorkingDir, body.CreateDir, h.cfg.CoralRoot)
	if msg == "" && body.CreateNewFolder && !body.CreateDir {
		if msg = newFolderCallerRefusal(r); msg == "" {
			// A folder the person typed and Coral made is NOT one Coral suggested: only the suggested folder is trusted without the tick (#11889). This one follows the Trust switch like any other folder (#12882:
			// the switch said off, the launch trusted it anyway and showed an error for it in a shared place), so its being made does not go into madeDir.
			var made bool
			if msg, made = createChosenFolder(body.WorkingDir); made {
				startGit(filepath.Clean(body.WorkingDir)) // step 1 says Coral makes the folder and starts git in it: a typed folder as the suggested one (task #27951)
			}
		}
	}
	if msg != "" {
		refuse(tracking.FailWorkdirUnavailable, msg)
		return
	}
	// From here a worktree, a team record and terminals are made: the team launches to its end whatever the request does, with a bound that grows with
	// the team (#5213).
	ctx, cancel := lifecycleCtxN(viaHub(r.Context(), r), len(body.Agents))
	defer cancel()
	workingDir, worktreePath, branchCreated, wtErr := h.createTeamWorktree(ctx, body)
	if wtErr != nil {
		var missing *gitutil.BranchMissingError
		if errors.As(wtErr, &missing) { // the one a dashboard shows under the Base Branch field, with the branches to pick from (#6701)
			attempt.Finish(tracking.OutcomeFailure, tracking.FailWorktreeFailed, 0, len(body.Agents))
			takeBoardBack()
			writeBranchMissing(w, missing)
			return
		}
		refuse(tracking.FailWorktreeFailed, wtErr.Error())
		return
	}
	teamID := h.createTeamRecord(ctx, body, workingDir, worktreePath)
	trustReply := h.trustTeamFolder(r, body, workingDir, madeDir, worktreePath != "") // before any agent starts, so no card is drawn for it (#11889)

	// Load settings once so we can fall back to per-type default_model_<type>. A read that fails
	// stops the team before any agent starts: the loop below would otherwise start its agents
	// without the configured CLI path (#4350).
	userSettings, err := h.launchSettings(ctx)
	if err != nil {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailSpawnFailed, 0, len(body.Agents))
		h.rollBackTeamLaunch(ctx, body, teamID, worktreePath, branchCreated, boardCreated)
		writeError(w, http.StatusServiceUnavailable, "", err.Error())
		return
	}
	// An agent never starts a less-restricted agent (#4032): the team's own flags and each
	// member's choices are limited, except a member that is exactly an entry of a team template
	// the Operator saved (saved_team_templates, which an agent's token can't write).
	fromAgent := agentCaller(r)
	teamFlagsAsked := body.Flags // what the team's flags asked for: the cap reads their mode for every member that has no flags of its own
	if fromAgent {
		body.Flags = keepAgentLaunchFlags(body.Flags)
	}
	var authority callerAuthority
	if fromAgent {
		authority = h.callerAuthorityOf(ctx, r) // read once, from the launching agent's stored row (#14336)
	}
	// A team the Operator launches starts with its Orchestrator holding the grant, on (#13891). Only when the Operator made the call and the team is new: an agent's launch-team, a relaunch of a team
	// that has a board, and a board that already has a grant row never get one.
	seedGrant := h.bs != nil && body.BoardName != "" && boardCreated && !fromAgent && launchedByOperator(r)
	if h.bs != nil && body.BoardName != "" && boardCreated && !seedGrant { // a new team the Operator did not launch starts with the grant OFF: the default for a board's one Orchestrator is the Operator's own teams' (#19507)
		if err := h.bs.SeedOrchGrantOff(ctx, body.BoardName); err != nil {
			log.Printf("the new team's Orchestrator grant was not written (%s): %v", body.BoardName, err)
		}
	}
	// A caller that has something to make before any agent runs (an ask's goal, #25124) gets the board's id here; a failure stops the launch and takes it back.
	if prepare, _ := r.Context().Value(launchBeforeAgentsKey{}).(func(context.Context, string) error); prepare != nil && body.BoardName != "" {
		if perr := prepare(ctx, body.BoardName); perr != nil {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailSpawnFailed, 0, len(body.Agents))
			h.rollBackTeamLaunch(ctx, body, teamID, worktreePath, branchCreated, boardCreated)
			writeErrorWith(w, http.StatusInternalServerError, perr.Error(), map[string]any{"ok": false, "code": launchPrepareFailed, "board": body.BoardName, "rolled_back": true})
			return
		}
	}
	if teamLedByIntake(r.Context()) && boardCreated && h.bs != nil && body.BoardName != "" { // only the intake's own request, and only for a board this launch made: never from the request body, never an existing team (#25132). Before any member starts: the Orchestrator's first prompt is already the team-leading one
		if err := h.bs.SetTeamLed(ctx, body.BoardName, true); err != nil {
			log.Printf("[launch-team] the team-led setting was not written for %s: %v", body.BoardName, err)
		}
	}
	if h.bs != nil && body.BoardName != "" && (len(body.Workers) > 0 || body.RolesOnly) { // the team's workers are on the board before its first member starts: the Orchestrator's prompt lists them
		if serr := seedTeamRoles(ctx, h.bs, body.BoardName, body.Workers, body.RolesOnly, "[launch-team]"); serr != nil {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailSpawnFailed, 0, len(body.Agents))
			h.rollBackTeamLaunch(ctx, body, teamID, worktreePath, branchCreated, boardCreated)
			writeErrorWith(w, http.StatusInternalServerError, "the team's workers could not be saved", map[string]any{"ok": false, "code": launchPrepareFailed, "board": body.BoardName, "rolled_back": true})
			return
		}
	}
	var launched []map[string]any
	var categories []string // the analytics category of each member that failed
	firstFailure := ""
	seatAt := teamSeatIndex(body.Agents)
	for memberAt, agentDef := range body.Agents {
		if agentDef.Name == "" {
			continue
		}
		memberType := body.AgentType
		if agentDef.AgentType != "" {
			memberType = agentDef.AgentType
		}
		savedMember := fromAgent && !linked && inSavedTeamTemplate(userSettings, agentDef, memberType) // no saved-template exception on a linked launch (#27313)
		if fromAgent {
			// An agent never starts an agent that can do more without asking than itself, and a member that names nothing gets the new default capped by the launching agent (#14336, the one rule that
			// replaced #4032, #5901, #7576, #11713 and #7552), except that a member exactly an entry of a template the Operator saved keeps its own flags, capabilities, tools and hooks. Refused: not
			// started, a setup problem (the category "" makes an all-refused team a 422), as the Hub's refusal of a member is.
			askedFlags := agentDef.Flags
			if len(askedFlags) == 0 {
				askedFlags = teamFlagsAsked
			}
			grant, refusal := capAgentLaunchFor(authority, agentLaunchAsk{
				AgentType: memberType, Flags: askedFlags, PermissionMode: agentDef.PermissionMode, Caps: agentDef.Capabilities, Tools: agentDef.Tools, Hooks: agentDef.Hooks,
				OnBoard: body.BoardName != "" || body.BoardID != "", SavedTemplate: savedMember, DefaultMode: defaultModeFor(memberType, userSettings),
			})
			if refusal != nil {
				launched = append(launched, map[string]any{"name": agentDef.Name, "error": refusal.Message, "code": refusal.Code})
				categories = append(categories, "")
				continue
			}
			agentDef.Flags, agentDef.Capabilities, agentDef.Tools, agentDef.Hooks = grant.Flags, grant.Caps, grant.Tools, grant.Hooks
			agentDef.grantedMode = grant.Mode
		}
		if code, msg, stopped := h.hubMemberStopped(ctx, r, body, agentDef); stopped {
			// Not started, and a setup problem (the category "" makes an all-refused team a 422), never a server fault (#5839).
			launched = append(launched, map[string]any{"name": agentDef.Name, "error": msg, "code": code})
			categories = append(categories, "")
			continue
		}
		// An agent's team launch is logged and held to the board's caps one member at a time, in the same statement as a single launch (#11432): a team is not a way round them.
		lifeID, lifeGrant, lifeErr := h.reserveAgentLaunch(r, h.accountingBoard(r, body.BoardName, body.BoardServer), agentDef.Name)
		if lifeErr != nil {
			code, msg := capRefusal(lifeErr, lifeGrant)
			launched = append(launched, map[string]any{"name": agentDef.Name, "error": msg, "code": code})
			categories = append(categories, "")
			continue
		}
		// A member that names no mode starts in the new default of its type (#14336: Auto for Claude and Codex, Bypass for Hermes and opencode), or the Operator's saved default, as a single launch does;
		// for an agent's launch it is the default CAPPED by the launching agent (above). A member whose form says Default sends it, and starts in Default (#10362, the form's own pick).
		entry, category := func() (map[string]any, string) {
			if seedGrant { // the seat of a team the Operator is starting gets its grant right after it starts (#13891): its first prompt is built as if it were on already (#17622)
				grantStarting.Store(body.BoardName, true)
				defer grantStarting.Delete(body.BoardName) // also when the start panics: the mark never outlives the member's start (#17662)
			}
			return h.launchTeamMember(ctx, body, agentDef, userSettings, workingDir, worktreePath, teamID, !fromAgent && !teamIsRelaunch(body) && autoDefaultAllowed(ctx, r, h.ss), (!fromAgent || linked) && memberAt == seatAt)
		}()
		_, memberFailed := entry["error"]
		sidMade, _ := entry["session_id"].(string)
		h.endAgentLaunch(ctx, h.accountingBoard(r, body.BoardName, body.BoardServer), lifeID, !memberFailed, launcherWords(h.orchActorOf(r))+" started "+orchName(agentDef.Name), sidMade)
		if category != "" && firstFailure == "" {
			firstFailure = category
		}
		if _, bad := entry["error"]; bad {
			categories = append(categories, category)
		}
		if _, bad := entry["error"]; !bad && worktreePath != "" {
			if sid, _ := entry["session_id"].(string); sid != "" {
				h.recordWorktreeRow(ctx, sid, worktreePath)
			}
		}
		if _, bad := entry["error"]; !bad && seedGrant && board.ClaimsOrchestrator(agentDef.Name, "") {
			if sid, _ := entry["session_id"].(string); sid != "" {
				h.seedTeamGrant(ctx, body.BoardName, sid)
				seedGrant = false // the first Orchestrator the launch started is the seat
			}
		}
		if _, bad := entry["error"]; !bad && !fromAgent && h.templateReminders != nil && len(agentDef.Reminders) > 0 {
			if sid, _ := entry["session_id"].(string); sid != "" {
				made, left := h.templateReminders(ctx, body.BoardName, sid, agentDef.Reminders)
				entry["reminders"] = map[string]any{"made": made, "left_out": left}
			}
		}
		launched = append(launched, entry)
	}
	finishTeamLaunch(attempt, launched, skippedMembers, firstFailure, len(body.Agents))

	started := 0
	for _, m := range launched {
		if _, bad := m["error"]; !bad {
			started++
		}
	}
	if started == 0 {
		// Nobody started: an error, not ok:true over an empty team. What this request made (the team record, the worktree, the board
		// when it made it) is taken back, so a retry starts clean.
		h.rollBackTeamLaunch(ctx, body, teamID, worktreePath, branchCreated, boardCreated)
		status, code := http.StatusInternalServerError, "team_launch_failed"
		if len(categories) == 0 {
			status, code = http.StatusBadRequest, "no_named_agents"
		} else if allConfigurationFailures(categories) {
			status = http.StatusUnprocessableEntity
		}
		writeErrorWith(w, status, teamLaunchFailureMessage(launched), map[string]any{"ok": false, "code": code, "board": body.BoardName, "agents": launched, "rolled_back": true})
		return
	}
	resp := map[string]any{"ok": true, "board": body.BoardName, "board_id": body.BoardName, "board_label": h.boardLabel(body.BoardName), "agents": launched}
	h.collabRecordLaunch(r, "team", body.BoardName) // a collaborator may end or delete only what they started (#28585)
	for _, m := range launched {
		if sid, _ := m["session_id"].(string); sid != "" {
			h.collabRecordLaunch(r, "session", sid)
		}
	}
	noteCollabLaunch("launch_team", body.BoardName, body.BoardName, body.BoardName, r)
	h.addLaunchNotice(ctx, resp)
	if teamID > 0 {
		resp["team_id"] = teamID
	}
	if trustReply != nil {
		resp["trust_folder"] = trustReply
	}
	if started < len(launched) {
		resp["partial"] = true // some members started, the others' entries carry their error
		resp["started"], resp["failed"] = started, len(launched)-started
	}
	writeJSON(w, http.StatusOK, resp)
}

// allConfigurationFailures says whether every failed member failed for a reason in the setup (no CLI found, no terminal backend, a
// folder that is not there): the request can't succeed as it is, a 422. Anything else is the server's (500).
func allConfigurationFailures(categories []string) bool {
	for _, c := range categories {
		switch c {
		case tracking.FailProviderMissing, tracking.FailProviderUnrunnable, tracking.FailBackendUnavailable, tracking.FailWorkdirUnavailable:
		case "": // a saved default model that is not a model ID (launchTeamMember gives that failure no analytics category): a Settings problem
		default:
			return false
		}
	}
	return len(categories) > 0
}

// teamLaunchFailureMessage names each member's error, for a launch in which none started.
func teamLaunchFailureMessage(launched []map[string]any) string {
	var parts []string
	for _, m := range launched {
		if e, bad := m["error"]; bad {
			parts = append(parts, fmt.Sprintf("%v: %v", m["name"], e))
		}
	}
	if len(parts) == 0 {
		return "no agent in the team has a name"
	}
	return "no agent in the team started (" + strings.Join(parts, "; ") + ")"
}

// rollBackTeamLaunch takes back what a team launch that started nobody made: its team record, its worktree, and the board when this
// request created it and nothing else has used it since (a board that was already there, or that holds a message, a task or a member, is never deleted). Failures are logged. What
// restoreTeamTemplate wrote (knowledge files, working mode, presets) is not taken back: it goes with a board this request created, and on a
// board that was already there it is the template the Operator asked to restore.
func (h *SessionsHandler) rollBackTeamLaunch(ctx context.Context, body launchTeamRequest, teamID int64, worktreePath string, branchCreated, boardCreated bool) {
	if teamID > 0 && h.teamStore != nil {
		// DeleteTeam removes only a stopped team, and this one has no member to stop.
		err := h.teamStore.UpdateTeamStatus(ctx, teamID, "stopped")
		if err == nil {
			err = h.teamStore.DeleteTeam(ctx, teamID)
		}
		if err != nil {
			log.Printf("[launch-team] could not remove the empty team record %d: %v", teamID, err)
		}
	}
	if worktreePath != "" {
		if out, err := gitutil.Command(ctx, body.WorkingDir, "worktree", "remove", "--force", "--", worktreePath).CombinedOutput(); err != nil {
			log.Printf("[launch-team] could not remove the empty team's worktree %s: %v: %s", logsafe.Dir(worktreePath), err, strings.TrimSpace(string(out)))
		} else if branchCreated {
			// The branch this request made; one that was already there (a previous run's work) stays.
			branch := coralnames.TeamBranch(body.BoardName)
			if out, err := gitutil.Command(ctx, body.WorkingDir, "branch", "-D", "--", branch).CombinedOutput(); err != nil {
				log.Printf("[launch-team] could not remove the empty team's branch %s: %v: %s", branch, err, strings.TrimSpace(string(out)))
			}
		}
	}
	if boardCreated && h.bs != nil && body.BoardName != "" {
		// Only while the board still holds nothing this launch did not make: another launch, or an agent that joined, between the failure and here
		// (a member joins a board by itself) means the board is theirs now (#5762).
		deleted, err := h.bs.DeleteProjectIfUnused(ctx, body.BoardName)
		switch {
		case err != nil:
			log.Printf("[launch-team] could not remove the empty team's board %s: %v", body.BoardName, err)
		case !deleted:
			log.Printf("[launch-team] kept the board %s of the team that started nobody: something else joined or used it meanwhile", body.BoardName)
		}
	}
}

// teamAsksToSkip reports whether any member of a team launch asks to skip permission prompts, with the flags
// launchTeamMember gives it (its own, or the team's when it has none): flags that do (agent.SkipsPermissionPrompts), for
// every member; or capability allow rules, tools or hooks, unless the member is exactly an agent of a team template the
// owner saved (inSavedTeamTemplate, every field). The built-in templates are not the owner's choice: their allow rules
// count (#126 F4, the Orchestrator's decision). One member is enough to refuse the team.
func teamAsksToSkip(body launchTeamRequest, settings map[string]string, custom customFlagsFor) bool {
	for _, def := range body.Agents {
		if memberAsksToSkip(body, def, settings, custom) {
			return true
		}
	}
	return false
}

// teamUsesNewDefault is whether any member of the team would start in the new default (a member that names no mode, flags or saved default, on a team that is not a relaunch).
func teamUsesNewDefault(body launchTeamRequest, settings map[string]string) bool {
	for _, def := range body.Agents {
		agentType, flags := body.AgentType, def.Flags
		if def.AgentType != "" {
			agentType = def.AgentType
		}
		if len(flags) == 0 {
			flags = body.Flags
		}
		if memberDefaultSkips(body, def, settings, agentType, flags) {
			return true
		}
		// the form writes its shipped Auto as the CLI's own flags: judged by what they say, unless the member names Default, the owner saved a default, or it is a relaunch (#14353)
		if !teamIsRelaunch(body) && !modeNamed(def.PermissionMode) && savedDefaultMode(settings) == "" && effectiveLaunchSkips(agentType, flags) {
			return true
		}
	}
	return false
}

// teamIsRelaunch is a launch on a board that already exists, named by its id (#3536): the new default is for NEW teams, so a member of a relaunch that names no mode keeps what it had, the CLI's own
// confirm mode (a saved template stores no mode), and the Hub gate does not count the new default for it (#14336, build item 3). An explicit mode, flags or capabilities are what they say.
func teamIsRelaunch(body launchTeamRequest) bool {
	return body.BoardID != "" && !body.NewBoard
}

// customFlagsFor resolves a custom permission mode (#15950) for a gate: the flags the mode adds to a launch of agentType, and false when it cannot be resolved (deleted, for another agent, no longer
// passing its checks, unreadable).
type customFlagsFor func(agentType, mode string) ([]string, bool)

// customFlagsOf is the resolver a request's gates use: the stored mode, checked again as a launch checks it.
func (h *SessionsHandler) customFlagsOf(ctx context.Context) customFlagsFor {
	return func(agentType, mode string) ([]string, bool) {
		extra, _ := h.customModeFlags(ctx, agentType, mode)
		return extra, extra != nil
	}
}

// memberAsksToSkip is teamAsksToSkip for one member. A member in a custom mode is judged by the flags the mode adds, as a launch runs them; one whose mode cannot be resolved counts as skipping
// (Security, #15950: the gate fails closed, whatever the launch later does with a mode that is gone).
func memberAsksToSkip(body launchTeamRequest, def launchTeamAgent, settings map[string]string, custom customFlagsFor) bool {
	agentType, flags := body.AgentType, def.Flags
	if def.AgentType != "" {
		agentType = def.AgentType
	}
	if len(flags) == 0 {
		flags = body.Flags
	}
	if _, isCustom := custommodes.IDOf(def.PermissionMode); isCustom {
		extra, ok := custom(agentType, def.PermissionMode)
		if !ok {
			return true
		}
		if len(def.Flags) == 0 {
			flags = stripAgentPermissionFlags(flags) // the team's own permission flags are not this member's: the launch drops them for its custom mode, so the gate judges the mode alone (#16388)
		}
		flags = append(append([]string{}, flags...), extra...)
	}
	if agent.SkipsPermissionPrompts(agentType, flags) {
		return true
	}
	if memberDefaultSkips(body, def, settings, agentType, flags) {
		return true
	}
	return hubWidens(def.Capabilities, def.Tools, def.Hooks) && !inSavedTeamTemplate(settings, def, agentType)
}

// memberDefaultSkips reports whether a member that NAMES NO MODE would start in a mode that skips the prompts because of the new default (#14336, Security's MUST 2 on #14333): Auto for Claude and Codex,
// Bypass for Hermes and opencode. A Coral Hub launch of such a member is held to the same switch as a single launch: with the owner's "Allow Hub auto-accept" off the member is refused with
// hub_auto_accept_disabled, never started in Default and never in Auto. A member that names a mode (its own flags, the team's, or an explicit Default) is judged by what it names; the Operator's own
// saved default is the owner's choice and is not counted, as before.
func memberDefaultSkips(body launchTeamRequest, def launchTeamAgent, settings map[string]string, agentType string, flags []string) bool {
	if teamIsRelaunch(body) || modeNamed(def.PermissionMode) || savedDefaultMode(settings) != "" { // only "default" names a mode (the launch honours no other value)
		return false
	}
	if carried, _ := agent.SplitPermissionFlags(flags); len(carried) > 0 || agent.PermissionModeFromFlags(flags) != "" {
		return false
	}
	mode := agent.DefaultLaunchPermissionMode(agentType)
	return agent.SkipsPermissionPrompts(agentType, agent.PermissionFlagsForAgent(agentType, mode)) || mode == "bypassPermissions" || mode == "auto"
}

// hubMemberStopped is the check of one member of a team launch that came through Coral Hub, made when it is its turn (#5839): the owner may have turned
// the switch off, or lowered the mode, since the request was admitted, and the team takes seconds to minutes to start. A member that skips permission
// prompts is then not started: its entry carries the refusal's code and message, as the request would have been refused. Members that keep the prompts are
// not affected (the request was admitted at Launch, as for every route). The settings are read now, not taken from the start of the request.
func (h *SessionsHandler) hubMemberStopped(ctx context.Context, r *http.Request, body launchTeamRequest, def launchTeamAgent) (code, msg string, stopped bool) {
	if !cloud.Tunneled(r) {
		return "", "", false
	}
	settings, err := h.ss.GetSettings(ctx)
	if err != nil {
		return "hub_settings_unreadable", "the settings could not be read to check this member: " + err.Error(), true // fail closed
	}
	code, msg, refused, err := hubSkipRefusal(ctx, r, h.ss, memberAsksToSkip(body, def, settings, h.customFlagsOf(ctx)))
	if err != nil {
		return "hub_settings_unreadable", "the settings could not be read to check this member: " + err.Error(), true
	}
	return code, msg, refused
}

// restoreTeamTemplate writes what a team template brings besides its members: the members' knowledge files and the
// team's knowledge index, its working mode and its workflow presets. A failure is logged; the launch goes on.
func (h *SessionsHandler) restoreTeamTemplate(ctx context.Context, body *launchTeamRequest) {
	if body.BoardName != "" {
		coralDir := h.cfg.CoralDir()
		hasKnowledge := false
		for _, a := range body.Agents {
			if a.Knowledge != "" {
				if _, err := background.WriteKnowledgeFile(coralDir, body.BoardName, a.Name, a.Knowledge); err != nil {
					log.Printf("[launch-team] knowledge for agent %q of team %s not restored: %v", a.Name, body.BoardName, err)
				}
				hasKnowledge = true
			}
		}
		if body.TeamKnowledgeIndex != "" {
			if err := background.WriteKnowledgeIndex(coralDir, body.BoardName, body.TeamKnowledgeIndex); err != nil {
				log.Printf("[launch-team] knowledge index of team %s not restored: %v", body.BoardName, err)
			}
			hasKnowledge = true
		}
		if hasKnowledge {
			log.Printf("[launch-team] restored %d agent knowledge files for team %s", len(body.Agents), body.BoardName)
		}
	}
	if body.WorkingMode != nil && h.bs != nil {
		wm := board.WorkingMode{
			Mode:               body.WorkingMode.Mode,
			DependencyGuidance: body.WorkingMode.DependencyGuidance,
			CustomInstructions: body.WorkingMode.CustomInstructions,
			AsksAreTasks:       body.WorkingMode.AsksAreTasks,
		}
		if _, err := h.bs.SetWorkingMode(ctx, body.BoardName, wm); err != nil {
			log.Printf("[launch-team] failed to restore working mode for team %s: %v", body.BoardName, err)
		} else {
			log.Printf("[launch-team] restored working mode %q for team %s", wm.Mode, body.BoardName)
		}
	}
	if body.HealthMonitor != nil && h.bs != nil && (*body.HealthMonitor || !h.bs.HealthSettingStored(ctx, body.BoardName)) {
		if err := h.bs.SetHealthOn(ctx, body.BoardName, *body.HealthMonitor); err != nil {
			log.Printf("[launch-team] failed to set the health check for team %s: %v", body.BoardName, err)
		}
	}
	if len(body.WorkflowPresets) > 0 && h.bs != nil {
		for _, p := range body.WorkflowPresets {
			h.bs.SaveWorkflowPreset(ctx, body.BoardName, p.ID, p.Name, p.Instructions, !p.Builtin)
		}
		log.Printf("[launch-team] restored %d workflow presets for team %s", len(body.WorkflowPresets), body.BoardName)
	}
}

// teamMemberTypes is the effective provider of each member that will launch (its own type, else the team's; the
// Claude fallback is launchSession's), for the team's analytics label ("mixed" only when those truly differ), and
// how many unnamed members the launch skips.
func teamMemberTypes(body launchTeamRequest) (types []string, skipped int) {
	for _, a := range body.Agents {
		if a.Name == "" {
			skipped++ // the launch loop skips unnamed members
			continue
		}
		t := body.AgentType
		if a.AgentType != "" {
			t = a.AgentType
		}
		types = append(types, t)
	}
	return types, skipped
}

// checkTeamRequest is why a team launch is refused before anything starts ("" when it isn't): the board, the
// folder and the members required, and the team's type and every member's type and model valid. A team that
// failed halfway would leave live agents behind.
func checkTeamRequest(body launchTeamRequest) string {
	msg, _ := checkTeamRequestFor(body)
	return msg
}

// checkTeamRequestFor is checkTeamRequest with the closed telemetry category of the refusal (#19942), so the funnel can tell a missing folder, an unknown type and a bad model apart.
func checkTeamRequestFor(body launchTeamRequest) (msg, category string) {
	if body.BoardName == "" || body.WorkingDir == "" || len(body.Agents) == 0 {
		if body.WorkingDir == "" {
			return "board_name, working_dir, and agents required", tracking.FailWorkdirMissing
		}
		return "board_name, working_dir, and agents required", tracking.FailTeamIncomplete
	}
	if err := agent.ValidateAgentType(body.AgentType); err != nil {
		return err.Error(), tracking.FailAgentTypeInvalid
	}
	for _, a := range body.Agents {
		if err := agent.ValidateAgentType(a.AgentType); err != nil {
			return fmt.Sprintf("agent %q: %s", a.Name, err), tracking.FailAgentTypeInvalid
		}
		if a.Model != "" && !agentmodels.ValidModelValue(a.Model) {
			return fmt.Sprintf("agent %q: %s", a.Name, errInvalidModel), tracking.FailInvalidModel
		}
		memberType := a.AgentType
		if memberType == "" {
			memberType = body.AgentType
		}
		if memberType == "" {
			memberType = at.Claude
		}
		if t := strings.TrimSpace(a.Thinking); t != "" && !agentmodels.ValidThinking(memberType, t) {
			return fmt.Sprintf("agent %q: %s", a.Name, errInvalidThinking(memberType)), tracking.FailInvalidModel
		}
	}
	return "", ""
}

// recordWorktreeRow gives an agent launched into a team worktree (a team launch's member, a resurrected one) its git row at once (its branch, that it is a worktree, its commit), instead of after the git poller's next
// pass (20 s or more): the dashboard's Kill Team and Kill Session confirmations name the worktree from it, and a person must not be asked to confirm a stop blind (#6817, UI Accessibility's #6806). The branch is
// what git says the worktree is on. The poller refreshes the row as before; a failure here is only logged.
func (h *SessionsHandler) recordWorktreeRow(ctx context.Context, sessionID, worktreePath string) {
	if sessionID == "" || h.gs == nil || h.ss == nil {
		return
	}
	ls, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || ls == nil {
		return
	}
	snap := &store.GitSnapshot{AgentName: ls.AgentName, AgentType: ls.AgentType, WorkingDirectory: worktreePath, SessionID: &sessionID, Worktree: true}
	if out, err := gitutil.Command(ctx, worktreePath, "rev-parse", "--abbrev-ref", "HEAD").Output(); err == nil {
		snap.Branch = strings.TrimSpace(string(out))
	}
	if out, err := gitutil.Command(ctx, worktreePath, "log", "-1", "--format=%H%n%aI%n%s").Output(); err == nil {
		parts := strings.SplitN(strings.TrimSpace(string(out)), "\n", 3)
		if len(parts) == 3 {
			snap.CommitHash, snap.CommitSubject = parts[0], parts[2]
			snap.CommitTimestamp = &parts[1] // the commit's time, as the poller records it (Security's SHOULD on #6831)
		}
	}
	if err := h.gs.UpsertGitSnapshot(ctx, snap); err != nil {
		log.Printf("[worktree] could not record the git row for %s: %v", ls.AgentName, err)
	}
}

// createTeamWorktree makes the team's git worktree when it asks for one (branch coral-team/<board> from its base
// branch, the repository's current branch by default; the branch reused when a previous run left it), and returns the folder its agents start
// in, the worktree ("" for none), or why it failed.
func (h *SessionsHandler) createTeamWorktree(ctx context.Context, body launchTeamRequest) (workingDir, worktreePath string, branchCreated bool, failure error) {
	if !body.Worktree || body.WorkingDir == "" {
		return body.WorkingDir, "", false, nil
	}
	// The base branch: the one the request names, else the repository's current branch (not a "main" the repository may not have, #6701).
	branch, err := gitutil.ResolveBase(ctx, body.WorkingDir, body.BaseBranch)
	if err != nil {
		return "", "", false, err
	}
	// The board's name is one folder name under worktrees/: never a path out of it (#5305).
	if !background.ValidKnowledgeTeam(body.BoardName) {
		return "", "", false, errors.New("the board name cannot name a worktree folder")
	}
	worktreeDir := coralnames.WorktreesRoot(h.cfg.CoralDir())
	os.MkdirAll(worktreeDir, 0755)
	worktreePath = filepath.Join(worktreeDir, body.BoardName)
	worktreeBranch := coralnames.TeamBranch(body.BoardName) // a board name git refuses in a branch name (a space, "~", "..") is slugged: the folder keeps the name (#6701)
	branchCreated, err = gitutil.AddTeamWorktree(ctx, body.WorkingDir, worktreePath, worktreeBranch, branch)
	if err != nil {
		return "", "", false, err
	}
	log.Printf("[launch-team] created worktree at %s (branch %s from %s)", logsafe.Dir(worktreePath), worktreeBranch, branch)
	return worktreePath, worktreePath, branchCreated, nil
}

// createTeamRecord stores the team (its request, its folder, whether that is a worktree) and returns its id, 0
// when there is no team store or the record could not be made.
func (h *SessionsHandler) createTeamRecord(ctx context.Context, body launchTeamRequest, workingDir, worktreePath string) int64 {
	if h.teamStore == nil {
		return 0
	}
	configJSON, _ := json.Marshal(body)
	isWorktree := 0
	if worktreePath != "" {
		isWorktree = 1
	}
	team, err := h.teamStore.CreateTeam(ctx, &store.Team{
		Name:       body.BoardName,
		ConfigJSON: string(configJSON),
		Status:     "running",
		WorkingDir: workingDir,
		IsWorktree: isWorktree,
	})
	if err != nil {
		log.Printf("[launch-team] failed to create team record: %v", err)
		return 0
	}
	return team.ID
}

// launchTeamMember launches one named member: its type and model over the team's (the model else the Settings
// default for its type), its own flags or the team's (without their permission flags: launchSession derives those),
// the team's distilled knowledge in its prompt. It returns the member's entry for the reply ({name, error} when it
// failed) and, for a launch that failed, its analytics category.
func (h *SessionsHandler) launchTeamMember(ctx context.Context, body launchTeamRequest, def launchTeamAgent, userSettings map[string]string, workingDir, worktreePath string, teamID int64, autoByDefault, seat bool) (map[string]any, string) {
	agentType := body.AgentType
	if def.AgentType != "" {
		agentType = def.AgentType
	}
	effectiveModel := defaultModelForRole(userSettings, agentType, def.Model, seat)
	agentFlags := def.Flags
	memberPermMode := "" // the mode the team's flags stand for, handed on so that it is the one stored (below)
	if len(agentFlags) == 0 {
		permMode := agent.PermissionModeFromFlags(body.Flags)
		cleanFlags := stripAgentPermissionFlags(body.Flags)
		// The team's mode is every member's own unless it names one (#6425): capabilities do not replace it. A member with none gets the mode's flags with the rest of its flags; one
		// with capabilities gets the mode as its permission mode, which the agent's command builder applies with the capabilities only narrowing it (Claude keeps the lists apart).
		carried, _ := agent.SplitPermissionFlags(body.Flags)
		_, memberCustom := custommodes.IDOf(def.PermissionMode)
		switch {
		case def.PermissionMode == "default" && permMode != "": // the member's own mode is Default (#10362): the team's mode flags are not added to it, or a Default member ran in the team's mode, e.g. Auto (#16583, walk 25); launchSession starts it in Default
		case memberCustom: // the mode the member's own form picked (#15950) is its mode: the team's flags add no permission flags of theirs, launchSession adds the custom mode's (#16388)
		case permMode == "" && len(carried) > 0 && def.Capabilities.IsEmpty():
			cleanFlags = append(cleanFlags, carried...) // flags nobody here can read as a mode are handed on, never dropped (#6423)
		case permMode != "" && permMode != "default" && def.Capabilities.IsEmpty():
			cleanFlags = append(cleanFlags, agent.PermissionFlagsForAgent(agentType, permMode)...)
			memberPermMode = permMode
		case permMode != "" && permMode != "default":
			memberPermMode = permMode
		}
		agentFlags = cleanFlags
	}
	if effectiveModel != "" && !agentmodels.ValidModelValue(effectiveModel) {
		// Only a saved default can get here (each member's own model was checked above).
		return map[string]any{"name": def.Name, "error": "the default model in Settings: " + errInvalidModel}, ""
	}
	if modelArgs, _ := agentmodels.ModelArgs(effectiveModel); modelArgs != nil { // checked above
		agentFlags = append(agentFlags, modelArgs...)
	}
	effectiveThinking := defaultThinkingForRole(userSettings, agentType, def.Thinking, seat)
	// The roster note says to add a member itself when the Operator's grant of this team is on (#17622); the "What you can do on this team" section itself is built each time the command is.
	mayLaunch := seat && grantIsOn(ctx, h.bs, body.BoardName)
	skillRows, _ := h.resolveSkillIDs(ctx, unionSkillIDs(body.Skills, def.Skills)) // checked before the launch started; one that changed since is simply not told
	skillRows = h.withTeamBuilderSkill(ctx, skillRows, def.Name)                   // the Orchestrator seat also gets the team-builder skill (#13894)
	result, err := h.launchSession(ctx, launchSpec{
		WorkDir: workingDir, AgentType: agentType, DisplayName: def.Name, Flags: agentFlags,
		Prompt:    withSkillNote(withRosterNote(InjectKnowledgeIntoPrompt(h.cfg.CoralDir(), body.BoardName, def.Name, def.Prompt), seat, body.Agents, def.Name, mayLaunch), launchSkillNote(skillRows)),
		BoardName: body.BoardName, BoardServer: body.BoardServer, Backend: body.Backend, BoardType: body.BoardType,
		Model: effectiveModel, Thinking: effectiveThinking, Capabilities: def.Capabilities, Tools: def.Tools, Hooks: def.Hooks,
		// The member's flags carry the mode as the expanded flags of its type (--sandbox workspace-write -a never for Codex's auto), which PermissionModeFromFlags does not read
		// back (it never widens one type's flags into a mode), so the mode stored for it was the default and a team reset relaunched it with no permission flags (#5251).
		PermissionMode: memberLaunchMode(def, memberPermMode, agentFlags),
		AutoByDefault:  autoByDefault,
	})
	if err != nil {
		log.Printf("[launch-team] failed to launch agent %s: %v", def.Name, err)
		return map[string]any{"name": def.Name, "error": launchErrText(ctx, err)}, classifyLaunchError(err)
	}
	sessionID := result["session_id"].(string)
	if err := h.ss.AttachSkillsRetry(ctx, sessionID, h.withDefaultSkills(ctx, skillRows)); err != nil {
		log.Printf("[launch-team] the skills attached to %q were not saved: %v", def.Name, err)
	}
	if worktreePath != "" {
		h.ss.UpdateWorktreeInfo(ctx, sessionID, worktreePath, body.WorkingDir)
	}
	if teamID > 0 && h.teamStore != nil {
		// The member is stored with the mode it actually started in, so a resurrect restores that and never the saved default (#10430). A member's own mode field only ever says Default (#10362).
		stored := def
		if ls, _ := h.ss.GetLiveSession(ctx, sessionID); ls != nil && ls.PermissionMode != nil && *ls.PermissionMode != "" {
			stored.PermissionMode = *ls.PermissionMode
		}
		agentConfigJSON, _ := json.Marshal(stored)
		h.teamStore.CreateTeamMember(ctx, &store.TeamMember{
			TeamID:          teamID,
			AgentName:       def.Name,
			AgentConfigJSON: string(agentConfigJSON),
			SessionID:       &sessionID,
			Status:          "active",
		})
		h.ss.SetTeamID(ctx, sessionID, teamID)
	}
	// Board subscription handled by setupBoardAndPrompt (prompt passed as CLI arg)
	if body.BoardName != "" {
		h.setupBoardAndPrompt(sessionID, result["session_name"].(string), agentType, body.BoardName, launchedName(result, def.Name))
		if (def.ReviewsOnly || len(def.ReviewAreas) > 0) && h.bs != nil { // the member's review settings (#8957), on the subscription the line above made
			yes := def.ReviewsOnly
			areas := def.ReviewAreas
			if _, err := h.bs.SetReviewSettings(ctx, body.BoardName, naming.SubscriberID(launchedName(result, def.Name), agentType), &yes, &areas); err != nil {
				log.Printf("[launch-team] the review settings of %q were not saved: %v", def.Name, err)
			}
		}
	}
	entry := map[string]any{"name": launchedName(result, def.Name), "session_id": sessionID, "session_name": result["session_name"], "permission_mode": result["permission_mode"]}
	if worktreePath != "" {
		entry["worktree_path"] = worktreePath
	}
	return entry, ""
}

// finishTeamLaunch records the team launch's outcome. launched holds both started members and {name, error}
// failures, so each kind is counted separately: only started members are real launches. Unnamed members were
// never launched: they count as failed (not started), with a fixed category, so requested == started + failed.
func finishTeamLaunch(attempt *tracking.Attempt, launched []map[string]any, skipped int, firstFailure string, requested int) {
	started, failed := 0, 0
	for _, m := range launched {
		if _, bad := m["error"]; bad {
			failed++
		} else {
			started++
		}
	}
	failed += skipped
	if skipped > 0 && firstFailure == "" {
		firstFailure = tracking.FailMemberUnnamed
	}
	switch {
	case failed == 0 && started > 0:
		attempt.Finish(tracking.OutcomeSuccess, "", started, 0)
	case started == 0:
		attempt.Finish(tracking.OutcomeFailure, firstFailure, 0, failed)
	default:
		attempt.Finish(tracking.OutcomePartial, firstFailure, started, failed)
	}
	if started > 0 {
		counts := map[string]string{
			"agent_count": strconv.Itoa(started), "requested_agents": strconv.Itoa(requested),
			"started_agents": strconv.Itoa(started), "failed_agents": strconv.Itoa(failed),
		}
		tracking.TrackEvent(tracking.EventTeamLaunched, counts)
		tracking.TrackOnce(tracking.EventFirstTeamLaunched, map[string]string{"agent_count": strconv.Itoa(started)})
	}
}

// maxLaunchTeamAgents is the most agents one launch-team request may start (#4602).
const maxLaunchTeamAgents = 32

// explicitDefaultMemberMode is the mode a member is launched with: the one its team's flags stand for, else "default" when the member asked for Default and has no permission flag of its own (those win, as
// over every mode), else "" (the launch decides as before).
func explicitDefaultMemberMode(requested, fromTeamFlags string, memberFlags []string) string {
	_, custom := custommodes.IDOf(requested) // a custom mode (#15950) is named like Default
	if fromTeamFlags != "" || (requested != "default" && !custom) {
		return fromTeamFlags
	}
	return explicitDefaultMode(requested, memberFlags)
}

// memberSkills is each member's own skill ids, in the members' order.
func memberSkills(agents []launchTeamAgent) [][]string {
	out := make([][]string, len(agents))
	for i, a := range agents {
		out[i] = a.Skills
	}
	return out
}

// memberLaunchMode is the mode a team member is launched with: the one the cap granted when an agent launched the team, else the explicit one explicitDefaultMemberMode works out.
func memberLaunchMode(def launchTeamAgent, fromTeamFlags string, memberFlags []string) string {
	if def.grantedMode != "" {
		return def.grantedMode
	}
	return explicitDefaultMemberMode(def.PermissionMode, fromTeamFlags, memberFlags)
}

// modeNamed is whether a member's request names a mode of its own: Default, or a custom mode (#15950). Either way the person chose, so the new-default notice is not owed.
func modeNamed(m string) bool {
	_, custom := custommodes.IDOf(m)
	return m == "default" || custom
}

// withRosterNote adds the team's roster to the Orchestrator seat's prompt (#17168); every other member's prompt is as it was. mayLaunch is whether the seat may add a member itself (#17622): the roster then says so
// instead of asking the Operator.
func withRosterNote(prompt string, seat bool, members []launchTeamAgent, self string, mayLaunch bool) string {
	if !seat {
		return prompt
	}
	note := teamRosterNote(members, self, mayLaunch)
	if note == "" {
		return prompt
	}
	if strings.TrimSpace(prompt) == "" {
		return note
	}
	return prompt + "\n\n" + note
}

// checkLaunchWorkers says what is wrong with the workers a launch names, or "" (task #25214): at most board.MaxWorkersPerTeam, each a valid worker, no two with one name.
func checkLaunchWorkers(ws []board.Worker) string {
	if len(ws) > board.MaxWorkersPerTeam {
		return fmt.Sprintf("a team can have at most %d workers", board.MaxWorkersPerTeam)
	}
	seen := map[string]bool{}
	for _, w := range ws {
		if msg := board.CleanWorker(&w); msg != "" {
			return fmt.Sprintf("worker %q: %s", clitext.Clean(w.Name), msg)
		}
		key := strings.ToLower(w.Name)
		if seen[key] {
			return fmt.Sprintf("two workers are called %q", clitext.Clean(w.Name))
		}
		seen[key] = true
	}
	return ""
}
