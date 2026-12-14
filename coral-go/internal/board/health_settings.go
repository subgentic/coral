package board

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/jmoiron/sqlx"
	"strings"
)

// HealthSettings is a team's health check configuration (#4175, the operator: "allow the
// operator to configure the health check in the team settings"). A team that never sets it
// gets the defaults (DefaultHealthSettings). Only the Operator changes it, locally (Security's
// #4176 rules 16 and 17: PUT /api/board/{project}/settings); every value is clamped on the
// server (rule 7), and the recipient must be a member of this board (rule 18).
type HealthSettings struct {
	// GoalDoneAction tells the driver what to do when every task is done.
	GoalDoneAction   string   `json:"goal_done_action"`
	On               bool     `json:"on"`
	IntervalMin      int      `json:"interval_min"`  // the check's cadence
	Recipient        string   `json:"recipient"`     // "" = the team's orchestrator
	AllClear         bool     `json:"all_clear"`     // send the one-line check when nothing needs the orchestrator
	HeartbeatMin     int      `json:"heartbeat_min"` // 0 (the default): a check goes out only when something changed, never to say "no change"; else it also goes out at least this often (#11431)
	DefaultReviewers []string `json:"default_reviewers"`
	// ReviewerPool (#17612): "pick one from": each submit also goes to the ONE of these with the fewest open reviews (DefaultReviewers are the ones who always review). Its members take review tasks on a bare claim.
	ReviewerPool []string `json:"reviewer_pool"`
	// Review (task #26306): with Required on, `task complete` of a task whose result names commits or patches is refused and the author is told to use `task submit-review`. Off by default.
	Review         HealthReview       `json:"review"`
	AutoDelegate   HealthRuleOn       `json:"auto_delegate"`
	ClaimNudge     HealthClaimNudge   `json:"claim_nudge"`
	StatusNudge    HealthStatusNudge  `json:"status_nudge"`
	MentionRenudge HealthMentionNudge `json:"mention_renudge"`
	// HeldNotice tells the Operator about an agent whose automated messages have waited at a
	// dialog for AfterMin (#4175 step 3).
	HeldNotice HealthMentionNudge `json:"held_notice"`
	// The signals of work done off the books (#7793, goal #21): each is a line of the orchestrator's check, once per occurrence, and each is a switch.
	// BusyNoTask: an agent in a turn for AfterMin with no task in progress. PostNoTask: a commit, SHA or patch posted with no task number by an agent
	// with no task in progress. UploadNoTask: an artifact uploaded by an agent with no task in progress.
	BusyNoTask   HealthMentionNudge `json:"busy_no_task"`
	PostNoTask   HealthRuleOn       `json:"post_no_task"`
	UploadNoTask HealthRuleOn       `json:"upload_no_task"`
	// GoalSize tells the orchestrator when a goal has more than Limit tasks (#7808, goal #21 part 6), counting its open and its done ones: once per crossing, and again at each further Limit.
	GoalSize HealthGoalSize `json:"goal_size"`
	// CompactContext types the CLI's own /compact to a member that is idle at its prompt with a context past ThresholdK thousand tokens (#14849): on by default since #15066 (a team that saved it off keeps off), for Claude agents only. Orchestrator: the team's
	// orchestrator is compacted too (off: it holds the most state, so it is left alone until the Operator says otherwise).
	CompactContext HealthCompact `json:"compact_context"`
	// AssignLimit is how many waiting (pending) tasks an agent may have before assigning it another is refused with the other agents by load (#14862, the Operator's assignment limit); --force overrides. 0: no limit.
	AssignLimit int `json:"assign_limit"`
	// StaleSweepHours: every this many hours the health monitor types one message to the orchestrator listing stale tasks and the commands to act on them (#14863, the Operator); 0 is off. Coral changes nothing itself.
	StaleSweepHours int `json:"stale_sweep_hours"`
	// ParkLimit is how many parked tasks an agent may hold before parking another is refused (#15362, the Operator: the number is a team setting, default 3); --force on task park overrides. A body without it (0) is the default.
	ParkLimit int `json:"park_limit"`
	// StalledHours: a task in progress with no tool activity and no wait-on (task wait-on, #21697) for this many hours shows as stalled in the orchestrator's check, not as working. 4 by default, 1 to 168.
	StalledHours int `json:"stalled_hours"`
	// ClaimExpireHours: a task in progress whose owner is asleep or idle, with no activity and no wait-on or park for this many hours, goes back to pending (still its owner's) and the check names it (#21700); 0 is off. 72 by default, 0 to 720.
	ClaimExpireHours int `json:"claim_expire_hours"`
	// AskReminder reminds a member, once, of a question (post --ask, asks.go) that @mentions them and that they have not answered for AfterMin (#7794). It runs for a team whether or not the
	// orchestrator's check is on: a reminder to one agent costs the team nothing.
	AskReminder HealthMentionNudge `json:"ask_reminder"`
	// Deviations flags, in the orchestrator's check, a task, a silence or a wait far past its own history (#11729): once at the crossing, again at each doubling.
	Deviations HealthDeviations `json:"deviations"`
	// OperatorWait is the rule "waits on the Operator with no --ask" (#12138) with the knobs it lacked (#20398): switch, the grace an author has, how old a chat reply may be and still be judged, and members whose posts are
	// never judged (an Orchestrator whose status replies mention the Operator and ask nothing). The defaults are what it always did.
	OperatorWait HealthOperatorWait `json:"operator_wait"`
	// ActionList holds the thresholds of the check's action list (#11729): a zero field is its default.
	ActionList HealthActionList `json:"action_list"`
	// Landing puts a line in the health check (off by default, #8942, goal #80) when the branch work lands on (Branch, "main" by default) has not moved for WaitMin although tasks were approved or completed
	// since it last did (#8942, goal #80): done work that is not landed. It reads the local branch only, never CI or GitHub.
	Landing HealthLanding `json:"landing"`
	// Release puts a line in the health check (off by default, #8948, goal #80) when Branch has been past the newest tag matching TagPattern for longer than WaitMin with tasks completed since the tag:
	// work that is landed and not released. It reads local branches and tags only.
	Release HealthRelease `json:"release"`
	// GoalsReady and UnownedTasks are two more lines of the check (on by default, the operator's call; each has its switch, #8975, goal #80): a goal whose every task has been done for WaitMin (it is ready to close), and open tasks with no goal
	// or no assignee that are older than WaitMin, named by number. Each is a switch with its wait and an optional member who is also told.
	GoalsReady   HealthWaitCheck `json:"goals_ready"`
	UnownedTasks HealthWaitCheck `json:"unowned_tasks"`
	// DialogTimeout closes a dialog that waited for a person longer than AfterMin, the safe way (deny or cancel, never allow), and tells the agent to ask the Operator on the board
	// (goal #14). Off by default: Coral acting in an agent's terminal on its own is the Operator's choice, and only the Operator writes it (this route).
	DialogTimeout HealthDialogTimeout `json:"dialog_timeout"`
	// AutoRecommend (off by default; the operator's switch, goal #14 (B)): when an agent's single-select question has waited GraceMin minutes with nobody at the terminal, and exactly one option's label
	// is marked "(Recommended)", Coral answers with that option and tells the agent so in one fixed line. The agent wrote the label, so this is the agent answering its own question: see
	// routes/auto_recommend.go for what bounds it.
	AutoRecommend HealthAutoRecommend `json:"auto_recommend"`
	// OffBooks, PoolReview and WaitEscalate were fixed numbers in the check (#20136): the grace after a task completes, how many off-the-books lines one check says, how long a review waits in the pool, and how long an agent
	// waits on someone before that someone is told.
	OffBooks     HealthOffBooks     `json:"off_books"`
	PoolReview   HealthPoolReview   `json:"pool_review"`
	WaitEscalate HealthWaitEscalate `json:"wait_escalate"`
}

