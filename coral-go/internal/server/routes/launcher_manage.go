package routes

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// The launching team's Orchestrator manages the teams it started (task #30721, the Operator: "the launching (owning) team is allowed to update settings of the teams it launches, but not give more
// permissions than they have"). Who started a team is board_team_child (an Orchestrator seat's linked launch writes it; the Operator links an older team with PUT /api/teams/detail/{name}/owner). The caller
// is the launching team's Orchestrator only when ALL of these hold, re-read from the records on every request: a local request (never through Coral Hub) with an agent session's verified token; the
// target team's parent is the board that session is live on (never the target itself); that board's grant is on and names that very session as its seat. Whatever such a caller saves is checked
// against the launching team's own grant and settings: a launched team never gets more than its launcher has (launcherGrantRaise, launcherSettingsRaise), and every change names the launching team
// and agent in the record, never "Operator".

type liveSessionFn func(ctx context.Context, sessionID string) (*store.LiveSession, error)

type launcherCtxKey struct{}

// launcherLabel is who a launching-team Orchestrator's request is, as the audit trail names it ("forgewars/Orchestrator"), or "" when the request is not one.
func launcherLabel(r *http.Request) string {
	s, _ := r.Context().Value(launcherCtxKey{}).(string)
	return s
}

// launchingSeat says whether the request is the Orchestrator seat of the team that started target, and who it is. It refuses nothing itself.
func launchingSeat(r *http.Request, bs *board.Store, live liveSessionFn, target string) (parent, label string, ok bool) {
	if bs == nil || live == nil || cloud.Tunneled(r) {
		return "", "", false
	}
	owner, verified := VerifiedSession(r.Context())
	if !verified || callerActor(r).Kind != ActorToken {
		return "", "", false
	}
	parent, has, err := bs.TeamParent(r.Context(), target)
	if err != nil || !has || parent == "" || parent == target {
		return "", "", false
	}
	sess, err := live(r.Context(), owner.SessionID)
	if err != nil || sess == nil || sess.IsArchived == 1 || ptr.Value(sess.BoardName) != parent {
		return "", "", false
	}
	g, err := bs.GetOrchGrant(r.Context(), parent)
	if err != nil || !g.Enabled || g.SeatSession == "" || g.SeatSession != owner.SessionID {
		return "", "", false
	}
	who := plainName(sess.AgentName)
	if who == "" {
		who = plainName(owner.SessionName)
	}
	if who == "" {
		who = "Orchestrator"
	}
	return parent, parent + "/" + who, true
}

// withLauncher marks the request as the launching team's Orchestrator, so the notice and the log name it.
func withLauncher(r *http.Request, label string) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), launcherCtxKey{}, label))
}

// manageTeam is the guard of a route the Operator and a team's launching Orchestrator may both use: the Operator passes; an agent passes only as launchingSeat; any other agent is refused (403). A caller that is
// no agent at all keeps what the route did before (its own checks). It returns the request to carry on with (marked when launcher) and whether to continue.
func manageTeam(w http.ResponseWriter, r *http.Request, bs *board.Store, live liveSessionFn, target, what string, strict bool) (*http.Request, string, bool) {
	if callerActor(r).IsOperator() {
		return r, "", true
	}
	if !agentCaller(r) {
		if strict { // the route is the Operator's alone for a caller that is no agent: what it did before
			orchRefusal(w, http.StatusForbidden, "operator_only", "only the Operator can "+what)
			return r, "", false
		}
		return r, "", true
	}
	if parent, label, ok := launchingSeat(r, bs, live, target); ok {
		return withLauncher(r, label), parent, true
	}
	orchRefusal(w, http.StatusForbidden, "operator_only", "only the Operator, or the Orchestrator of the team that started this team, can "+what)
	return r, "", false
}

// launcherRaise is one refused change: the setting and why.
func launcherRaise(name, why string) string {
	return fmt.Sprintf("%s: %s", name, why)
}

const beyondLauncher = "the launching team does not have it, and a launched team never gets more than its launcher"

