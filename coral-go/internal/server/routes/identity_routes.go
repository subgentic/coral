package routes

import (
	"fmt"
	"github.com/subgentic/coral/internal/serverproof"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/cliauth"
)

var agentToolPrefixes = []string{"coral-board/", "coral-agent/", "coral-hook-"}

func isAgentTool(r *http.Request) bool {
	ua := r.UserAgent()
	for _, p := range agentToolPrefixes {
		if strings.HasPrefix(ua, p) {
			return true
		}
	}
	return false
}

// operatorOnlyRoutes run code or start agents on this computer (#3424, audit HIGH-01):
// workflows (shell steps), scheduled jobs and task runs. An agent's token can't use them, in
// every mode since #3929 (only with strict local auth before); the Operator can (the dashboard,
// an API key, the signed command line). Each agent call is recorded in the identity report.
var operatorOnlyRoutes = map[string]string{
	"GET /api/board/{project}/orchestrator-grant":    "read what a board's orchestrator may do",
	"PUT /api/board/{project}/orchestrator-grant":    "change what a board's orchestrator may do (wake, sleep, archive (Stop), interrupt and start agents)",
	"GET /api/board/{project}/guide-roster":          "read the names of the guides of a board",
	"PUT /api/board/{project}/guide-roster":          "change the names of the guides of a board",
	"PUT /api/board/{project}/settings":              "change a board's settings",
	"PUT /api/board/{project}/working-mode":          "change a team's working mode",
	"PUT /api/teams/detail/{name}/owner":             "link a team to the team that started it, or clear the link (task #30721)",
	"GET /api/playbooks":                             "read local playbook files",
	"GET /api/playbooks/{id}":                        "read one local playbook file",
	"GET /api/artifacts/{id}/reveal":                 "check this computer’s file reveal capability",
	"POST /api/artifacts/{id}/reveal":                "reveal a stored file on this computer",
	"POST /api/resources/{name}/cleanup/approve":     "approve the shell line a resource runs when a slot goes back",
	"POST /api/resources/{name}/cleanup/deny":        "drop a proposed cleanup line of a resource",
	"GET /api/resource-policy":                       "read which agent types the shell hook holds and the veto floors of the resource queue",
	"PUT /api/resource-policy":                       "change which agent types the shell hook holds and the veto floors of the resource queue",
	"POST /api/intake":                               "post an ask that starts a team from a playbook",
	"POST /api/intakes/{id}/callback/retry":          "send an ask's failed callback again",
	"GET /api/quota":                                 "read the subscription quota of the agent providers",
	"POST /api/quota/refresh":                        "read the subscription quota of the agent providers now",
	"GET /api/live/links":                            "read the Coral Live links",
	"GET /api/live/links/stop-targets":               "list the Coral Live links a phone can stop",
	"POST /api/live/links":                           "create a Coral Live link",
	"PUT /api/live/links/{id}/views":                 "change a Coral Live link's views",
	"GET /api/live/links/{id}/preview":               "read a Coral Live preview",
	"POST /api/live/links/{id}/go-live":              "take a Coral Live link live",
	"POST /api/live/links/{id}/reconfirm":            "re-confirm a Coral Live link",
	"POST /api/live/links/{id}/pause":                "pause a Coral Live link",
	"POST /api/live/links/{id}/resume":               "resume a Coral Live link",
	"POST /api/live/links/{id}/stop":                 "stop a Coral Live link",
	"GET /api/live/links/{id}/viewers":               "read who can watch a Coral Live link",
	"POST /api/live/links/{id}/viewers":              "name a person who can watch a Coral Live link",
	"POST /api/live/links/{id}/viewers/forget":       "forget a remembered name of a Coral Live link",
	"POST /api/live/links/{id}/viewers/{vid}/remove": "remove a person who can watch a Coral Live link",
	"DELETE /api/board/{project}/glossary/{id}":      "remove a word of a team's glossary (#24907)",
	"POST /api/board/{project}/glossary/{id}/seen":   "mark a new glossary word seen (#24907)",
	"POST /api/board/{project}/glossary/ask":         "ask the author of a post what a word means (#24907)",
	"GET /api/merges":                                "read the Merges view: approved changes joined to git, for the Operator (#24502)",
	"GET /api/filesystem/trust-probe":                "check project configuration names before choosing folder trust",
	"GET /api/artifacts/{id}/thumbnail":              "read an artifact thumbnail",
	"GET /api/artifacts/{id}/docx-text":              "read the text of a Word document",
	"GET /api/chief/checks":                          "read scheduled checks",
	"POST /api/chief/checks":                         "create scheduled checks",
	"GET /api/chief/checks/{checkID}":                "read a scheduled check",
	"PUT /api/chief/checks/{checkID}":                "edit a scheduled check",
	"DELETE /api/chief/checks/{checkID}":             "delete a scheduled check",
	"POST /api/chief/checks/{checkID}/run":           "run a scheduled check",
	"GET /api/reminders/agents":                      "see every agent's reminders on a team",
	"POST /api/reminders/agents/{sessionID}/switch":  "switch an agent's reminders off or on",
	"GET /api/chief/triggers":                        "read check triggers",
	// #3668 (the board authorization audit): deleting a message, and pausing or resuming a board
	// (the Operator's brake), are the Operator's.
	"DELETE /api/board/{project}/messages/{messageID}": "delete a board message",
	"GET /api/goal-links":                              "read the tasks another team made for a goal request (Coral Hub's own service reads it, #7364)",
	"POST /api/board/{project}/pause":                  "pause a board",
	"POST /api/board/{project}/tasks/{taskID}/waive":   "waive one playbook rule on one task (#24790)",
	"POST /api/board/{project}/resume":                 "resume a board",
	"POST /api/board/{project}/archive":                "archive a team (every agent asleep and archived, the board paused)",
	"DELETE /api/board/{project}/archive":              "restore an archived team",
	// #6329: the instruction of an agent's reminder is the Operator's own text to that agent; another agent's token cannot read it.
	"GET /api/board/{project}/reminder":        "read an agent's reminder instruction",
	"DELETE /api/artifacts/series/{series_id}": "delete an artifact series", // #6357: every version of it
	// #3665: resuming agents on the current hook set stops and restarts them.
	"GET /api/system/hooks-status":                      "see which agents run an older hook set",
	"POST /api/sessions/live/{sessionID}/refresh-hooks": "resume an agent on the current hook set",
	"GET /api/worktrees":                                "list the worktrees Coral kept",
	"GET /api/sessions/live/{name}/memory":              "list an agent's instruction and memory files",
	"GET /api/sessions/live/{name}/memory/{id}":         "read one of an agent's instruction or memory files",
	"GET /api/board/{project}/spend":                    "read a team's tokens, commits, tool calls and task times (it names every member and their work)",
	"POST /api/agent-asks/{id}/answer":                  "answer a single agent's question: the text is typed into that agent (#18106)",
	"POST /api/agent-asks/{id}/dismiss":                 "dismiss a single agent's question: the agent is told it was dismissed (#18668)",
	"POST /api/agent-asks/{id}/images":                  "add a picture to the answer to a single agent's question, kept as that agent's file (#18668)",
	"GET /api/away":                                     "read exact completion counts and up to 20 finished task and goal titles combined while the person was away",
	"GET /api/operator-asks":                            "read the questions agents asked the Operator (their text)",
	"GET /api/needs-you":                                "read what is waiting for the Operator (one cleaned line each)",
	"GET /api/activity":                                 "read the Activity record of what the Operator did in Needs you (#12069)",
	"GET /api/thread":                                   "read the story of one goal or task: its questions, files, replies and the Operator's decisions (#14440)",
	"GET /api/threads":                                  "read one summary per task for the list pages (#14440)",
	"GET /api/board/{project}/reef":                     "read the team Reef feed: every agent's turns, tasks, reviews and posts over a window (who, never the text)",
	"GET /api/board/{project}/reef/now":                 "read the team Reef snapshot: each agent's state, context percent and task",
	"GET /api/waiting-on-agent":                         "read what the Operator answered or commented that an agent has not acted on yet (their words)",
	"GET /api/analytics/inbox-vs-chat":                  "read how much the Operator did in the Inbox and how much in a chat (counts only, #12158)",
	"GET /api/analytics/limit-waits":                    "read how often each agent was stopped by a usage limit and how it resumed, per day (names and counts only, #21020)",
	"GET /api/analytics/outside-calls":                  "read how often agents called outside services, by service, agent, team and day (counts only, task #25490)",
	"GET /api/analytics/waste":                          "read each agent's re-read share of input, cache expiries and idle compactions (names and counts only, #21057)",
	"GET /api/analytics/resource-queue":                 "read how much the resource queue is used and whether it helps coordination (numbers only, #13671)",
	"GET /api/resources/history":                        "read the runs the resource queue ended, newest first (names and times only, task #29057)",
	"GET /api/chief":                                    "read which agent the Operator recorded as Chief (#11470)",
	"GET /api/board/{project}/lifecycle-log":            "read what agents did to a board's agents",
	"GET /api/artifacts/{id}/private":                   "read whether an artifact is private to the manager",
	"PUT /api/artifacts/{id}/private":                   "mark an artifact private to the manager, or clear it",
	"POST /api/board/{project}/workers":                 "approve a worker for a team",
	"PUT /api/board/{project}/workers/{name}":           "change a team's approved worker",
	"DELETE /api/board/{project}/workers/{name}":        "remove a worker from a team",
	"GET /api/board/{project}/member-grants":            "read who a Hub's people may reach on a team",
	"POST /api/board/{project}/member-grants":           "give a Hub person access to a team",
	"DELETE /api/board/{project}/member-grants/{id}":    "end a Hub person's access to a team",
	"GET /api/member-grants":                            "read who a Hub's people may reach on this computer",
	"POST /api/member-grants":                           "give a Hub person full access to this computer",
	"DELETE /api/member-grants/{id}":                    "end a Hub person's access to this computer",
	"GET /api/relayed-grant-notices":                    "read the access a Hub gave, with who and when",
	"POST /api/relayed-grant-notices/{id}/revoke":       "end access a Hub gave, from the list at this computer",
	"POST /api/cloud/guide-revoked":                     "tell that a guide's grant ended (Coral Hub's word)",
	"GET /api/analytics/activity":                       "read a team's message, @mention, ask and task counts per agent (it names every agent and how much the Operator steps in)",
	"GET /api/analytics/efficiency":                     "read the teams' tokens per commit and task times, grouped by agent, model, branch and task (it names every agent and their work)",
	"GET /api/analytics/tasks":                          "read how many tasks each agent, team, model and provider completed (it names every agent and their work, #17206)",
	"POST /api/worktrees/remove":                        "remove a kept worktree",
	"POST /api/workflows":                               "create a workflow",
	"POST /api/board/{project}/automation/post":         "post as an automation (only a workflow step with its run's token does, through the token gate)",
	"PUT /api/workflows/{workflowID}":                   "change a workflow",
	"DELETE /api/workflows/{workflowID}":                "delete a workflow",
	"POST /api/workflows/{workflowID}/trigger":          "run a workflow",
	"POST /api/workflows/by-name/{name}/trigger":        "run a workflow",
	"POST /api/scheduled/jobs":                          "schedule a job",
	"POST /api/scheduled/jobs/init-repo":                "make a folder a git repository with a first commit",
	"PUT /api/scheduled/jobs/{jobID}":                   "change a scheduled job",
	"DELETE /api/scheduled/jobs/{jobID}":                "delete a scheduled job",
	"POST /api/scheduled/jobs/{jobID}/run":              "run a scheduled job now",
	"POST /api/scheduled/jobs/{jobID}/toggle":           "turn a scheduled job on or off",
	"POST /api/tasks/run":                               "start a task run",

	// #3445: stopping the Operator's runs, and changing Coral's settings (the whole PUT: it holds
	// cli_path_* (persistent code execution for every later launch), auto-accept, remote access,
	// cloud and hub-operator keys and the debug input log, and no agent tool sends it).
	"POST /api/workflows/runs/{runID}/kill":              "stop a workflow run",
	"POST /api/workflows/runs/{runID}/seen":              "mark a workflow run as opened",
	"POST /api/scheduled/runs/{runID}/seen":              "mark a scheduled run as opened",
	"POST /api/tasks/runs/{runID}/kill":                  "stop a task run",
	"PUT /api/settings":                                  "change Coral's settings",
	"POST /api/board/{project}/cross-team/disable":       "turn a team's cross-team switch on or off",
	"POST /api/board/{project}/cross-team/enable":        "turn a team's cross-team switch on or off",
	"POST /api/board/{project}/cross-team/files/disable": "turn a team's cross-team switch on or off",
	"POST /api/board/{project}/cross-team/files/enable":  "turn a team's cross-team switch on or off",
	"POST /api/cloud/cross-team-links":                   "send Coral Hub's list of cross-team links",
	"GET /api/board/{project}/cross-team/settings":       "read a team's cross-team switches for Coral Hub",
	"GET /api/board/{project}/cross-team-state":          "read who may message a board",
	"GET /api/sessions/live/{name}/mcp-servers":          "read an agent's MCP servers",
	"GET /api/sessions/live/{name}/loaded-skills":        "read an agent's loaded skills",
	"GET /api/board/{project}/cross-team-candidates":     "list the boards that may be put on a board's list",
	"GET /api/board/{project}/cross-team-links":          "read the links between this computer's teams",
	"POST /api/board/{project}/cross-team-links":         "link two teams of this computer",
	"DELETE /api/board/{project}/cross-team-links":       "unlink two teams of this computer",
	"GET /api/board/{project}/settings/log":              "read a board's settings log",
	"GET /api/custom-models":                             "read the custom models",
	"PUT /api/custom-models":                             "change the custom models",
	"GET /api/custom-modes":                              "read the custom permission modes",
	"PUT /api/custom-modes":                              "change the custom permission modes",
	// #4432 (Security's #4431 INFO 1): reading them too: the CLI paths, prompts and storage and access switches
	// are the Operator's, and no agent tool reads them.
	"GET /api/settings": "read Coral's settings",

	// #3445, found by QA: routes whose only guard was "this looks like the dashboard" (an Origin and
	// a Sec-Fetch-Site header any local caller can send, so an agent token plus two forged headers
	// minted a sign-in link and became the Operator), and Coral's configuration and outbound paths.
	"POST /api/system/cli-signin":         "start an agent CLI's interactive sign-in on this computer (#16714)",
	"POST /api/system/login-token":        "mint a dashboard sign-in link",
	"POST /api/system/api-key/regenerate": "regenerate the API key",
	"PUT /api/system/database-security":   "change the database security setting",
	"DELETE /api/system/debug-input-log":  "delete the terminal input debug log",
	"PUT /api/system/hub-operator":        "change the Coral Hub Operator setting",
	// #3460: Settings > Coral Hub and remote access > Run as a hub, and restarting Coral (Security's review).
	"PUT /api/system/hub-mode": "change whether Coral runs as a hub",
	"POST /api/system/restart": "restart Coral",
	// #5280: relaunching into a staged update (Coral Hub's owner), and what is staged.
	"GET /api/system/update":                 "see the staged update",
	"POST /api/system/update/relaunch":       "relaunch Coral into the staged update",
	"POST /api/system/update/install":        "install the staged update (Windows)",
	"POST /api/system/update/relaunch-local": "relaunch Coral into the staged update from this computer",
	"POST /api/system/update/check":          "check for an update now",
	"POST /api/system/update/check-hub":      "Coral Hub's owner asks this computer to check for an update now",
	"PUT /api/system/update/settings":        "change whether Coral checks for updates automatically",
	// #4065: the models each agent CLI offers. Reading runs no CLI, but agents have no use for
	// it; a refresh runs the user's CLIs (rate limited) and is the Operator's.
	"GET /api/agents/models":          "list the models each agent CLI offers",
	"POST /api/agents/models/refresh": "refresh the agent CLIs' model lists",
	// #3634: the terminal backend, and ending agents left in Coral's old tmux server.
	"PUT /api/system/terminal-backend":               "change the terminal backend",
	"POST /api/system/terminal-backend/end-leftover": "end agents left in Coral's old tmux server",
	"POST /api/system/terminal-backend/notice-seen":  "dismiss the line that agents now stop when Coral quits",
	"PUT /api/cloud/max-mode":                        "change what Coral Hub may do",
	"GET /api/cloud/devices":                         "list the browsers and passkeys Coral Hub's owner trusts on this computer", // #19669
	"PUT /api/cloud/device-web-mode":                 "change the access a newly paired browser starts with",                     // #19669
	"PUT /api/cloud/devices/{kid}/mode":              "change one paired device's access",                                        // #19669
	"GET /api/cloud/link-requests":                   "list the Hubs waiting to join this computer",                              // #20936
	"GET /api/cloud/link-requests/{id}":              "check a join request (its Hub, with its secret)",                          // #20936
	"POST /api/cloud/link-requests":                  "a Hub asks to join this computer",                                         // #20936
	"POST /api/cloud/link-requests/{id}/allow":       "allow a Hub to join this computer",                                        // #20936
	"POST /api/cloud/link-requests/{id}/deny":        "deny a Hub joining this computer",                                         // #20936
	"POST /api/cloud/link-requests/{id}/finish":      "finish a Hub's join with the code",                                        // #20936
	"DELETE /api/cloud/link-keys/{id}":               "revoke a Hub's request key",                                               // #20944
	"GET /api/cloud/link-keys":                       "list the request keys (never the key)",                                    // #20944
	"POST /api/cloud/link-keys":                      "make a request key for a Hub",                                             // #20944
	"GET /api/cloud/links":                           "list the Coral Hubs this computer is linked to",                           // #20346
	"POST /api/cloud/links":                          "add a Coral Hub link",                                                     // #20346
	"POST /api/cloud/links/cancel":                   "cancel adding a Coral Hub",                                                // #20385
	"POST /api/cloud/links/confirm-owner":            "confirm the owner of an added Coral Hub",                                  // #20407
	"PUT /api/cloud/links/{id}/cap":                  "change what one linked Coral Hub may do",                                  // #20346
	"GET /api/cloud/links/{id}/asks":                 "read which asks a linked Coral Hub may answer",                            // #20413
	"PUT /api/cloud/links/{id}/asks":                 "change which asks a linked Coral Hub may answer",                          // #20413
	"DELETE /api/cloud/links/{id}":                   "remove one Coral Hub link",                                                // #20346
	"DELETE /api/cloud/devices/{kid}":                "remove one paired device",                                                 // #19669
	"GET /api/cloud/devices/{kid}/signed-grants":     "count the access one paired device gave, for removing it",                 // #20899
	"POST /api/cloud/devices/clear-clock":            "reset the clock mark for signed device messages",                          // #19669
	"POST /api/device-keys/message":                  "send a signed device message (only a Hub-forwarded browser does)",         // #19669
	"GET /api/cloud/owner-cert":                      "read the owner-certified browsers waiting here, the anchor and the setting (at this computer)",
	"PUT /api/cloud/owner-cert/accept":               "set how far an owner-certified browser may act here (off by default)",
	"POST /api/cloud/owner-cert/devices/{kid}/keep":  "Keep an owner-certified browser at a mode",
	"DELETE /api/cloud/owner-cert/devices/{kid}":     "Remove an owner-certified browser here",
	"DELETE /api/cloud/owner-cert/anchor":            "remove the owner anchor passkey",
	"GET /api/cloud/relay-grants":                    "read the relay grants waiting or kept here and the relay counters (at this computer)",
	"POST /api/cloud/relay-grants":                   "store a relay grant the owner signed; it waits for Keep",
	"POST /api/cloud/relay-grants/{id}/keep":         "Keep a relay grant: another owner's computer may relay to this one",
	"POST /api/cloud/relay-grants/{id}/revoke":       "end a relay grant at once",
	"DELETE /api/cloud/relay-grants/{id}":            "remove an ended relay grant from the list",
	"POST /api/cloud/computer-revokes":               "store the owner's revoke record for one of its computers' signing keys",
	"GET /api/cloud/computer-certificate":            "read whether this computer holds its own relay certificate (at this computer)",
	"POST /api/cloud/computer-certificate":           "store the certificate the owner signed for this computer's signing key",
	"DELETE /api/cloud/computer-certificate":         "forget this computer's own relay certificate",
	"PUT /api/cloud/relay-require-signed":            "turn on or off the requirement that relays carry a computer signature",
	"POST /api/device-keys/pair":                     "answer a browser's pairing code (a Hub-forwarded browser; the person at this computer allows it)",
	"GET /api/cloud/pair-browser":                    "read the state of pairing a browser (at this computer)",
	"POST /api/cloud/pair-browser":                   "start pairing a browser to this connected computer",
	"DELETE /api/cloud/pair-browser":                 "cancel pairing a browser",
	"POST /api/cloud/pair-browser/allow":             "allow the browser that answered the pairing code, at a chosen mode",
	"POST /api/cloud/pair-browser/deny":              "deny the browser that answered the pairing code",
	"POST /api/device-keys/certificate":              "send a passkey certificate for a new device",                               // #19669
	"GET /api/device-keys/list":                      "list the trusted browsers and passkeys for the Hub's owner (display only)", // #19971
	"GET /api/device-keys/link":                      "read which Hub link this request arrived on (only a Hub-forwarded owner)",  // #20903
	"GET /api/device-keys/self":                      "read the link and computer a Hub person signs their own name with",         // #29631
	"PUT /api/cloud/allow-auto-accept":               "change whether Coral Hub may turn on auto-accept",
	"POST /api/hub-auto-accept":                      "change whether Coral Hub may turn on auto-accept (Coral Hub's owner)",        // #5840
	"PUT /api/cloud/hub-require-trusted-device":      "change whether this computer accepts Hub actions only from a trusted device", // #21883
	"PUT /api/cloud/hub-dropbox-share":               "change whether Coral Hub may send files you share to its Dropbox",            // #16109
	"POST /api/dropbox/upload-anyway/{digest}":       "let a held file go to Dropbox through Coral Hub",                             // #16109
	"POST /api/dropbox/prepare":                      "check a file for sharing through Coral Hub (Coral Hub's owner)",              // #16109
	"POST /api/dropbox/push":                         "send a file to Dropbox through Coral Hub (Coral Hub's owner)",                // #16109
	"POST /api/dropbox/shared":                       "tell Coral whether a file is shared through Coral Hub (Coral Hub's owner)",   // #16109
	"PUT /api/cloud/redact-tokens":                   "change whether tokens are hidden from Coral Hub viewers",
	"PUT /api/cloud/hub-relaunch":                    "change whether Coral Hub may relaunch Coral for an update",                               // #5280
	"PUT /api/cloud/hub-relayed-join":                "change whether the owner of a linked Coral Hub may allow another Hub to join through it", // #24095
	"PUT /api/cloud/collab-area":                     "change what the people invited to this server can see through Coral Hub",                 // task #29335
	"PUT /api/cloud/hub-cross-team":                  "change whether Coral Hub may turn cross-team messaging and file sharing on or off",       // #5572
	"PUT /api/system/identity-actor":                 "change how Coral decides who is calling",
	"PUT /api/system/codex-trust-hooks":              "change whether Coral trusts its own hooks for the Codex agents it launches", // #153
	"GET /api/system/codex-trust-hooks":              "read whether Coral trusts its own hooks for the Codex agents it launches",   // #153
	"POST /api/cloud/connect":                        "connect to Coral Hub",
	"POST /api/cloud/connect/cancel":                 "cancel connecting to Coral Hub",
	"POST /api/cloud/disconnect":                     "disconnect from Coral Hub",
	// Dropbox sign-in (#14609): the Operator's, from this computer's dashboard.
	"GET /api/dropbox/status":                        "read the Dropbox connection",
	"POST /api/dropbox/connect":                      "connect Dropbox",
	"POST /api/dropbox/disconnect":                   "disconnect Dropbox",
	"GET /api/share/providers":                       "read the share providers",
	"POST /api/share/providers/{id}/connect":         "connect a share provider",
	"POST /api/share/providers/{id}/disconnect":      "disconnect a share provider",
	"GET /api/google/status":                         "read the Google connection",
	"POST /api/google/connect":                       "connect Google",
	"POST /api/google/disconnect":                    "disconnect Google",
	"POST /api/dropbox/switch":                       "switch the Dropbox account",
	"POST /api/dropbox/takeover":                     "take over the Dropbox backup",
	"PUT /api/dropbox/app-key":                       "save the Dropbox app key the backup signs in with",
	"PUT /api/dropbox/filters":                       "choose what the Dropbox backup sends",
	"POST /api/dropbox/edits/{doc}/promote":          "use an edit made in Dropbox as the next version",
	"POST /api/dropbox/edits/{doc}/separate":         "keep an edit made in Dropbox as its own file",
	"POST /api/dropbox/remove/{digest}":              "remove an artifact from Dropbox",
	"GET /api/dropbox/artifact/{digest}":             "see whether an artifact is in the Dropbox backup",
	"POST /api/dropbox/resend/{digest}":              "send an artifact removed from Dropbox to Dropbox again",
	"GET /api/dropbox/removals":                      "see the files waiting to be removed from Dropbox",
	"POST /api/dropbox/removals/cancel":              "keep files in Dropbox that were deleted here",
	"POST /api/dropbox/removals/confirm":             "let held removals from Dropbox go ahead",
	"PUT /api/dropbox/retention":                     "choose how long Dropbox keeps backed-up files",
	"PUT /api/dropbox/autosync":                      "choose whether edits made in Dropbox become new versions",
	"PUT /api/dropbox/offload":                       "choose whether old files are kept only in Dropbox",
	"POST /api/dropbox/undo/{digest}":                "undo an edit made in Dropbox that became the newest version",
	"GET /api/dropbox/share-contacts":                "see addresses to suggest when sharing through Dropbox", // #16170
	"GET /api/dropbox/share/{digest}":                "see how a file is shared through Dropbox",              // #14944
	"POST /api/dropbox/share/{digest}":               "share a file through Dropbox",                          // #14944
	"POST /api/dropbox/share/stop/{id}":              "stop sharing a file through Dropbox",                   // #14944
	"GET /api/dropbox/shares":                        "see the files shared through Dropbox",                  // #14944
	"POST /api/dropbox/shares/stop-all":              "stop sharing every file shared through Dropbox",        // #14944
	"POST /api/dropbox/share-chat/{project}/preview": "preview a chat page to share through Dropbox",          // #14944
	"POST /api/dropbox/share-chat/{project}":         "share a chat page through Dropbox",                     // #14944
	"POST /api/dropbox/share-remote":                 "share another computer's file through your Dropbox",    // task #27545
	"POST /api/dropbox/check":                        "ask the Dropbox backup to check for space again",
	"POST /api/cloud/redeem":                         "redeem a Coral Hub credential",
	"POST /api/cloud/rekey":                          "replace the secret key and discard what it sealed", // #3698
	"GET /api/cloud/owner-label":                     "see whether Coral Hub's owner is recorded on this computer",
	"POST /api/cloud/owner-label/arm":                "confirm who owns this computer on Coral Hub",
	// #3553: the Operator removes an artifact (also refused to anyone but a person, in every mode).
	"DELETE /api/artifacts/{id}": "delete an artifact",
	// #5575: the machine-wide list of every artifact (the owner's, here or through Coral Hub): never an agent's.
	"GET /api/artifacts":              "list every artifact on this computer",
	"GET /api/artifacts/{id}/readers": "see who can read an artifact (#5577)",
	// #5284: the Operator removes one session's shared copy of an image pasted in the dashboard.
	"DELETE /api/shared-images/{id}": "remove a pasted image's shared copy",
	// #3554: pruning, and the keep mark that protects an artifact from it.
	"POST /api/artifacts/retention/ack":                                    "acknowledge artifact retention",
	"POST /api/artifacts/prune":                                            "prune artifacts",
	"GET /api/board/{project}/proposals":                                   "read what agents asked to add",
	"GET /api/proposals":                                                   "read what agents asked to add",
	"POST /api/board/{project}/proposals/{id}/approve":                     "approve what an agent asked to add",
	"POST /api/board/{project}/proposals/{id}/reject":                      "reject what an agent asked to add",
	"PUT /api/board/{project}/artifacts/{id}/tags":                         "change an artifact's tags",
	"GET /api/board/{project}/artifacts/{digest}/edit/send":                "read whether an edit can be sent to agents, and who has it",
	"POST /api/board/{project}/artifacts/{digest}/edit/send":               "send the Operator's saved edit, as a diff, to agents",
	"POST /api/board/{project}/artifacts/{digest}/edit":                    "save the Operator's edit of a Markdown file as a new version",
	"GET /api/board/{project}/artifacts/{digest}/edit":                     "read whether a Markdown file can be edited, and its newest version",
	"PUT /api/board/{project}/artifacts/{id}/review":                       "send a file for review",
	"DELETE /api/board/{project}/artifacts/{id}/review":                    "take a file out of review",
	"POST /api/board/{project}/artifacts/{id}/review":                      "approve, deny or ignore an artifact or ask changes of it",
	"POST /api/board/{project}/asks/{messageID}/answer":                    "answer a question from the dashboard Needs you",
	"GET /api/board/{project}/auth-requests":                               "read a team's authorization requests (the person; through Coral Hub the owner)",
	"POST /api/board/{project}/auth-requests/{id}/decide":                  "approve or deny an authorization request on its card (a person; through Coral Hub the owner or a server collaborator)",
	"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim":  "use a button an agent put on a question to the Operator",
	"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle": "use a button an agent put on a question to the Operator",
	"POST /api/board/{project}/operator-artifacts":                         "share a file with an agent as the Operator",
	"POST /api/board/{project}/operator-artifacts/message":                 "tell an agent about a file the Operator shared",
	"POST /api/board/{project}/goals/{goalID}/driver":                      "change who drives a goal",
	"POST /api/board/{project}/goals/{goalID}/move":                        "give a goal to another team",
	"POST /api/board/{project}/goals/{goalID}/done-state":                  "hide, show, read or unread a goal-looks-done row in Needs you",
	"POST /api/board/{project}/goal-images":                                "add a picture to a new goal as the Operator",
	"POST /api/board/{project}/field-images":                               "add a picture to a task, chat or instruction field as the Operator",
	"POST /api/field-images":                                               "add a picture to a task, chat or instruction field as the Operator",
	"PUT /api/board/{project}/subscribers/{subscriberID}/review-settings":  "set an agent's Reviews only switch and review areas",
	"POST /api/team-templates/{slug}/approve":                              "approve a team template an agent made: the Operator's one-time approval of its exact agents (task #26535)",
	"GET /api/team-templates":                                              "read every team template an agent made, with its approval (task #26535)",
	"PUT /api/artifacts/{id}/keep":                                         "keep an artifact",
	"POST /api/artifacts/{id}/gdoc/share":                                  "share an artifact to a Google Doc with the owner's own Google sign-in (#19996)",
	"DELETE /api/artifacts/{id}/gdoc/share":                                "the owner stops sharing a file to a Google Doc (#20010): Coral forgets the Doc and stops syncing it",
	"POST /api/artifacts/{id}/gdoc/sync":                                   "the owner pauses or resumes the sync of one Google Doc (#20010)",
	"GET /api/artifacts/{id}/trust-preview":                                "read whether the owner trusted an HTML file's preview to run scripts",
	"PUT /api/artifacts/{id}/trust-preview":                                "trust an HTML file's preview to run its scripts",
	"DELETE /api/artifacts/{id}/trust-preview":                             "turn scripts off for an HTML file's preview",
	"GET /api/artifacts/resolve":                                           "resolve a shortened artifact link",
	"PUT /api/artifacts/{id}/star":                                         "star an artifact",
	"DELETE /api/artifacts/{id}/star":                                      "unstar an artifact",
	"POST /api/artifacts/{id}/opened":                                      "record the version of a file the Operator opened",
	"POST /api/artifacts/{id}/comments":                                    "comment on an artifact",
	"PATCH /api/artifacts/{id}/comments/{cid}":                             "edit a comment on an artifact",
	"DELETE /api/artifacts/{id}/comments/{cid}":                            "delete a comment on an artifact",
	"POST /api/artifacts/{id}/comments/{cid}/resolve":                      "resolve a comment thread",
	"POST /api/artifacts/{id}/comments/{cid}/send":                         "send a comment to agents",
	"POST /api/artifacts/{id}/comment-images":                              "add a picture to a comment",
	"POST /api/artifacts/{id}/review-drafts/send":                          "send the draft comments on a document to an agent",
	"POST /api/artifacts/{id}/review-drafts":                               "keep a draft comment on a document",
	"PATCH /api/artifacts/{id}/review-drafts/{cid}":                        "edit a draft comment on a document",
	"DELETE /api/artifacts/{id}/review-drafts/{cid}":                       "delete a draft comment on a document",
	"POST /api/artifacts/{id}/comments/{cid}/reopen":                       "reopen a comment thread",
	"PUT /api/artifacts/{id}/comments/lock":                                "lock the comments on an artifact",
	"DELETE /api/artifacts/{id}/comments/lock":                             "unlock the comments on an artifact",
	"POST /api/artifacts/received/unlisted/delete":                         "delete received files no board lists",
	"DELETE /api/artifacts/{id}/keep":                                      "release a kept artifact",
	// #4512 (Security's #4508 H2 and the class-c routes beside it; a grep of coral-board, coral-agent, the hooks
	// and the mock agent found no agent-side use of any of them): the terminal stream (and with it typing into and
	// resizing any agent's terminal), turning every agent's auto-accept off, the dashboard's file upload and
	// opening a file in the Operator's editor are the Operator's.
	"GET /ws/terminal/{name}":                        "read or type into an agent's terminal",
	"POST /api/auto-accept/disable-all":              "turn off auto-accept for every agent",
	"POST /api/upload":                               "upload a file from the dashboard",
	"DELETE /api/upload/{name}":                      "remove an uploaded file",
	"GET /api/upload/{name}":                         "read an uploaded file", // #5028
	"POST /api/sessions/live/{name}/open-in-browser": "open a project page in the local browser",
	"POST /api/sessions/live/{name}/open-in-editor":  "open a file in the Operator's editor",
	"POST /api/sessions/live/{name}/reveal-file":     "show a file in the Operator's file manager",
	"GET /api/system/terminal-logs":                  "see the terminal logs",
	"POST /api/system/terminal-logs/delete-ended":    "delete the terminal logs of ended agents",
	// #4780 (Security's identity read): the dashboard's request for an Agent UI panel types its text, as the
	// user's request, into the live agent named by session_id: any agent, of any team. No agent tool calls it
	// (grep of coral-board, coral-agent, the hooks and the mock agent), and with an agent's token it was a way
	// to put text in front of another agent that send and keys (above) refuse.
	"POST /api/agent/ui-request": "send an Agent UI request to an agent",
	// #4835 (Security's sweep of attribution fields a client sets and others see as fact): the display name, icon and colour of any
	// session were set by any caller that named its session_id, an agent's token included, so an agent could rename another agent's
	// tile (or dress itself as the Orchestrator). Only the dashboard calls them (grep of coral-board, coral-agent, the hooks and the
	// mock agent).
	"PUT /api/sessions/live/{name}/display-name": "rename an agent",
	"PUT /api/sessions/live/{name}/icon":         "change an agent's icon",
	"PUT /api/sessions/live/{name}/name-color":   "change an agent's name colour",
	// #10133: what an agent is told when it starts again is the Operator's to write: an agent could otherwise change another agent's standing instructions. Never through Coral Hub (not in the tunnel table).
	"PUT /api/sessions/live/{name}/instructions": "change what an agent is told when it restarts",
	// #3513 (Security's #3509 finding 3): the API key is the Operator's credential (with it an
	// agent drops its token and is the Operator, settings included), and deleting a board
	// deletes the team's whole history.
	"GET /api/system/api-key": "read the API key",
	// #3949: the browser password and its sessions are the Operator's.
	"POST /api/auth/password/set":             "set the dashboard password",
	"POST /api/auth/password/change":          "change the dashboard password",
	"POST /api/auth/password/reset":           "reset the dashboard password",
	"GET /api/auth/sessions":                  "list the signed-in browsers",
	"GET /api/auth/setup-code":                "read the password setup code",
	"GET /api/auth/setup-code/show":           "show the password setup code",
	"POST /api/auth/sessions/sign-out-others": "sign out other browsers",
	"DELETE /api/auth/sessions/{id}":          "sign one browser out",
	// Sign in with Coral Hub (#3966): its local settings.
	"GET /api/auth/hub-signin":          "read the Sign in with Coral Hub setting",
	"PUT /api/auth/hub-signin":          "turn Sign in with Coral Hub on or off",
	"POST /api/auth/hub-signin/dismiss": "dismiss the Sign in with Coral Hub notice",
	"GET /api/auth/hub-origins":         "read the Coral Hub sign-in addresses",
	"PUT /api/auth/hub-origins":         "change the Coral Hub sign-in addresses",
	"DELETE /api/board/{project}":       "delete a board",
	"PATCH /api/board/{project}":        "rename a board",
	// Cross-team knowledge distillation spawns an agent CLI per member and reads other teams' metadata/knowledge: Operator-only.
	"POST /api/teams/detail/{name}/distill-knowledge": "distill a team's knowledge",
	"GET /api/teams/detail/{name}/distill-knowledge":  "read a team's knowledge distillation status",
	"GET /api/teams/detail/{name}/daily-knowledge":    "read a team's daily knowledge state",
	"GET /api/teams/all":                              "list every team and its configuration",
	"GET /api/teams/detail/{name}":                    "read a team's member configuration",
	// Host filesystem directory browsing / git probing and Operator one-shot task runs: Operator-only.
	"GET /api/filesystem/list":    "browse directories on this computer",
	"GET /api/filesystem/is-git":  "probe directories on this computer for git repositories",
	"GET /api/tasks/runs":         "list the Operator's one-shot task runs",
	"GET /api/tasks/runs/{runID}": "read the status and output of a one-shot task run",
	"GET /api/tasks/active":       "list active one-shot task runs",
	// Cross-board team/sleep metadata aliases outside /api/board/, intake/ask reads, machine-wide analytics/cost, and system/prompt/launch info: Operator-only.
	"GET /api/sessions/live/team/{boardName}/sleep-status": "read another team's sleep status",
	"GET /api/teams/detail/{name}/availability":            "read another team's availability outside its board route",
	"GET /api/teams/generate/{jobId}":                      "read team generation job status",
	"GET /api/intakes":                                     "list all intake asks across teams",
	"GET /api/intakes/{id}":                                "read an intake ask's details and evidence",
	"GET /api/token-usage/by-team":                         "read token usage and costs across all teams",
	"GET /api/token-usage/summary":                         "read machine-wide token usage summary",
	"GET /api/token-usage/timeseries":                      "read machine-wide token usage timeseries",
	"GET /api/call-metrics/summary":                        "read machine-wide API call metrics",
	"POST /api/call-metrics":                               "record dashboard API call metrics",
	"GET /api/settings/default-prompts":                    "read Operator default prompt templates",
	"GET /api/settings/prompt-inspection":                  "inspect Operator prompt configuration",
	"GET /api/launch/check":                                "check local launch readiness",
	"GET /api/launch/where":                                "read local launch path defaults",
	"GET /api/system/network-info":                         "read host network interfaces and addresses",
	"GET /api/system/qr":                                   "read local pairing QR code info",
	"GET /api/system/artifact-store":                       "read artifact store settings and stats",
	"GET /api/system/artifact-store/kept":                  "list kept artifacts across the store",
	"GET /api/system/auth-status":                          "read server authentication status",
	"GET /api/system/auto-wake":                            "read auto-wake configuration",
	"GET /api/system/cli-check":                            "check installed host CLI binaries",
	"GET /api/system/database-security":                    "read database encryption and security settings",
	"GET /api/system/editors":                              "list installed host editors",
	"GET /api/system/hub-mode":                             "read Coral Hub mode setting",
	"GET /api/system/hub-operator":                         "read Coral Hub operator setting",
	"GET /api/system/message-search-index":                 "read message search index status",
	"GET /api/system/privacy":                              "read privacy settings",
	"GET /api/system/status":                               "read host system status",
	"GET /api/system/telemetry":                            "read telemetry settings",
	"GET /api/system/terminal-backend":                     "read terminal backend configuration",
	"GET /api/system/update-check":                         "check server update status",
	"GET /api/cloud/status":                                "read Coral Hub cloud connection status",
	"GET /api/gdoc/status":                                 "read Google Docs integration status",
	// #3583 (Security's sweep item 4): a team import reads files from a folder the request names.
	"POST /api/teams/import": "import a team from a folder",
	// #3685 (Security's #3670 follow-up): the hub's server registry (each entry holds a remote
	// Coral's address and API key, and the hub forwards to it), and the board's remote
	// subscriptions (which remote boards this Coral reads and relays).
	"POST /api/servers":                   "add a remote server",
	"PATCH /api/servers/{id}":             "change a remote server",
	"DELETE /api/servers/{id}":            "remove a remote server",
	"POST /api/servers/{id}/test":         "test a remote server",
	"POST /api/servers/{id}/reconnect":    "reconnect a remote server",
	"POST /api/servers/{id}/owner-secret": "set up Approve through this hub for a computer added by URL",
	// #21220: a second Hub joins a computer with that computer's request key (made over SSH, or typed in), at a level its person allows.
	"POST /api/servers/join":             "join a computer as a second Hub",
	"GET /api/servers/join/{join}":       "check a join of a computer",
	"POST /api/servers/join/{join}/code": "finish joining a computer with its code",
	// #11370: setting a server up over SSH runs commands on another computer with the hub user's SSH access.
	"GET /api/servers/provision/options":            "read what the server setup dialog shows",
	"GET /api/servers/provision":                    "list the server setups that are running or just finished",
	"POST /api/servers/provision/plan":              "plan setting up a server over SSH",
	"POST /api/servers/provision/{plan}/connect":    "connect to a computer to set a server up",
	"POST /api/servers/provision/{plan}/forget-key": "forget the saved host key of a computer whose key changed",
	"POST /api/servers/provision/{plan}/run":        "set a server up over SSH",
	"POST /api/servers/provision/{plan}/upload":     "upload a release package for a server set-up or upgrade",
	"GET /api/servers/provision/{plan}":             "read how a server setup is going",
	"DELETE /api/servers/provision/{plan}":          "cancel a server setup",
	// #25318: connecting to a Coral already running on another computer, over SSH, with its API key.
	"POST /api/servers/connect-ssh/{plan}/check": "check a computer already running Coral before connecting it",
	"POST /api/servers/connect-ssh/{plan}/save":  "connect a computer already running Coral over SSH",
	"POST /api/board/remotes":                    "subscribe to a remote board",
	"DELETE /api/board/remotes":                  "unsubscribe from a remote board",
	// #4297 (Security's #4295, SHOULD 6 and INFO 2): no agent tool reads the registry or the remote
	// boards (grep of coral-board, coral-agent and the hooks found none), so reading them is the
	// Operator's too.
	"GET /api/servers":       "list the remote servers",
	"GET /api/board/remotes": "list the remote board subscriptions",
	"GET /api/board/remotes/proxy/{remoteServer}/projects":                 "read a remote server's boards",
	"GET /api/board/remotes/proxy/{remoteServer}/{project}/messages/all":   "read a remote board's messages",
	"GET /api/board/remotes/proxy/{remoteServer}/{project}/subscribers":    "read a remote board's members",
	"GET /api/board/remotes/proxy/{remoteServer}/{project}/messages/check": "check a remote board for unread messages",
	// #3929 step 2 (Security's #3965 classification, the Orchestrator's call): routes no agent tool
	// or hook calls, which act on OTHER agents, on what every agent is told, or on the machine and
	// the dashboard's own data. Agents talk to each other through the board, not by typing into
	// each other's terminals.
	"POST /api/board/{project}/groups/{groupID}/members":               "add a member to a board group",
	"DELETE /api/board/{project}/groups/{groupID}/members/{sessionID}": "remove a member from a board group",
	"POST /api/board/submit-review-hook":                               "change the command a team's submit-for-review runs first", // #28424
	"POST /api/sessions/live/{name}/send":                              "type into an agent's terminal",
	"DELETE /api/sessions/live/{name}/held/{id}":                       "cancel a person's queued chat message",
	"POST /api/sessions/live/{name}/keys":                              "send keys to an agent's terminal",
	"POST /api/sessions/live/{name}/answer-prompt":                     "answer an agent's permission prompt",
	"POST /api/sessions/live/{name}/dismiss-wait":                      "dismiss an agent's stale wait",
	"POST /api/sessions/live/{name}/auto-sleep":                        "turn an agent's auto-sleep off or on",
	"POST /api/sessions/live/{name}/keep-full-access":                  "keep or stop keeping a Codex agent's Full access across restarts",
	"GET /api/launch-disclosure":                                       "read the first-launch notice",
	"POST /api/launch-disclosure/ack":                                  "acknowledge the first-launch notice",
	"DELETE /api/launch-disclosure/ack":                                "take back the acknowledgement of the first-launch notice",
	"POST /api/launch/permission-args":                                 "ask what a launch with a chosen permission mode would add to the command line (#15719)",
	// #7554: Send now types the messages held for an agent at once (text into another agent's terminal, as keys does), and the list says who sent them: the Operator's.
	"GET /api/sessions/live/{name}/waiting":                           "see what waits for an agent",
	"POST /api/sessions/live/{name}/waiting/send":                     "type an agent's board nudge now",
	"POST /api/sessions/live/{name}/waiting/dismiss":                  "mark an agent's waiting board messages read",
	"POST /api/sessions/live/{name}/kill":                             "stop an agent",
	"POST /api/sessions/live/{name}/restart":                          "restart an agent",
	"POST /api/sessions/live/{name}/model":                            "switch an agent's model or thinking level",
	"POST /api/sessions/live/{name}/resume":                           "resume an agent",
	"POST /api/sessions/live/{name}/notices/pause":                    "pause Coral's notices to an agent",
	"POST /api/sessions/live/{name}/notices/resume":                   "resume Coral's notices to an agent",
	"POST /api/sessions/live/{name}/attach":                           "attach to an agent's terminal",
	"POST /api/sessions/live/{name}/resize":                           "resize an agent's terminal",
	"POST /api/sessions/live/{name}/goal":                             "set an agent's goal",
	"POST /api/sessions/live/{name}/auto-accept/enable":               "turn on auto-accept for an agent",
	"POST /api/sessions/live/{name}/auto-accept/disable":              "turn off auto-accept for an agent",
	"PUT /api/sessions/live/{name}/file-content":                      "write a file in an agent's working folder",
	"POST /api/sessions/live/{name}/share-file":                       "share a file of an agent's working folder as an artifact",
	"POST /api/sessions/live/team/{boardName}/kill":                   "stop a team",
	"POST /api/sessions/live/team/{boardName}/reset":                  "reset a team",
	"POST /api/sessions/live/team/{boardName}/sleep":                  "put a team to sleep",
	"POST /api/sessions/live/team/{boardName}/wake":                   "wake a team",
	"POST /api/sessions/live/sleep-all":                               "put every agent to sleep",
	"POST /api/sessions/live/sleep-gone":                              "move the agents whose terminal is gone to sleeping",
	"POST /api/sessions/live/wake-all":                                "wake every agent",
	"POST /api/sessions/live/{sessionID}/sleep":                       "put an agent to sleep",
	"GET /api/sessions/live/{sessionID}/agent-candidate":              "see whether an agent's board notices are paused and which program could be recorded as the agent (#391)",
	"POST /api/sessions/live/{sessionID}/record-agent":                "record the program in an agent's foreground as the agent, so board notices are typed into it (#391)",
	"POST /api/sessions/record-agents":                                "record every paused agent whose foreground program is its CLI, after an update (#391)",
	"POST /api/sessions/live/{sessionID}/wake":                        "wake an agent",
	"POST /api/sessions/live/{sessionID}/archive":                     "archive an agent",
	"POST /api/sessions/live/{sessionID}/unarchive":                   "unarchive an agent",
	"POST /api/board/{project}/working-mode/presets":                  "add a working-mode preset",
	"PUT /api/board/{project}/working-mode/presets/{presetID}":        "change a working-mode preset",
	"POST /api/board/{project}/working-mode/presets/{presetID}/reset": "reset a working-mode preset",
	"PUT /api/teams/detail/{name}/knowledge/{agentName}":              "change a team's knowledge",
	"POST /api/teams/detail/{name}/knowledge":                         "add a note to a team's knowledge",
	"PUT /api/teams/detail/{name}/daily-knowledge":                    "switch a team's daily knowledge on or off",
	"PUT /api/teams/detail/{name}/daily-knowledge/auto-apply":         "change whether a team's daily knowledge is applied by itself",
	"POST /api/teams/detail/{name}/daily-knowledge/accept":            "accept a team's new knowledge",
	"POST /api/teams/detail/{name}/daily-knowledge/revert":            "take back a team's last knowledge update",
	// Reads across every session, board and team (#5013): an agent reads its own session and board (agentSessionRoutes, checkBoard), and its own
	// history through /api/agent/history; none of these is called by an agent tool.
	"POST /api/skills":                                   "publish a skill as the Operator",
	"GET /api/skills":                                    "list the skills (every status)",
	"GET /api/skills/search":                             "search the approved skills for the message menu",
	"POST /api/sessions/live/{name}/skills":              "attach an approved skill to a running agent",
	"GET /api/skills/{id}":                               "read a skill in full (the approval view)",
	"POST /api/skills/{id}/approve":                      "approve a skill",
	"POST /api/skills/{id}/reject":                       "reject a skill",
	"DELETE /api/skills/{id}":                            "remove a skill",
	"GET /api/sessions/history/counts":                   "read every chat folder count",
	"GET /api/history-import":                            "read how many earlier chats wait for an import",
	"POST /api/history-import":                           "import the earlier chats on this computer",
	"PATCH /api/sessions/history/{sessionID}/flags":      "change a chat mailbox flag",
	"GET /api/sessions/history":                          "list every session's history",
	"GET /api/sessions/history/search":                   "search every session's history",
	"GET /api/token-usage":                               "list every session's token usage",
	"GET /api/token-usage/by-branch":                     "read token usage by branch",
	"GET /api/analytics/task-costs":                      "read the cost of each task of a range, one page at a time (it names every task and agent)",
	"GET /api/token-usage/turns":                         "list the turns of a window of token usage (names agents)",
	"GET /api/goals/metrics":                             "read the goal generator's metrics (every session's goal text)", // #5041
	"GET /api/system/identity-report":                    "read the identity report (every session's calls and mismatches)",
	"DELETE /api/board/{project}/seats/{subscriberID}":   "remove a seat from a board",
	"GET /api/board-seats/foreign":                       "list the board seats of agents launched on another board",
	"GET /api/board/tasks":                               "list the tasks of every board",
	"GET /api/goals":                                     "list the goals of every board",
	"GET /api/team-artifacts":                            "list the artifacts of every team",
	"GET /api/task-pools":                                "list the task pools of every team",
	"GET /api/teams/detail/{name}/knowledge":             "read a team's knowledge",
	"GET /api/teams/detail/{name}/knowledge/{agentName}": "read an agent's knowledge",
	"POST /api/teams/detail/{name}/resurrect":            "bring a team back",
	// The Operator's automation (#5075): the commands, prompts and flags of workflows and scheduled jobs, and what their runs wrote. They belong to no board, an
	// agent cannot create, run or change one (census b), and none is called by an agent tool; a step's command often holds a credential.
	"GET /api/workflows":                                        "list every workflow (its commands and prompts)",
	"GET /api/workflows/{workflowID}":                           "read a workflow (its commands and prompts)",
	"GET /api/workflows/by-name/{name}":                         "read a workflow (its commands and prompts)",
	"GET /api/workflows/runs/recent":                            "list every workflow run",
	"GET /api/workflows/runs/{runID}":                           "read a workflow run's output",
	"GET /api/workflows/{workflowID}/runs":                      "list a workflow's runs",
	"GET /api/workflows/runs/{runID}/steps/{stepIndex}/files/*": "read a workflow step's files",
	"GET /api/scheduled/jobs":                                   "list every scheduled job (its prompt and flags)",
	"GET /api/scheduled/jobs/{jobID}":                           "read a scheduled job (its prompt and flags)",
	"GET /api/scheduled/jobs/{jobID}/runs":                      "list a scheduled job's runs",
	"GET /api/scheduled/runs/recent":                            "list every scheduled run",
	"GET /api/automations/runs":                                 "list every job and workflow run, a page at a time (#13183)",
	"DELETE /api/teams/detail/{name}":                           "delete a team",
	"PUT /api/teams/detail/{name}/home-folder":                  "change the folder a team's agents start in",
	"GET /api/teams/detail/{name}/uncommitted":                  "read the files a team left uncommitted in its folders",
	"POST /api/teams/detail/{name}/commit":                      "make one local commit of the files a team left in its folder",
	"PUT /api/team-members/{memberID}/search-access":            "change how far an agent's chat search reaches",
	"PUT /api/board-search-access":                              "change how far the chat search of an agent on a joined board reaches",
	"GET /api/board-search-access":                              "read how far the chat search of the agents on a joined board reaches",
	"GET /api/jump-search":                                      "search every team's goals, tasks, files and messages from the Jump to box",
	"GET /api/search-access/log":                                "read the log of search access (raises and reads above own)",
	"GET /api/people":                                           "read the names of the people who post here",
	"GET /api/record-actors":                                    "read who sent an input to an agent or decided a file (#25364): opaque keys, never a name",
	"PUT /api/people/{key}/name":                                "rename a person who posts here",
	"POST /api/teams/generate":                                  "generate a team",
	"PUT /api/settings/git-diff-mode":                           "change the diff mode",
	"POST /api/pinned-folders":                                  "pin a folder (the file browser's bounds)",
	"DELETE /api/pinned-folders":                                "unpin a folder",
	"GET /api/saved":                                            "see the saved messages",
	"GET /api/saved/{id}/message":                               "read a saved message",
	"POST /api/saved":                                           "save a message",
	"PATCH /api/saved/{id}":                                     "change a saved message",
	"DELETE /api/saved/{id}":                                    "remove a saved message",
	"POST /api/themes/import":                                   "import a theme",
	"POST /api/themes/generate":                                 "generate a theme",
	"PUT /api/themes/{name}":                                    "change a theme",
	"DELETE /api/themes/{name}":                                 "delete a theme",
	"POST /api/views":                                           "add a custom view",
	"PUT /api/views/{id}":                                       "change a custom view",
	"DELETE /api/views/{id}":                                    "delete a custom view",
	"POST /api/indexer/refresh":                                 "re-index the session history",
	"POST /api/sessions/history/{sessionID}/resummarize":        "summarise a session again",
	"PUT /api/sessions/history/{sessionID}/notes":               "change a session's notes",
	"POST /api/tags":                                            "add a tag",
	"DELETE /api/tags/{tagID}":                                  "delete a tag",
	"POST /api/folder-tags/{folderName}":                        "tag a folder",
	"DELETE /api/folder-tags/{folderName}/{tagID}":              "untag a folder",
	"POST /api/sessions/history/{sessionID}/tags":               "tag a session",
	"DELETE /api/sessions/history/{sessionID}/tags/{tagID}":     "untag a session",
	"POST /api/tracking/event":                                  "send a usage event",
	"POST /api/system/telemetry/acknowledge":                    "acknowledge the telemetry notice",
	"POST /api/system/auto-wake/dismiss":                        "dismiss the auto-wake notice",
	"POST /api/system/data-folder/adopt":                        "adopt this data folder after the copy warning (#12591)",
	"POST /api/cloud/cli-hello":                                 "start a command-line signature",
	"GET /api/system/proof":                                     "prove to a tool that this is Coral",
	"POST /api/scheduled/validate-cron":                         "check a schedule",
	// #3929 (the Orchestrator's call on Backend's question): on a hub, an agent's token never acts
	// on another server through the hub proxy, as it never acts on another team's board.
	"CONNECT /api/remote/{server}/*": "act on another server through the hub",
	"DELETE /api/remote/{server}/*":  "act on another server through the hub",
	"GET /api/remote/{server}/*":     "act on another server through the hub",
	"HEAD /api/remote/{server}/*":    "act on another server through the hub",
	"OPTIONS /api/remote/{server}/*": "act on another server through the hub",
	"PATCH /api/remote/{server}/*":   "act on another server through the hub",
	"POST /api/remote/{server}/*":    "act on another server through the hub",
	"PUT /api/remote/{server}/*":     "act on another server through the hub",
	"QUERY /api/remote/{server}/*":   "act on another server through the hub",
	"TRACE /api/remote/{server}/*":   "act on another server through the hub",
}