// HealthDialogTimeout: whether a dialog left unanswered is closed, and after how many minutes (DialogTimeoutMin to DialogTimeoutMax; 0 in a body is the default).
type HealthDialogTimeout struct {
	On       bool `json:"on"`
	AfterMin int  `json:"after_min"`
}

// DialogTimeoutDefault is the wait when none is set: after the 5-minute "At a dialog" item and the 10-minute held notice, so the Operator has had two chances first. DialogTimeoutMin and
// DialogTimeoutMax bound it.
const (
	DialogTimeoutDefault = 15
	DialogTimeoutMin     = 10
	DialogTimeoutMax     = 1440
)

// Problem is what is wrong with the setting as a user saves it, in words for them, or "". A wait the body does not carry (0) is the default and is not a problem.
func (d HealthDialogTimeout) Problem() string {
	if d.AfterMin != 0 && (d.AfterMin < DialogTimeoutMin || d.AfterMin > DialogTimeoutMax) {
		return fmt.Sprintf("dialog_timeout.after_min: %d is outside %d to %d minutes", d.AfterMin, DialogTimeoutMin, DialogTimeoutMax)
	}
	return ""
}

// HealthAutoRecommend: the switch and how long a question waits first (GraceMin, 1 to AutoRecommendGraceMax, 3 by default).
type HealthAutoRecommend struct {
	On       bool `json:"on"`
	GraceMin int  `json:"grace_min"`
}

// Problem is what is wrong with the setting as a user saves it, in words for them, or "". A grace the body does not carry (0) is the default and is not a problem; one outside 1 to
// AutoRecommendGraceMax is refused, as the dialog timeout's wait is, and not quietly changed.
func (a HealthAutoRecommend) Problem() string {
	if a.GraceMin != 0 && (a.GraceMin < 1 || a.GraceMin > AutoRecommendGraceMax) {
		return fmt.Sprintf("auto_recommend.grace_min: %d is outside 1 to %d minutes", a.GraceMin, AutoRecommendGraceMax)
	}
	return ""
}

