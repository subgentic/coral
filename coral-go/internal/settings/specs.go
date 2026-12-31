package settings

import (
	"math"

	"github.com/subgentic/coral/internal/custommodes"
)

// Key names that other packages refer to by constant. They are declared here so there is one spelling.
const (
	ArtifactCommentsHubWrite = "artifact_comments_hub_write"
	ArtifactCommentsOwnerID  = "artifact_comments_owner_id"
	TelemetryEnabled         = "telemetry_enabled"
	TelemetryConsent         = "telemetry_consent"
	RemoteAccessEnabled      = "remote_access_enabled"
	BoardHealthMonitor       = "board_health_monitor"
	AutoSummarize            = "auto_summarize"
	DebugInputLog            = "debug_input_log"
	AgentPriority            = "agent_priority"
	AutoGoals                = "auto_goals"
	RequireAuthOnLoopback    = "require_auth_on_loopback"
	GitPollIntervalS         = "git_poll_interval_s"
	KnowledgeTimeoutS        = "knowledge_timeout_s"
	CallMetricsRetentionDay  = "call_metrics_retention_days"
	OneshotRunsKept          = "oneshot_runs_kept"
	UploadsRetentionDays     = "uploads_retention_days"
	UploadsMaxMB             = "uploads_max_mb"
	ArtifactPreviewMaxMB     = "artifact_preview_max_mb"
	FileSearchLimit          = "file_search_limit"
	GitDiffMode              = "git_diff_mode"
	DefaultAgentType         = "default_agent_type"
	TerminalReplayBytes      = "terminal_replay_bytes"
	TerminalBackend          = "terminal_backend"
	TerminalDefaultNotice    = "terminal_default_notice"
	HubMode                  = "hub_mode"
	HubOperatorDisabled      = "hub_operator_disabled"
	HubRedactTokens          = "hub_redact_tokens"
	CloudAllowHubAutoAccept  = "cloud_allow_hub_auto_accept"
	HubRelaunchUpdates       = "hub_relaunch_updates"
	HubDropboxShare          = "hub_dropbox_share"
	HubRequireTrustedDevice  = "hub_require_trusted_device"
	RelayRequireSigned       = "relay_require_signed"
	HubRelayedJoin           = "hub_relayed_join"
	HubCollabAreaAnalytics   = "hub_collab_area_analytics"
	HubCollabAreaResources   = "hub_collab_area_resources"
	HubCollabAreaQueues      = "hub_collab_area_queues"
	HubCollabAreaAutomations = "hub_collab_area_automations"
	UpdateAuto               = "update_auto"
	CodexTrustCoralHooks     = "codex_trust_coral_hooks"
	CodexTrustedPublishers   = "codex_trusted_publishers"
	HubCrossTeamSettings     = "hub_cross_team_settings"
	CrossTeamLinksSeen       = "cross_team_links_seen"
	HubAutoAcceptChanged     = "cloud_hub_auto_accept_changed"
	UpdateChannel            = "update_channel"
	CloudMaxMode             = "cloud_max_mode"
	HubRevokeCall            = "hub_revoke_call"
	IdentityActor            = "identity_actor"
	AgentLaunchLimit         = "agent_launch_limit"
	AutoResumeAfterAPIError  = "auto_resume_after_api_error"
	AutoResumeAtLimitReset   = "auto_resume_at_limit_reset"
	AutoWakeAfterRestart     = "auto_wake_after_restart"
	AutoWakeCap              = "auto_wake_cap"
	AutoSleep                = "auto_sleep"
	AutoSleepIdleMinutes     = "auto_sleep_idle_minutes"
	NudgeClaudeArtifacts     = "nudge_claude_artifacts"
	LaunchInWorktree         = "launch_in_worktree"
	GdocShare                = "gdoc_share"
	InboxKindFile            = "inbox_kind_file"
	InboxKindDone            = "inbox_kind_done"
	InboxKindRelease         = "inbox_kind_release"
	InboxKindDecided         = "inbox_kind_decided"
	InboxKindDigest          = "inbox_kind_digest"
	InboxAway                = "inbox_away"
	InboxGoalClosed          = "inbox_goal_closed"
	InboxIncludedTeams       = "inbox_included_teams"
	InboxDigestTime          = "inbox_digest_time"
	BoardAutoAttach          = "board_auto_attach"
	CrossTeamAllowlist       = "cross_team_allowlist"
	TurnEndHandoff           = "turn_end_handoff"
	RefusePatternKill        = "refuse_pattern_kill"
	UpdateAutoInstall        = "update_auto_install"
	SavedTeamTemplates       = "saved_team_templates"
	DefaultPromptOrch        = "default_prompt_orchestrator"
	DefaultPromptWorker      = "default_prompt_worker"
	ArtifactStoreMaxBytes    = "artifact_store_max_bytes"
	ArtifactStoreAutoRaised  = "artifact_store_auto_raised"
	HistoryImport            = "history_import"
	ReceivedArtifactsMax     = "received_artifacts_max_bytes"
	ReceivedCapNoticeAck     = "received_cap_notice_ack"
	ArtifactRetentionDays    = "artifact_retention_days"
	ArtifactRetentionKinds   = "artifact_retention_kinds"
	ArtifactRetentionEnable  = "artifact_retention_enabled_at"
	ArtifactRetentionSeen    = "artifact_retention_seen_days"
	ArtifactRetentionAckAt   = "artifact_retention_ack_at"
	ArtifactRetentionLast    = "artifact_retention_last"
	LaunchDisclosureAck      = "launch_disclosure_ack"
)

