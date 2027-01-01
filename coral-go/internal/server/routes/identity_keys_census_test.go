package routes

import (
	"sort"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// identityWords are the words that make a JSON field name look like it names a participant.
var identityWords = map[string]bool{"subscriber": true, "session": true, "sender": true, "creator": true, "created": true, "assign": true,
	"assigned": true, "assignee": true, "reviewer": true, "reviewers": true, "approver": true, "owner": true, "author": true, "actor": true,
	"from": true, "target": true, "as": true, "job": true, "agent": true, "member": true, "members": true, "user": true, "by": true,
	"claimed": true, "released": true, "completed": true, "requester": true, "to": true}

// notIdentityFields are decoded fields that look like an identity but do not say who a request is
// from or for: each with why. A new one needs a line here, or to be added to identityKeys.
var notIdentityFields = map[string]string{
	"launched_by_board":  "PUT /api/teams/detail/{name}/owner (task #30721): the team that started a team, the Operator's own statement; the route checks both teams exist, and only the Operator may send it (an agent token is refused), so it never says who a request is from",
	"as_sha":             "the Queues page's deployDoc (task #26735) decodes the server's own GET /api/merges answer (mergesRow): the commit that holds a change, a SHA; never read from a request",
	"branch_by":          "as as_sha: who named a merge batch's release branch, read back from the server's own /api/merges answer, never from a request",
	"requested_by":       "as as_sha: who asked for a merge, read back from the server's own /api/merges answer, never from a request",
	"members":            "a pool's member resources in a queue definition (coral-board queues create/apply, task #24849): resource names such as mac-heavy and mini, never a participant",
	"hub_owner_links":    "a remote's health answer (#21213): the version of its per-hub owner secrets, a number; never a participant",
	"acts_as":            "custom health checks (#20176): the member a check speaks as; the route stores the board member's own spelling of it and refuses the Operator and any name that is not a member, so the request's spelling is never kept",
	"received_from":      "written by the server into the upload record of a file another team sent that this team sent for review (#21811): the sending team's board label, read from our own received row; read back from the data folder, never from a request",
	"promoted_by":        "written by the server into the upload record of an edit made in Dropbox that the Operator chose to use (#14714): the word operator, or auto_sync when auto-sync promoted it; read back from the data folder, never from a request",
	"keep_assigned":      "task release (#11660): a flag, whether the released task stays with its owner; the owner is the task's own, never a name from the request",
	"member":             "task wait-on (#21697): the team member a task waits on; the route refuses a name that is not a subscriber and stores that member's canonical id, never the request's spelling",
	"agent_type":         "which CLI to launch, not a participant",
	"same_as":            "post --ask --same-as (#17738): a message id of an earlier open ask, checked against the board; never a name",
	"owner_kind":         "written by the server into the upload record (#5577) from the launch path's team owner; read back from the data folder, never from a request",
	"owner_id":           "as owner_kind: the owner a record names, a validated hub-user id or the machine owner, set by the server at the upload, never read from a request",
	"hub_user":           "written by the server into the upload record of an image sent through Coral Hub (#6088) from the X-Coral-Hub-User header the connector forwards, validated as hub-user-<8 hex>; read back from the data folder, never from a request body",
	"uploaded_by":        "written by the server into the upload record of an image pasted in the dashboard (\"owner\", #5284); never read from a request",
	"author":             "a Saved bookmark's label of who wrote a board message (POST /api/saved, the Operator's own bookmark; the board decides it when wired, #4816), not who a request is from",
	"agents":             "a list of launch specs for a team launch, validated as names by the launcher",
	"reviewers":          "task add --reviewers: names the Operator or orchestrator chose, checked against the board's members when delegated (#4175 rule 13)",
	"to":                 "who a message is for (a mention list): a target, not who it is from",
	"to_address":         "a cross-team address",
	"session_ids":        "sleep-gone (#13171): the live sessions the person names for 'Sleep all terminal-gone'; each is looked up in the live table and acted on only if its terminal is already gone, a target the person chose, never who the request is from",
	"from_board":         "a board id on a cross-team send; the sender is subscriber_id",
	"from_board_label":   "the sending team's display name in a relayed message (#11506): cleaned by board.CleanTeamLabel (the board id shows when it fails), shown in the sender label only; the sender is subscriber_id",
	"from_cross_team_id": "the sending Coral's claim of its board's generated cross-team id (#5508): shape-checked, compared with the receiving board's list, never echoed; the sender is subscriber_id",
	"target_team":        "a link's target in Coral Hub's snapshot (#5572): a generated board id shape-checked and looked up here; the request is the hub's, never an actor",
	"target_server":      "a link's target computer in Coral Hub's snapshot (#5572): a server id shape-checked, display only, never an actor",
	"target_label":       "a link's target team label in Coral Hub's snapshot (#5572): cleaned display text, never an identity",
	"target_message_id":  "a message id",
	"target_group_id":    "a group id",
	"target_index":       "an index",
	"target_id":          "a wait target: who or what to wait for, not who is waiting",
	"session":            "a session name addressed by a dashboard action (the Operator's routes)",
	"user":               "a Hub user label set by the tunnel, not by the body",
	"agent":              "a workflow step's agent type",
	"default_agent":      "a workflow's default agent type",
	"blocked_by":         "task ids",
	"completed":          "a flag",
	"created_at":         "a time",
	"current_session_id": "the session a launch replaces, checked by the launcher against the live session",
	"resume_session_id":  "the conversation to resume, not a board participant",
	"seat_session":       "the session the Operator names as a board's orchestrator seat (#11432): written only by the verified Operator, checked on every request against the verified token's session and its live row, never taken as who the caller is",
	"from_id":            "a message id",
	"reply_to":           "a message id",
	"job_type":           "what a scheduled job runs",
	"by":                 "a counter label",
	"target_release":     "a release name (#25154)",
	// Per-team boolean toggle, not a participant identity (#28366).
	"auto_wake_on_assign": "OrchestratorGrant (#28366): per-team boolean toggle for waking a sleeping assignee on task assign, never a participant identity",
}

func TestEveryDecodedIdentityFieldIsCanonicalised(t *testing.T) {
	src := parseRoutesSource(t)
	decoded := map[string]string{} // json field name -> where
	for _, d := range src.decodedBodies() {
		for name := range d.fields {
			decoded[name] = d.fn
		}
	}
	require.Greater(t, len(decoded), 40, "the census must find the handlers' request fields (found %d)", len(decoded))
	require.Contains(t, decoded, "subscriber_id")

	canon := map[string]bool{}
	for _, k := range identityKeys {
		canon[k] = true
	}
	var missing []string
	for name, where := range decoded {
		looks := false
		for _, w := range strings.Split(strings.ToLower(name), "_") {
			if identityWords[w] {
				looks = true
			}
		}
		if !looks || canon[name] {
			continue
		}
		if _, ok := notIdentityFields[name]; ok {
			continue
		}
		missing = append(missing, name+" (decoded in "+where+")")
	}
	sort.Strings(missing)
	assert.Empty(t, missing, "a request field named like a participant is neither canonicalised (identityKeys) nor listed as not an identity (notIdentityFields)")
}