// AutoRecommendGraceDefault and AutoRecommendGraceMax: the grace stays under the dialog timeout's own minimum (10 minutes), so a question is never closed before it could have been answered.
const (
	AutoRecommendGraceDefault = 3
	AutoRecommendGraceMax     = 9
)

// HealthRelease: the branch and the tag pattern (a git glob, "v*" by default) to compare, how long the branch may be past the newest matching tag before Coral says so, and who else is told.
type HealthRelease struct {
	RuleRoute
	On         bool   `json:"on"`
	Branch     string `json:"branch"`
	TagPattern string `json:"tag_pattern"`
	WaitMin    int    `json:"wait_min"`
	Nudge      string `json:"nudge"`
}

// ReleaseWaitMin and ReleaseWaitMax bound the release wait, in minutes (an hour to thirty days).
const (
	ReleaseWaitMin = 60
	ReleaseWaitMax = 43200
)

// ReleaseTagPatternValid says a tag pattern is one Coral reads: letters, digits and . _ - / * ? [ ] ^, not starting with -, at most 60 bytes. It is an argument of git tag --list, never a shell.
func ReleaseTagPatternValid(p string) bool {
	if p == "" || len(p) > 60 || p[0] == '-' {
		return false
	}
	for _, r := range p {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("._-/*?[]^", r)) {
			return false
		}
	}
	return true
}

// Problem is what is wrong with the setting as a user saves it, in words for them, or "". A field a body does not carry (empty, 0) is the default and is not a problem.
func (r HealthRelease) Problem() string {
	if b := strings.TrimSpace(r.Branch); b != "" && !LandingBranchValid(b) {
		return fmt.Sprintf("release.branch: %q is not a branch name Coral reads (letters, digits, . _ - /; at most 100 characters)", OneLine(b))
	}
	if p := strings.TrimSpace(r.TagPattern); p != "" && !ReleaseTagPatternValid(p) {
		return fmt.Sprintf("release.tag_pattern: %q is not a tag pattern Coral reads (letters, digits, . _ - / and the glob characters * ? [ ]; at most 60 characters)", OneLine(p))
	}
	if r.WaitMin != 0 && (r.WaitMin < ReleaseWaitMin || r.WaitMin > ReleaseWaitMax) {
		return fmt.Sprintf("release.wait_min: %d is outside %d to %d minutes", r.WaitMin, ReleaseWaitMin, ReleaseWaitMax)
	}
	return ""
}

// HealthWaitCheck is a check that waits: On, the wait in minutes, and the member also told when its line is new ("" tells nobody beyond the check's recipient).
type HealthWaitCheck struct {
	RuleRoute
	On      bool `json:"on"`
	WaitMin int  `json:"wait_min"`
	// MaxList is how many task numbers a line names before it says how many more there are (the unowned-tasks line; 0 is the default, 8).
	MaxList int    `json:"max_list"`
	Nudge   string `json:"nudge"`
}

// WaitCheckMin and WaitCheckMax bound the wait of a HealthWaitCheck, in minutes; the defaults are the goals-ready wait and the unowned-tasks wait.
const (
	WaitCheckMin        = 5
	WaitCheckMax        = 10080
	GoalsReadyWaitMin   = 30
	UnownedTasksWaitMin = 15
)

// Problem is what is wrong with the setting as a user saves it, in words for them, or "": name is the setting's key ("goals_ready"). A wait the body does not carry (0) is the default and is not a problem.
func (c HealthWaitCheck) Problem(name string) string {
	if c.WaitMin != 0 && (c.WaitMin < WaitCheckMin || c.WaitMin > WaitCheckMax) {
		return fmt.Sprintf("%s.wait_min: %d is outside %d to %d minutes", name, c.WaitMin, WaitCheckMin, WaitCheckMax)
	}
	return ""
}

// clamp keeps the wait in range (the default when the body does not carry one) and trims the nudge.
func (c HealthWaitCheck) clamp(def int) HealthWaitCheck {
	if c.WaitMin == 0 {
		c.WaitMin = def
	}
	c.WaitMin = min(max(c.WaitMin, WaitCheckMin), WaitCheckMax)
	c.Nudge = strings.TrimSpace(c.Nudge)
	return c
}

// HealthLanding: the branch to watch and how long it may stand still, with tasks finished, before Coral says so (again after each further WaitMin until it moves).
type HealthLanding struct {
	RuleRoute
	On      bool   `json:"on"`
	Branch  string `json:"branch"`
	WaitMin int    `json:"wait_min"`
	// Nudge is the member also told, by a message of its own, when the alert is new; "" tells nobody beyond the check's recipient (the orchestrator, or whom the team set).
	Nudge string `json:"nudge"`
}

// LandingWaitMin and LandingWaitMax bound the wait, in minutes.
const (
	LandingWaitMin = 15
	LandingWaitMax = 10080
)

