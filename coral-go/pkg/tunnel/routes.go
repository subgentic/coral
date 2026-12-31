package tunnel

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// Tier is an access level. A request is allowed when its route's tier is at or below
// the effective access mode. The hub (defence in depth) and the connector (which
// cannot trust the hub) classify requests with the same table and the same code.
type Tier int

const (
	// TierNever is refused whatever the mode. It is also the answer for any route
	// not in the table, so a route added to Coral later is not exposed until someone
	// classifies it.
	TierNever Tier = iota
	// TierView reads: terminal output, chat, files, tasks, board, lists.
	TierView
	// TierInteract changes state of running work: types into agents (send, keys,
	// resize, answer-prompt) and edits tasks, notes, board, names, and stops agents.
	// Interact is already code execution through an agent with shell tools.
	TierInteract
	// TierLaunch starts or schedules processes, wakes agents, browses folders to choose
	// a launch directory, opens editors on the host and writes files there.
	TierLaunch
)

// Mode is the name of the highest tier a server grants; the same values as Tier.
type Mode = Tier

func (t Tier) String() string {
	switch t {
	case TierView:
		return "view"
	case TierInteract:
		return "interact"
	case TierLaunch:
		return "launch"
	}
	return "never"
}

// ParseMode parses "view", "interact" or "launch". Anything else is not a mode.
func ParseMode(s string) (Mode, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "view":
		return TierView, true
	case "interact":
		return TierInteract, true
	case "launch":
		return TierLaunch, true
	}
	return TierNever, false
}

// Lower returns the smaller of two modes: the effective mode is the lower of the hub's
// per-server setting and the connector's local maximum.
func Lower(a, b Mode) Mode {
	if a < b {
		return a
	}
	return b
}

// route is "METHOD /path/{param}/more": a {param} matches exactly one non-empty
// segment, except {hex64}, which matches exactly 64 lowercase hex digits (a content digest), and {hex32}, exactly 32 (a skill's id). There are no prefix or wildcard rules, so a rule can never swallow a
// sibling route.
type route struct {
	method  string // "*" matches every method (used for explicit TierNever rules)
	pattern string
	tier    Tier
	owner   OwnerMode // how the owner marker applies to the route (ownerroutes.go); OwnerNone for nearly every route
	service bool      // the Hub's own service reads it (hubservice.go, #7364): the connector stamps who asked on it and on nothing else
}

// service marks the routes of the groups as the Hub's service-only reads (hubservice.go): not an owner's and not a viewer's, and the machine refuses everyone but a stream the Hub's service stamped.
func service(groups ...[]route) []route {
	out := cat(groups...)
	for i := range out {
		out[i].service = true
	}
	return out
}

func rules(method string, t Tier, patterns ...string) []route {
	out := make([]route, 0, len(patterns))
	for _, p := range patterns {
		out = append(out, route{method: method, pattern: p, tier: t})
	}
	return out
}

// owner marks the routes of the groups as the computer OWNER's (ownerroutes.go): the connector stamps the owner marker on them and only on them, and the server asks this same table
// who may use them. A route is owner-only here or it is not: there is no second list.
func owner(mode OwnerMode, groups ...[]route) []route {
	out := cat(groups...)
	for i := range out {
		out[i].owner = mode
	}
	return out
}

func cat(groups ...[]route) []route {
	var out []route
	for _, g := range groups {
		out = append(out, g...)
	}
	return out
}