// hubModeRoutes are entries the router serves only in hub mode (--hub): ValidateGuardedRoutes
// lets them be absent otherwise.
var hubModeRoutes = map[string]bool{
	"GET /api/servers": true, "POST /api/servers": true, "PATCH /api/servers/{id}": true, "DELETE /api/servers/{id}": true, "POST /api/servers/{id}/test": true, "POST /api/servers/{id}/reconnect": true, "POST /api/servers/{id}/owner-secret": true,
	"POST /api/servers/join": true, "GET /api/servers/join/{join}": true, "POST /api/servers/join/{join}/code": true,
	"GET /api/servers/provision/options": true, "GET /api/servers/provision": true, "POST /api/servers/provision/plan": true, "POST /api/servers/provision/{plan}/connect": true, "POST /api/servers/provision/{plan}/forget-key": true, "POST /api/servers/provision/{plan}/run": true, "POST /api/servers/provision/{plan}/upload": true,
	"GET /api/servers/provision/{plan}": true, "DELETE /api/servers/provision/{plan}": true,
	"POST /api/servers/connect-ssh/{plan}/check": true, "POST /api/servers/connect-ssh/{plan}/save": true,
	"CONNECT /api/remote/{server}/*": true,
	"DELETE /api/remote/{server}/*":  true,
	"GET /api/remote/{server}/*":     true,
	"HEAD /api/remote/{server}/*":    true,
	"OPTIONS /api/remote/{server}/*": true,
	"PATCH /api/remote/{server}/*":   true,
	"POST /api/remote/{server}/*":    true,
	"PUT /api/remote/{server}/*":     true,
	"QUERY /api/remote/{server}/*":   true,
	"TRACE /api/remote/{server}/*":   true,
}