// Problem is what is wrong with the setting as a user saves it, in words for them, or "". A field a body does not carry (empty branch, wait 0) is the default and is not a problem.
func (l HealthLanding) Problem() string {
	if b := strings.TrimSpace(l.Branch); b != "" && !LandingBranchValid(b) {
		return fmt.Sprintf("landing.branch: %q is not a branch name Coral reads (letters, digits, . _ - /; at most 100 characters)", OneLine(b))
	}
	if l.WaitMin != 0 && (l.WaitMin < LandingWaitMin || l.WaitMin > LandingWaitMax) {
		return fmt.Sprintf("landing.wait_min: %d is outside %d to %d minutes", l.WaitMin, LandingWaitMin, LandingWaitMax)
	}
	return ""
}

// LandingBranchValid says a branch name is one Coral reads: letters, digits and . _ - /, not starting with - or /, no "..", at most 100 bytes. It goes into a git ref name, never a shell.
func LandingBranchValid(b string) bool {
	if b == "" || len(b) > 100 || b[0] == '-' || b[0] == '/' || strings.Contains(b, "..") || strings.HasSuffix(b, "/") || strings.HasSuffix(b, ".lock") {
		return false
	}
	for _, r := range b {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-' || r == '/') {
			return false
		}
	}
	return true
}

// HealthGoalSize: say it once a goal's tasks pass Limit (then again at 2 x Limit, 3 x Limit ...).
type HealthGoalSize struct {
	RuleRoute
	On    bool `json:"on"`
	Limit int  `json:"limit"`
}

// HealthDeviations is the deviation rule (#11729) with the knobs it did not have (#20398): a floor under which nothing is flagged however short the usual is (a task of a minute's usual was flagged at 22
// minutes), how far past the usual a thing must be (a percent of the threshold the rule always used), and how much history it needs. The defaults are what the rule did before: no floor, 100 percent, and the
// samples it always needed (5 finished tasks, 2 gaps, 3 earlier waits); MinSamples only raises those.
type HealthDeviations struct {
	HealthRuleOn
	MinAgeMin  int `json:"min_age_min"`
	FactorPct  int `json:"factor_pct"`
	MinSamples int `json:"min_samples"`
}

// HealthOperatorWait: see HealthSettings.OperatorWait. AuthorsExempt is member names, at most 8.
type HealthOperatorWait struct {
	On            bool     `json:"on"`
	GraceMin      int      `json:"grace_min"`
	ChatMaxAgeMin int      `json:"chat_max_age_min"`
	AuthorsExempt []string `json:"authors_exempt"`
}

// The operator-wait rule's defaults: the grace and the chat age it always had.
const (
	OperatorWaitGraceDefaultMin      = 10
	OperatorWaitChatMaxAgeDefaultMin = 60
)

// Exempt says a member's posts are never judged by the rule.
func (o HealthOperatorWait) Exempt(subscriberID string) bool {
	for _, n := range o.AuthorsExempt {
		if SameIdentity(n, subscriberID) {
			return true
		}
	}
	return false
}

// DeviationFactorDefault is 100 percent: the threshold the rule always used.
const DeviationFactorDefault = 100

// HealthRuleOn is a rule that is only on or off.
// HealthReview is the team's review rule (task #26306): Required sends a code result through a review. It is a switch the Operator or the Orchestrator sets (health settings set review.required true, the team settings page, or a playbook); a worker cannot.
type HealthReview struct {
	Required bool `json:"required"`
}

type HealthRuleOn struct {
	RuleRoute
	On bool `json:"on"`
}

// HealthClaimNudge: nudge an idle agent to claim its work after AfterMin, escalate after Nudges.
type HealthClaimNudge struct {
	RuleRoute
	On       bool `json:"on"`
	AfterMin int  `json:"after_min"`
	Nudges   int  `json:"nudges"`
}

// HealthStatusNudge: ask for a status after AfterMin without activity, escalate EscalateAfterMin later.
type HealthStatusNudge struct {
	RuleRoute
	On               bool `json:"on"`
	AfterMin         int  `json:"after_min"`
	EscalateAfterMin int  `json:"escalate_after_min"`
}

// HealthActionList are the thresholds of the orchestrator's action list (#11729, coral-hub's rules): a wait is stuck after StuckWaitMin minutes on a member who has not mentioned the waiter since; an agent is
// overloaded with more than OverloadedTasks open tasks while at least OverloadedSleeping agents sleep; a task is stale after StaleReviewHours hours in review. A zero value is the default.
type HealthActionList struct {
	StuckWaitMin       int `json:"stuck_wait_min"`
	OverloadedTasks    int `json:"overloaded_tasks"`
	OverloadedSleeping int `json:"overloaded_sleeping"`
	StaleReviewHours   int `json:"stale_review_hours"`
	MaxItems           int `json:"max_items"`   // the most action lines one check says (0: as many as fit): the rest are counted and listed by coral-board health list (#20398)
	MentionMin         int `json:"mention_min"` // no mention has reached a member for this long while posts @-address a part of its name (default 30)
}

