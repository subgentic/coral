package tracking

import (
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

// SchemaVersion identifies the event/property contract. Bump it when an event
// or property changes meaning so downstream analysis can tell the versions apart.
const SchemaVersion = 6

// runID is generated once per server process. It is random, never persisted
// and unrelated to the install ID, so it can group one run's events without
// identifying anything.
var runID = uuid.NewString()

// RunID returns this process's run identifier.
func RunID() string { return runID }

// Additional event names. The lifecycle, usage, conversion and milestone names
// live in events.go and milestones.go.
const (
	EventLaunchRequested       = "launch_requested"
	EventLaunchResult          = "launch_result"
	EventTaskCompleted         = "task_completed"
	EventDashboardReady        = "dashboard_ready"
	EventDashboardActiveDay    = "dashboard_active_day"
	EventDashboardFailed       = "dashboard_failed"
	EventFirstPromptSubmitted  = "first_prompt_submitted"
	EventFirstTaskSucceeded    = "first_task_succeeded"
	EventPromptSubmitRequested = "prompt_submit_requested"

	// The new-user funnel (#10004, schema 5): the steps between the terms and a first useful reply. Closed vocabularies and bounded integers only: never a prompt, a reply or a name.
	EventEULAAccepted      = "eula_accepted"       // the Terms were accepted (sent only after, never before)
	EventDashboardSignedIn = "dashboard_signed_in" // the first dashboard sign-in on this install
	EventFirstMessageSent  = "first_message_sent"  // the first message a person sent to an agent, by whichever way
	EventFirstAgentReply   = "first_agent_reply"   // the first agent turn that ended after a person's message, once for an ok end and once for an error end

	// Update telemetry (#5952, schema 4). Nothing here says an update was installed: Coral does not start or finish an update itself yet.
	EventUpdateNoticeShown = "update_notice_shown" // the dashboard or the tray showed the notice that a newer release exists
	EventUpdateOfferOpened = "update_offer_opened" // the person opened the release page the notice offers
)

// The new-user funnel's vocabulary (#10004).
const (
	EULASourceDialog = "dialog" // accepted in Coral's terms dialog
	EULASourceLegacy = "legacy" // the Windows installer's acceptance, recorded as this version's
	EULASourceHub    = "hub"    // the Coral Hub confirmed this version when the machine enrolled
	EULASourceFlag   = "flag"   // the person starting Coral passed --accept-terms (or set CORAL_ACCEPT_TERMS), for a start with no terminal (#21530)

	SignInApp      = "app"      // the Coral app's own window, through the sign-in link it opens
	SignInLink     = "link"     // the sign-in link Coral prints or opens (a login token)
	SignInKey      = "key"      // the API key, typed into the dashboard's sign-in form
	SignInPassword = "password" // the dashboard password

	MessageViaComposerHTTP = "composer_http" // the dashboard composer, over HTTP
	MessageViaComposerWS   = "composer_ws"   // the dashboard composer, over the terminal socket
	MessageViaTerminal     = "terminal"      // typed in the terminal view
	MessageViaLaunchPrompt = "launch_prompt" // the prompt written in the launch dialog

	ReplyOK    = "ok"    // the turn ended normally
	ReplyError = "error" // the turn ended in an error (rate limit, sign-in, crash)
)

// replySeconds bounds seconds_to_reply: an hour is the longest a first reply is measured.
const replySeconds = 3600

// Update vocabulary: closed sets, like the launch ones.
const (
	UpdateSourceDashboard = "dashboard"
	UpdateSourceTray      = "tray"

	UpdateMethodDownloadLink = "download_link"

	UpdateChannelApproved = "approved"
	UpdateChannelAgentic  = "agentic"
)

// Launch vocabulary. Every value an event can carry is drawn from a closed
// set like these; free text never reaches an event.
const (
	KindAgent = "agent"
	KindTeam  = "team"

	OutcomeSuccess = "success"
	OutcomeFailure = "failure"
	OutcomePartial = "partial" // team: some agents started, some did not
	OutcomeFailed  = "failed"  // task outcome

	FailInvalidRequest     = "invalid_request"
	FailUnsupportedOption  = "unsupported_option"
	FailLimitReached       = "limit_reached"
	FailWorkdirUnavailable = "workdir_unavailable"
	FailBackendUnavailable = "backend_unavailable"
	FailProviderMissing    = "provider_missing"    // no CLI of that provider was found
	FailProviderUnrunnable = "provider_unrunnable" // a CLI path set in Settings that cannot be run
	FailSpawnFailed        = "spawn_failed"
	FailWorktreeFailed     = "worktree_failed"
	FailInternal           = "internal"
	FailHomeFolderAsked    = "home_folder_asked" // the dashboard asked about the home folder and nothing started: a question, not a failed launch (#13425)
	FailDisclosureAsked    = "disclosure_asked"  // the dashboard showed the first-launch notice and nothing started: a question, not a failed launch (#19936)
	// The request's own refusals, split out of invalid_request so the funnel can tell them apart (#19936). Each is a closed value, never text.
	FailWorkdirMissing   = "workdir_missing"    // no working directory was named
	FailTeamAccessOff    = "team_access_off"    // the team's access switch is off
	FailNameTaken        = "name_taken"         // the name is already a member of the team
	FailInvalidModel     = "invalid_model"      // a model or thinking level that is not valid
	FailOutsideTeam      = "outside_team"       // the folder is outside the team's folders
	FailAgentTypeInvalid = "agent_type_invalid" // an agent type Coral does not know
	FailMemberUnnamed    = "member_unnamed"     // a team member with no name: skipped, never launched (#19942)
	// What was still invalid_request after that, one value each (#24662): the answer to the top launch failure of the 30-day report, which could not say which refusal it was.
	FailBoardRefused      = "board_refused"      // the board is not found, its name is ambiguous, or an agent may not start agents on it
	FailNameReserved      = "name_reserved"      // the member name is one Coral keeps for itself (an automation's)
	FailHubSkipRefused    = "hub_skip_refused"   // through the Hub, an agent that skips permission prompts needs the owner's local switch
	FailKeepFullRefused   = "keep_full_refused"  // Keep Full access asked by an agent, or for a type that has none
	FailCapabilityRefused = "capability_refused" // an agent-made launch that asks for more than the caller may grant
	FailSkillsInvalid     = "skills_invalid"     // a skill id that does not exist
	FailTeamIncomplete    = "team_incomplete"    // a team request with no board name or no agents
)

// The error classes (#21453): what an "internal" launch failure was, as one value from a closed list. Chosen from the error's type or fixed words, never sent as the error's text, a path or a name.
const (
	ClassSettingsUnreadable = "settings_unreadable" // Coral's settings could not be read
	ClassCLIUntrustedMount  = "cli_untrusted_mount" // the CLI is behind a folder Coral will not run programs from
	ClassCLIWrongBinary     = "cli_wrong_binary"    // the CLI found is not the program the agent type needs
	ClassCLIPathInvalid     = "cli_path_invalid"    // the CLI path in Settings is not an executable file
	ClassModelMismatch      = "model_mismatch"      // a model that belongs to another provider
	ClassLaunchFiles        = "launch_files"        // the launch's prompt, settings or instruction files could not be written
	ClassTerminalStart      = "terminal_start"      // the terminal (tmux or pty) could not be started
	ClassEnvEmpty           = "env_empty"           // the agent's environment was empty
	ClassOther              = "other"
)

type propKind int

const (
	kindEnum propKind = iota
	kindInt
	kindBool
	kindSlug    // short [A-Za-z0-9_.-] token
	kindVersion // a release number: digits.digits.digits with an optional short suffix (versionRE)
)

type propSpec struct {
	kind     propKind
	enum     []string
	min, max int
}

func enum(values ...string) propSpec { return propSpec{kind: kindEnum, enum: values} }
func intRange(lo, hi int) propSpec   { return propSpec{kind: kindInt, min: lo, max: hi} }

var (
	slugProp    = propSpec{kind: kindSlug}
	versionProp = propSpec{kind: kindVersion}
	boolProp    = propSpec{kind: kindBool}
	providerEnu = enum("claude", "codex", "gemini", "pi", "other", "mixed")
	backendEnu  = enum("tmux", "pty", "unknown")
	kindEnu     = enum(KindAgent, KindTeam)
	failureEnu  = enum(FailInvalidRequest, FailUnsupportedOption, FailLimitReached, FailWorkdirUnavailable,
		FailBackendUnavailable, FailProviderMissing, FailProviderUnrunnable, FailSpawnFailed, FailWorktreeFailed, FailInternal, FailHomeFolderAsked,
		FailDisclosureAsked, FailWorkdirMissing, FailTeamAccessOff, FailNameTaken, FailInvalidModel, FailOutsideTeam, FailAgentTypeInvalid, FailMemberUnnamed,
		FailBoardRefused, FailNameReserved, FailHubSkipRefused, FailKeepFullRefused, FailCapabilityRefused, FailSkillsInvalid, FailTeamIncomplete)
	errorClassEnu = enum(ClassSettingsUnreadable, ClassCLIUntrustedMount, ClassCLIWrongBinary, ClassCLIPathInvalid, ClassModelMismatch, ClassLaunchFiles, ClassTerminalStart, ClassEnvEmpty, ClassOther)
	agentCount    = intRange(0, 64)
)

var slugRE = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

// versionRE is a release number and nothing else: three numbers, and an optional suffix of letters, digits and dots (a beta or rc tag). A dev build's "+commit" or any other shape does not
// match and is never sent (#5952). The length bound is checked separately.
var versionRE = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-[A-Za-z0-9.]{1,16})?$`)

// ValidVersionProp reports whether v may be sent as a version property.
func ValidVersionProp(v string) bool { return len(v) <= 32 && versionRE.MatchString(v) }

// eventSpecs is the closed allowlist of events and, per event, the only
// properties it may carry beyond the standard ones. An event or property not
// listed here cannot be sent.
var eventSpecs = map[string]map[string]propSpec{
	EventInstall:   {},
	EventUpgrade:   {"from_version": versionProp}, // the version that last ran on this install (#5952)
	EventAppOpened: {},

	EventSessionLaunched: {},
	EventTeamLaunched:    {"agent_count": agentCount, "requested_agents": agentCount, "started_agents": agentCount, "failed_agents": agentCount},

	EventFirstAgentLaunched: {},
	EventFirstTeamLaunched:  {"agent_count": agentCount},
	EventFirstTaskCompleted: {"outcome": enum(OutcomeSuccess, OutcomeFailed)},
	EventFirstTaskSucceeded: {},
	EventReturned24h:        {},

	EventLaunchRequested: {"kind": kindEnu, "attempt_id": slugProp, "provider": providerEnu, "backend": backendEnu, "requested_agents": agentCount, "resume": boolProp},
	EventLaunchResult: {"kind": kindEnu, "attempt_id": slugProp, "provider": providerEnu, "backend": backendEnu, "requested_agents": agentCount,
		"resume": boolProp, "outcome": enum(OutcomeSuccess, OutcomeFailure, OutcomePartial), "failure_category": failureEnu, "error_class": errorClassEnu,
		"duration_ms": intRange(0, 600000), "started_agents": agentCount, "failed_agents": agentCount},
	EventTaskCompleted: {"outcome": enum(OutcomeSuccess, OutcomeFailed)},

	EventDashboardReady:         {"page_id": slugProp},
	EventDashboardActiveDay:     {},
	EventInstallationActiveWeek: {},
	EventDashboardFailed:        {"code": enum("sessions_fetch_http", "sessions_fetch_network", "sessions_fetch_invalid", "status_fetch_http", "status_fetch_network", "status_fetch_invalid", "init_failed")},
	EventFirstPromptSubmitted:   {"source": enum(MessageViaComposerHTTP, MessageViaComposerWS, MessageViaTerminal, MessageViaLaunchPrompt)}, // every way a person's first message goes (#7455; was http_send only)
	EventPromptSubmitRequested:  {"source": enum("dashboard_composer")},

	EventEULAAccepted:      {"source": enum(EULASourceDialog, EULASourceLegacy, EULASourceHub, EULASourceFlag)},
	EventDashboardSignedIn: {"via": enum(SignInApp, SignInLink, SignInKey, SignInPassword)},
	EventFirstMessageSent:  {"via": enum(MessageViaComposerHTTP, MessageViaComposerWS, MessageViaTerminal, MessageViaLaunchPrompt)},
	EventFirstAgentReply:   {"provider": enum("claude", "codex", "gemini", "pi", "other"), "seconds_to_reply": intRange(0, replySeconds), "outcome": enum(ReplyOK, ReplyError)},

	EventUpdateNoticeShown: {"to_version": versionProp, "source": enum(UpdateSourceDashboard, UpdateSourceTray), "channel": enum(UpdateChannelApproved, UpdateChannelAgentic)},
	EventUpdateOfferOpened: {"to_version": versionProp, "source": enum(UpdateSourceDashboard, UpdateSourceTray), "channel": enum(UpdateChannelApproved, UpdateChannelAgentic), "method": enum(UpdateMethodDownloadLink)},
}

// knownEvent reports whether name is on the allowlist.
func knownEvent(name string) bool {
	_, ok := eventSpecs[name]
	return ok
}

// sanitizeProps validates extra against the event's property allowlist and
// returns typed values (numbers and booleans stay typed). Unknown keys and
// values outside their bounds are dropped; the second result is false only for
// an event that is not on the allowlist.
func sanitizeProps(event string, extra map[string]string) (map[string]any, bool) {
	spec, ok := eventSpecs[event]
	if !ok {
		return nil, false
	}
	out := map[string]any{}
	for key, raw := range extra {
		p, allowed := spec[key]
		if !allowed {
			continue
		}
		switch p.kind {
		case kindEnum:
			for _, v := range p.enum {
				if raw == v {
					out[key] = raw
					break
				}
			}
		case kindInt:
			if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && n >= p.min && n <= p.max {
				out[key] = n
			}
		case kindBool:
			if raw == "true" || raw == "false" {
				out[key] = raw == "true"
			}
		case kindSlug:
			if slugRE.MatchString(raw) {
				out[key] = raw
			}
		case kindVersion:
			if ValidVersionProp(raw) {
				out[key] = raw
			}
		}
	}
	return out, true
}

// ── Launch attempts ──────────────────────────────────────────────────────

// Attempt correlates a launch's requested and result events. attempt_id is a
// random per-attempt token, not derived from any session, team or board.
type Attempt struct {
	id        string
	kind      string
	provider  string
	backend   string
	requested int
	resume    bool
	start     time.Time
	errClass  string
}

// ErrorClass sets the error class (one of the Class* values) the result carries when the launch fails; it returns the attempt so it chains into Finish. A nil attempt is fine.
func (a *Attempt) ErrorClass(class string) *Attempt {
	if a != nil {
		a.errClass = class
	}
	return a
}

// StartLaunch records launch_requested and returns the attempt to finish. It is
// safe to call and to ignore the result of when telemetry is off.
func StartLaunch(kind, provider, backend string, requestedAgents int, resume bool) *Attempt {
	a := &Attempt{id: uuid.NewString(), kind: kind, provider: provider, backend: backend, requested: requestedAgents, resume: resume, start: time.Now()}
	TrackEvent(EventLaunchRequested, a.props())
	TrackFunnelStep(EventFunnelLaunchClicked, map[string]string{"kind": kind, "provider": provider}) // the funnel's first launch (#7455)
	return a
}

func (a *Attempt) props() map[string]string {
	return map[string]string{
		"kind": a.kind, "attempt_id": a.id, "provider": a.provider, "backend": a.backend,
		"requested_agents": strconv.Itoa(a.requested), "resume": strconv.FormatBool(a.resume),
	}
}

// Finish records launch_result. category is one of the Fail* constants and is
// sent for failure and partial outcomes. started/failed count agents (team).
func (a *Attempt) Finish(outcome, category string, started, failed int) {
	if a == nil {
		return
	}
	p := a.props()
	p["outcome"] = outcome
	if outcome != OutcomeSuccess && category != "" {
		p["failure_category"] = category
		if a.errClass != "" {
			p["error_class"] = a.errClass
		}
	}
	p["duration_ms"] = strconv.FormatInt(time.Since(a.start).Milliseconds(), 10)
	p["started_agents"] = strconv.Itoa(started)
	p["failed_agents"] = strconv.Itoa(failed)
	TrackEvent(EventLaunchResult, p)
	if outcome == OutcomeFailure && category != "" && !isQuestion(category) { // a question the dashboard asked is not a failed launch (#19936); the funnel's first failed launch (#7455): the category only, from the closed list
		TrackFunnelStep(EventFunnelLaunchFailed, map[string]string{"kind": a.kind, "provider": a.provider, "failure_category": category})
	}
}

// isQuestion reports whether category is a question the dashboard asked before anything started (the home folder, the first-launch notice): it is recorded in launch_result and never counted as the funnel's failed launch.
func isQuestion(category string) bool {
	return category == FailHomeFolderAsked || category == FailDisclosureAsked
}

// ProviderFor maps an agent type to the closed provider enum. A blank type
// means Claude, the fallback launchSession actually applies.
func ProviderFor(agentType string) string {
	t := strings.ToLower(strings.TrimSpace(agentType))
	switch t {
	case "":
		return "claude"
	case "claude", "codex", "gemini", "pi":
		return t
	}
	return "other"
}

// TeamProvider labels a team by the EFFECTIVE provider of its launched members:
// the single provider they share, or "mixed" only when they truly differ.
func TeamProvider(memberTypes []string) string {
	seen := ""
	for _, t := range memberTypes {
		p := ProviderFor(t)
		if seen == "" {
			seen = p
		} else if p != seen {
			return "mixed"
		}
	}
	if seen == "" {
		return "claude"
	}
	return seen
}

// ── Entrypoint ───────────────────────────────────────────────────────────

var entrypoint atomic.Value // string

// SetEntrypoint records which Coral executable this process is, as a closed
// enum, so events from the CLI server and the tray app can be told apart.
// Anything else is stored as "unknown". Call it before any tracking.
func SetEntrypoint(name string) {
	switch name {
	case "coral", "coral-tray", "launch-coral":
		entrypoint.Store(name)
	default:
		entrypoint.Store("unknown")
	}
}

func entrypointName() string {
	if v, ok := entrypoint.Load().(string); ok && v != "" {
		return v
	}
	return "unknown"
}

// ── Task outcomes ────────────────────────────────────────────────────────

// TrackTaskCompleted records a finished board task. outcome is "success" or
// "failed". first_task_completed keeps its original meaning (any completion);
// first_task_succeeded is the distinct milestone for a successful one.
func TrackTaskCompleted(outcome string) {
	if outcome != OutcomeFailed {
		outcome = OutcomeSuccess
	}
	TrackEvent(EventTaskCompleted, map[string]string{"outcome": outcome})
	TrackOnce(EventFirstTaskCompleted, map[string]string{"outcome": outcome})
	if outcome == OutcomeSuccess {
		TrackOnce(EventFirstTaskSucceeded, nil)
	}
}
