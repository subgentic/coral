package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/calday"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The Activity record's routes and what feeds it (#12069). The record is the Operator's alone: GET /api/activity is read only, an owner route in the tunnel's table (the Hub OWNER reads it, #12070), an agent
// has no route to it, and it is not in history search or the feed.

// activityMetaFor is who acted and from where, taken from the verified request and never from the body: local, or a Hub account by its stable id (an opaque label, never an email or a name). hint is what the
// page said about itself (X-Coral-Client: phone), kept only as "phone" and shown as reported by the page. note is the Operator's own words, redacted and cut here; if the redactor refuses the action is
// recorded with no note rather than the raw one.
func activityMetaFor(r *http.Request, title, note string) board.ActivityMeta {
	m := board.ActivityMeta{Actor: "local", Source: "local", Title: title}
	if cloud.Tunneled(r) || r.Header.Get(tunnel.ViaHeader) != "" {
		m.Source = "hub"
		m.Actor = activityActor(hubOwnerRequest(r)) // the one owner check (hub_owner.go): this file reads no stamp of its own
	}
	if kind, _ := r.Context().Value(callerKindKey{}).(string); kind == callerHubOwner && m.Source == "local" {
		// The self-hosted Hub's signed owner stamp (the identity layer verified it): a click the Operator made at the Hub, not at this computer. The stamp names no account, so the actor is the Hub's owner.
		m.Source, m.Actor = "hub", "hub:owner"
	}
	if r.Header.Get("X-Coral-Client") == "phone" {
		m.Hint = "phone"
	}
	m.Surface = surfaceOf(r)
	if note != "" {
		if red, ok := redactComment(note); ok {
			m.Note = red
		}
	}
	return m
}

// activityActor is the label the record keeps for who acted: "local" at this computer, a Hub account by its stable id when the machine is a team's, else by a short hash of the label the stamp carried (never
// the label itself: not an email, not a name), and "hub:unknown" for a request that is not an authentic owner's.
func activityActor(id callerIdentity) string {
	switch {
	case id.Local:
		return "local"
	case id.Collab && id.HubUserID != "":
		return "collab:" + id.HubUserID // a server collaborator: their own id, never the owner's hash and never hub:unknown (#28585)
	case id.Owner && id.HubUserID != "":
		return "hub:" + id.HubUserID
	case id.Owner && id.Pseudo != "":
		sum := sha256.Sum256([]byte(id.Pseudo))
		return "hub:" + hex.EncodeToString(sum[:6])
	}
	return "hub:unknown"
}

// activityRowView is a row of the record as the read answers it: the row, and the titles of its goal and task as they are now, looked up live as Needs you does (#14421). A row with no goal or task has no
// titles; a goal or task deleted since has none either.
type activityRowView struct {
	board.OperatorAction
	GoalTitle string `json:"goal_title,omitempty"`
	TaskTitle string `json:"task_title,omitempty"`
	// GoalTeam, GoalState, GoalDriver, GoalTasksDone and GoalTasksTotal (task #22436): the goal as it is now, so an Activity goal head shows its team, status pill, driver and progress with no second read: the team's
	// display name, the goal's state (active, blocked, closed), who drives it, and its tasks done and in all (the goal page's rollup). Looked up live once per goal, never stored in the row (the chain is untouched); a row with no
	// goal, or one deleted since, has none.
	GoalTeam       string `json:"goal_team,omitempty"`
	GoalState      string `json:"goal_state,omitempty"`
	GoalDriver     string `json:"goal_driver,omitempty"`
	GoalTasksDone  *int   `json:"goal_tasks_done,omitempty"`
	GoalTasksTotal *int   `json:"goal_tasks_total,omitempty"`
	// FileN, FileLatestN and FileVersions (#19828): on a row about a file that is a version of its team's series, the number of the version the row acted on, the newest number now, and the team's versions of it (oldest
	// first, at most maxEarlierDigests, the newest kept when there are more), read from the upload records at the time of the read. Nothing is stored in the row, so the chain is untouched; a file in no series, or a row
	// of another kind, has none.
	// Person and AskedPerson (task #25389): who acted on the row (decided a file, answered a question) and who asked the question, as opaque person keys from the who-did-it store, never a name. Empty for an agent and for a
	// computer where no one is named; read only by the Operator, like the rest of the record.
	Person      string `json:"person,omitempty"`
	AskedPerson string `json:"asked_person,omitempty"`
	// PersonName, PersonFrom, PersonKind and PersonN (task #29968): the Person as a chat row shows them, the Hub-safe four of personShown.put, resolved at the read so a rename shows at once. Never an email, a hub_user
	// label, a link id or a stamp; none for a row without a person or whose person's link is gone (the reader falls back to "Operator").
	PersonName   string                `json:"person_name,omitempty"`
	PersonFrom   string                `json:"person_from,omitempty"`
	PersonKind   string                `json:"person_kind,omitempty"`
	PersonN      int                   `json:"person_n,omitempty"`
	FileN        int                   `json:"file_n,omitempty"`
	FileLatestN  int                   `json:"file_latest_n,omitempty"`
	FileVersions []activityFileVersion `json:"file_versions,omitempty"`
}