func (a HealthActionList) clamp() HealthActionList {
	pick := func(v, def, lo, hi int) int { // 0: a body that does not carry the setting means the default
		if v == 0 {
			return def
		}
		return min(max(v, lo), hi)
	}
	a.StuckWaitMin = pick(a.StuckWaitMin, 10, 5, 1440)
	a.OverloadedTasks = pick(a.OverloadedTasks, 5, 1, 100)
	a.OverloadedSleeping = pick(a.OverloadedSleeping, 1, 1, 50)
	a.StaleReviewHours = pick(a.StaleReviewHours, 24, 1, 720)
	a.MentionMin = pick(a.MentionMin, 30, 5, 1440)
	a.MaxItems = min(max(a.MaxItems, 0), 50)
	return a
}

// HealthMentionNudge: remind the orchestrator of a mention unanswered for AfterMin.
type HealthMentionNudge struct {
	RuleRoute
	On       bool `json:"on"`
	AfterMin int  `json:"after_min"`
}

// HealthCompact: compact an idle agent's context past ThresholdK thousand tokens (#14849).
type HealthCompact struct {
	On           bool `json:"on"`
	ThresholdK   int  `json:"threshold_k"`
	Orchestrator bool `json:"orchestrator"`
	// Trigger is when it acts: "threshold" (a context past ThresholdK), "task" (an agent that has finished a task and has none in progress, with a context of at least CompactTaskFloorK), or "both".
	Trigger string `json:"trigger"`
	// Method is what it does: "compact" (the CLI's own /compact, the agent keeps a summary) or "clear_next" (/clear, then one fixed line that sends the agent to its board and its next task; only for an
	// agent with no task in progress, since a clear forgets what the work in hand was).
	Method string `json:"method"`
}

// The methods of HealthCompact.
const (
	CompactMethodCompact   = "compact"
	CompactMethodClearNext = "clear_next"
	// CompactMethodClearHandoff asks the agent to write a handoff note first (an artifact named handoff.md), clears it once the note is stored, and points it at the note.
	CompactMethodClearHandoff = "clear_handoff"
)

// The triggers of HealthCompact.
const (
	CompactTriggerThreshold = "threshold"
	CompactTriggerTask      = "task"
	CompactTriggerBoth      = "both"
	// CompactTaskFloorK: after a finished task a context under this many thousand tokens is left alone, there is nothing to save.
	CompactTaskFloorK = 50
)

// CompactThresholdK bounds: below 50k a compaction saves little and costs a request, above 900k the CLI has compacted on its own.
const (
	CompactThresholdDefaultK = 225
	CompactThresholdMinK     = 50
	CompactThresholdMaxK     = 900
)

// DefaultAssignLimit is the waiting tasks an agent may have before a new assignment to it is refused (#14862).
const DefaultAssignLimit = 3 // was 2; the Operator: "default it to 3" (#15398). A team that saved its own value keeps it

// DefaultParkLimit is the parked tasks one agent may hold before a new park is refused (#15362; it was a fixed 2, #11660). ParkLimitMax bounds the setting.
const (
	DefaultParkLimit = 3
	ParkLimitMax     = 20
)

// DefaultStaleSweepHours is how often the stale-task sweep goes to the orchestrator (#14863).
const DefaultStaleSweepHours = 12

// DefaultStalledHours is how long a task in progress may show no activity and no wait-on before the check calls it stalled (#21697); StalledHoursMax bounds the setting.
const (
	DefaultStalledHours = 4
	StalledHoursMax     = 168

	DefaultClaimExpireHours = 72
	ClaimExpireHoursMax     = 720
)

const (
	GoalDoneNothing = "nothing"
	GoalDoneClose   = "close"
	GoalDoneAsk     = "ask"
)