// Prefixes of the families.
const (
	CLIPathPrefix         = "cli_path_"
	DefaultModelPrefix    = "default_model_"
	DefaultThinkingPrefix = "default_thinking_"
	// The Orchestrator of a team starts on its own default, when one is set (#13899): empty means it starts like the workers.
	DefaultOrchestratorModelPrefix    = "default_orchestrator_model_"
	DefaultOrchestratorThinkingPrefix = "default_orchestrator_thinking_"
)

// AgentTypes are the agent types a default or a per-type setting may name.
var AgentTypes = []string{"claude", "codex", "agy", "antigravity", "gemini", "pi", "opencode", "terminal"}

var permissionModes = []string{"default", "plan", "acceptEdits", "auto", "bypassPermissions", "dontAsk"}

func boolOn(key string, a Apply, doc string) {
	register(Spec{Key: key, Kind: KindBool, Default: "true", Apply: a, Doc: doc})
}
func boolOff(key string, a Apply, doc string) {
	register(Spec{Key: key, Kind: KindBool, Default: "false", Apply: a, Doc: doc})
}
func text(key string, a Apply, doc string) {
	register(Spec{Key: key, Kind: KindText, Apply: a, Doc: doc})
}
func ownRoute(key string, k Kind, def string, doc string) {
	register(Spec{Key: key, Kind: k, Default: def, Class: ClassOwnRoute, Apply: ApplyLive, Doc: doc})
}
func coral(key string, doc string) {
	register(Spec{Key: key, Kind: KindOpaque, Class: ClassCoral, Apply: ApplyNone, Doc: doc})
}

// list is a JSON list kept as text; its write cap is 2 MiB.
func list(key, doc string) {
	register(Spec{Key: key, Kind: KindList, Apply: ApplyClient, MaxLen: 2 << 20, Doc: doc})
}

// whole is a whole-number setting with write limits lo..hi and a read mode.
func whole(key, def string, lo, hi int64, rm ReadMode, a Apply, doc string) Spec {
	return Spec{Key: key, Kind: KindInt, Default: def, Min: lo, Max: hi, Read: rm, Apply: a, Doc: doc}
}