// activityFileVersion is one version of a file as the upload records say: its digest, its number in the series and when it was made.
type activityFileVersion struct {
	Digest string `json:"digest"`
	N      int    `json:"n"`
	At     string `json:"at,omitempty"`
}

// activityFileVersions is the team's versions of the series a file row's digest is in, and the row's own number; ok is false when the file is in no series of that team.
func (h *BoardHandler) activityFileVersions(r board.OperatorAction, cache map[string][]seriesMember) (n int, versions []seriesMember, ok bool) {
	digest := r.Version
	if digest == "" {
		digest = r.ItemID
	}
	if h.coralDir == "" || r.ItemKind != "file" || r.Team == "" || !objectNameRe.MatchString(digest) {
		return 0, nil, false
	}
	sid, n, ok := digestSeriesOnBoard(h.coralDir, digest, r.Team)
	if !ok {
		return 0, nil, false
	}
	key := r.Team + "|" + sid
	members, seen := cache[key]
	if !seen {
		for _, m := range seriesMembers(h.coralDir, sid) {
			if m.Board == r.Team { // a series is one team's: another team's copy of the same bytes is another file
				members = append(members, m)
			}
		}
		cache[key] = members
	}
	return n, members, len(members) > 0
}

func (h *BoardHandler) activityRows(ctx context.Context, rows []board.OperatorAction) []activityRowView {
	out := make([]activityRowView, len(rows))
	links := map[string]*askSubjectLinks{}
	series := map[string][]seriesMember{}
	type goalFacts struct {
		team, state, driver string
		done, total         int
		ok                  bool
	}
	facts := map[string]goalFacts{}
	labels := map[string]string{}
	h.fillActivityPeople(ctx, rows, out)
	for i, r := range rows {
		out[i].OperatorAction = r
		if n, members, ok := h.activityFileVersions(r, series); ok {
			out[i].FileN = n
			shown := members
			if len(shown) > maxEarlierDigests {
				shown = shown[len(shown)-maxEarlierDigests:]
			}
			for _, m := range shown {
				out[i].FileVersions = append(out[i].FileVersions, activityFileVersion{Digest: m.Digest, N: m.N, At: m.At})
			}
			out[i].FileLatestN = members[len(members)-1].N
		}
		if (r.GoalID == nil && r.TaskID == nil) || r.Team == "" {
			continue
		}
		l := links[r.Team]
		if l == nil {
			l = &askSubjectLinks{h: h, project: r.Team, goals: map[int64]string{}, tasks: map[int64]string{}}
			links[r.Team] = l
		}
		if r.GoalID != nil {
			out[i].GoalTitle = needsYouLine(l.goalTitle(ctx, *r.GoalID))
			key := fmt.Sprintf("%s|%d", r.Team, *r.GoalID)
			f, seen := facts[key]
			if !seen {
				if g, err := h.bs.GetGoal(ctx, r.Team, *r.GoalID); err == nil && g != nil {
					label, have := labels[r.Team]
					if !have {
						label = h.bs.BoardLabels(ctx, []string{r.Team})[r.Team]
						if label == "" {
							label = r.Team
						}
						labels[r.Team] = label
					}
					f = goalFacts{team: needsYouLine(label), state: g.State, driver: needsYouLine(g.Driver), done: g.Rollup.Done, total: g.Rollup.Total, ok: true}
				}
				facts[key] = f
			}
			if f.ok {
				done, total := f.done, f.total
				out[i].GoalTeam, out[i].GoalState, out[i].GoalDriver, out[i].GoalTasksDone, out[i].GoalTasksTotal = f.team, f.state, f.driver, &done, &total
			}
		}
		if r.TaskID != nil {
			out[i].TaskTitle = needsYouLine(l.taskTitle(ctx, *r.TaskID))
		}
	}
	return out
}