// DefaultHealthSettings are the design's values. The check is ON for a team that has not set it (the operator, 2026-11-07: "turn health check on for teams by default", #14091, which reverses #4962's off-by-default):
// a team that stored OFF keeps off, and the migration that kept the older teams on stays as it is. The rules and numbers below are what it uses; its cost is bounded (a check goes out only when something changed,
// and the heartbeat is off: see TestANewTeamsFirstHourOfHealthChecksIsFew).
func DefaultHealthSettings() HealthSettings {
	return HealthSettings{
		On: true, IntervalMin: 10, AllClear: true, HeartbeatMin: 0,
		AutoDelegate:     HealthRuleOn{On: true},
		ClaimNudge:       HealthClaimNudge{On: true, AfterMin: 10, Nudges: 2},
		StatusNudge:      HealthStatusNudge{On: true, AfterMin: 20, EscalateAfterMin: 10},
		MentionRenudge:   HealthMentionNudge{On: true, AfterMin: 10},
		HeldNotice:       HealthMentionNudge{On: true, AfterMin: 10},
		BusyNoTask:       HealthMentionNudge{On: true, AfterMin: 10},
		PostNoTask:       HealthRuleOn{On: true},
		UploadNoTask:     HealthRuleOn{On: true},
		GoalSize:         HealthGoalSize{On: true, Limit: 15},
		CompactContext:   HealthCompact{On: true, ThresholdK: CompactThresholdDefaultK, Orchestrator: true, Trigger: CompactTriggerThreshold, Method: CompactMethodCompact}, // ON for a team that has not set it (the Operator, #15066): a team that stored it off keeps off
		AssignLimit:      DefaultAssignLimit,
		StaleSweepHours:  DefaultStaleSweepHours,
		GoalDoneAction:   GoalDoneNothing,
		ParkLimit:        DefaultParkLimit,
		StalledHours:     DefaultStalledHours,
		ClaimExpireHours: DefaultClaimExpireHours,
		AskReminder:      HealthMentionNudge{On: true, AfterMin: 15},
		OperatorWait:     HealthOperatorWait{On: true, GraceMin: OperatorWaitGraceDefaultMin, ChatMaxAgeMin: OperatorWaitChatMaxAgeDefaultMin},
		Deviations:       HealthDeviations{HealthRuleOn: HealthRuleOn{On: true}, FactorPct: DeviationFactorDefault},
		ActionList:       HealthActionList{StuckWaitMin: 10, OverloadedTasks: 5, OverloadedSleeping: 1, StaleReviewHours: 24, MentionMin: 30},
		Landing:          HealthLanding{On: false, Branch: "main", WaitMin: 120},
		Release:          HealthRelease{On: false, Branch: "main", TagPattern: "v*", WaitMin: 1440},
		GoalsReady:       HealthWaitCheck{On: true, WaitMin: GoalsReadyWaitMin},
		UnownedTasks:     HealthWaitCheck{On: true, WaitMin: UnownedTasksWaitMin},
		DialogTimeout:    HealthDialogTimeout{On: false, AfterMin: DialogTimeoutDefault},
		AutoRecommend:    HealthAutoRecommend{On: false, GraceMin: AutoRecommendGraceDefault},
		OffBooks:         HealthOffBooks{PostGraceMin: OffBooksPostGraceDefault, MaxLines: OffBooksMaxLinesDefault},
		PoolReview:       HealthPoolReview{On: true, AfterMin: PoolReviewAfterDefault},
		WaitEscalate:     HealthWaitEscalate{AfterMin: WaitEscalateAfterDefault},
	}
}