// recordedAgentRoutes are allowed to an agent in every mode (an agent launches the agents of
// its team, terminal ones included, by design) but each call is recorded in the identity
// report's agent_operator_calls, so the owner can see who launched what (#3445).
var recordedAgentRoutes = map[string]string{
	"POST /api/chief/triggers/{triggerID}/state":      "report a check trigger outcome",
	"POST /api/sessions/launch":                       "launch an agent",
	"POST /api/sessions/launch-team":                  "launch a team",
	"POST /api/board/{project}/teams":                 "start a new team linked to its own",
	"POST /api/board/{project}/workers/{name}/launch": "launch a worker the team approved",
}

// guardPrefixes limit the (costly) route match: per method, the static start of every entry of
// the tables above (the pattern up to its first parameter), derived from the tables themselves,
// so an entry is enforced wherever its path is (#3670: a hand-kept prefix list missed the
// artifact routes).
var guardPrefixes = buildGuardPrefixes()

func buildGuardPrefixes() map[string][]string {
	out := map[string][]string{}
	for _, table := range []map[string]string{operatorOnlyRoutes, recordedAgentRoutes} {
		for key := range table {
			method, pattern, ok := splitGuardKey(key)
			if !ok {
				panic("identity guard: malformed route " + strconv.Quote(key) + `: want "METHOD /path"`)
			}
			pre := pattern
			if i := strings.IndexAny(pre, "{*"); i >= 0 {
				pre = pre[:i]
			}
			out[method] = append(out[method], pre)
		}
	}
	return out
}