// launcherGrantRaise names the first change in g (over cur) that gives the team more than its launching team's own grant p, or "". A value the change leaves as it is does not count: a save that sends the
// whole grant back is not refused for what the Operator set before.
func launcherGrantRaise(p, cur, g board.OrchGrant) string {
	onRaise := func(name string, now, was, launcher bool) string {
		if now && !was && !launcher {
			return launcherRaise(name, beyondLauncher)
		}
		return ""
	}
	for _, m := range []string{
		onRaise("enabled", g.Enabled, cur.Enabled, p.Enabled),
		onRaise("stop_enabled", g.StopEnabled, cur.StopEnabled, p.StopEnabled),
		onRaise("auto_wake_on_assign", g.AutoWakeOnAssign, cur.AutoWakeOnAssign, p.AutoWakeOnAssign),
		onRaise("teams_enabled", g.TeamsEnabled, cur.TeamsEnabled, p.TeamsEnabled),
		onRaise("resources_enabled", g.ResourcesEnabled, cur.ResourcesEnabled, p.ResourcesEnabled),
		onRaise("automations_enabled", g.AutomationsEnabled, cur.AutomationsEnabled, p.AutomationsEnabled),
	} {
		if m != "" {
			return m
		}
	}
	// A limit is checked whenever it changes, whatever the feature's switch says (the grant stores it either way), and also when its feature is switched on, even unchanged: the value the switch then puts to
	// work is compared with the launching team's own (a two-step save, limit first and switch after, gets no further).
	over := func(name string, now, was, limit int, switchedOn bool) string { // more is more permissive
		if (now != was || switchedOn) && now > limit {
			return launcherRaise(name, fmt.Sprintf("%d is more than the launching team's own %d", now, limit))
		}
		return ""
	}
	teamsOn := g.TeamsEnabled && !cur.TeamsEnabled
	autoOn := g.AutomationsEnabled && !cur.AutomationsEnabled
	if m := over("max_per_hour", g.MaxPerHour, cur.MaxPerHour, p.MaxPerHour, false); m != "" {
		return m
	}
	if m := over("max_live", g.MaxLive, cur.MaxLive, p.MaxLive, false); m != "" {
		return m
	}
	if m := over("max_teams", g.MaxTeams, cur.MaxTeams, p.MaxTeams, teamsOn); m != "" {
		return m
	}
	if (g.AutomationsMax != cur.AutomationsMax || autoOn) && p.AutomationsMax > 0 && (g.AutomationsMax == 0 || g.AutomationsMax > p.AutomationsMax) {
		return launcherRaise("automations_max", fmt.Sprintf("the launching team's own limit is %d", p.AutomationsMax))
	}
	if (g.AutomationsMinIntervalMin != cur.AutomationsMinIntervalMin || autoOn) && g.AutomationsMinIntervalMin < p.AutomationsMinIntervalMin {
		return launcherRaise("automations_min_interval", fmt.Sprintf("%d minutes is shorter than the launching team's own %d", g.AutomationsMinIntervalMin, p.AutomationsMinIntervalMin))
	}
	if !g.AutomationsShellNeedsApproval && p.AutomationsShellNeedsApproval && (cur.AutomationsShellNeedsApproval || autoOn) {
		return launcherRaise("automations_shell_needs_approval", "the launching team's shell steps wait for approval, so this team's do too")
	}
	if g.IdleMin != cur.IdleMin && g.IdleMin < p.IdleMin { // less idle time before an agent may be put to sleep is more permissive
		return launcherRaise("idle_minutes", fmt.Sprintf("%d minutes is shorter than the launching team's own %d", g.IdleMin, p.IdleMin))
	}
	return ""
}