func init() {
	// Settings > Appearance and the terminal (the dashboard reads these; the server keeps them).
	register(Spec{Key: "theme", Kind: KindEnum, Values: []string{"dark", "light", "system"}, Apply: ApplyClient, Doc: "Colour scheme."})
	text("custom_theme", ApplyClient, "The custom theme's colours.")
	text("default_renderer", ApplyClient, "The renderer a new terminal uses.")
	register(Spec{Key: DefaultAgentType, Kind: KindEnum, Values: AgentTypes, Apply: ApplyLive, Doc: "The agent type a launch without one uses."})
	register(Spec{Key: "default_permission_mode", Kind: KindEnum, Values: permissionModes, AlsoValid: func(v string) bool { _, ok := custommodes.IDOf(v); return ok }, Apply: ApplyClient, Doc: "The permission mode the launch form starts with."})
	text("default_working_dir", ApplyClient, "The folder the launch form starts in.")
	boolOff("fit_pane_width", ApplyClient, "Fit the terminal to the pane's width.")
	boolOff("notify_needs_input", ApplyClient, "Notify when an agent needs input.")
	boolOff("show_scrollbars", ApplyClient, "Show scrollbars.")
	register(whole("terminal_font_size", "", 6, 72, ReadAny, ApplyClient, "Terminal font size."))
	register(whole("terminal_scrollback", "", 0, 1_000_000, ReadAny, ApplyClient, "Terminal scrollback lines."))
	s := whole(TerminalReplayBytes, "", 4<<10, 16<<20, ReadClamp, ApplyRestart, "Bytes of terminal output replayed to a new viewer.")
	s.WriteClamp = true
	register(s)
	register(Spec{Key: "file_search_mode", Kind: KindEnum, Values: []string{"directory", "fuzzy"}, Apply: ApplyClient, Doc: "How the file search matches."})
	register(Spec{Key: ArtifactPreviewMaxMB, Kind: KindEnum, Values: []string{"2", "16", "32", "64"}, Default: "16", Apply: ApplyClient, Doc: "Largest artifact preview in MiB."})
	s = whole(FileSearchLimit, "500", 1, 100_000, ReadDefault, ApplyLive, "Most results a file search returns.")
	s.ReadBounded, s.ReadMin, s.ReadMax = true, 1, math.MaxInt64
	register(s)
	register(Spec{Key: GitDiffMode, Kind: KindEnum, Values: []string{"branch_point", "uncommitted", "last_commit", "previous_commit", "main_head"}, Default: "branch_point", Apply: ApplyLive, Doc: "What a session's diff is taken against."})
	s = whole(GitPollIntervalS, "", 0, 86_400, ReadAny, ApplyLive, "Seconds between git polls; 0 is off. Unset takes the --git-poll-interval flag.")
	register(s)
	register(Spec{Key: AgentPriority, Kind: KindOpaque, Apply: ApplyLive, Doc: "Process priority of agents (validated by agentprio)."})
	s = whole(AgentLaunchLimit, "64", 0, 100_000, ReadDefault, ApplyLive, "Live agents an agent token may add; 0 is no limit.")
	s.ReadBounded, s.ReadMin, s.ReadMax = true, 0, math.MaxInt64
	register(s)
	boolOn(TelemetryEnabled, ApplyLive, "Before telemetry_consent: anonymous usage statistics. Read once at startup, when only a saved off counts (it becomes telemetry_consent no); a write of off is a no.")
	register(Spec{Key: TelemetryConsent, Kind: KindEnum, Values: []string{"yes", "no"}, Apply: ApplyLive, Doc: "The person's answer to sharing anonymous usage statistics: yes sends, no and unset (not asked yet) send nothing (task #25263)."})
	boolOff(BoardAutoAttach, ApplyLive, "Attach files named on the board to the artifact store.")
	boolOff(CrossTeamAllowlist, ApplyLive, "Put the cross-team allowlist in force: a board takes messages and files from another team only from a sender on its list (default deny). Off keeps today's rules and only counts what the list would have refused.")
	boolOff(DebugInputLog, ApplyLive, "Log the keystrokes sent to agents.")
	boolOff(RemoteAccessEnabled, ApplyRestart, "Listen on the network, not just this computer.")
	optIn(RemoteAccessEnabled)
	boolOff("refresh_files_on_switch", ApplyClient, "Refresh the file list when switching agents.")
	boolOff("show_session_server", ApplyClient, "Show each agent's server.")
	boolOff("show_session_summary", ApplyClient, "Show each agent's summary.")
	boolOn(BoardHealthMonitor, ApplyRestart, "Team health checks for every team.")
	boolOff(AutoSummarize, ApplyRestart, "Summarise sessions automatically.")
	// What reaches Needs you (#12144): one switch for each kind of file for review, the teams the switches apply to, and the time of the daily items. Questions and decisions have no switch: they always reach the Operator.
	boolOn(InboxKindFile, ApplyLive, "Files for review reach Needs you: a file an agent wants read, approved or sent back. Off mutes them (they stay in the team's Artifacts and under the Muted line); questions and decisions are never muted.")
	boolOn(InboxKindDone, ApplyLive, "Finished requests reach Needs you: 'Done. Does it work for you?' when an operator request is finished.")
	boolOn(InboxKindRelease, ApplyLive, "Release summaries reach Needs you: one page per release.")
	boolOn(InboxKindDecided, ApplyLive, "Decisions made on your behalf reach Needs you, once a day.")
	boolOn(InboxKindDigest, ApplyLive, "The daily digest reaches Needs you.")
	boolOn(InboxAway, ApplyLive, "Needs you shows a line 'While you were away' when you come back after a while: how many tasks and goals were finished and how many agents are idle. Counts only; it is not an item and does not change any count.")
	boolOff(InboxGoalClosed, ApplyLive, "Needs you lists a goal an agent closed as done ('Goal #N closed as done by <agent>', with Reopen). Off by default: a person decides when a goal is done, and the goal's page and the Goals list still say who closed it.")
	register(Spec{Key: InboxIncludedTeams, Kind: KindText, Default: "all", Apply: ApplyLive, OwnCheck: true, MaxLen: 64 << 10, Doc: "The teams the Needs you switches apply to: the word all, or a JSON list of team ids. A team that is not on the list has its optional kinds muted; its questions and decisions still reach you."})
	register(Spec{Key: InboxDigestTime, Kind: KindText, Default: "09:00", Apply: ApplyLive, OwnCheck: true, MaxLen: 5, Doc: "The time of day (HH:MM, 24 hours) the daily items are made."})
	boolOff(LaunchInWorktree, ApplyLive, "Experimental: offer launching a team into its own git worktree, and accept a team launch that asks for one (#12746). Off by default for every install.")
	boolOff(GdocShare, ApplyLive, "Experimental: share a Coral artifact to a Google Doc, bring its comments back to the agent and keep the Doc in step (#19996). Off by default for every install; needs a one-time Google sign-in (drive.file scope only).")
	boolOn(NudgeClaudeArtifacts, ApplyLive, "Remind an agent that published a claude.ai artifact to make a Coral artifact instead (once per artifact).")
	register(Spec{Key: UpdateChannel, Kind: KindEnum, Values: []string{"approved", "agentic"}, Default: "approved", Apply: ApplyLive, Doc: "Which releases the update notice and the tray offer: approved (the release marked latest) or agentic (every published release, approved or not). Notice only: the updater installs approved releases whatever this says (#5557)."})
	register(Spec{Key: TurnEndHandoff, Kind: KindEnum, Values: []string{"off", "on"}, Default: "on", Apply: ApplyLive, Doc: "Hand the turn on at its end."})
	boolOn(UpdateAutoInstall, ApplyLive, "Install a downloaded, verified update by itself once Coral has been idle for a few minutes: no agent working, no automated input in flight and nobody typing in the dashboard. It restarts Coral the way the Update and relaunch button does (agents in tmux keep running); a failed install starts the old Coral again and is tried at most once a day. Off: only the button installs. Windows installs stay click-to-install.")
	boolOn(RefusePatternKill, ApplyLive, "Refuse an agent's pkill, killall and kill of a pgrep result: a pattern matches the command lines of other agents too (#11157).")
	boolOff(AutoGoals, ApplyLive, "Run the goals service: Coral asks your own Claude Code (a short claude --print call on your account) to name each agent's goal. Off by default; an install that already stored a value keeps it (#26370).")
	ownCheck(AutoGoals)
	boolOff(AutoResumeAfterAPIError, ApplyLive, "Resume an agent after an API error.")
	ownCheck(AutoResumeAfterAPIError)
	boolOff(AutoResumeAtLimitReset, ApplyLive, "Resume an agent stopped by a usage limit when the limit resets (only when the reset time is known).")
	boolOn(AutoWakeAfterRestart, ApplyLive, "Wake agents after Coral restarts.")
	ownCheck(AutoWakeAfterRestart)
	register(whole(AutoWakeCap, "8", 1, 50, ReadDefault, ApplyLive, "Most agents woken after a restart."))
	ownCheck(AutoWakeCap)
	boolOn(AutoSleep, ApplyLive, "Put an agent to sleep after it has been idle for a while; any message to it wakes it (#12111).")
	ownCheck(AutoSleep)
	register(whole(AutoSleepIdleMinutes, "60", 15, 1440, ReadDefault, ApplyLive, "Minutes an agent is idle before it is put to sleep."))
	ownCheck(AutoSleepIdleMinutes)
	boolOff(RequireAuthOnLoopback, ApplyLive, "Ask for a credential on this computer too.")
	ownCheck(RequireAuthOnLoopback)

	// The first-launch screen.
	register(Spec{Key: "welcome_choice", Kind: KindEnum, Values: []string{"skipped", "connected", "own-hub"}, Apply: ApplyClient, Doc: "What was chosen on the first-launch screen."})
	boolOff("welcome_pending", ApplyClient, "The first-launch screen is still to be shown.")
	register(Spec{Key: "inbox_welcome", Kind: KindEnum, Values: []string{"on", "off"}, Default: "off", Apply: ApplyClient, Doc: "The Inbox's welcome items for a new install (on until they are hidden or all done)."})
	register(Spec{Key: "inbox_first_team", Kind: KindEnum, Values: []string{"on", "launched", "off"}, Default: "off", Apply: ApplyClient, Doc: "The Inbox's one item on a new install, Launch your first team: on for a new install, launched once that team was started from it (the guide then comes from its Orchestrator), off once there is a team or an agent started another way."})
	register(Spec{Key: "inbox_welcome_setup", Kind: KindEnum, Values: []string{"on", "off"}, Default: "off", Apply: ApplyClient, Doc: "The Inbox row that walks a new install through setting up Claude, Codex or Antigravity (on for a new install; the dashboard turns it off once one is ready)."})
	text("inbox_welcome_done", ApplyClient, "The welcome items already done, read or dismissed (comma-separated ids).")
	text("inbox_welcome_dismissed", ApplyClient, "The welcome items the Operator dismissed (comma-separated ids): the Inbox section of Settings lists them with Restore, and the Activity row names them.")
	// The Operator's phone page for one agent (#11450): off by default; the team and session the Operator recorded as Chief, checked on every request.
	boolOff("chief_page", ApplyLive, "Serve /chief, the phone page for the one agent recorded as Chief.")
	text("chief_team", ApplyLive, "The team the Chief agent is on.")
	text("chief_session", ApplyLive, "The session id of the Chief agent.")
	// What Chief looks like (#11796, the Coral dot's front door): a name, a colour of the eight avatar colours and one letter on it, and the team it fronts. Read through chiefLook, which cleans each.
	register(Spec{Key: "chief_name", Kind: KindText, MaxLen: 40, Apply: ApplyLive, Doc: "The name Chief goes by on /chief."})
	register(Spec{Key: "chief_avatar", Kind: KindEnum, Values: []string{"1", "2", "3", "4", "5", "6", "7", "8"}, Default: "1", Apply: ApplyLive, Doc: "Which of the eight avatar colours Chief's avatar is."})
	register(Spec{Key: "chief_avatar_letter", Kind: KindText, MaxLen: 8, Apply: ApplyLive, Doc: "The one letter on Chief's avatar; empty is the first letter of its name."})
	register(Spec{Key: "chief_fronts", Kind: KindText, MaxLen: 80, Apply: ApplyLive, Doc: "The team Chief fronts, as the Operator names it."})
	register(Spec{Key: ChiefActions, Kind: KindEnum, Values: []string{ChiefAsksFirst, ChiefActs}, Default: ChiefAsksFirst, Apply: ApplyLive, Doc: "What Chief may do without asking: ask_first (Default permission mode, the default) or act (Accept edits; a shell command still asks). Applies when Chief restarts."})
	register(whole(GoalDoneQuietMinutes, "15", 0, 1440, ReadClamp, ApplyLive, "Minutes a goal whose tasks are all done waits after its latest task is completed before it is a 'Goal looks done' item of Needs you: time for its driver to add the next tasks; 0 is none."))
	register(Spec{Key: GoalDoneRead, Kind: KindText, Apply: ApplyLive, MaxLen: 16384, Doc: "The goals the Operator has opened in Needs you (listed, not counted): a JSON list of team|goal|tasks|updated_at entries, the all-done total and the goal's last change each was opened at."})
	register(Spec{Key: GoalDoneHidden, Kind: KindText, Apply: ApplyLive, MaxLen: 8192, Doc: "The goals hidden from Needs you with Not yet or Ignore: a JSON list of team|goal|tasks (or team|goal|*) entries."})
	boolOff(GoalDoneDrivenItems, ApplyLive, "Put a 'Goal looks done' item in Needs you for a goal that has a driver (an active member, or the team's Orchestrator) and for a goal that was one before. Off by default: such a goal's driver is told once and closes it or asks you with post --ask; the Goals page still shows every goal's state.")
	register(Spec{Key: GoalDoneShown, Kind: KindText, Apply: ApplyLive, MaxLen: 16384, Doc: "The goals that have been a 'Goal looks done' item once (a goal is one at most once): a JSON list of team|goal|time entries, kept by Coral."})
	boolOff("home_editions_hidden", ApplyClient, "Hide the editions card on Home.")

	// Storage.
	register(Spec{Key: ArtifactStoreMaxBytes, Kind: KindInt, Apply: ApplyLive, Doc: "Cap of the artifact store in bytes."})
	register(Spec{Key: ReceivedArtifactsMax, Kind: KindInt, Apply: ApplyLive, Doc: "Cap of received artifacts in bytes; 0 is none."})
	register(Spec{Key: ReceivedCapNoticeAck, Kind: KindInt, Apply: ApplyLive, Doc: "The cap the Operator has been told about at 80%."})
	register(Spec{Key: ArtifactRetentionDays, Kind: KindInt, Apply: ApplyLive, Doc: "Delete artifacts older than this many days (see artifact_retention.go)."})
	register(Spec{Key: ArtifactRetentionKinds, Kind: KindOpaque, Apply: ApplyLive, Doc: "Which kinds the retention applies to."})
	register(whole(UploadsRetentionDays, "30", 1, 365, ReadClamp, ApplyLive, "Days an upload is kept."))
	register(whole(UploadsMaxMB, "1024", 50, 102_400, ReadClamp, ApplyLive, "Cap of the uploads folder in MB."))
	register(whole(OneshotRunsKept, "50", 1, 10_000, ReadClamp, ApplyLive, "How many finished one-shot (API task) runs are kept; older ones are deleted when a new one starts. A pending or running run is never deleted."))
	register(whole(CallMetricsRetentionDay, "14", 1, 90, ReadClamp, ApplyLive, "Days call metrics are kept."))
	s = whole(KnowledgeTimeoutS, "120", 1, 86_400, ReadDefault, ApplyLive, "Seconds the knowledge indexer gives one call; below 30 reads as the default.")
	s.ReadBounded, s.ReadMin, s.ReadMax = true, 30, math.MaxInt64
	register(s)

	// Coral Hub request pools. Their limits are per pool (hub_limits.go).
	for _, hl := range []struct {
		key    string
		lo, hi int64
		doc    string
	}{
		{"hub_limit_global", 8, 1024, "Coral Hub requests in flight, all pools; 0 is the built-in size."},
		{"hub_limit_long", 2, 256, "Coral Hub long requests in flight; 0 is the built-in size."},
		{"hub_limit_search", 1, 64, "Coral Hub searches in flight; 0 is the built-in size."},
	} {
		register(whole(hl.key, "0", hl.lo, hl.hi, ReadDefault, ApplyLive, hl.doc))
		ownCheck(hl.key)
	}

	// Prompts.
	text(DefaultPromptOrch, ApplyLive, "The default orchestrator prompt.")
	text(DefaultPromptWorker, ApplyLive, "The default worker prompt.")
	text("team_reminder_orchestrator", ApplyLive, "The reminder an orchestrator gets.")
	text("team_reminder_worker", ApplyLive, "The reminder a worker gets.")

	// JSON lists kept as text.
	list("macros", "Saved macros.")
	list("saved_personas", "Saved personas.")
	list(SavedTeamTemplates, "Saved team templates.")
	list("session_order", "Order of the session list.")
	list("group_order", "Order of the groups.")
	list("computer_order", "Order of the computers.")
	list("pinned_agents", "Agents pinned under their team's orchestrator: a JSON list of {team, id} in the order pinned (the session id).")

	// Set only with their own routes.
	register(Spec{Key: TerminalBackend, Kind: KindEnum, Values: []string{"pty", "tmux"}, Class: ClassOwnRoute, Apply: ApplyRestart, Doc: "Terminal backend."})
	ownRoute(HubOperatorDisabled, KindBool, "false", "The Hub may not act as the Operator.")
	ownRoute(HubMode, KindBool, "false", "Coral is a Coral Hub's server.")
	optIn(HubMode)
	register(Spec{Key: IdentityActor, Kind: KindEnum, Values: []string{"log", "enforce"}, Default: "log", Class: ClassOwnRoute, Apply: ApplyLive, Doc: "Whether the actor header is enforced."})
	ownRoute(CloudMaxMode, KindText, "", "The most access Coral Hub may have.")
	ownRoute(CloudAllowHubAutoAccept, KindBool, "true", "The Hub may auto-accept, or start an agent that skips permission prompts (on unless the owner turned it off; the Hub owner may change it, #5840).")
	ownRoute(CodexTrustCoralHooks, KindBool, "true", "Coral trusts its own hooks for each Codex it launches, on every OS and only its exact hook commands (#153, #16008); off, Codex asks the person to review them.")
	ownRoute(CodexTrustedPublishers, KindText, "[]", "GitHub-owner identities explicitly trusted by the person for Codex plugin hooks and updates; empty by default, changed only through the local hook-trust route.")
	ownRoute(UpdateAuto, KindBool, "true", "Coral checks for updates in the background and keeps a verified one ready (#5280); installing one needs a person to relaunch it unless update_auto_install is on (#11170).")
	ownRoute(HubRelaunchUpdates, KindBool, "false", "The Hub's owner may relaunch this Coral to install a staged update (#5280). Off until the person at this computer turns it on (#6290): an install the person here was not asked about is never the default.")
	optIn(HubRelaunchUpdates)
	ownRoute(HubDropboxShare, KindBool, "false", "Share through Coral Hub (#16109): the Hub's owner may send a file to the Dropbox connected on the Hub, when the person at this computer presses Share on it. Off until the person here turns it on; it has its own route and is never set through the tunnel.")
	optIn(HubDropboxShare)
	ownRoute(HubRequireTrustedDevice, KindBool, "false", "Require a trusted device for Hub actions (#21883): when on, a request Coral Hub carries that changes something is refused unless a trusted device signed it. Off by default. It has its own route, is written only by the person at this computer and is never set through the tunnel; it cannot be turned on while no trusted device exists.")
	ownRoute(RelayRequireSigned, KindBool, "false", "Require signed relays (#21890): when on, a cross-computer message that another of your computers (or another owner's, with a grant you kept) relays through Coral Hub is accepted only with that computer's signature, and only the values it signed are used. Off by default: unsigned relays are counted and accepted. It has its own route, is written only by the person at this computer and is never set through the tunnel.")
	ownRoute(HubRelayedJoin, KindBool, "true", "Hub join through a Hub (#24095): when on, the owner of a linked Coral Hub may Allow another Hub's request to join, make or revoke its request key and read the waiting requests, each signed by the owner's own device. Off refuses all of it as done at this computer. It has its own route, is written only by the person at this computer and is never set through the tunnel. Nothing happens either way until the relayed join gate itself is opened.")
	ownRoute(HubCollabAreaAnalytics, KindBool, "true", "What people you invited to this server can see through Coral Hub (task #29335): when on, a server collaborator reads this computer's Analytics as the owner does through the Hub. Off answers them 403 collab_area_off before anything is read. On by default; it has its own route, is written only by the person at this computer and is never set through the tunnel.")
	ownRoute(HubCollabAreaResources, KindBool, "true", "What people you invited to this server can see through Coral Hub (task #29335): when on, a server collaborator reads this computer's Resources as the owner does through the Hub. Off answers them 403 collab_area_off before anything is read. On by default; it has its own route, is written only by the person at this computer and is never set through the tunnel.")
	ownRoute(HubCollabAreaQueues, KindBool, "true", "What people you invited to this server can see through Coral Hub (task #29335): when on, a server collaborator reads this computer's Queues as the owner does through the Hub. Off answers them 403 collab_area_off before anything is read. On by default; it has its own route, is written only by the person at this computer and is never set through the tunnel.")
	ownRoute(HubCollabAreaAutomations, KindBool, "true", "What people you invited to this server can see through Coral Hub (task #29335): when on, a server collaborator reads this computer's Automations as the owner does through the Hub, and starts or stops a workflow under their own name. Off answers them 403 collab_area_off before anything is read. On by default; it has its own route, is written only by the person at this computer and is never set through the tunnel.")
	ownRoute(HubCrossTeamSettings, KindBool, "true", "Coral Hub's owner may turn cross-team messaging and file sharing on or off for this computer's teams (#5572); off, Coral Hub changes neither, in either direction.")
	coral(HubRevokeCall, "\"on\" lets Remove link ask the Hub to remove this computer (#20346, coral-hub #20354). Off until a joint real run and the Operator's yes; no route, flag or environment sets it.")
	coral(HubAutoAcceptChanged, "Who last changed the Coral Hub auto-accept switch, the Coral Hub owner or this computer, and when, as JSON: written by Coral, shown beside the switch in Settings > Coral Hub and remote access (#5840).")
	coral(CrossTeamLinksSeen, "Set once, by Coral, when a Coral Hub advertised cross_team_links/1 to this computer: from then on a connection without it is refused, never sent back to the old path (#5572).")
	ownRoute(HubRedactTokens, KindBool, "true", "Redact tokens in what the Hub sees.")
	ownRoute("hub_signin_enabled", KindBool, "false", "Sign in with the Hub.")
	optIn("hub_signin_enabled")
	ownRoute("hub_signin_origins", KindText, "", "Origins allowed for the Hub sign-in.")
	ownRoute("hub_signin_offer_dismissed", KindBool, "false", "The sign-in offer was dismissed.")
	ownRoute(ArtifactRetentionAckAt, KindOpaque, "", "When the Operator acknowledged a dry run.")

	// Artifact comments (#5176): Coral Hub viewers may comment (off until coral-hub settles a stable identity), and the install's owner id.
	boolOn("hub_redact_keywords", ApplyLive, "Redact the value after a name such as api_key or password in what Coral Hub sees (#5141).")

	boolOff(ArtifactCommentsHubWrite, ApplyLive, "Coral Hub viewers may comment on artifacts.")
	optIn(ArtifactCommentsHubWrite)

	// Coral's own.
	coral(TerminalDefaultNotice, "Whether the one line \"Agents now stop when you quit Coral\" is owed (pending) or was shown and dismissed (seen) or is not owed (none): set once, by Coral, at the first start on the built-in terminal default of an install that ran on the old tmux default (#6064).")
	coral(HistoryImport, "Whether the chats Coral did not start (the Claude Code, Codex and other history already on this computer) are listed: 1 once the person chose Import, 0 once they chose to stop listing them; absent until they choose (#11970, #11990).")
	coral(LaunchDisclosureAck, "The id and time of the first-launch permission notice acknowledgement; written and read only by Coral, and hidden from dashboard settings.")
	coral(ArtifactCommentsOwnerID, "The random id the owner's artifact comments are stored under.")
	coral(ArtifactRetentionEnable, "When Coral saw the retention days change.")
	coral(ArtifactStoreAutoRaised, "The cap was raised automatically.")
	coral(ArtifactRetentionSeen, "The days the retention last ran with.")
	coral(ArtifactRetentionLast, "The last retention run's summary (JSON).")
	coral("cloud_bootstrap_status", "Coral Hub bootstrap.")
	coral("demo_workflows_seeded", "The demo workflows were created.")
	coral("self_test", "Written by the self-test.")

	families = []Family{
		{Prefix: CLIPathPrefix, Kind: KindText, Apply: ApplyLive, Doc: "Path of an agent's CLI."},
		{Prefix: DefaultModelPrefix, Kind: KindText, Apply: ApplyLive, Doc: "The model a launch of that agent type uses."},
		{Prefix: DefaultThinkingPrefix, Kind: KindText, Apply: ApplyLive, Doc: "The thinking level a launch of that agent type uses."},
		{Prefix: DefaultOrchestratorModelPrefix, Kind: KindText, Apply: ApplyLive, Doc: "The model the Orchestrator of a team starts on, for that agent type; empty means the same as the workers' (default_model_<type>)."},
		{Prefix: DefaultOrchestratorThinkingPrefix, Kind: KindText, Apply: ApplyLive, Doc: "The thinking level the Orchestrator of a team starts on, for that agent type; empty means the same as the workers' (default_thinking_<type>)."},
	}
}

// ownCheck marks an already registered key as checked by PutSettings' own rule.
func ownCheck(key string) {
	s := specs[key]
	s.OwnCheck = true
	specs[key] = s
}

// optIn marks an already registered bool as one only the word true turns on.
func optIn(key string) {
	s := specs[key]
	s.OptIn = true
	specs[key] = s
}