// Clamp keeps every value in its range (#4176 rule 7): times at least 5 and at most 1440
// minutes (the landing wait 15 to 10080, the goals-ready and unowned-tasks waits 5 to 10080), nudge counts 1 to 5, at most 8 default reviewers.
func (h HealthSettings) Clamp() HealthSettings {
	switch h.GoalDoneAction {
	case GoalDoneClose, GoalDoneAsk:
	default:
		h.GoalDoneAction = GoalDoneNothing
	}
	h.IntervalMin = min(max(h.IntervalMin, 5), 1440)
	if h.HeartbeatMin != 0 { // 0 is "never" (a body that does not carry the setting means it too); a value that is set is 5 to 1440 minutes
		h.HeartbeatMin = min(max(h.HeartbeatMin, 5), 1440)
	}
	h.ClaimNudge.AfterMin = min(max(h.ClaimNudge.AfterMin, 5), 1440)
	h.ClaimNudge.Nudges = min(max(h.ClaimNudge.Nudges, 1), 5)
	h.StatusNudge.AfterMin = min(max(h.StatusNudge.AfterMin, 5), 1440)
	h.StatusNudge.EscalateAfterMin = min(max(h.StatusNudge.EscalateAfterMin, 5), 1440)
	h.MentionRenudge.AfterMin = min(max(h.MentionRenudge.AfterMin, 5), 1440)
	h.HeldNotice.AfterMin = min(max(h.HeldNotice.AfterMin, 5), 1440)
	h.BusyNoTask.AfterMin = min(max(h.BusyNoTask.AfterMin, 5), 1440)
	h.GoalSize.Limit = min(max(h.GoalSize.Limit, 5), 500)
	if h.CompactContext.ThresholdK == 0 {
		h.CompactContext.ThresholdK = CompactThresholdDefaultK // a body that does not carry the setting
	}
	h.CompactContext.ThresholdK = min(max(h.CompactContext.ThresholdK, CompactThresholdMinK), CompactThresholdMaxK)
	if h.CompactContext.Method != CompactMethodClearNext && h.CompactContext.Method != CompactMethodClearHandoff {
		h.CompactContext.Method = CompactMethodCompact // a body that does not carry it, or a word that is none of them
	}
	switch h.CompactContext.Trigger {
	case CompactTriggerThreshold, CompactTriggerTask, CompactTriggerBoth:
	default:
		h.CompactContext.Trigger = CompactTriggerThreshold // a body that does not carry it, or a word that is none of them
	}
	h.AssignLimit = min(max(h.AssignLimit, 0), 50)
	h.StaleSweepHours = min(max(h.StaleSweepHours, 0), 720) // 0 is off
	if h.ParkLimit == 0 {
		h.ParkLimit = DefaultParkLimit // a body that does not carry the setting
	}
	h.ParkLimit = min(max(h.ParkLimit, 1), ParkLimitMax)
	if h.StalledHours == 0 {
		h.StalledHours = DefaultStalledHours // a body that does not carry the setting
	}
	h.StalledHours = min(max(h.StalledHours, 1), StalledHoursMax)
	h.ClaimExpireHours = min(max(h.ClaimExpireHours, 0), ClaimExpireHoursMax) // 0 is off
	h.AskReminder.AfterMin = min(max(h.AskReminder.AfterMin, 5), 1440)
	h.ActionList = h.ActionList.clamp()
	h.Landing.Branch = strings.TrimSpace(h.Landing.Branch)
	if !LandingBranchValid(h.Landing.Branch) {
		h.Landing.Branch = "main"
	}
	if h.Landing.WaitMin == 0 { // a body that does not carry the setting: the default wait, not the shortest
		h.Landing.WaitMin = 120
	}
	h.Landing.WaitMin = min(max(h.Landing.WaitMin, LandingWaitMin), LandingWaitMax)
	h.Landing.Nudge = strings.TrimSpace(h.Landing.Nudge)
	h.Release.Branch = strings.TrimSpace(h.Release.Branch)
	if !LandingBranchValid(h.Release.Branch) {
		h.Release.Branch = "main"
	}
	h.Release.TagPattern = strings.TrimSpace(h.Release.TagPattern)
	if !ReleaseTagPatternValid(h.Release.TagPattern) {
		h.Release.TagPattern = "v*"
	}
	if h.Release.WaitMin == 0 {
		h.Release.WaitMin = 1440
	}
	h.Release.WaitMin = min(max(h.Release.WaitMin, ReleaseWaitMin), ReleaseWaitMax)
	h.Release.Nudge = strings.TrimSpace(h.Release.Nudge)
	h.GoalsReady = h.GoalsReady.clamp(GoalsReadyWaitMin)
	h.UnownedTasks = h.UnownedTasks.clamp(UnownedTasksWaitMin)
	if h.DialogTimeout.AfterMin == 0 {
		h.DialogTimeout.AfterMin = DialogTimeoutDefault
	}
	h.DialogTimeout.AfterMin = min(max(h.DialogTimeout.AfterMin, DialogTimeoutMin), DialogTimeoutMax)
	if h.AutoRecommend.GraceMin == 0 { // a body that does not carry the setting: the default grace
		h.AutoRecommend.GraceMin = AutoRecommendGraceDefault
	}
	h.AutoRecommend.GraceMin = min(max(h.AutoRecommend.GraceMin, 1), AutoRecommendGraceMax)
	h.UnownedTasks.MaxList = pickInt(h.UnownedTasks.MaxList, UnownedMaxListDefault, 1, 20)
	h.OperatorWait.GraceMin = pickInt(h.OperatorWait.GraceMin, OperatorWaitGraceDefaultMin, 1, 120)
	h.OperatorWait.ChatMaxAgeMin = pickInt(h.OperatorWait.ChatMaxAgeMin, OperatorWaitChatMaxAgeDefaultMin, 5, 1440)
	var exempt []string
	for _, n := range h.OperatorWait.AuthorsExempt {
		if n = strings.TrimSpace(n); n != "" && len(exempt) < 8 {
			exempt = append(exempt, n)
		}
	}
	h.OperatorWait.AuthorsExempt = exempt
	h.Deviations.MinAgeMin = min(max(h.Deviations.MinAgeMin, 0), 1440)
	h.Deviations.FactorPct = pickInt(h.Deviations.FactorPct, DeviationFactorDefault, 100, 1000)
	h.Deviations.MinSamples = min(max(h.Deviations.MinSamples, 0), 50)
	h.OffBooks.PostGraceMin = pickInt(h.OffBooks.PostGraceMin, OffBooksPostGraceDefault, 1, 30)
	h.OffBooks.MaxLines = pickInt(h.OffBooks.MaxLines, OffBooksMaxLinesDefault, 1, 20)
	h.PoolReview.AfterMin = pickInt(h.PoolReview.AfterMin, PoolReviewAfterDefault, 5, 1440)
	h.WaitEscalate.AfterMin = pickInt(h.WaitEscalate.AfterMin, WaitEscalateAfterDefault, 5, 1440)
	h.clampRoutes()
	h.Recipient = strings.TrimSpace(h.Recipient)
	var revs []string
	for _, r := range h.DefaultReviewers {
		if r = strings.TrimSpace(r); r != "" && len(revs) < 8 {
			revs = append(revs, r)
		}
	}
	h.DefaultReviewers = revs
	var pool []string
	for _, r := range h.ReviewerPool {
		if r = strings.TrimSpace(r); r != "" && len(pool) < 12 {
			pool = append(pool, r)
		}
	}
	h.ReviewerPool = pool
	return h
}

const settingHealth = "health"

// GetHealthSettings returns a board's health settings, the defaults when none are stored.
func (s *Store) GetHealthSettings(ctx context.Context, project string) HealthSettings {
	h := DefaultHealthSettings()
	if v, err := s.boardSettingValue(ctx, project, settingHealth); err == nil && v != "" {
		_ = json.Unmarshal([]byte(v), &h)
	}
	return h.Clamp()
}