// launcherSettingsRaise names the first change in u (over the team's current c) that gives the team more than its launching team's own settings p, or "". The health setup and the authorization-notice switch are
// the Operator's alone (they name a recipient and decide what Coral types into an agent).
func launcherSettingsRaise(p, c board.BoardSettings, u board.BoardSettingsUpdate) string {
	if u.Health != nil || len(u.HealthPatch) > 0 {
		return launcherRaise("health", "the health setup is the Operator's alone")
	}
	if u.AuthRequestNotify != nil {
		return launcherRaise("auth_request_notify", "what Coral types into an agent is the Operator's alone")
	}
	on := func(name string, v *bool, was, launcher bool) string { // true is more permissive
		if v != nil && *v && !was && !launcher {
			return launcherRaise(name, beyondLauncher)
		}
		return ""
	}
	strict := func(name string, v *bool, was, launcher bool) string { // true is the tighter rule: turning it off relaxes it
		if v != nil && !*v && was && launcher {
			return launcherRaise(name, "the launching team keeps this rule on, so this team does too")
		}
		return ""
	}
	for _, m := range []string{
		on("cross_team_messaging", u.CrossTeamMessaging, c.CrossTeamMessaging, p.CrossTeamMessaging),
		on("cross_team_artifacts", u.CrossTeamArtifacts, c.CrossTeamArtifacts, p.CrossTeamArtifacts),
		on("goal_requests", u.GoalRequests, c.GoalRequests, p.GoalRequests),
		strict("require_goal", u.RequireGoal, c.RequireGoal, p.RequireGoal),
		strict("roles_only", u.RolesOnly, c.RolesOnly, p.RolesOnly),
		strict("goals_need_approval", u.GoalsNeedApproval, c.GoalsNeedApproval, p.GoalsNeedApproval),
		strict("tasks_need_approval", u.TasksNeedApproval, c.TasksNeedApproval, p.TasksNeedApproval),
	} {
		if m != "" {
			return m
		}
	}
	if u.MaxOpenGoals != nil && *u.MaxOpenGoals != c.MaxOpenGoals && p.MaxOpenGoals > 0 && (*u.MaxOpenGoals <= 0 || *u.MaxOpenGoals > p.MaxOpenGoals) {
		return launcherRaise("max_open_goals", fmt.Sprintf("the launching team's own limit is %d", p.MaxOpenGoals))
	}
	if u.CrossTeamServers != nil {
		for _, id := range *u.CrossTeamServers {
			if !c.AllowsServer(id) && !p.AllowsServer(id) {
				return launcherRaise("cross_team_servers", fmt.Sprintf("%q is not a server the launching team allows", id))
			}
		}
	}
	if u.CrossTeamAllowed != nil {
		known := func(list []board.AllowedSender, s board.AllowedSender) bool {
			for _, e := range list {
				if strings.EqualFold(e.Server, s.Server) && e.CrossTeamID == s.CrossTeamID {
					return true
				}
			}
			return false
		}
		for _, s := range *u.CrossTeamAllowed {
			if !known(c.CrossTeamAllowed, s) && !known(p.CrossTeamAllowed, s) {
				return launcherRaise("cross_team_allowed", "a sender the launching team does not allow cannot be added")
			}
		}
	}
	return ""
}

// launchedBy is launchingSeat for a handler that decides its own refusal: the request carried on with (marked), the launching team, and whether the caller is its Orchestrator.
func launchedBy(r *http.Request, bs *board.Store, live liveSessionFn, target string) (*http.Request, string, bool) {
	parent, label, ok := launchingSeat(r, bs, live, target)
	if !ok {
		return r, "", false
	}
	return withLauncher(r, label), parent, true
}

// editLogActor is who a settings log row names: the launching team's Orchestrator as "team/agent" (task #30721), else the caller's name, else the Operator.
func editLogActor(r *http.Request) string {
	if l := launcherLabel(r); l != "" {
		return l
	}
	if n := callerActor(r).Name; n != "" {
		return n
	}
	return crossTeamOperatorID
}

// plainName is a name fit to put in a notice typed into an agent's terminal: letters, digits, space, dot, dash, underscore and slash-free, at most 40 characters; anything else makes it "".
func plainName(n string) string {
	n = strings.TrimSpace(n)
	if n == "" || len(n) > 40 {
		return ""
	}
	for _, c := range n {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == ' ' || c == '.' || c == '-' || c == '_') {
			return ""
		}
	}
	return n
}