// GET /api/activity?team=&action=&goal=&task=&before=&limit= : the record, newest first, a page at a time, and whether its chain is whole (checked on the first page). Read only; the Operator's alone, at this computer or through
// Coral Hub as the Hub OWNER (#12070: the tunnel's table lists it as an owner route; nobody else gets it).
func (h *BoardHandler) ListActivity(w http.ResponseWriter, r *http.Request) {
	if !operatorOnlyRead(w, r) { // at this computer, the person; through Coral Hub, the account this computer is linked to and nobody else (refuseNonOwner): a guest, a grantee or a viewer is refused owner_only
		return
	}
	q := r.URL.Query()
	team, action := q.Get("team"), q.Get("action")
	if team != "" && !commentBoardRe.MatchString(team) {
		errBadRequest(w, "invalid team")
		return
	}
	if action != "" && !activityActions[action] {
		errBadRequest(w, "unknown action")
		return
	}
	f := board.ActivityFilter{Team: team, Action: action}
	// On a computer enrolled to a Coral Hub team each owner reads only the rows where they are the actor (by their stable id), the Operator's choice (#12070): the computer's own person, at the computer, reads all
	// of them, and so does the one owner of a personal machine. What the record says of the others is not in the answer: not their rows, not their count, not the id of a row that broke.
	scoped := ""
	var ownerRows *board.ActivityFilter
	if cloud.Tunneled(r) || r.Header.Get(tunnel.ViaHeader) != "" {
		if id := hubOwnerRequest(r); id.Team {
			scoped = activityActor(id)
			f.Actor = scoped
		} else if id.Owner {
			// A personal computer (#21435): the Hub reads the owner's rows alone: the person at the computer, the Hub's owner (the self-hosted Hub's stamp, and this account's own label), and the owner's agent
			// files. Not hub:unknown and not any other hub:<x>: the Hub refused the whole page for those, and they are not the owner's to read.
			ownerRows = &board.ActivityFilter{Actors: []string{"local", "hub:owner", activityActor(id)}, ActorPrefixes: []string{"agent:"}}
		}
	} else if kind, _ := r.Context().Value(callerKindKey{}).(string); kind == callerHubOwner {
		ownerRows = &board.ActivityFilter{Actors: []string{"local", "hub:owner"}, ActorPrefixes: []string{"agent:"}} // the self-hosted Hub's signed owner stamp, as above
	}
	if ownerRows != nil {
		f.Actors, f.ActorPrefixes = ownerRows.Actors, ownerRows.ActorPrefixes
	}
	for _, k := range []string{"goal", "task"} { // only the rows about this goal or task (#14421); a row from before they were saved has neither and is never matched
		if v := q.Get(k); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				errBadRequest(w, "invalid "+k)
				return
			}
			if k == "goal" {
				f.GoalID = n
			} else {
				f.TaskID = n
			}
		}
	}
	month, window, cerr := calday.Parse(q) // the calendar filter (task #25812): from, to and tz cut the list to days; calendar and tz answer a month's per-day counts
	if cerr != nil {
		errBadRequest(w, cerr.Error())
		return
	}
	if window != nil {
		f.After, f.Before = window.AfterStamp(), window.BeforeStamp()
	}
	match := activityMatchOf(q) // the browser's own filters (search, agent, goal, decision, kinds, Important) on a count or a month: the rows the folder draws, not every row of the team and action (task #26023)
	if match.shown && (q.Get("count") == "1" || month != nil) {
		match.inSQL(&f) // what is about the action alone is SQL: with no search, agent, goal or kind the count and the month are the plain SQL counts below (task #26037)
	}
	if match.shown && match.needsRows() && q.Get("count") == "1" && month == nil {
		if window == nil || !window.HasAfter() || !window.HasBefore() || window.Before.Sub(window.After) > activityRowWindow { // row by row only in a window of at most a month: never the whole record (task #26037)
			errBadRequest(w, "a count with a search, an agent, a goal or a kind needs from and to at most a month apart")
			return
		}
		n := 0
		if err := h.activityMatchedRows(r.Context(), f, match, func(board.OperatorAction) { n++ }); err != nil {
			errInternalServer(w, "could not read the record")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"count": n})
		return
	}
	if month != nil && match.shown && match.needsRows() { // the month's own window, a month
		f.After, f.Before = month.AfterStamp(), month.BeforeStamp()
		days := map[string]int{}
		if err := h.activityMatchedRows(r.Context(), f, match, func(a board.OperatorAction) { month.CountDay(days, a.At) }); err != nil {
			errInternalServer(w, "could not read the record")
			return
		}
		tz := q.Get("tz")
		if tz == "" {
			tz = "UTC"
		}
		writeJSON(w, http.StatusOK, map[string]any{"calendar": month.Name, "tz": tz, "days": days})
		return
	}
	if q.Get("count") == "1" && month == nil { // how many actions the list holds under its filters (and its days, when from and to are given), not the rows: the Calendar's "5 of 148" (task #25813)
		all, err := h.bs.ActivityDayCounts(r.Context(), f, "'all'", nil)
		if err != nil {
			errInternalServer(w, "could not read the record")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"count": all["all"]})
		return
	}
	if month != nil {
		f.After, f.Before = month.AfterStamp(), month.BeforeStamp()
		expr, dayArgs := month.SQLDay("at")
		days, err := h.bs.ActivityDayCounts(r.Context(), f, expr, dayArgs)
		if err != nil {
			errInternalServer(w, "could not read the record")
			return
		}
		tz := q.Get("tz")
		if tz == "" {
			tz = "UTC"
		}
		writeJSON(w, http.StatusOK, map[string]any{"calendar": month.Name, "tz": tz, "days": days})
		return
	}
	if v := q.Get("before"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			errBadRequest(w, "invalid before")
			return
		}
		f.BeforeID = n
	}
	if v := q.Get("before_at"); v != "" { // the cursor's time, with before: the page after the row (before_at, before)
		if _, err := time.Parse(time.RFC3339Nano, v); err != nil || f.BeforeID == 0 {
			errBadRequest(w, "before_at is a UTC time and goes with before")
			return
		}
		f.BeforeAt = v
	}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			errBadRequest(w, "invalid limit")
			return
		}
		f.Limit = n // more than board.ActivityMaxLimit is cut to it
	}
	rows, more, err := h.bs.ActivityPage(r.Context(), f)
	if err != nil {
		errInternalServer(w, "could not read the record")
		return
	}
	recordID, err := h.bs.ActivityRecordID(r.Context())
	if err != nil {
		errInternalServer(w, "could not read the record")
		return
	}
	out := map[string]any{"actions": h.activityRows(r.Context(), rows), "more": more, "record_id": recordID, "limit_max": board.ActivityMaxLimit}
	if f.BeforeID == 0 {
		chk, err := h.bs.VerifyActivity(r.Context())
		if err != nil {
			errInternalServer(w, "could not check the record")
			return
		}
		if scoped != "" { // the chain is checked whole; what a team's owner is told of it is theirs alone
			n, err := h.bs.CountActivityBy(r.Context(), scoped)
			if err != nil {
				errInternalServer(w, "could not check the record")
				return
			}
			chk.Rows, chk.FirstBad = n, 0
		}
		if ownerRows != nil {
			n, err := h.bs.CountActivityWhere(r.Context(), *ownerRows)
			if err != nil {
				errInternalServer(w, "could not check the record")
				return
			}
			chk.Rows, chk.FirstBad = n, 0
		}
		out["check"] = chk
	}
	if len(rows) > 0 {
		last := rows[len(rows)-1]
		out["next_before"], out["next_before_at"] = last.ID, last.At
	}
	writeJSON(w, http.StatusOK, out)
}