// routeTable is an ALLOWLIST. Not listed means TierNever, including:
//
//	/api/settings (GET, PUT)           PUT can set cli_path_* (code execution) and remote access
//	/api/system/*                      API key read/rotate, DB security, editors, QR/network info, privacy
//	/api/sessions/live/{name}/open-in-editor   opens an editor on this computer: local only (#3619, hub audit H4)
//	                                   (except GET /api/system/hub-operator, read only)
//	/api/tracking/*                    telemetry
//	/api/workflows, /api/scheduled     create/update/delete define commands that run later
//	/api/board/remotes*, /api/servers*, /api/remote/*   outbound requests / hub mode
//	/api/agent/*                       endpoints for agents on the machine; /api/agent/ui* serves agent-authored HTML
//	/api/cloud/*                       the connector's own settings
//	/api/indexer/*, /api/notifications, /api/call-metrics (POST)
//	the agents' own board calls (#3942, coral-hub): mark-read, messages/check, peek,
//	tasks/claim, tasks/current, submit-review, release-review, waits, groups, DELETE
//	subscribe, and /api/sessions/resolve (an agent finding itself by its process ids).
//	The dashboard's POST subscribe stays (Interact).
var routeTable = cat(
	rules("*", TierNever, "/api/sessions/history/{id}/flags"), // Operator mailbox state is local only (#7809).
	// ── explicit never rules ────────────────────────────────────────────
	// First match wins, so a static route that a later parametric rule would otherwise
	// swallow (for example /api/board/remotes vs /api/board/{project}) is pinned here.
	// internal/server's census fails when a registered static route is matched through a
	// {param} rule unless it is listed in testdata/cloud_route_exceptions.txt.
	rules("*", TierNever,
		"/api/board/remotes",
		"/api/board/remotes/{a}",
		"/api/board/remotes/{a}/{b}",
		"/api/board/remotes/{a}/{b}/{c}",
		"/api/board/remotes/{a}/{b}/{c}/{d}",
		"/api/board/remotes/{a}/{b}/{c}/{d}/{e}",
	),

	// ── view: reads ─────────────────────────────────────────────────────
	rules(http.MethodGet, TierView,
		"/api/health", "/ws/coral", "/ws/terminal/{name}",
		"/api/sessions/live/{name}",
		"/api/sessions/live/{name}/capture",
		"/api/sessions/live/{name}/poll",
		"/api/sessions/live/{name}/chat",
		"/api/sessions/live/{name}/info",
		"/api/sessions/live/{name}/files",
		"/api/sessions/live/{name}/diff",
		"/api/sessions/live/{name}/changes.diff",
		"/api/sessions/live/{name}/search-files",
		"/api/sessions/live/{name}/git",
		"/api/sessions/live/{name}/branches",
		"/api/sessions/live/{name}/branches/detail",
		"/api/board/{project}/branches",
		"/api/sessions/live/{name}/file-content",
		"/api/sessions/live/{name}/file-original",
		"/api/sessions/live/{name}/resolve-path",
		"/api/sessions/live/{name}/tasks",
		"/api/sessions/live/{name}/history/search",
		"/api/sessions/live/{name}/history/context",
		"/api/sessions/live/{name}/subagents",
		"/api/sessions/live/{name}/subagents/{id}",
		"/api/sessions/live/{name}/background-jobs", // the status line's "N shells" (task #26976); a shell's output file is not carried
		"/api/sessions/live/{name}/notes",
		"/api/sessions/live/{name}/events",
		"/api/sessions/live/{name}/events/counts",
		"/api/sessions/live/team/{board}/sleep-status",
		"/api/sessions/{id}/resolve",
		"/api/sessions/{id}/status",
		"/api/sessions/{id}/changes",
		"/api/sessions/{id}/changes.diff",
		"/api/sessions/history",
		"/api/sessions/history/counts",
		"/api/sessions/history/search",
		"/api/sessions/history/{id}",
		"/api/sessions/history/{id}/agent-notes",
		"/api/sessions/history/{id}/notes",
		"/api/sessions/history/{id}/tags",
		"/api/sessions/history/{id}/git",
		"/api/sessions/history/{id}/events",
		"/api/sessions/history/{id}/tasks",
		"/api/sessions/history/{id}/files",
		"/api/sessions/history/{id}/resume-info",
		"/api/board/projects",
		"/api/board/tasks",
		// Whether Coral Hub may act as the Operator on this computer (#3404): read only, so
		// the Hub can show it. Changing it (PUT) stays local (never).
		"/api/system/hub-operator",
		// A board's id, label and creation (#3536), so the Hub can label boards.
		"/api/board/{project}",
		"/api/board/{project}/messages",
		"/api/board/{project}/messages/all",
		"/api/board/{project}/messages/search",
		// The questions put to a guide (#11457): served only to a guide, who reads their own label's (the stamp's); View, like the board's other reads.
		"/api/board/{project}/guide-asks",
		"/api/board/{project}/subscribers",
		"/api/board/{project}/paused",
		"/api/board/{project}/tasks",
		"/api/board/{project}/tasks/{id}",
		"/api/board/{project}/tasks/{id}/cost",
		"/api/board/{project}/tasks/{id}/history",
		"/api/board/{project}/tasks/{id}/steps", // a task's steps, opaque person keys only (#25366)
		// A board's goals and each one's rollup (#7087): read like its tasks, redacted like them; see the OwnerSees block below for their done-state (#14047).
		"/api/board/{project}/status",
		"/api/board/{project}/working-mode",
		"/api/board/{project}/working-mode/presets",
		"/api/tasks/active",
		"/api/teams/all",
		"/api/teams/detail/{name}",
		"/api/teams/detail/{name}/availability",
		"/api/teams/detail/{name}/knowledge",
		"/api/teams/detail/{name}/knowledge/{agent}",
		// A distillation run's status (#3518): fixed keys, bounded text, no paths.
		"/api/teams/detail/{name}/distill-knowledge",
		"/api/teams/detail/{name}/daily-knowledge", // the team's daily knowledge: the switch, the last run, the waiting candidate with its diff (#13928)
		"/api/token-usage", "/api/token-usage/summary", "/api/token-usage/timeseries",
		"/api/token-usage/by-team", "/api/token-usage/by-branch", "/api/token-usage/session/{id}/turns", "/api/token-usage/turns",
		"/api/goals/metrics", "/api/call-metrics/summary",
		"/api/tags", "/api/folder-tags", "/api/folder-tags/{name}", "/api/pinned-folders",
		// The Operator's saved messages (#4510): his own bookmarks, snippets redacted when saved.
		"/api/themes", "/api/themes/variables", "/api/themes/{name}",
		"/api/templates/agents", "/api/templates/agents/{category}", "/api/templates/agents/{category}/{name}",
		"/api/templates/commands", "/api/templates/commands/{category}", "/api/templates/commands/{category}/{name}",
		"/api/views", "/api/views/{id}",
		"/api/agent-models", "/api/settings/default-prompts",
		// Agent UI (option B): the panel list, a panel's HTML (read as text and run in a sandbox by the dashboard) and its saved
		// events. {uiid} is exactly the machine's panel id shape. Publishing and removing panels (PUT/DELETE) are the agent's own
		// actions on its machine and stay unlisted (never).
		"/api/agent/ui",
		"/api/agent/ui/{uiid}/content",
		"/api/agent/ui/{uiid}/events",
	),

	// ── the owner's routes (ownerroutes.go): the SAME table says which routes carry the owner marker and which the machine refuses a non-owner on ──
	// Artifacts and pasted images are the OWNER's alone through the hub (#5575): an artifact can hold anything. The machine refuses anyone but the owner whatever their tier.
	// A content-addressed agent artifact is named by its full SHA-256; the only query on the content is the link form v=2 (routes_query.go, #3179). Pasted images are artifacts
	// too (#5284); /api/upload and /api/shared-images stay local only. Upload (POST /api/agent/artifacts) and the artifact list under /api/agent/ stay unlisted (never).
	// Pausing Coral's notices to one agent, and resuming them (#11387), is the OWNER's alone through the Hub, like the Operator's other controls on that agent: it changes what is typed into the agent.
	// Sharing a file the owner pressed Share on to the Dropbox connected on the Hub (#16109): the Hub calls these on this computer as the owner, after a share job a signed-in owner started. The machine refuses anyone else and
	// a request that did not come through Coral Hub (403 owner_only), and answers {"word":"disabled"} while the local switch "Share through Coral Hub" is off. Closed JSON bodies, no query. "Upload anyway" for a held file
	// is a click in this computer's own dashboard and is not in this table (never).
	owner(OwnerHubOnly, rules(http.MethodPost, TierInteract,
		"/api/dropbox/prepare",
		"/api/dropbox/push",
		"/api/dropbox/shared",
	)),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract,
		"/api/sessions/live/{name}/notices/pause",
		"/api/sessions/live/{name}/notices/resume",
	)),
	// The glossary (#24907): a team's words are read by the owner alone through the Hub, on the same pages. Adding, changing and removing a word stay on the computer for now: a Hub-reachable write waits for its pair record (pair_census.golden).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/board/{project}/glossary", "/api/board/{project}/glossary/{id}")),
	owner(OwnerRefuse, rules(http.MethodGet, TierView,
		// The first-launch notice (#14353, #14414): the text and whether this computer's owner has read it, for the Computers page. Read only, no query. Acknowledging and clearing it are not listed (never): that is the person at the computer's own dashboard.
		"/api/launch-disclosure",
		"/api/artifacts/{hex64}",
		// Which artifact a shortened link in an old message means (#9841): link, repeatable, the owner's alone like the reads around it.
		"/api/artifacts/resolve",
		// The machine-wide list (#5575): every artifact on this computer with its uploader, board and source, paged by a cursor.
		"/api/artifacts",
		// The same artifact without its bytes (#5465, coral-hub): id, size, the media type a download is served as and the stored name, 404 exactly as the content read is, never cached.
		"/api/artifacts/{hex64}/meta",
		"/api/artifacts/{hex64}/thumbnail",
		// Who can read an artifact (#5577): the owners that hold it and the teams whose agents read it. No query.
		"/api/artifacts/{hex64}/readers",
		// The comments on an artifact (#5176): reads here; the owner's writes are the block below. Editing, deleting, the lock and sending a thread to an agent (#11354) are the owner's blocks further down; an agent's reply is unlisted (never).
		"/api/artifacts/{hex64}/comments",
		// A goal's thread (#20061, coral-hub's #253742): the same read for the key goal:<team>:<n> and no other ({goal} matches that shape only, never a digest or a diff: key). Its query is board and state, no series
		// (routeQueries has its own shape). The stamped Hub owner is the owner kind for this read alone (ownerCommentRequest); a grantee, a viewer and the service stay refused. No write and no diff row are listed (never).
		"/api/artifacts/{goal}/comments",
		// A diff file's thread (#20255, coral-hub's #256214): the same read for the key diff:<team>:<session>:<16 hex> and no other ({diff} matches that shape only, never a digest or a goal: key). Its query is board and
		// state, no series. The stamped Hub owner is the owner kind for this read alone (ownerCommentRequest, diffCommentSubject); a grantee, a viewer and the service stay refused. No write is listed (never).
		"/api/artifacts/{diff}/comments",
		"/api/board/{project}/tasks/{id}/artifact-content",
		"/api/board/{project}/artifacts",
		"/api/session-artifacts",
		// Every team's artifacts in one list (Goal #62, the Inbox's Artifacts folder): the team route's query plus team, one cursor, the owner's alone like the per-team read.
		"/api/team-artifacts",
	)),
	// A pasted image of a chat and a done task's changes.diff, through the Hub (#19629, coral-hub's point 7 of the #19626 audit): the pages ask for both and the table had neither, so a Hub chat showed
	// no thumbnail and a done task no diff. Reads, and the OWNER's alone like the artifact reads above: an image in a transcript and a diff can hold anything the agents saw. The image is named by a
	// 32-hex reference the handler validates (400 otherwise) and found again in the session's own transcript; its query is session_id and agent_type (the page leaves working_directory off through a
	// hub, and an absolute path is refused here as it is for the chat). The diff reaches the Hub through the handler's own filter (cloud.Tunneled: sensitive and binary files left out, capped).
	owner(OwnerRefuse, rules(http.MethodGet, TierView,
		"/api/sessions/live/{name}/attachment/{ref}",
		"/api/board/{project}/tasks/{id}/changes.diff",
	)),
	// A comment, a reply (the same route with a parent_id) and a resolve or reopen, through the Hub (#7052, the Hub's #7039 request): the OWNER's alone, as the artifact reads are (#5575). A comment changes state on this
	// computer and runs nothing, so Interact; the machine's own mode still caps it. Edit and delete (PATCH, DELETE), send (hands a thread to an agent) and the lock are the owner's blocks below, and an agent's reply (POST .../{id}/reply, which is never a person's
	// and refuses anything tunnelled) stay unlisted.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract,
		"/api/artifacts/{hex64}/comments",
		"/api/artifacts/{hex64}/comments/{id}/resolve",
		"/api/artifacts/{hex64}/comments/{id}/reopen",
		// A picture for a comment (#11650): the owner's alone, as the comment it goes in. The raw file is the body; the machine decides the type by its bytes.
		"/api/artifacts/{hex64}/comment-images",
	)),
	// A reviewer's draft comments on a document (#21189, goal #310): private to the owner, on one exact version, and they notify no one, so the OWNER's alone through the Hub (the machine refuses anyone else before the
	// handler runs) and Interact for the writes, as a comment is. Their send to an agent is its own, later route (Launch).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/artifacts/{hex64}/review-drafts", "/api/review-drafts/counts")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/artifacts/{hex64}/review-drafts")),
	// Coral Live (#25887): the one Live action a phone may take, Stop (Security's condition 2 on #25883). The owner's alone; go live, pause, confirm, resume, the views and the viewer names stay on this computer.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/live/links/{id}/stop")),
	// the phone's list of which one-agent links it can Stop (#25896): id, team, agent_key and state only; the full link list stays on this computer.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/live/links/stop-targets")),
	owner(OwnerRefuse, rules(http.MethodPatch, TierInteract, "/api/artifacts/{hex64}/review-drafts/{id}")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/artifacts/{hex64}/review-drafts/{id}")),
	// Send comments (#21194): hands the owner's own words (redacted, quoted as data) to an agent as ONE message, so it is agent input: Launch, as a comment's send is, and the OWNER's alone.
	owner(OwnerRefuse, rules(http.MethodPost, TierLaunch, "/api/artifacts/{hex64}/review-drafts/send")),
	// The $ skills menu through the Hub (#19430, the Operator's yes for 2.1.0): the computer OWNER's alone, the same two calls as at the dashboard. Searching reads names and descriptions (View); attaching types the
	// skill's line into a running agent (Interact), so the machine's own mode still caps it. Approval of a skill stays the person's act on the computer.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/skills/search")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/sessions/live/{name}/skills")),
	// The Skills page's two reads through the Hub (#19627, coral-hub's Operator yes, #19626 section 4): the list (with its one status filter) and one skill's page, the computer OWNER's alone. The server cuts
	// both replies to an allow-list (its SKILL.md text alone, redacted and capped, never another file, a scanner line or a host). A skill's id is exactly 32 lowercase hex digits ({hex32}). Import, approve, reject and
	// remove stay unlisted: they are the person's act on the computer.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/skills", "/api/skills/{hex32}")),
	// A picture for a new goal's description (#11650): the owner's alone, like the goal it goes in.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/goal-images")),
	// A question from an agent that is on no team, in the Hub's own Needs you (#19628, the Hub's beta): answering types the answer into that agent, dismissing tells it, and a picture for the answer is kept as the agent's
	// file. The OWNER's alone through the Hub, as an ask's Ignore is (#13446): the machine refuses anyone else (403 owner_only) before the handler runs, and each handler checks the owner again. They type into an agent
	// or write a file, so Interact, and the machine's own mode still caps them. The picture is the raw file as the body: the machine decides its type by its bytes and cuts it at the upload route's size.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract,
		"/api/agent-asks/{id}/answer",
		"/api/agent-asks/{id}/dismiss",
		"/api/agent-asks/{id}/images",
	)),
	// What happened while the person was away, as counts (#19628): the OWNER's alone and read-only; it names no task, team or agent.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/away")),
	// The rest of the owner's artifact work through the Hub (#11354, the operator's rule: the owner gets everything): the version list and series reads (their handlers already refuse a non-owner), the edit and
	// delete of a comment and the lock (the comment policy still decides: the owner edits and deletes what they wrote, the lock is the owner's), and the change-request send, which hands the owner's own words (redacted,
	// cut, quoted as untrusted data) to an agent: agent input, so Launch, as the other routes that type into an agent. A series DELETE stays unlisted (it removes every version) and so does an agent's reply (POST
	// .../{id}/reply is never a person's).
	owner(OwnerRefuse, rules(http.MethodGet, TierView,
		"/api/artifacts/{hex64}/versions",
		"/api/artifacts/series/{series}",
		"/api/artifacts/series/{series}/versions",
	)),
	// Chief through Coral Hub (#11470): which agent the Operator recorded as Chief ({enabled, session_id, team}), for the Hub's own Chief page to open. An API read, the owner's alone: the machine refuses anyone
	// else (a viewer, a guest, a guide) before it reads a setting. The Hub never asks the machine for the page itself (no machine-supplied HTML on the Hub's origin).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/chief")),
	// The resource queue's list through Coral Hub (#16140, Security on #16030): the owner's alone. The queue spans every team on this computer and holds agents' notes and agent, task and goal names, so a viewer, a
	// guest or a guide is refused by the machine (403 owner_only) before it reads anything; each note is redacted before it leaves (ResourcesHandler.List). The list only: {name}, claim, release, renew, define,
	// remove, move and kick stay "never".
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/resources", "/api/resources/history")), // history (task #29057): the runs that ended, names and times only, the owner's alone like the list
	// The unified queue summary (#24848): the owner may read counts through the Hub. Detail and mutation routes remain unclassified (never).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/queues")),
	// Every team's task pools for the Queues page (task #29054): the owner's alone, as the queues above. It names every team's agents, tasks and goals, takes no query and changes nothing.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/task-pools")),
	// The queue detail reads through Coral Hub (task #25576, the Operator's ask relayed by coral-hub): the owner's alone, as the list above. One queue with its items, the templates a new queue starts from, the spend queues
	// and the deploys queue definitions: each answered only for the stamped owner (the machine refuses a grantee, viewer or service before it reads anything), each with a closed list of query keys. Held back at the
	// machine, not here: a deploys queue's repository folder, a resource's setup line, and an agent's free-text note unless it passes the secret rules. Writes (PUT, POST, PATCH, DELETE) stay "never".
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/queues/templates", "/api/queues/{name}", "/api/spend-queues", "/api/spend-queues/{name}", "/api/merges/queues", "/api/merges/queues/{id}")),
	// The Queue tab's two other reads (task #26297, coral-hub's #334994): where the test runs went (names and counts only: a box, a kind of command, a number) and the Merges view (the approved changes joined to git).
	// The owner's alone, each with a closed query list (resource-spread: since, one of a few windows; merges: queue, a number). The machine answers the Merges read without the repository folder, with git's own error text
	// replaced and every agent-written line put through the secret rules (MergesHandler.forHub). Reads only.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/resource-spread", "/api/merges")),
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/artifacts/{hex64}/comments/lock")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/artifacts/{hex64}/comments/lock")),
	// Trust one version of an HTML file to run its scripts in the viewer's sealed frame (#14730, design v3, Security): the owner's alone through the Hub (a grantee, guide or viewer is refused by the machine), the read
	// included (the page starts scripts only on a clean "trusted" answer; any refusal means none). Keyed by the file's digest. It changes a record on this computer and runs nothing on it, so Interact for the writes.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/artifacts/{hex64}/trust-preview")),
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/artifacts/{hex64}/trust-preview")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/artifacts/{hex64}/trust-preview")),
	// The edit and delete are the owner's AND the comment's author's (the operator, 2026-10-30: the owner gets more, a guest loses nothing): the machine stamps the owner marker and the handler decides. A Hub viewer allowed
	// to comment (artifact_comments_hub_write on) edits and deletes only a comment whose stored author is that same Hub viewer; the owner only their own too (the comment policy), never another's.
	owner(OwnerSees, rules(http.MethodPatch, TierInteract, "/api/artifacts/{hex64}/comments/{id}")),
	owner(OwnerSees, rules(http.MethodDelete, TierInteract, "/api/artifacts/{hex64}/comments/{id}")),
	owner(OwnerRefuse, rules(http.MethodPost, TierLaunch, "/api/artifacts/{hex64}/comments/{id}/send")),
	// The Operator's review of a for-review artifact (#136584, #11354: the owner gets everything through the Hub): Approve takes it out of Needs you and posts ONE fixed-sentence board message to the agent that uploaded it
	// (the artifact's name quoted as cleaned data), "changes" only records the state (the comment itself is the comment route above; its send to an agent stays unlisted). The OWNER's alone: a guest or a grantee is refused
	// by the machine before the handler runs. Interact, as a comment is: it moves no work and runs nothing.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/artifacts/{id}/review")),
	// Sending a file for review and taking it out again (#13217): the Operator's own change of the file's review state, the tag "for review" and its question, which through the Hub the tags route no longer carries (it may
	// only add or remove "read", #13117). The OWNER's alone, like the review itself; Interact, as the review and the tags are: it moves no work and runs nothing.
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/board/{project}/artifacts/{id}/review")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/board/{project}/artifacts/{id}/review")),
	// Marking a file read when it is opened for review is a write of the artifact's tags (PUT .../artifacts/{id}/tags, #12742): through the Hub it is the OWNER's alone, the machine refuses anyone else before the handler runs, and
	// the handler checks a closed body for a request that came through the Hub (the tags of the local route, narrowed to a-z, 0-9, space and hyphen). Interact: it moves no work and runs nothing; it only records what the Operator has seen.
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/board/{project}/artifacts/{id}/tags")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/asks/{messageID}/answer")),
	// Scoped, single-use authorization requests (task #30181, goal #533): through the Hub only the list read and the decision, and only for the OWNER (and a server collaborator, who has the owner's rights here, D3). A
	// viewer, a guest, a grantee and an added link are refused before the handler runs. Creating, reading one, using and withdrawing a request are the worker's own routes on its Coral: they are in NO list here, so the
	// tunnel's default deny refuses them (Security M2).
	owner(OwnerRefuse, rules(http.MethodGet, TierInteract, "/api/board/{project}/auth-requests")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/auth-requests/{id}/decide")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle")),
	// Ignore, and Undo of an Ignore, in the Operator's own Needs you table drawn on the Hub (#13446, #13450): POST .../asks/{messageID}/close {note} puts a question away (or, with undo, opens it again). The OWNER'"'"'s alone through the Hub: the machine refuses
	// anyone else (403 owner_only) before the handler runs, a grantee and a viewer included, and the handler refuses a body from a caller it cannot verify. It moves no work and types nothing: Interact, as the two button routes above are.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/asks/{messageID}/close")),
	// The Operator's Dismiss of a stale wait (#11352) is the OWNER's alone through the hub (the operator's rule: the owner gets everything): a guest or a grantee gets 403 owner_only. It clears Coral's
	// own record of a wait and types nothing, presses nothing in the agent's terminal, so Interact; the machine's own mode still caps it.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/sessions/live/{name}/dismiss-wait")),
	// The Operator's per-agent auto-sleep switch (#12111) is the OWNER's alone through the hub: it changes Coral's own record and types and kills nothing, so Interact.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/sessions/live/{name}/auto-sleep")),
	owner(OwnerRefuse, rules(http.MethodPost, TierLaunch, "/api/sessions/live/{name}/keep-full-access")),                                                   // the Operator's alone, and Launch like every route that widens what an agent may do (#14061, Security)
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/operator-artifacts", "/api/board/{project}/operator-artifacts/message")), // a file the Operator shares with an agent (#11376)
	// The Markdown editor (#13757): the owner's alone through the hub. What a file allows is a view of the owner's artifacts; the save writes a new version, Interact.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/board/{project}/artifacts/{digest}/edit")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/artifacts/{digest}/edit")),
	// Send to agent with the diff (#13802): the owner's alone; the read says whether Send is offered, the send tells agents (Interact).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/board/{project}/artifacts/{digest}/edit/send")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/artifacts/{digest}/edit/send")),
	// Saved for later (#4510) is the OWNER's alone through the hub (#5753, Shared Inbox, Security's condition 3): the list holds the bookmarks of the owner's chats, and the whole
	// message of a bookmark (the text of its source, redacted and cut to 64 KiB; the source is the stored bookmark's, never a ref from the request) is read from its own route. The
	// changes (POST, PATCH, DELETE) stay as they were (Interact).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/saved", "/api/saved/{id}/message")),
	// The Hub's service-only per-machine read of the tasks that came from one accepted goal request (#7364, #7331 section 6): forwarded at View, and the machine answers only a stream the Hub's own service stamped
	// with who asked (hubservice.go): an owner, a viewer or a local program gets 403 there.
	service(rules(http.MethodGet, TierView, "/api/goal-links")),
	// Hub parity, batch A (#20257, coral-hub's ask #256265, Security's rulings of 07:21Z): reads of Coral state the dashboard shows, the computer OWNER's alone through the Hub (OwnerRefuse: the machine refuses a grantee, a
	// viewer and the Hub service), each its own row with the query list its handler reads closed (routes_query.go: any other key is refused). Nothing here writes, and every route is listed by its whole path: a
	// neighbour never matches. Not here: the analytics reads and the board's spend (held with #19968, spendTeamKeys: per-person cost stays behind that fix); GET /api/goal-links, which is the Hub service's own row above; and the 14 reads whose handler
	// refuses the Hub owner on purpose (cross-team state, candidates, links and log, relay targets, task and goal search, Chief's checks and triggers, the reminders, an agent's loaded skills, the context reset status): they wait for a decision to lift that refusal, route by route.
	owner(OwnerRefuse, rules(http.MethodGet, TierView,
		"/api/board-seats/foreign",
		"/api/board/{project}/goal-requests",
		"/api/board/{project}/groups",
		"/api/board/{project}/groups/{groupID}/members",
		"/api/board/{project}/messages/check",
		"/api/board/{project}/peek",
		"/api/board/{project}/queue",
		"/api/board/{project}/reminder",
		"/api/board/{project}/waits",
		"/api/board/{project}/waits/poll",
		"/api/resources/{name}",
		"/api/search-access/log",
		"/api/sessions/live/{name}/waiting",
		"/api/sessions/live/{sessionID}/agent-candidate",
		"/api/sessions/resolve",
		"/api/tasks/runs",
		"/api/tasks/runs/{runID}",
		"/api/teams/detail/{name}/uncommitted",
		"/api/waiting-on-agent",
	)),
	// Checking a cron expression (#20257): no state is read or written; the owner's alone, like the reads of the block above.
	owner(OwnerRefuse, rules(http.MethodPost, TierView, "/api/scheduled/validate-cron")),
	// Coral Hub's word that a guide's grant ended (#11457): the Hub's own service stream (its stamp and the guide's board as the asker), never a person's, and View so a computer in any mode takes it: it only takes proposals back.
	service(rules(http.MethodPost, TierView, "/api/cloud/guide-revoked")),
	// The device-signed routes (#19669 slice 7, wire format draft 11): what a trusted browser signed, forwarded by the Hub unstamped. View, so a computer in any mode takes it, and neither owner nor service: the signature is the only authority, the verifier decides, and no Hub user, owner or account header is read.
	rules(http.MethodPost, TierView, "/api/device-keys/message", "/api/device-keys/certificate", "/api/device-keys/pair"),
	// The trusted-device list for display (#19971, coral-hub #252527): the owner's alone through the Hub, read only, Launch. Fields kid, label, mode, origin, kind, created_at, last_used_at; no public key. Nothing listed grants anything: the signed message is the authority.
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, "/api/device-keys/list")),
	// The arrival link for the Hub owner (#20903, coral-hub #20897): {link: lnk-<8 hex>} from the connector's own stamp, read only, Launch, owner only. Nothing is stored; a local call gets 404.
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, "/api/device-keys/link")),
	// What a Hub person who may name themselves needs to sign it (task #29631, Hub #382644): the arrival link, this computer's key id and whether the connector's stamp carried the person's 128-bit id; Interact, any Hub person, read only. Nothing is stored; a local call gets 404.
	rules(http.MethodGet, TierInteract, "/api/device-keys/self"),
	// ... and so are its changes (#5763, Security's SHOULD 3 on #5761): a bookmark is the owner's own note, so a hub Interact grantee can neither read, create, mark done nor delete one.
	// Still Interact for the tier (they move no work); the machine also refuses anyone but the owner.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/saved")),
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/board/{project}/proposals", "/api/proposals")),                                               // what agents asked to add: the Operator's (#11389)
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/proposals/{id}/approve", "/api/board/{project}/proposals/{id}/reject")), // and the Operator's decision
	// Not yet, Dismiss, Undo and Mark read or unread on a "Goal looks done" row (#13834): the OWNER's alone; the body is one word of a closed set and the machine builds the saved entry itself (PUT /api/settings stays never). Interact: it moves no work.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/goals/{id}/done-state")),
	// Record for all agents (#13834, Security): the bulk route only, after the dry run (?dry_run=1, two signed targets). The OWNER's alone; the machine refuses a request through the Hub with no list of the agents shown (and ?all=1, which the query table drops). The single record-agent, which carries acknowledge_nested, stays never.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/sessions/record-agents")),
	// Send now and Dismiss on an agent's waiting team messages (#27090): the OWNER's alone, as the read of that list is (#20257), at Interact as a send is.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/sessions/live/{name}/waiting/send", "/api/sessions/live/{name}/waiting/dismiss")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/board/{project}/goals/{id}/driver", "/api/board/{project}/goals/{id}/move")), // the Operator's own two changes to a goal, who drives it and which team it is on (#12693, #13517): a person's, as the question buttons are
	// The team's daily knowledge (#13928): what every agent of the team is told at its start, and what spends the person's model usage each day. The owner's alone, a person's click, refused before the handler for anyone else.
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/teams/detail/{name}/daily-knowledge", "/api/teams/detail/{name}/daily-knowledge/auto-apply")),
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/teams/detail/{name}/daily-knowledge/accept", "/api/teams/detail/{name}/daily-knowledge/revert")),
	owner(OwnerRefuse, rules(http.MethodPatch, TierInteract, "/api/saved/{id}")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/saved/{id}")),
	// What a viewer sees of a board's settings is the machine's to decide (the health setup is the owner's, #5307): the marker is stamped, the handler gives a non-owner less.
	// The update status (#5280) shows the owner more, with the label optional for a machine linked before it was recorded.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/board/{project}/settings")),
	// The live session list (#12377, coral-hub's question): everyone who may view still gets the list, and the stamped owner also gets what is the owner's alone on its rows (waits_on_this, #11455: task titles of every board).
	// Without the marker the connector never stamped this route, so the machine could not tell the owner from a viewer and the field never reached a Hub dashboard. The handler decides per field; nothing is refused here.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/sessions/live")),
	// The goals reads (#7087, #7260, #14047): every viewer still gets the goals, redacted like the task reads, and nobody is refused; the stamped owner also gets each goal's done-state (what the Operator did to its "looks done"
	// row: hidden or read), their own attention. Without the marker the connector never stamped these routes, so a Hub page could not show a Dismiss, Not yet or read after a reload. The handler decides per field.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/goals", "/api/board/{project}/goals", "/api/board/{project}/goals/{id}")),
	// The routes that can start a NEW board (#11627, Security's #11636): the owner marker is stamped so the machine can tell the owner from a guest, a grantee or a guide, and refuses everyone else a name no board has (403 owner_only,
	// refuseNewBoardName). The handler decides, so a guest still posts, subscribes and writes on a board that exists. Interact, as before.
	owner(OwnerSees,
		rules(http.MethodPost, TierInteract,
			"/api/board/{project}/messages",
			"/api/board/{project}/subscribe",
			"/api/board/{project}/tasks",
			"/api/board/{project}/goals",
		),
		rules(http.MethodPut, TierInteract, "/api/board/{project}/working-mode"),
	),
	// A team's working-mode presets (task #29462, "server_collab_presets/1"): instruction text typed into the team's agents, so writing one is Launch like the launch that picks it, and the handler lets only the
	// owner and a stamped server collaborator through (403 owner_only to any other Hub caller). The collaborator's name is stored on what they write. Create, edit, and reset a built-in.
	owner(OwnerSees,
		rules(http.MethodPost, TierLaunch, "/api/board/{project}/working-mode/presets", "/api/board/{project}/working-mode/presets/{presetID}/reset"),
		rules(http.MethodPut, TierLaunch, "/api/board/{project}/working-mode/presets/{presetID}"),
	),
	// One team's cross-team switches, the lock and who changed them last, for Coral Hub's guided setup (#5636): the Hub owner's alone, refused to everyone else and to this computer.
	owner(OwnerHubOnly, rules(http.MethodGet, TierView, "/api/board/{project}/cross-team/settings")),
	owner(OwnerUpdate, rules(http.MethodGet, TierView, UpdateStatusPath)),

	// ── interact: typing into running agents, and changing running work ──
	// Workflows are not for a view-only Hub viewer (the operator, 2026-10-23 16:20Z): their definitions are commands that run later and a run's detail carries command output, so reading them
	// needs Interact like starting one (Launch) or stopping one. A viewer at View sees no workflow at all: not the list, not a run, not its failure reason.
	// The Automations reads are the owner's alone (#19570, coral-hub's design §7.3.5): the machine refuses anyone else (403 owner_only) before a handler runs, and what the owner is sent is cut to coral-hub's
	// accepted list of fields (routes.HubFields). Jobs and runs were View, workflows Interact: each keeps its tier.
	owner(OwnerRefuse, rules(http.MethodGet, TierView,
		"/api/scheduled/jobs", "/api/scheduled/jobs/{id}", "/api/scheduled/jobs/{id}/runs", "/api/scheduled/runs/recent", "/api/automations/runs",
	)),
	owner(OwnerRefuse, rules(http.MethodGet, TierInteract,
		"/api/workflows", "/api/workflows/runs/recent", "/api/workflows/by-name/{name}", "/api/workflows/{id}",
		"/api/workflows/{id}/runs", "/api/workflows/runs/{id}",
	)),
	// The Operator's clicks that the Activity record keeps by their route (#21435): the connector stamps the owner marker on them so the row names the owner (not hub:unknown); the machine refuses
	// nobody here (a grantee at Interact still acts, and is recorded as hub:unknown, never as the owner), as for every OwnerSees route.
	owner(OwnerSees,
		rules(http.MethodPost, TierInteract,
			"/api/sessions/live/{name}/send",
			"/api/sessions/live/{name}/answer-prompt",
			"/api/workflows/runs/{id}/seen",
			"/api/scheduled/runs/{id}/seen",
			// Stopping a workflow run (task #29335): everyone who could stop one still can (a grantee at Interact is recorded as before); the marker is stamped so a server collaborator's stop is a row
			// of the Operator's Activity under collab:<id>. The machine refuses nobody here.
			"/api/workflows/runs/{id}/kill",
			"/api/board/{project}/tasks/{id}/complete",
			"/api/board/{project}/tasks/{id}/cancel",
			"/api/board/{project}/tasks/{id}/nudge",
			"/api/board/{project}/tasks/{id}/reminder",
			"/api/board/{project}/tasks/{id}/publish",
			"/api/board/{project}/goals/{id}/close",
		),
		rules(http.MethodPut, TierInteract, "/api/board/{project}/tasks/{id}/goal"),
		rules(http.MethodPatch, TierInteract,
			"/api/board/{project}/tasks/{id}",
			"/api/board/{project}/tasks/{id}/amend",
			"/api/board/{project}/goals/{id}",
		),
		rules(http.MethodDelete, TierInteract, "/api/board/{project}/tasks/{id}/reminder"),
	),
	rules(http.MethodPost, TierInteract,
		// A panel interaction and a request to the agent put user text in front of an agent, like send.
		"/api/agent/ui/{uiid}/events",
		"/api/agent/ui-request",
		"/api/sessions/live/{name}/resize",
		// Turning auto-accept off is always safe (#3182); turning it on is Launch, below. (This one and the agent's own are OwnerSees, below.)
		"/api/auto-accept/disable-all",
		"/api/sessions/live/{name}/goal",
		"/api/sessions/live/{name}/files/refresh",
		"/api/sessions/live/{name}/notes",
		"/api/sessions/live/{name}/tasks",
		// A run opened (#9315): the unread dot and the Needs you row of a failed run go on the Hub too. Interact, like the workflow reads: a view-only viewer sees no workflow run to open.
		"/api/board/{project}/external-messages",
		// A file Coral Hub relayed from another Coral (cross-team artifacts): only with its stamped header.
		"/api/board/{project}/external-artifacts",
		// Coral Hub's notice about a team link (#3489): only with its stamped header.
		"/api/board/{project}/hub-notice",
		// Coral Hub's full list of cross-team links (#5572): only with its stamped header (X-Coral-Hub-Links: snapshot), only on a connection whose hub advertised cross_team_links/1.
		"/api/cloud/cross-team-links",
		"/api/board/{project}/reminder",
		// Not .../review, .../approve or .../reject (#3725): a review verdict is given by the
		// reviewer agent named in subscriber_id, and Coral Hub can't prove it is that agent
		// (Security's #3725 review), so they stay off this table and are refused.
		// A reply to a task (#5463): a board message linked to it, written as the stamped hub user like POST .../messages; the creator is mentioned, nothing else changes.
		"/api/board/{project}/tasks/{id}/reply",
		// Goals (#7087): board text, written as the Operator by the Hub like a task or a message. A write here starts, wakes and messages nothing (a test pins it).
	),
	// Task #29454 (Hub #379628, "server_collab_people/1"): the three reads below are OwnerSees at the tier they had, so the connector stamps a verified server collaborator on them and the handler reads the
	// collaborator's own pair and all of this computer's people. ATTRIBUTION AND SCOPE ONLY, never wider: no tier changes, and an ordinary Hub guest is not stamped.
	// Whether the Hub person has a name here yet (#25340): their own name only, from the stamp's pair; the dashboard asks for one until it is typed.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/people/me")),
	// The people who post here, for a Hub viewer's bylines (#25340, Security 05:56Z): only a request the connector stamped, and only names, where each comes from and an opaque key (never the
	// stamp, the link id, a hub_user label, when they were seen or an email); the handler refuses anything unstamped.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/people")),
	// Who sent an input to an agent or decided a file (#25364): opaque person keys and when (never a name, the stamp, a link id or an email; times allowed by the Operator, task #25443); only a request the connector stamped, and the handler refuses anything unstamped.
	owner(OwnerSees, rules(http.MethodGet, TierView, "/api/record-actors")),
	rules(http.MethodPut, TierInteract,
		// Only the changed-files comparison base (validated to three values); PUT /api/settings itself stays never.
		"/api/settings/git-diff-mode",
		"/api/sessions/live/{name}/name-color",
		// A Hub person's own name (#25340, Security's read of 05:34Z): the handler writes the row of the stamp's pair only and refuses anything the connector did not stamp. The only people route the
		// Hub carries for writing; PUT /api/people/{key}/name is this computer's dashboard's alone (no row: never).
		"/api/people/me/name",
	),
	// Task #29395 (Hub #29389 Slice E): the agent controls a server collaborator could already use at their tier, now OwnerSees: the connector stamps the collaborator (and the owner marker for the owner) so the
	// handler can write the Activity row under collab:<id>. ATTRIBUTION ONLY, never wider: each route keeps the tier it had, no route is refused to a grantee who had it, and an ordinary Hub guest is not stamped.
	owner(OwnerSees,
		rules(http.MethodPost, TierInteract,
			"/api/sessions/live/{name}/keys",
			"/api/sessions/live/{name}/auto-accept/disable",
			// Archive stops a running agent like sleep; unarchive starts nothing (it stays asleep).
			"/api/sessions/live/{id}/archive",
			"/api/sessions/live/{id}/unarchive",
		),
		rules(http.MethodPut, TierInteract,
			"/api/sessions/live/{name}/display-name",
			"/api/sessions/live/{name}/icon",
		),
	),
	rules(http.MethodPatch, TierInteract,
		"/api/sessions/live/{name}/notes/{id}",
		"/api/sessions/live/{name}/tasks/{id}",
	),
	rules(http.MethodDelete, TierInteract,
		"/api/sessions/live/{name}/notes/{id}",
		"/api/sessions/live/{name}/tasks/{id}",
		"/api/sessions/live/{name}/held/{id}", // a person's queued chat message, cancelled before it is typed (#6627): who may send may cancel
		"/api/board/{project}/reminder",
	),
	// Deleting a whole board (its messages, tasks and members) can't be undone: Launch, not
	// Interact (#3433). It stays the Operator's (attributed, recorded, refused with the opt-out).
	rules(http.MethodDelete, TierLaunch, "/api/board/{project}"),
	// Killing every agent of a team at once ends all their work in progress: Launch (#3433), and
	// so does killing one agent (coral-hub's tiers, #4274): what ends a session is Launch, like what
	// starts it again.
	// OwnerSees (task #28585): the owner marker is stamped, and for a server collaborator the collaborator stamp, so the handler can attribute the action; nobody else's reach changes.
	owner(OwnerSees, rules(http.MethodPost, TierLaunch, "/api/sessions/live/team/{board}/kill", "/api/sessions/live/{name}/kill")),
	// Sleeping one agent, a whole team or every agent, pausing a board and deleting a board message
	// are Launch, like what undoes them (wake, wake-all, resume) (#3942 and #4274, coral-hub's
	// tiers; Security's #3901 item 2).
	rules(http.MethodPost, TierLaunch,
		"/api/sessions/live/sleep-gone", // #13171: filing terminal-gone agents under sleeping is the same Launch as sleeping them
	),
	// Task #29395: OwnerSees, attribution only (see the Interact block above).
	owner(OwnerSees, rules(http.MethodPost, TierLaunch,
		"/api/sessions/live/{id}/sleep",
		"/api/sessions/live/team/{board}/sleep",
		"/api/sessions/live/sleep-all",
		"/api/board/{project}/pause",
	)),
	rules(http.MethodDelete, TierLaunch, "/api/board/{project}/messages/{id}"),
	// Archive team puts every agent to sleep, archives it and pauses the board (#21850): Launch, like sleeping a team and like Remove team; Restore team is the same Launch.
	owner(OwnerSees, rules(http.MethodPost, TierLaunch, "/api/board/{project}/archive"), rules(http.MethodDelete, TierLaunch, "/api/board/{project}/archive")),

	// ── launch: starts or wakes processes, browses folders, opens editors ─
	// Coral Hub's owner turns a team's cross-team messaging or file sharing on or off (#5572): the machine refuses anyone else and the local lock "Let Coral Hub change cross-team
	// settings" refuses both directions. No body, no query.
	owner(OwnerHubOnly, rules(http.MethodPost, TierLaunch,
		"/api/board/{project}/cross-team/enable",
		"/api/board/{project}/cross-team/disable",
		"/api/board/{project}/cross-team/files/enable",
		"/api/board/{project}/cross-team/files/disable",
	)),
	// The Coral Hub OWNER turns "Allow Hub auto-accept" on or off (#5840, the Operator's decision): the machine refuses anyone else (403 owner_only) and a request that did
	// not come through Coral Hub; a person here uses the Settings switch (PUT /api/cloud/allow-auto-accept, never in this table). The body is closed: {"allow": bool}; no query.
	owner(OwnerHubOnly, rules(http.MethodPost, TierLaunch, "/api/hub-auto-accept")),
	// Launching one agent or a team (task #28585): OwnerSees, as the kill above, so a server collaborator's launch is capped at the server's own default mode by the handler.
	owner(OwnerSees, rules(http.MethodPost, TierLaunch, "/api/sessions/launch", "/api/sessions/launch-team")),
	// Deleting a team's definition (task #28585, Hub contract): a server collaborator's alone at Launch, with the server's confirmation; the handler refuses every other Hub caller.
	owner(OwnerSees, rules(http.MethodDelete, TierLaunch, "/api/teams/detail/{name}")),
	// Task #29395: OwnerSees, attribution only (see the Interact block above).
	owner(OwnerSees, rules(http.MethodPost, TierLaunch,
		// Auto-accept lets the agent run tools without asking, as much as launching one
		// with permissions bypassed (#3182, Coral Hub review). The owner's local switch
		// /api/cloud/allow-auto-accept is never in this table.
		"/api/sessions/live/{name}/auto-accept/enable",
		"/api/sessions/live/{name}/resume",
		"/api/sessions/live/{name}/restart",
		"/api/sessions/live/{name}/model", // the live model and thinking-level switch (#4969): as restarting, a launch-tier action
		"/api/sessions/live/{id}/wake",
		"/api/sessions/live/team/{board}/wake",
		"/api/sessions/live/wake-all",
		"/api/board/{project}/resume",
	)),
	rules(http.MethodPost, TierLaunch,
		"/api/sessions/live/{name}/attach",
		// Resuming an agent on the current hook set stops and restarts it (#3665).
		"/api/sessions/live/{id}/refresh-hooks",
		"/api/sessions/live/team/{board}/reset",
		"/api/teams/detail/{name}/resurrect",
		// Distilling a team's knowledge runs the Claude CLI and spends model usage (#3518):
		// no query, no body, one run per team at a time, a minimum interval between runs.
		"/api/teams/detail/{name}/distill-knowledge",
		"/api/teams/import",
		"/api/teams/generate",
		"/api/tasks/run",
	),
	// Starting a workflow (task #29335): Launch as before and refused to nobody by the machine (OwnerSees: a Launch grantee still starts one). An owner route only so that the connector stamps a
	// server collaborator on it and the start is a row of the Operator's Activity under collab:<id>, never an unnamed Hub write.
	owner(OwnerSees, rules(http.MethodPost, TierLaunch, "/api/workflows/{id}/trigger", "/api/workflows/by-name/{name}/trigger")),
	rules(http.MethodGet, TierLaunch, "/api/filesystem/list", "/api/filesystem/is-git", "/api/worktrees", "/api/launch/where", "/api/launch/check"), // the launch's where step and setup check on a remote computer (#20388): reads only, for the folders the browser serves // the kept worktrees (#6736); their removal is never through the Hub
	// The prerequisite check for Coral Hub's New Agent dialog (#4579): it RUNS "<cli> --version" on the computer, so it is Launch,
	// never View. Only type (an exact agent type) and source (cli_recheck) may pass (routes_query.go); binary, which would name a
	// program to run, is not in the table, and the handler refuses it through the tunnel as well. The reply carries no path.
	rules(http.MethodGet, TierLaunch, "/api/system/cli-check"),
	// The models a CLI offers its user, for the model chip's menu and the launch forms (#5035): Launch, like the switch and the launch it feeds.
	// It never runs a CLI itself: the handler answers from a cache and refreshes in the background at most once a day per CLI build (an hour after
	// a failure, one fetch at a time), and only type (an exact agent type) may pass. The refresh route (POST .../refresh) stays local.
	rules(http.MethodGet, TierLaunch, "/api/agents/models"),
	// The Analytics tabs Operator interaction and Team communication (#11222): counts of messages, @mentions, asks and tasks per agent, and how hands-on the Operator is (touches, #11225). Launch, and
	// the OWNER's alone (OwnerRefuse): Launch is a tier a Hub grantee can hold, and the reply says what each agent did and how much the Operator touched it. A grantee gets 403 owner_only and the
	// page says so in one line. Only team and range pass; no text is in the reply.
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, "/api/analytics/activity")),
	// The rest of the Analytics page on the Hub (coral-hub #261001): Inbox vs chat, the resource queue, tokens per commit and task time (efficiency), Tasks completed and the By task and By goal tables' cost per task (task-costs, #24405: it names every task). Numbers and the names of the team's own agents, teams, models and
	// branches, no folder and no message text; Launch and the OWNER's alone, like the activity counts beside them (a grantee gets 403 owner_only, and the tab says so in one line). Only the keys each handler reads pass (routes_query.go).
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, "/api/analytics/inbox-vs-chat", "/api/analytics/resource-queue", "/api/analytics/efficiency", "/api/analytics/tasks", "/api/analytics/task-costs")),
	// The questions agents asked the Operator (post --ask, wait --operator), for Needs you (#11417), are the OWNER's alone through the hub: they are the Operator's own board text, and answering them is the board post only the owner makes.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/operator-asks")),
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/needs-you")),
	// The Activity record (#12069, #12070): what the Operator did in Needs you, read only, the OWNER's alone through the hub (a guest, a grantee or a viewer is refused owner_only). The check of its chain runs on the machine; the
	// rows hold no comment text, only the Operator's own cut and redacted note and the titles agents gave their items.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/activity", "/api/thread", "/api/threads")), // #14440: the story of a goal or task, and the summaries of a page of them
	// The Operator's grant to a board's orchestrator and the log of what agents did to the board's agents (#11432) are the OWNER's alone through the hub (an authentic stamp, the owner marker): the switch lets an agent wake,
	// sleep and start agents. The orchestrator's own wake and sleep routes are not here: they are agent-only and local, so the hub never reaches them.
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, "/api/board/{project}/orchestrator-grant", "/api/board/{project}/lifecycle-log", "/api/board/{project}/guide-roster")),
	owner(OwnerRefuse, rules(http.MethodPut, TierLaunch, "/api/board/{project}/guide-roster")),
	// The manager's private mark on an artifact (#11457): the owner's alone through the hub, like the star next to it.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/artifacts/{hex64}/private")),
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/artifacts/{hex64}/private")),
	owner(OwnerRefuse, rules(http.MethodPut, TierLaunch, "/api/board/{project}/orchestrator-grant")),
	// Which agents run an older hook set: for the Operator who would resume them (#3665).
	rules(http.MethodGet, TierLaunch, "/api/system/hooks-status"),
	// Relaunching this Coral into an update it has already verified and staged (#5280): the status is View, the relaunch is Launch and
	// the owner's alone. The machine checks the hub's owner marker (HubRoleHeader, hubrole.go), the enrolled owner, the local switch and
	// the mode again, and the hub cannot choose a version: the relaunch body is one bound token. Nothing else under /api/system/update.
	// The owner's own configuration through the hub (#5307): saving a board's health check setup, and reading the global prompts. Launch tier,
	// and the machine refuses anyone but the owner (the stamped marker, hubrole.go): a grantee at launch tier gets 403. The hub may set only
	// the health part of a board's settings; the cross-team fields stay local (#3377, #4379).
	owner(OwnerRefuse, rules(http.MethodPut, TierLaunch, "/api/board/{project}/settings")),
	// The custom models (#5996): the models a person adds by hand for a provider, for the model chip's "Add a model…", the launch and restart forms and Settings > Defaults. The list is
	// View, the replace-all write is Launch, and both are the owner's alone through the hub (the stamped marker, hubrole.go): a grantee gets 403 owner_only and the dashboard hides
	// "Add a model…" for them. This computer's own requests are not refused. The PUT keeps its validation and limits (custom_models.go); the models themselves reach everyone in the
	// catalog (GET /api/agents/models).
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/custom-models")),
	owner(OwnerRefuse, rules(http.MethodPut, TierLaunch, "/api/custom-models")),
	// The custom permission modes (#15950): named sets of a CLI's own permission flags. Same classes as the custom models: View to read, Launch to replace, the owner's alone through the hub.
	owner(OwnerRefuse, rules(http.MethodGet, TierView, "/api/custom-modes")),
	owner(OwnerRefuse, rules(http.MethodPut, TierLaunch, "/api/custom-modes")),
	// Deleting an artifact from the hub's Artifacts tab (#5575): Launch, and the machine refuses anyone but the owner (the stamped marker, hubrole.go); each delete is
	// recorded in the Operator actions with the hub user. Pasted images are artifacts too, so this removes them as well.
	owner(OwnerRefuse, rules(http.MethodDelete, TierLaunch, "/api/artifacts/{hex64}")),
	// Starring an artifact to find it again (#9819): a personal bookmark, Interact like the saved items, and the machine refuses anyone but the owner.
	owner(OwnerRefuse, rules(http.MethodPut, TierInteract, "/api/artifacts/{hex64}/star")),
	owner(OwnerRefuse, rules(http.MethodDelete, TierInteract, "/api/artifacts/{hex64}/star")),
	// The Operator opened a version of a series (#13910, the row's "New version"): the OWNER's alone; no body is read and the machine works the series and the version out from its own upload records. Interact: it moves no work.
	owner(OwnerRefuse, rules(http.MethodPost, TierInteract, "/api/artifacts/{hex64}/opened")),
	owner(OwnerRefuse, rules(http.MethodGet, TierLaunch, PromptInspectionPath)),
	owner(OwnerRefuse, rules(http.MethodPost, TierLaunch, UpdateRelaunchPath)), // installing and restarting a computer is the owner's alone, refused before the handler (a grantee at any tier gets 403 owner_only); the machine linked before the owner label was recorded must link again (#13258)
	owner(OwnerRefuse, rules(http.MethodPost, TierLaunch, UpdateCheckPath)),    // ask this computer to check for and stage an update (never installs): no body, no query, the owner's alone and only with the person's switch on (#13258)
	// Pinning a folder to the Agents list names a folder to launch into (#3630): Launch, like
	// browsing for one. Reading the pins is View (above).
	owner(OwnerSees, rules(http.MethodPost, TierLaunch, "/api/pinned-folders")),
	owner(OwnerSees, rules(http.MethodDelete, TierLaunch, "/api/pinned-folders")),
	// File writes on the host are launch-tier (operator decision): they change what
	// runs next on that machine as surely as starting an agent does.
	rules(http.MethodPut, TierLaunch, "/api/sessions/live/{name}/file-content"),
	// Sharing one of those files makes an artifact of it (#10269): Launch too, a write on that machine.
	rules(http.MethodPost, TierLaunch, "/api/sessions/live/{name}/share-file"),
	rules(http.MethodPost, TierLaunch, "/api/upload"),
)

