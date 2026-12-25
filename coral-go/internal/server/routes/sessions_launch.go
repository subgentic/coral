package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/custommodes"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/logsafe"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentmodels"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/tracking"
)

// Launch creates a new agent session.
// POST /api/sessions/launch
func (h *SessionsHandler) Launch(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	var body struct {
		WorkingDir      string                 `json:"working_dir"`
		CreateDir       bool                   `json:"create_dir"`        // the folder is the suggested <home>/Coral/<name>: make it (#11258)
		CreateNewFolder bool                   `json:"create_new_folder"` // the folder is a new one the person chose inside an existing folder, and step 1 said Coral makes it (#12833)
		AgentType       string                 `json:"agent_type"`
		DisplayName     string                 `json:"display_name"`
		Flags           []string               `json:"flags"`
		Prompt          string                 `json:"prompt"`
		Skills          []string               `json:"skills"` // approved skills to tell the agent about (#12023): ids from the Skills Store
		BoardName       string                 `json:"board_name"`
		BoardID         string                 `json:"board_id"`         // join this board (#3536)
		NewBoard        bool                   `json:"new_board"`        // create another board even if the name exists
		RenameOldBoard  bool                   `json:"rename_old_board"` // relabel the one team with this name <name>-YYYY-MM-DD, then start the new one (#19724)
		BoardServer     string                 `json:"board_server"`
		Backend         string                 `json:"backend"`
		BoardType       string                 `json:"board_type"`
		Model           string                 `json:"model"`
		Thinking        string                 `json:"thinking"` // the thinking level to start with ("" = the default for the type, else the CLI's own), #4969
		ResumeSessionID string                 `json:"resume_session_id"`
		Capabilities    *agent.Capabilities    `json:"capabilities"`
		Tools           []string               `json:"tools"`
		MCPServers      json.RawMessage        `json:"mcpServers"` // refused: not supported (#3644)
		Hooks           map[string]interface{} `json:"hooks"`
		// PermissionMode: the form names Default and nothing else (#10362): it sends no flag for Default, which is the same request as "nothing chosen", and nothing chosen starts in the saved default or Auto.
		// coral-agent launch --permission-mode names any built-in mode (task #23378): it is translated to the type's own flags as a team's mode is (agent.PermissionFlagsForAgent), and an agent's is capped.
		PermissionMode string `json:"permission_mode"`
		// ConfirmHomeFolder: the person was asked about starting in the home folder itself and said Launch anyway (#13425).
		HomeFolderAsk     bool `json:"home_folder_ask"` // the page can answer the home-folder question (#13425); a page that cannot never gets it, so no launch is stopped for it
		ConfirmHomeFolder bool `json:"confirm_home_folder"`
		// KeepFullAccess: the form's "Use Full access for this agent" (#14085): the agent starts with Full access whatever its capabilities say, and keeps it on every restart. The Operator's alone.
		KeepFullAccess bool `json:"keep_full_access"`
		// TrustFolder is the person's tick on an existing folder, as in a team launch (#11889, #19176): a folder this launch makes is trusted without it; only the person's dashboard is heard.
		TrustFolder bool `json:"trust_folder"`
		// NewWorktree and CheckoutBranch place the agent (or terminal) on a branch before it starts (#20388, mock #20111): a new git worktree from a base branch, or the folder switched to another branch.
		NewWorktree     *launchNewWorktree `json:"new_worktree"`
		CheckoutBranch  string             `json:"checkout_branch"`
		ConfirmCheckout bool               `json:"confirm_checkout"` // the person was told the folder has changes and said switch anyway
		// WorktreeTask starts the worker in its own worktree task-N (#21468: "worker launch --worktree"): the folder and the branch are both called task-N. The one worktree "archive --remove-worktree" may remove.
		WorktreeTask int64 `json:"worktree_task"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	r, _ = withCollabFacts(r) // what a server collaborator's launch makes (a team, a worktree, skills) is told in its Activity row (#29436)
	if refuseCollabOverrides(w, r, collabLaunchOverrides(body.Flags, body.Tools, body.Capabilities != nil, body.Hooks != nil, mcpGiven(body.MCPServers), body.PermissionMode, body.KeepFullAccess, body.TrustFolder, body.ConfirmHomeFolder, body.ConfirmCheckout, body.BoardServer, collabWorktreeShapeBad(body.NewWorktree), body.CheckoutBranch, body, false)) {
		return // a server collaborator's launch is the computer's default and nothing more (#28585)
	}
	if _, collab := collabCaller(r); collab { // the skills are checked before a team, a worktree or a folder is made for the launch (#29436)
		if _, serr := h.resolveSkillIDs(r.Context(), body.Skills); serr != nil {
			writeErrorWith(w, http.StatusBadRequest, serr.Error(), map[string]any{"field": "skills"})
			return
		}
	}
	// A custom permission mode (#15950) is the one other value: "custom:<id>", resolved to its flags when the launch is built. An agent never starts another agent in one (it may not start a less-restricted agent, #4032).
	_, customPick := custommodes.IDOf(body.PermissionMode)
	if customPick && agentCaller(r) {
		errBadRequest(w, "an agent cannot start another agent in a custom permission mode")
		return
	}
	if body.PermissionMode != "" && !agent.ValidPermissionMode(body.PermissionMode) {
		errBadRequest(w, `permission_mode is "default", "plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions" or a custom mode's "custom:<id>"`)
		return
	}
	// A built-in mode by name (coral-agent launch --permission-mode, task #23378). It is the mode; permission flags beside it would be a second answer, so they are refused, not merged.
	namedMode := ""
	if m := body.PermissionMode; m != "" && m != "default" && !customPick {
		if own, _ := agent.SplitPermissionFlags(body.Flags); len(own) > 0 {
			errBadRequest(w, "name the permission mode or give the CLI's own permission flags, not both")
			return
		}
		namedMode = m
	}
	if mcpGiven(body.MCPServers) {
		errBadRequest(w, errMCPNotSupported)
		return
	}
	// No agent_type (e.g. `coral-agent launch`) means the operator's default,
	// as the + New Agent modal pre-selects it.
	if body.AgentType == "" {
		if settings, err := h.ss.GetSettings(r.Context()); err == nil {
			body.AgentType = setreg.Enum(settings, setreg.DefaultAgentType)
		}
	}
	if body.ResumeSessionID != "" && !agent.IsResumeID(body.AgentType, body.ResumeSessionID) {
		errBadRequest(w, "resume_session_id is not a valid resume id") // #3582: it goes into file paths
		return
	}
	if body.ResumeSessionID != "" && body.AgentType == at.Hermes {
		errBadRequest(w, hermesResumeRefusal)
		return
	}
	if refuseAgentNewTeam(w, r, body.BoardID, body.BoardName, body.BoardServer, body.NewBoard, body.RenameOldBoard) {
		return
	}
	if h.refuseAgentLaunchOverLimit(w, r, 1) {
		return
	}
	// Analytics: one requested/result pair per attempt, with controlled
	// categories only (never error text, paths, names or prompts).
	attempt := tracking.StartLaunch(tracking.KindAgent, tracking.ProviderFor(body.AgentType), h.launchBackendLabel(body.Backend), 1, body.ResumeSessionID != "")
	if body.WorkingDir == "" {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailWorkdirMissing, 0, 1)
		errBadRequest(w, "working_dir is required")
		return
	}
	// An agent that names no board starts the agent on its own team's board where that team's grant is on (#13903). Whatever it names, the launch is held to that team's caps and log below.
	if body.BoardName == "" && body.BoardID == "" && (body.BoardServer == "" || body.BoardServer == "local") {
		body.BoardID = h.callersBoardWithGrant(r)
	}
	boardCreated := false // this request made the board: it has no switch yet (#19138)
	// Which board on this Coral the agent joins or starts (#3536); a remote board's Coral decides its own.
	if (body.BoardName != "" || body.BoardID != "") && (body.BoardServer == "" || body.BoardServer == "local") {
		key, created, ok := h.launchBoardWith(w, r, body.BoardID, body.BoardName, body.NewBoard, body.RenameOldBoard)
		if !ok {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailBoardRefused, 0, 1)
			return
		}
		body.BoardName = key
		boardCreated = created
	}
	if board.ReservedMemberName(body.DisplayName) { // the name an automation posts under is nobody's to launch with, on any board or none (#21502)
		attempt.Finish(tracking.OutcomeFailure, tracking.FailNameReserved, 0, 1)
		writeError(w, http.StatusBadRequest, "reserved_name", board.ErrReservedMemberName.Error())
		return
	}
	if body.AgentType != at.Terminal && refusePersonName(w, r.Context(), h.bs, body.DisplayName, naming.SubscriberID(body.DisplayName, body.AgentType), "") { // a person's name, or a look-alike, is not an agent's (task #25376)
		attempt.Finish(tracking.OutcomeFailure, tracking.FailNameReserved, 0, 1)
		return
	}
	if body.BoardName != "" && body.DisplayName != "" && (body.BoardServer == "" || body.BoardServer == "local") && !boardCreated && body.AgentType != at.Terminal {
		if h.refuseMemberName(w, r.Context(), body.BoardName, naming.SubscriberID(body.DisplayName, body.AgentType), "") { // names are unique in a team, archived agents included (#19673)
			attempt.Finish(tracking.OutcomeFailure, tracking.FailNameTaken, 0, 1)
			return
		}
	}
	if agentCaller(r) && h.spendHeld != nil && body.BoardName != "" && (body.BoardServer == "" || body.BoardServer == "local") && body.AgentType != at.Terminal {
		if words := h.spendHeld(r.Context(), body.BoardName, body.DisplayName); words != "" { // an Orchestrator's launch into a budget that is used up (task #24845); the Operator's is never refused
			attempt.Finish(tracking.OutcomeFailure, tracking.FailBoardRefused, 0, 1)
			writeError(w, http.StatusConflict, "budget_used_up", words)
			return
		}
	}
	if h.refuseAgentLaunchWhileAccessOff(w, r, body.BoardName, body.BoardServer, boardCreated) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailTeamAccessOff, 0, 1)
		return
	}
	if h.refuseAgentLaunchRolesOnly(w, r, body.BoardName, body.BoardServer, boardCreated) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailBoardRefused, 0, 1)
		return
	}
	// An agent on a team whose grant is on starts agents in that team's folders, wherever the agent is placed (#13891, #13903).
	if h.refuseAgentLaunchOutsideTeam(w, r, body.WorkingDir) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailOutsideTeam, 0, 1)
		return
	}
	// An unknown agent_type used to fall through to Claude and return 200
	// ok:true, silently starting an agent the caller never asked for.
	if err := agent.ValidateAgentType(body.AgentType); err != nil {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailAgentTypeInvalid, 0, 1)
		errBadRequest(w, err.Error())
		return
	}
	// A mode named by the Operator's own launch becomes the type's flags here, as the form and a team's mode do (agent.PermissionFlagsForAgent; task #23378). An agent's stays the mode by name: the cap
	// below holds it to the caller's own and grants it (capAgentLaunchFor), and the gates see its flags.
	var namedFlags []string
	if namedMode != "" {
		namedFlags = agent.PermissionFlagsForAgent(body.AgentType, namedMode)
		if !agentCaller(r) {
			body.Flags = append(append([]string{}, body.Flags...), namedFlags...)
			body.PermissionMode, namedFlags = "", nil
		}
	}
	// The gates below see what the launch will run: a custom mode's flags are added to the ones the form sent (launchSession adds them again from the stored mode, for the argv alone).
	gateFlags := append(append([]string{}, body.Flags...), namedFlags...)
	if customPick {
		if extra, _ := h.customModeFlags(r.Context(), body.AgentType, body.PermissionMode); extra != nil {
			gateFlags = append(append([]string{}, body.Flags...), extra...)
		}
	}
	// A launch from the dashboard's own dialog that would use the new default waits for the owner's acknowledgement of the notice first (#14353); nothing is started.
	if body.ResumeSessionID == "" && !body.KeepFullAccess && !customPick && namedMode == "" { // a custom or named mode is a mode the person named: no notice about the default
		settings, _ := h.ss.GetSettings(r.Context())
		if h.refuseUnseenDisclosure(w, r, launchDefaultSkips(body.AgentType, gateFlags, body.PermissionMode, settings)) {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailDisclosureAsked, 0, 1)
			return
		}
	}
	// Through the Coral Hub, an agent that skips permission prompts needs the owner's local switch (#126 F4).
	if refuseHubSkip(w, r, h.ss, hubAsksToSkip(body.AgentType, gateFlags, body.Capabilities, body.Tools, body.Hooks) || body.KeepFullAccess) { // Full access is the widest skip: through the Hub it meets the owner's switch like any other (#14193)
		attempt.Finish(tracking.OutcomeFailure, tracking.FailHubSkipRefused, 0, 1)
		return
	}
	// A directory that does not exist is the caller's mistake: 400 naming the
	// field, so the dialog can mark it (it used to surface as a 500) (#3152).
	msg, madeDir := createSuggestedDirReport(body.WorkingDir, body.CreateDir, h.cfg.CoralRoot)
	if msg == "" && body.CreateNewFolder && !body.CreateDir {
		if msg = newFolderCallerRefusal(r); msg == "" {
			msg, _ = createChosenFolder(body.WorkingDir)
		}
	}
	if msg == "" {
		msg = launchDirError(body.WorkingDir)
	}
	if msg != "" {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailWorkdirUnavailable, 0, 1)
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{"field": "working_dir"})
		return
	}
	taskWorktreeRepo := ""
	if body.WorktreeTask != 0 {
		if body.WorktreeTask < 0 || body.NewWorktree != nil || body.CheckoutBranch != "" {
			writeErrorWith(w, http.StatusBadRequest, "worktree_task is a task number, and is not asked together with new_worktree or checkout_branch", map[string]any{"field": "worktree_task"})
			return
		}
		taskWorktreeRepo = gitutil.TopLevel(r.Context(), body.WorkingDir)
		body.NewWorktree = &launchNewWorktree{Name: taskWorktreeName(body.WorktreeTask)}
	}
	if body.NewWorktree != nil || body.CheckoutBranch != "" {
		placed, ok := h.placeLaunchOnBranch(w, r, body.WorkingDir, body.NewWorktree, body.CheckoutBranch, body.ConfirmCheckout)
		if !ok {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailWorktreeFailed, 0, 1)
			return
		}
		body.WorkingDir = placed
	}
	if askAboutHomeFolder(w, r, body.WorkingDir, body.HomeFolderAsk, body.ConfirmHomeFolder) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailHomeFolderAsked, 0, 1)
		return
	}
	slog.Info("launch request received",
		"working_dir", logsafe.Dir(body.WorkingDir),
		"agent_type", body.AgentType,
		"display_name", body.DisplayName,
		"requested_backend", body.Backend,
		"terminal_type", fmt.Sprintf("%T", h.terminal),
		"backend_type", fmt.Sprintf("%T", h.backend),
		"shell", filepath.Base(os.Getenv("SHELL")),
		"coral_tmux_bin_set", os.Getenv("CORAL_TMUX_BIN") != "",
	)

	// Validate resume support
	if body.ResumeSessionID != "" {
		agentImpl := agent.GetAgent(body.AgentType)
		if agentImpl != nil && !agentImpl.SupportsResume() {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailUnsupportedOption, 0, 1)
			errBadRequest(w, fmt.Sprintf("Resume not supported for %s", body.AgentType))
			return
		}
	}

	// An agent never starts an agent that can do more without asking than itself (#4032, #5901, #7576, #11713, #7552), and the member that names nothing gets the new default CAPPED by the launching agent
	// (#14336, Security's ruling on #14333): one rule, capAgentLaunchFor, for every agent-made launch. The caller's authority is read from its stored row, never from the request. An explicit request above
	// it is refused with the reason; the Operator (the dashboard, the command line, the API key) keeps every choice.
	grantedMode := ""
	if body.KeepFullAccess && agentCaller(r) { // Keep Full access is never set by an agent: first, so the answer says so (#14336)
		if status, msg := h.keepFullAccessRequestRefusal(r, body.AgentType); status != 0 {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailKeepFullRefused, 0, 1)
			writeError(w, status, "", msg)
			return
		}
	}
	if agentCaller(r) {
		userSettings, serr := h.launchSettings(r.Context())
		if serr != nil {
			userSettings = nil // unreadable settings cap nothing less: the shipped default applies, and the cap still holds
		}
		grant, refusal := capAgentLaunchFor(h.callerAuthorityOf(r.Context(), r), agentLaunchAsk{
			AgentType: body.AgentType, Flags: body.Flags, PermissionMode: body.PermissionMode, Caps: body.Capabilities, Tools: body.Tools, Hooks: body.Hooks,
			OnBoard: body.BoardName != "" || body.BoardID != "", DefaultMode: defaultModeFor(body.AgentType, userSettings),
		})
		if refusal != nil {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailCapabilityRefused, 0, 1)
			writeError(w, http.StatusForbidden, refusal.Code, refusal.Message)
			return
		}
		body.Flags, body.Capabilities, body.Tools, body.Hooks = grant.Flags, grant.Caps, grant.Tools, grant.Hooks
		grantedMode = grant.Mode
	}

	if body.ResumeSessionID != "" && strings.TrimSpace(body.Model) == "" && strings.TrimSpace(body.Thinking) == "" { // a resume that names neither runs at what the conversation last ran at (#15293)
		body.Model, body.Thinking = h.resumedRunWith(body.AgentType, body.ResumeSessionID, body.WorkingDir)
	}
	// Resolve model: request wins, else per-type default from settings.
	takesSeat := h.launchTakesTheSeat(r.Context(), r, body.DisplayName, body.AgentType, body.BoardName, body.BoardServer)
	if body.ResumeSessionID == "" && strings.TrimSpace(body.Model) == "" && modelInFlags(body.Flags) == "" {
		body.Model = h.callersTeamModel(r, body.AgentType, body.BoardName, body.BoardServer) // #17545: the team's model, not the Settings default
	}
	effectiveModel := h.resolveModelFor(r.Context(), body.AgentType, body.Model, takesSeat)
	if effectiveModel != "" && !agentmodels.ValidModelValue(effectiveModel) {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailInvalidModel, 0, 1)
		writeErrorWith(w, http.StatusBadRequest, errInvalidModel, map[string]any{"field": "model"})
		return
	}

	// Thinking level: the request's, else the Settings default for the type.
	effectiveThinking, thinkingErr := h.resolveThinkingFor(r.Context(), body.AgentType, body.Thinking, takesSeat)
	if thinkingErr != "" {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailInvalidModel, 0, 1)
		writeErrorWith(w, http.StatusBadRequest, thinkingErr, map[string]any{"field": "thinking"})
		return
	}

	// Add model flag if resolved to non-empty
	launchFlags := body.Flags
	if modelArgs, _ := agentmodels.ModelArgs(effectiveModel); modelArgs != nil { // checked above
		launchFlags = append(append([]string{}, body.Flags...), modelArgs...)
	}
	// Everything before this could be refused with nothing made; from here the terminal is made and the agent started whatever the request does (#5213).
	// An agent's launch onto a board is logged (the switch on or off) and, with the Operator's switch on, held to the board's caps (#11432).
	var lifeID int64
	acct := h.accountingBoard(r, body.BoardName, body.BoardServer) // the team the launch is held to, wherever the agent is placed (#13903)
	if agentCaller(r) && acct != "" {
		id, ok := h.beginAgentLaunch(w, r, acct, launchTargetName(body.DisplayName, body.AgentType))
		if !ok {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailLimitReached, 0, 1)
			return
		}
		lifeID = id
	}
	skillRows, serr := h.resolveSkillIDs(r.Context(), body.Skills)
	if serr != nil {
		attempt.Finish(tracking.OutcomeFailure, tracking.FailSkillsInvalid, 0, 1)
		writeErrorWith(w, http.StatusBadRequest, serr.Error(), map[string]any{"field": "skills"})
		return
	}
	if f := collabFactsOf(r); f != nil {
		f.skills = len(skillRows)
	}
	if body.KeepFullAccess {
		if status, msg := h.keepFullAccessRequestRefusal(r, body.AgentType); status != 0 {
			attempt.Finish(tracking.OutcomeFailure, tracking.FailKeepFullRefused, 0, 1)
			writeError(w, status, "", msg)
			return
		}
	}
	lctx, cancel := lifecycleCtx(r.Context())
	defer cancel()
	// The same rule as a team launch, before the agent starts so no card is drawn for it (#19176). A folder the person typed and Coral made is not the suggested one: it follows the tick.
	trustReply := h.trustLaunchFolder(r, folderTrustAsk{Types: []string{body.AgentType}, Tick: body.TrustFolder, BoardName: body.BoardName}, body.WorkingDir, madeDir, false)
	result, err := h.launchSession(lctx, launchSpec{
		WorkDir: body.WorkingDir, AgentType: body.AgentType, DisplayName: body.DisplayName, ResumeSessionID: body.ResumeSessionID,
		Flags: launchFlags, Prompt: withSkillNote(body.Prompt, launchSkillNote(skillRows)), BoardName: body.BoardName, BoardServer: body.BoardServer, Backend: body.Backend,
		BoardType: body.BoardType, Model: effectiveModel, Thinking: effectiveThinking, Capabilities: body.Capabilities, Tools: body.Tools, Hooks: body.Hooks, PermissionMode: launchModeOf(agentCaller(r), grantedMode, body.PermissionMode, launchFlags),
		KeepFullAccess: body.KeepFullAccess,
		AutoByDefault:  !agentCaller(r) && autoDefaultAllowed(lctx, r, h.ss), // not for an agent's launch (it may not start a less-restricted agent, #4032), and a Hub request the owner does not let skip prompts asks instead (#5836)
	})
	if err != nil {
		h.endAgentLaunch(r.Context(), acct, lifeID, false, "", "")
		var refused *modelRefusedError
		if errors.As(err, &refused) { // a model Pi does not list: the request's fault, refused before anything was made (#11105)
			attempt.Finish(tracking.OutcomeFailure, tracking.FailInvalidModel, 0, 1)
			writeModelRefused(w, refused)
			return
		}
		category := classifyLaunchError(err)
		if category == tracking.FailInternal { // what an internal failure was, as a fixed class (#21453)
			attempt.ErrorClass(launchErrorClass(err))
		}
		attempt.Finish(tracking.OutcomeFailure, category, 0, 1)
		if refuse, ok := cliPathRefusal(viaHub(r.Context(), r), err); ok { // a setting to fix, not a server fault (#115)
			refuse(w)
			return
		}
		errInternalServer(w, err.Error())
		return
	}
	attempt.Finish(tracking.OutcomeSuccess, "", 1, 0)
	if sid, _ := result["session_id"].(string); body.WorktreeTask != 0 && sid != "" {
		h.recordTaskWorktree(r.Context(), sid, body.WorktreeTask, body.WorkingDir, taskWorktreeRepo)
		result["worktree"] = map[string]any{"name": taskWorktreeName(body.WorktreeTask)}
	}
	if body.KeepFullAccess {
		if sid, _ := result["session_id"].(string); sid != "" {
			h.storeKeepFullAccess(r.Context(), r, sid, launchTargetName(body.DisplayName, body.AgentType), "launch")
		}
	}
	h.endAgentLaunch(r.Context(), acct, lifeID, true, launcherWords(h.orchActorOf(r))+" started "+orchName(launchTargetName(body.DisplayName, body.AgentType)), fmt.Sprint(result["session_id"]))

	// Setup board subscription in background (prompt is passed as CLI arg, not via tmux send-keys)
	if body.BoardName != "" {
		h.setupBoardAndPrompt(result["session_id"].(string), result["session_name"].(string),
			body.AgentType, body.BoardName, launchedName(result, body.DisplayName))
		h.tellOrchestratorOfNewAgent(r.Context(), body.BoardName, launchedName(result, body.DisplayName), body.AgentType, body.Prompt) // an agent added to a running team: its Orchestrator is told (#17305)
	}

	if sid, _ := result["session_id"].(string); sid != "" { // pinned to the versions approved now; a newer one is an update to offer, never swapped in; using-coral is attached to every agent (#13523)
		if attach := h.withDefaultSkills(r.Context(), skillRows); len(attach) > 0 {
			if err := h.ss.AttachSkillsRetry(r.Context(), sid, attach); err != nil {
				slog.Warn("[launch] the skills attached to an agent were not saved", "session", sid, "error", err)
			}
		}
	}
	tracking.TrackEvent(tracking.EventSessionLaunched, nil)
	tracking.TrackOnce(tracking.EventFirstAgentLaunched, nil)
	if sid, _ := result["session_id"].(string); body.Prompt != "" && sid != "" && !agentCaller(r) { // the prompt a person wrote in the launch dialog is their first message (#10004)
		h.notePersonMessage(r.Context(), sid, tracking.MessageViaLaunchPrompt, time.Now())
	}
	if body.BoardName != "" && (body.BoardServer == "" || body.BoardServer == "local") {
		result["board_id"] = body.BoardName
		result["board_label"] = h.boardLabel(body.BoardName)
	}
	h.addLaunchNotice(r.Context(), result)
	if trustReply != nil {
		result["trust_folder"] = trustReply
	}
	if sid, _ := result["session_id"].(string); sid != "" {
		h.collabRecordLaunch(r, "session", sid) // a collaborator may end only what they started (#28585)
		noteCollabLaunch("launch", sid, body.BoardName, launchTargetName(body.DisplayName, body.AgentType), r)
	}
	writeJSON(w, http.StatusOK, result)
}