var activityActions = map[string]bool{
	board.ActApprove: true, board.ActChanges: true, board.ActDeny: true, board.ActIgnore: true, board.ActSupersede: true, board.ActUnignore: true, board.ActSave: true, board.ActUnsave: true, board.ActUndone: true,
	board.ActAnswer: true, board.ActDismiss: true, board.ActGoalDone: true, board.ActProposal: true, board.ActMarkRead: true, board.ActGoalReview: true, board.ActSendReview: true, board.ActUnsendReview: true, board.ActHubUpdateCheck: true, board.ActHubUpdateRelaunch: true,
	board.ActTaskCreate: true, board.ActTaskComplete: true, board.ActTaskCancel: true, board.ActTaskPublish: true, board.ActTaskEdit: true, board.ActTaskRemind: true, board.ActTaskPark: true, board.ActTaskReply: true,
	board.ActPromptAnswer: true, board.ActPromptAllow: true, board.ActPromptReject: true, board.ActWaitDismiss: true, board.ActWaitSend: true, board.ActMessage: true,
	board.ActMarkUnread: true, board.ActFileTags: true, board.ActFileStar: true, board.ActFileUnstar: true, board.ActFileKeep: true, board.ActPreviewTrust: true, board.ActPreviewUntrust: true, board.ActFileRelease: true, board.ActFileDelete: true, board.ActFileShare: true, board.ActFileEdit: true, board.ActFileEditSend: true,
	board.ActSavedAdd: true, board.ActSavedUpdate: true, board.ActSavedRemove: true, board.ActChatFlag: true, board.ActChatSend: true, board.ActRunSeen: true, board.ActAgentsRecord: true, board.ActKeepFullAccess: true,
	board.ActGoalCreate: true, board.ActGoalEdit: true, board.ActGoalDriver: true, board.ActGoalMove: true, board.ActGoalRequestAdd: true, board.ActGoalRequestNo: true, board.ActInboxHide: true, board.ActAgentSleep: true, board.ActAgentWake: true, board.ActWorktreeKept: true, board.ActSettingChange: true, board.ActLinkKeyMake: true, board.ActLinkKeyRevoke: true, board.ActFileComment: true, board.ActFileReply: true, board.ActFileVersion: true, board.ActFileReview: true,
	board.ActCollabAction: true, board.ActAuthApprove: true, board.ActAuthDeny: true, board.ActAuthConsume: true, board.ActAuthNotify: true, board.ActSkillApprove: true, board.ActSkillReject: true, board.ActSkillRemove: true, board.ActSkillImport: true, board.ActSkillScriptsAck: true, board.ActSkillSecretAck: true,
}