// SetHealthSettings stores a board's health settings, clamped (the settings route's own save goes through BoardSettingsUpdate; this is for the rest of the server and tests).
// SetHealthSettings has no production caller: it is exported for tests in background, server/routes.
func (s *Store) SetHealthSettings(ctx context.Context, project string, h HealthSettings) error {
	return s.setHealthSettings(ctx, project, h)
}

func (s *Store) setHealthSettings(ctx context.Context, project string, h HealthSettings) error {
	raw, err := json.Marshal(h.Clamp())
	if err != nil {
		return err
	}
	return s.SetBoardSetting(ctx, project, settingHealth, string(raw))
}

// HealthOnByProject is, for each board that stores health settings, whether its check is on. A board with none is not in the map:
// it has the default (DefaultHealthSettings().On). A read that fails is an error and not an empty map: an empty map reads as every team
// having the default (off), and the live list's rows flipped a team's icon off for the tick (#5119).
func (s *Store) HealthOnByProject(ctx context.Context) (map[string]bool, error) {
	out := map[string]bool{}
	var rows []struct {
		Project string `db:"project"`
		Value   string `db:"value"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT project, value FROM board_settings WHERE key = ?`, settingHealth); err != nil {
		return nil, err
	}
	for _, r := range rows {
		h := DefaultHealthSettings()
		if json.Unmarshal([]byte(r.Value), &h) == nil {
			out[r.Project] = h.On
		}
	}
	return out, nil
}

// HealthSettingStored says the board has a stored health setting: the Operator (or a launch) chose, as opposed to the default applying (#14091).
func (s *Store) HealthSettingStored(ctx context.Context, project string) bool {
	v, err := s.boardSettingValue(ctx, project, settingHealth)
	return err == nil && v != ""
}

// SetHealthOn turns a board's health check on or off, leaving every other health setting as it is stored (or the defaults).
func (s *Store) SetHealthOn(ctx context.Context, project string, on bool) error {
	h := s.GetHealthSettings(ctx, project)
	h.On = on
	return s.setHealthSettings(ctx, project, h)
}

const healthDefaultOffMarker = "migration:health_default_off"
const healthDefaultOnMarker = "migration:health_default_on" // #14255: the one-time "existing teams stay off" migration for the default that became ON (#14091)

// migrateHealthDefaultOff keeps the teams that were running the health check when its default became OFF (#4962): a team that never
// stored a health setting had the check on by default, so the first time this runs it stores "on" for every board that exists and has
// none. It runs once (a marker row in board_settings under the project "~store"); a board made later has the new default, off.
func (s *Store) migrateHealthDefaultOff(ctx context.Context) error {
	var done []string
	if err := s.db.SelectContext(ctx, &done, `SELECT value FROM board_settings WHERE project = '~store' AND key = ?`, healthDefaultOffMarker); err != nil {
		return err
	}
	if len(done) > 0 {
		return nil
	}
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO board_settings (project, key, value)
			SELECT p.project, ?, '{"on":true}' FROM (
				SELECT DISTINCT project FROM board_subscribers WHERE is_active = 1
				UNION SELECT DISTINCT project FROM board_messages
			) p WHERE p.project <> ''`, settingHealth); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO board_settings (project, key, value) VALUES ('~store', ?, 'done')`, healthDefaultOffMarker); err != nil {
			return err
		}

		return nil
	})
}

// migrateHealthDefaultOn keeps every team that exists when the default became ON (#14091) as it was (#14255): a team that never stored a health setting had the check OFF (#4962), so the first time this
// runs it stores "off" for every board that exists and has none, and no existing team starts sending health checks, and spending tokens, when Coral is upgraded. A board that stored on or off keeps what it
// stored. It runs once (a marker row in board_settings under the project "~store"); a board made later has the new default, on. It runs after migrateHealthDefaultOff, which stores "on" for the teams of a much
// older release first, so those stay on.
func (s *Store) migrateHealthDefaultOn(ctx context.Context) error {
	var done []string
	if err := s.db.SelectContext(ctx, &done, `SELECT value FROM board_settings WHERE project = '~store' AND key = ?`, healthDefaultOnMarker); err != nil {
		return err
	}
	if len(done) > 0 {
		return nil
	}
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		// Every board that exists: one with a member (active or not) or a message (migrateHealthDefaultOff counted the boards with an active member or a message). The task table is left out: on an older database its project column is
		// added by a later step than this one, and a board with tasks has had a member or a message.
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO board_settings (project, key, value)
			SELECT p.project, ?, '{"on":false}' FROM (
				SELECT DISTINCT project FROM board_subscribers
				UNION SELECT DISTINCT project FROM board_messages
			) p WHERE p.project <> '' AND p.project <> '~store'`, settingHealth); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO board_settings (project, key, value) VALUES ('~store', ?, 'done')`, healthDefaultOnMarker); err != nil {
			return err
		}

		return nil
	})
}