func splitGuardKey(key string) (method, pattern string, ok bool) {
	method, pattern, ok = strings.Cut(key, " ")
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete,
		http.MethodHead, http.MethodOptions, http.MethodConnect, http.MethodTrace, "QUERY": // the hub proxy is served under every method chi knows
	default:
		return "", "", false
	}
	return method, pattern, ok && strings.HasPrefix(pattern, "/") && !strings.ContainsAny(pattern, " \t")
}

// ValidateGuardedRoutes checks every entry of the tables above against the router: an entry the
// router doesn't serve under exactly that method and pattern would never be matched, so it would
// be silently unenforced. The server refuses to start on one (#3670). Outside hub mode the
// hubModeRoutes may be absent.
func ValidateGuardedRoutes(routes chi.Routes, hubMode bool) error {
	served := map[string]bool{}
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		served[method+" "+route] = true
		return nil
	}); err != nil {
		return err
	}
	var missing []string
	for _, table := range []map[string]string{operatorOnlyRoutes, recordedAgentRoutes} {
		for key := range table {
			if !served[key] && (hubMode || !hubModeRoutes[key]) {
				missing = append(missing, key)
			}
		}
	}

	if len(missing) > 0 {
		sort.Strings(missing)
		return fmt.Errorf("identity guard: no such route for %s", strings.Join(missing, ", "))
	}
	return nil
}