// recordActivity adds the row of an Operator action that is not a write in the board database's own transaction (best effort: a crash between the action and its row can lose one row, and a row that cannot
// be written is logged and never blocks the action). Only the Operator's own actions are recorded: callers check who acted before they call.
// askActivityMeta is the row's meta for an action on an ask (#14422): the ask's own line as the title (secrets out, cut, as the Needs you row shows it) and who asked beside it, so the Activity page can
// say 'Dismissed "Ship batch-120 tonight?" from Head of Security' and not 'a question'. A message that cannot be read leaves both empty, as every row was before.
func (h *BoardHandler) askActivityMeta(r *http.Request, ctx context.Context, project string, askID int64, note string) board.ActivityMeta {
	m := activityMetaFor(r, "", note)
	if msg, err := h.bs.GetMessageByID(ctx, project, askID); err == nil && msg != nil {
		m.Title, m.Asker = needsYouLine(msg.Content), needsYouLine(msg.SubscriberID)
	}
	return m
}

// recordAskActivity writes the row of the Operator's action on an ask (an answer by button, an ignore, an undo of one) with the ask's line and asker, and tells Chief as recordActivity does.
func (h *BoardHandler) recordAskActivity(r *http.Request, action, project string, askID int64, note string) {
	if h.bs == nil {
		return
	}
	ctx := context.WithoutCancel(r.Context())
	_ = h.bs.RecordActivity(ctx, h.askActivityMeta(r, ctx, project, askID, note), action, "question", strconv.FormatInt(askID, 10), "", project)
	h.tellChief(ctx, action, "question", project, "", "") // the Operator's decision on a team Chief fronts (#12171), as before
}

// recordAskWords is recordWords for the Operator's typed answer to an ask: the same person-only rule, the words as the note, and the ask's line and asker as the title and asker (#14422).
func (h *BoardHandler) recordAskWords(r *http.Request, action, project string, askID int64, words string) {
	if h.bs == nil || !humanInputCaller(r) {
		return
	}
	ctx := context.WithoutCancel(r.Context())
	_ = h.bs.RecordActivity(ctx, h.askActivityMeta(r, ctx, project, askID, words), action, "question", strconv.FormatInt(askID, 10), "", project)
}

func (h *BoardHandler) recordActivity(r *http.Request, action, kind, item, team, title, note string) {
	if h.bs == nil {
		return
	}
	ctx := context.WithoutCancel(r.Context())
	_ = h.bs.RecordActivity(ctx, activityMetaFor(r, title, note), action, kind, item, "", team)
	h.tellChief(ctx, action, kind, team, title, "") // the Operator's decision on a team Chief fronts (#12171)
}