// shapeOf is the table key used by routeQueries: parameter names do not matter.
func shapeOf(method, pattern string) string {
	segs := strings.Split(pattern, "/")
	for i, sg := range segs {
		if strings.HasPrefix(sg, "{") && sg != "{goal}" && sg != "{diff}" { // {goal} keeps its name: the goal thread's read has its own query list (board and state, no series), not the artifact read's
			segs[i] = "{}"
		}
	}
	return method + " " + strings.Join(segs, "/")
}

type paramKind int

const (
	paramPlain paramKind = iota + 1
	paramFile
	paramEnum   // only the exact values listed for it in the table, and only once
	paramBoxKey // a browser's one-time X25519 public key (#20966): exactly 43 base64url characters, once
)

// paramSpec is how one query parameter is validated.
type paramSpec struct {
	kind   paramKind
	values []string // paramEnum: the accepted values
}

// querySpecs is routeQueries parsed: for each route shape, the parameters it accepts.
var querySpecs = func() map[string]map[string]paramSpec {
	out := make(map[string]map[string]paramSpec, len(routeQueries))
	for shape, spec := range routeQueries {
		m := map[string]paramSpec{}
		for _, p := range strings.Split(spec, ",") {
			if name, vals, ok := strings.Cut(p, "="); ok {
				m[name] = paramSpec{kind: paramEnum, values: strings.Split(vals, "|")}
			} else if strings.HasSuffix(p, "*") {
				m[strings.TrimSuffix(p, "*")] = paramSpec{kind: paramFile}
			} else {
				m[p] = paramSpec{kind: paramPlain}
			}
		}
		out[shape] = m
	}
	return out
}()

var schemeRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.\-]*:`)

// normalizeRef percent-decodes v until it stops changing (at most 5 rounds). Coral
// decodes file references again itself, so a once-decoded %2F or file: URL must not
// pass. A value that still contains '%' afterwards, or does not decode cleanly, is refused.
func normalizeRef(v string) (string, bool) {
	for i := 0; i < 5; i++ {
		d, err := url.PathUnescape(v)
		if err != nil {
			return "", false
		}
		if d == v {
			break
		}
		v = d
	}
	return v, !strings.Contains(v, "%")
}

// safeRef reports whether v is a plain file reference. allowAbs is for the launch tier,
// where choosing a folder to launch in legitimately takes an absolute path.
func safeRef(v string, allowAbs bool) bool {
	if v == "" {
		return true
	}
	n, ok := normalizeRef(v)
	if !ok || n == "" {
		return n == "" && ok
	}
	if strings.ContainsAny(n, "#?\\:\x00") || schemeRe.MatchString(n) || strings.ContainsAny(n, compatDotSlash) {
		return false
	}
	for _, r := range n {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	if n[0] == '~' || n[0] == '-' {
		return false
	}
	if n[0] == '/' && !allowAbs {
		return false
	}
	for _, seg := range strings.Split(n, "/") {
		if seg == ".." {
			return false
		}
	}
	return true
}

// UnsafeFileRef reports whether v is not a plain project-relative reference: absolute,
// home-relative, option-like, a URL or drive path, percent-encoded past the point of
// decoding, containing backslashes, NUL, control or look-alike dot characters, or a
// ".." segment.
func UnsafeFileRef(v string) bool { return !safeRef(v, false) }

// homeBrowseRoutes are the routes that take a home-relative path ("~" or "~/folder") in their path parameter (#4527). Browse
// through Coral Hub shows the home directory as "~" (hubDisplayPath: an absolute path under it would carry the OS account name
// through the Hub) and asks for "~/folder" when a folder is clicked, so the machine has to take that form back on these two
// routes; it is refused on every other route and parameter (safeRef), and "~user" is refused everywhere.
var homeBrowseRoutes = map[string]bool{"GET /api/filesystem/list": true, "GET /api/filesystem/is-git": true, "GET /api/launch/where": true, "GET /api/launch/check": true}

// homeRef reports whether v is "~", or "~/" and a relative path that is itself a plain reference (no "..", no absolute or
// "~" start, no backslash, scheme, control or percent-encoded form left after decoding, as safeRef decides).
func homeRef(v string) bool {
	n, ok := normalizeRef(v)
	if !ok {
		return false
	}
	if n == "~" {
		return true
	}
	rest, found := strings.CutPrefix(n, "~/")
	return found && safeRef(rest, false)
}

// exactTextQueries are the routes whose query a signature covers as received (a relayed device-key request signs its RequestURI, #20882): an enum value there must be written as the word itself, because the
// handler compares the raw text. Other enum routes decode as the handler does.
var exactTextQueries = map[string]bool{"POST /api/hub-auto-accept": true}

// queryOK enforces the per-route query table: only the parameters the handler reads are
// accepted, file references are normalised and checked, and everything else is refused.
func queryOK(r route, rawQuery string) bool {
	if rawQuery == "" {
		return true
	}
	if !validQuery(rawQuery) {
		return false
	}
	q, err := url.ParseQuery(rawQuery)
	if err != nil {
		return false
	}
	spec := querySpecs[shapeOf(r.method, r.pattern)]
	if extra, ok := linkRelayedQueries[shapeOf(r.method, r.pattern)]; ok { // the relayed join's own routes are not in the generated table: their gate is shut when it is generated (#20966)
		spec = extra
	}
	for name, vals := range q {
		ps, ok := spec[name]
		if !ok {
			return false // unknown parameter
		}
		if ps.kind == paramEnum && (len(vals) != 1 || !slices.Contains(ps.values, vals[0])) {
			return false // exact value, once: no look-alikes, no repeats
		}
		if ps.kind == paramBoxKey && (len(vals) != 1 || !boxKeyForm(vals[0]) || !slices.Contains(strings.Split(rawQuery, "&"), name+"="+vals[0])) {
			return false
		}
		if ps.kind == paramEnum && exactTextQueries[shapeOf(r.method, r.pattern)] && !slices.Contains(strings.Split(rawQuery, "&"), name+"="+vals[0]) {
			return false // written as that word, not a percent-encoded form of it (allow=%74rue)
		}
		for _, v := range vals {
			if ps.kind == paramFile && !safeRef(v, r.tier == TierLaunch) && !(name == "path" && homeBrowseRoutes[shapeOf(r.method, r.pattern)] && homeRef(v)) {
				return false
			}
		}
	}
	return true
}

func methodMatches(rule, method string) bool { return rule == "*" || rule == method }

// RuleFor returns the table pattern and tier that classify a request, ignoring its query.
// It exists for the route census in internal/server.
func RuleFor(method, decodedPath string) (pattern string, tier Tier, ok bool) {
	if method == http.MethodHead {
		method = http.MethodGet
	}
	segs, valid := splitSegments(decodedPath)
	if !valid {
		return "", TierNever, false
	}
	for _, r := range table() {
		if methodMatches(r.method, method) && matchSegments(r.pattern, segs) {
			return r.pattern, r.tier, true
		}
	}
	return "", TierNever, false
}

// Classify returns the tier of a request whose path is already decoded and has passed
// ValidatePath, or TierNever when the route is not in the table or its query is refused.
// The first matching rule decides.
func Classify(method, decodedPath, rawQuery string) Tier {
	if method == http.MethodHead {
		method = http.MethodGet
	}
	segs, ok := splitSegments(decodedPath)
	if !ok {
		return TierNever
	}
	for _, r := range table() {
		if methodMatches(r.method, method) && matchSegments(r.pattern, segs) {
			if r.service || r.tier == TierNever || !queryOK(r, rawQuery) {
				return TierNever // a service route is never a user's, at any tier (hubservice.go): ClassifyService is the Hub's own service stream's
			}
			return r.tier
		}
	}
	return TierNever
}

// ClassifyService is Classify for the Hub's own service stream (hubservice.go): the tier of a service route, and TierNever for any other route or a query the route's table refuses. It is
// only ever asked for a stream that carries the service stamp; a user is never classified by it.
func ClassifyService(method, decodedPath, rawQuery string) Tier {
	if method == http.MethodHead {
		method = http.MethodGet
	}
	segs, ok := splitSegments(decodedPath)
	if !ok {
		return TierNever
	}
	for _, r := range table() {
		if methodMatches(r.method, method) && matchSegments(r.pattern, segs) {
			if !r.service || r.tier == TierNever || !queryOK(r, rawQuery) {
				return TierNever
			}
			return r.tier
		}
	}
	return TierNever
}

// AllowRequest returns the query-aware check for LocalHandler: a request is allowed when
// its tier is known and no higher than the effective mode, read at request time so a
// mode change applies immediately. A nil mode function means view.
func AllowRequest(mode func() Mode) func(method, decodedPath, rawQuery string) bool {
	return func(method, decodedPath, rawQuery string) bool {
		t := Classify(method, decodedPath, rawQuery)
		return t != TierNever && t <= currentMode(mode)
	}
}

// AllowServiceRequest is AllowRequest for the Hub's own service stream (hubservice.go): a request is allowed when its service route's tier is known and no higher than the effective mode. It is only ever
// asked for a request the caller has found authentically service-stamped; every other request is judged by AllowRequest.
func AllowServiceRequest(mode func() Mode) func(method, decodedPath, rawQuery string) bool {
	return func(method, decodedPath, rawQuery string) bool {
		t := ClassifyService(method, decodedPath, rawQuery)
		return t != TierNever && t <= currentMode(mode)
	}
}

func currentMode(mode func() Mode) Mode {
	if mode == nil {
		return TierView
	}
	m := mode()
	if m < TierView || m > TierLaunch {
		return TierView
	}
	return m
}

// RoutePatterns lists "METHOD pattern tier" for tests and docs.
func RoutePatterns() []string {
	out := make([]string, 0, len(table()))
	for _, r := range table() {
		out = append(out, r.method+" "+r.pattern+" "+r.tier.String())
	}
	return out
}

// goalKeyRe is a goal thread's subject key, goal:<team>:<n>, the shape the machine itself parses (goalSubjectRe in internal/server/routes): a team name as the board names have it, a positive number with no leading zero.
var goalKeyRe = regexp.MustCompile(`^goal:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}:[1-9][0-9]{0,9}$`)

// diffKeyRe is a diff thread's subject key, diff:<team>:<session id>:<16 hex>, the shape the machine itself parses (diffSubjectRe in internal/server/routes).
var diffKeyRe = regexp.MustCompile(`^diff:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}:[A-Za-z0-9][A-Za-z0-9_-]{5,63}:[0-9a-f]{16}$`)

func splitSegments(p string) ([]string, bool) {
	if !strings.HasPrefix(p, "/") || p == "/" {
		return nil, false
	}
	segs := strings.Split(p[1:], "/")
	for _, s := range segs {
		if s == "" || s == "." || s == ".." || strings.ContainsAny(s, "\\\x00") {
			return nil, false
		}
	}
	return segs, true
}

func matchSegments(pattern string, segs []string) bool {
	pat := strings.Split(pattern[1:], "/")
	if len(pat) != len(segs) {
		return false
	}
	for i, ps := range pat {
		if ps == "{hex64}" {
			if !isHex64(segs[i]) {
				return false
			}
			continue
		}
		if ps == "{goal}" {
			if !goalKeyRe.MatchString(segs[i]) {
				return false
			}
			continue
		}
		if ps == "{diff}" {
			if !diffKeyRe.MatchString(segs[i]) {
				return false
			}
			continue
		}
		if ps == "{hex32}" {
			if !isHex32(segs[i]) {
				return false
			}
			continue
		}
		if ps == "{uiid}" {
			if !isUIID(segs[i]) {
				return false
			}
			continue
		}
		if strings.HasPrefix(ps, "{") && strings.HasSuffix(ps, "}") {
			continue
		}
		if ps != segs[i] {
			return false
		}
	}
	return true
}

// FrameTier is the tier a client-to-server WebSocket message needs. Opening
// /ws/terminal/{name} is view (read the output); typing or resizing through it is
// interact. A frame that is not valid JSON, or whose type is unknown, needs interact:
// when in doubt it is input.
func FrameTier(decodedPath string, data []byte) Tier {
	if !strings.HasPrefix(decodedPath, "/ws/terminal/") {
		return TierView
	}
	var m struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(data, &m); err != nil {
		return TierInteract
	}
	switch m.Type {
	case "ping", "pong", "heartbeat":
		return TierView
	}
	return TierInteract
}

// isHex64 reports whether s is exactly 64 lowercase hexadecimal digits.
func isHex64(s string) bool { return isLowerHex(s, 64) }

// isHex32 reports whether s is exactly 32 lowercase hex digits (a skill's id).
func isHex32(s string) bool { return isLowerHex(s, 32) }

func isLowerHex(s string, n int) bool {
	if len(s) != n {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// isUIID reports whether s has the shape of an Agent UI panel id: 1 to 64 of [A-Za-z0-9_-].
func isUIID(s string) bool {
	if len(s) == 0 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}