// OperatorOnlyRouteKeys lists operatorOnlyRoutes ("METHOD pattern"), sorted, for tests.
// OperatorOnlyRouteKeys has no production caller: it is exported for the route-census tests in internal/server.
func OperatorOnlyRouteKeys() []string {
	keys := make([]string, 0, len(operatorOnlyRoutes))
	for k := range operatorOnlyRoutes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// guardedRoute returns the route pattern of r when it is one of operatorOnlyRoutes (only is
// true: an agent is refused in strict mode) or recordedAgentRoutes (recorded, never refused),
// asking the router (the middleware runs before routing).
func guardedRoute(r *http.Request) (route string, only, ok bool) {
	hit := false
	for _, pre := range guardPrefixes[r.Method] {
		if strings.HasPrefix(r.URL.Path, pre) {
			hit = true
			break
		}
	}
	if !hit {
		return "", false, false
	}
	rc := chi.RouteContext(r.Context())
	if rc == nil || rc.Routes == nil {
		return "", false, false
	}
	tctx := chi.NewRouteContext()
	if !rc.Routes.Match(tctx, r.Method, routedPath(r)) {
		return "", false, false
	}
	route = tctx.RoutePattern()
	if _, ok := operatorOnlyRoutes[r.Method+" "+route]; ok {
		return route, true, true
	}
	if _, ok := recordedAgentRoutes[r.Method+" "+route]; ok {
		return route, false, true
	}
	return "", false, false
}

func (o *IdentityObserver) countOperatorCall(session, route string) {
	o.mu.Lock()
	key := session + " " + route
	if _, ok := o.operatorCalls[key]; !ok && len(o.operatorCalls) >= identityBreakKeysMax {
		key = "other"
	}
	o.operatorCalls[key]++
	o.mu.Unlock()
	o.logOnce("operator_route:"+session, "[identity] an agent called an Operator-only (or recorded) route", "session", session, "route", route, "strict", o.strict)
}

// strictOpenPaths need no credential in strict mode: the liveness check and the command
// line's hello (step 1 of its signature, which proves the server, not the caller).
var strictOpenPaths = map[string]bool{"GET /api/health": true, "HEAD /api/health": true, "POST " + cliauth.CLIHelloPath: true, "GET " + serverproof.Path: true}

// ValidateAgentSessionRoutes checks every entry of agentSessionRoutes against the router: one the router doesn't serve under exactly that
// method and pattern would be silently unenforced (the server refuses to start on one, as for the guard tables, #5013).
func ValidateAgentSessionRoutes(routes chi.Routes) error {
	served := map[string]bool{}
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		served[method+" "+route] = true
		return nil
	}); err != nil {
		return err
	}
	var missing []string
	for key := range agentSessionRoutes {
		if !served[key] {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		sort.Strings(missing)
		return fmt.Errorf("agent session scope: no such route for %s", strings.Join(missing, ", "))
	}
	return nil
}