// surfaceOf is which part of the page a person-only request came from, as the page says (X-Coral-Surface: inbox or chat), or "". It is read only on the routes that record the Operator's own actions (every one of
// them checks the caller is the person first), never from a body and never on an agent's call; anything but the two words is nothing (#12158).
func surfaceOf(r *http.Request) string {
	return board.ValidSurface(r.Header.Get("X-Coral-Surface"))
}

// fillActivityPeople sets each row's Person and AskedPerson: a file's decision from the record_actors store (by the version's digest), a question's from the post that asked it and the post that answered it.
func (h *BoardHandler) fillActivityPeople(ctx context.Context, rows []board.OperatorAction, out []activityRowView) {
	defer func() { h.fillActivityPersonShown(ctx, out) }()
	digests := map[string][]string{}
	asks := map[string][]int64{}
	mades := map[string][]string{} // team -> ids of the rows whose maker the row kept (task #29947)
	for _, r := range rows {
		switch {
		case isMadeAction(r.Action):
			mades[r.Team] = append(mades[r.Team], strconv.FormatInt(r.ID, 10))
		case r.ItemKind == "file" && r.Team != "":
			d := r.Version
			if d == "" {
				d = r.ItemID
			}
			digests[r.Team] = append(digests[r.Team], d)
		case r.ItemKind == "question" && r.Team != "":
			if id, err := strconv.ParseInt(r.ItemID, 10, 64); err == nil {
				asks[r.Team] = append(asks[r.Team], id)
			}
		}
	}
	decided := map[string]map[string][2]string{}
	for team, ds := range digests {
		if m, err := h.bs.ArtifactDecisionPeople(ctx, team, ds); err == nil {
			decided[team] = m
		}
	}
	made := map[string]map[string]string{} // team -> row id -> the person's opaque key
	for team, ids := range mades {
		got, err := h.bs.ActorsOfMany(ctx, []string{team}, []string{board.ActorActivity}, ids)
		if err != nil {
			continue
		}
		made[team] = map[string]string{}
		for _, id := range ids {
			for _, a := range got[board.ActorKey(team, board.ActorActivity, id)] { // oldest first: one is written per row
				if a.Person != "" {
					made[team][id] = a.Person
				}
			}
		}
	}
	asked := map[string]map[int64]board.AskPeople{}
	for team, ids := range asks {
		asked[team] = h.bs.AskPeopleOf(ctx, team, ids)
	}
	for i, r := range rows {
		if isMadeAction(r.Action) {
			out[i].Person = made[r.Team][strconv.FormatInt(r.ID, 10)]
			continue
		}
		switch r.ItemKind {
		case "file":
			d := r.Version
			if d == "" {
				d = r.ItemID
			}
			out[i].Person = decided[r.Team][d][0]
		case "question":
			if id, err := strconv.ParseInt(r.ItemID, 10, 64); err == nil {
				out[i].AskedPerson, out[i].Person = asked[r.Team][id].Asked, asked[r.Team][id].Answered
			}
		}
	}
}

// fillActivityPersonShown adds the four display fields to each row that has a Person, through personShown.put (the one place that decides what a person shows as), one read of the directory for the page.
func (h *BoardHandler) fillActivityPersonShown(ctx context.Context, out []activityRowView) {
	keys := map[string]bool{}
	for _, r := range out {
		if r.Person != "" {
			keys[r.Person] = true
		}
	}
	if len(keys) == 0 {
		return
	}
	shown := personsShownOf(ctx, h.bs, keys)
	for i := range out {
		p, ok := shown[out[i].Person]
		if !ok {
			continue
		}
		m := map[string]any{}
		p.put(m)
		out[i].PersonName, _ = m["person_name"].(string)
		out[i].PersonFrom, _ = m["person_from"].(string)
		out[i].PersonKind, _ = m["person_kind"].(string)
		out[i].PersonN, _ = m["person_n"].(int)
	}
}

// isMadeAction is an action whose row keeps its maker in the who-did-it store (activityPersonActor).
func isMadeAction(a string) bool {
	switch a {
	case board.ActChatSend, board.ActMessage, board.ActTaskReply, board.ActAuthApprove, board.ActAuthDeny:
		return true
	}
	return false
}