// errInvalidModel: a model goes to the CLI as --model's one argument, so it must be a model id
// (#4065, Security's condition 3).
const errInvalidModel = "model must be a model id: letters, digits and . _ : / @ [ ] + -, at most 128, not starting with -"

// errInvalidThinking says which levels a type takes.
func errInvalidThinking(agentType string) string {
	levels := agentmodels.ThinkingLevels(agentType)
	if len(levels) == 0 {
		return "a thinking level cannot be set for " + agentType + " agents yet"
	}
	return "thinking must be one of " + strings.Join(levels, ", ") + " for " + agentType + " agents (or empty for the default)"
}

// resolveThinkingFor is resolveThinking for a launch whose role is known (#13899): an Orchestrator falls back to default_orchestrator_thinking_<type> before the workers' default_thinking_<type>.
func (h *SessionsHandler) resolveThinkingFor(ctx context.Context, agentType, requested string, orchestrator bool) (level, refused string) {
	if agentType == "" {
		agentType = at.Claude
	}
	requested = strings.TrimSpace(requested)
	if requested != "" && !agentmodels.ValidThinking(agentType, requested) {
		return "", errInvalidThinking(agentType)
	}
	if requested != "" || agentType == at.Terminal {
		return requested, ""
	}
	settings, err := h.ss.GetSettings(ctx)
	if err != nil {
		return "", ""
	}
	return defaultThinkingForRole(settings, agentType, "", orchestrator), ""
}