// orchestratorOwnBoardRoutes are operator-only routes that a team's Orchestrator may also use, for the agents of its own board only (#8558, Goal #58): what waits for an agent, and typing its nudge
// now. The identity layer lets an agent through when its token's session is an active registered orchestrator of the board it is on; the handler then checks that the target is on that board.
// Everyone else keeps the 403. Through Coral Hub these are the computer owner's alone (#20257, #27090): no agent reaches them that way.
var orchestratorOwnBoardRoutes = map[string]bool{
	"GET /api/sessions/live/{name}/waiting":       true,
	"POST /api/sessions/live/{name}/waiting/send": true,
}

// orchestratorOwnBoardWords is what an agent's refusal on such a route adds: a team's Orchestrator may use it for its own members.
func orchestratorOwnBoardWords(route string) string {
	if orchestratorOwnBoardRoutes[route] {
		return "; an Orchestrator may use it for the agents of its own team"
	}
	return ""
}

// launcherManagedRoutes are operator-only routes that the Orchestrator seat of a team may also use for a team it started (task #30721): the grant, the guide roster, the settings and the working mode of that team.
// The identity layer lets an agent through only when its token's session is the seat of an enabled grant on its own board (and the call is not through a Hub); the handler then checks that the target is a
// team this board started, and that nothing in the change gives the team more than its launching team has. Everyone else keeps the 403.
var launcherManagedRoutes = map[string]bool{
	"GET /api/board/{project}/orchestrator-grant": true,
	"PUT /api/board/{project}/orchestrator-grant": true,
	"GET /api/board/{project}/guide-roster":       true,
	"PUT /api/board/{project}/guide-roster":       true,
	"PUT /api/board/{project}/settings":           true,
	"PUT /api/board/{project}/working-mode":       true,
}

// launcherManagedWords is what an agent's refusal on such a route adds.
func launcherManagedWords(route string) string {
	if launcherManagedRoutes[route] {
		return "; the Orchestrator of the team that started a team may, within what its own team has"
	}
	return ""
}

// seatResourceRoutes are operator-only routes that the team's Orchestrator seat may also use while the Operator's grant has the main switch and the resources setting on (task #27795, the Operator
// 2026-12-18: "you should also be able to set all of the resource queue stuff up"): deciding another Orchestrator's proposed cleanup line of a resource. Any other agent keeps the 403, and through
// Coral Hub they stay the computer owner's alone.
var seatResourceRoutes = map[string]bool{
	"POST /api/resources/{name}/cleanup/approve": true,
	"POST /api/resources/{name}/cleanup/deny":    true,
}

// seatResourceWords is what an agent's refusal on such a route adds: the seat may use it while the Operator's resources setting is on.
func seatResourceWords(route string) string {
	if seatResourceRoutes[route] {
		return "; the team's Orchestrator seat may, while the Operator's resources setting is on"
	}
	return ""
}

// dashboardOnlyRoutes are the operator-only routes the Operator can use only from the dashboard (the command line is refused too): their refusal of an agent says "the dashboard" and
// no more, so an agent is not pointed at a way that does not work (#6495, QA's #6483).
var dashboardOnlyRoutes = map[string]bool{
	"POST /api/artifacts/{id}/comments/{cid}/send": true,
}

// operatorOnlyWhere is the end of an agent's refusal on an operator-only route: where the Operator does it.
func operatorOnlyWhere(route string) string {
	if dashboardOnlyRoutes[route] {
		return " (from the dashboard)"
	}
	return " (the dashboard, or the command line outside an agent)"
}