// defaultThinkingForRole is the level a launch starts on, first that is set and that the type takes winning: the one named in the launch, for an Orchestrator default_orchestrator_thinking_<type>, the
// type's default_thinking_<type>, none (#13899).
func defaultThinkingForRole(settings map[string]string, agentType, requested string, orchestrator bool) string {
	if requested = strings.TrimSpace(requested); requested != "" {
		if agentmodels.ValidThinking(agentType, requested) {
			return requested
		}
		return ""
	}
	if agentType == at.Terminal || settings == nil {
		return ""
	}
	if orchestrator {
		if d := setreg.TextFamily(settings, setreg.DefaultOrchestratorThinkingPrefix+agentType); d != "" && agentmodels.ValidThinking(agentType, d) {
			return d
		}
	}
	if d := setreg.TextFamily(settings, setreg.DefaultThinkingPrefix+agentType); agentmodels.ValidThinking(agentType, d) {
		return d
	}
	return ""
}

// explicitDefaultMode is "default" when the request asked for it and its flags carry no permission flag of their own (the person's flags win over every mode, as ever), else "" (the launch decides as before).
func explicitDefaultMode(requested string, flags []string) string {
	_, custom := custommodes.IDOf(requested) // a custom mode (#15950) is named the same way: "custom:<id>", resolved when the argv is built
	if requested != "default" && !custom {
		return ""
	}
	if own, _ := agent.SplitPermissionFlags(flags); len(own) > 0 {
		return ""
	}
	return requested
}

// launchModeOf is the mode a launch starts in explicitly: for an agent caller the one the cap granted (#14336), else the request's own explicit Default.
func launchModeOf(fromAgent bool, granted, requested string, flags []string) string {
	if fromAgent {
		return granted
	}
	return explicitDefaultMode(requested, flags)
}
