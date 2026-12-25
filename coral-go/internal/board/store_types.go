// The board store's row types (moved out of store.go, #4998; no behaviour change).

package board

// Subscriber represents a board subscriber.
// SubscriberID is the stable identity (role/display name, e.g. "Orchestrator").
// SessionName is the current tmux/pty session name (mutable across restarts).
type Subscriber struct {
	ID           int64   `db:"id" json:"id"`
	Project      string  `db:"project" json:"project"`
	SubscriberID string  `db:"subscriber_id" json:"subscriber_id"`
	SessionName  string  `db:"session_name" json:"session_name,omitempty"`
	JobTitle     string  `db:"job_title" json:"job_title"`
	WebhookURL   *string `db:"webhook_url" json:"-"` // unused: webhooks were removed (#3646); kept for SELECT *, wiped at start
	OriginServer *string `db:"origin_server" json:"origin_server"`
	ReceiveMode  string  `db:"receive_mode" json:"receive_mode"`
	LastReadID   int64   `db:"last_read_id" json:"last_read_id"`
	SubscribedAt string  `db:"subscribed_at" json:"subscribed_at"`
	IsActive     int     `db:"is_active" json:"is_active"`
	CanPeek      int     `db:"can_peek" json:"can_peek"`
	// ReviewsOnly: the agent takes review tasks and nothing else (#8957, Goal #80); ReviewAreas: the areas it reviews, empty for every area. Both are the agent's own setting on this board.
	ReviewsOnly bool     `db:"reviews_only" json:"reviews_only"`
	ReviewAreas AreaList `db:"review_areas" json:"review_areas"`
	// Legacy column — kept for DB compat, mirrors SubscriberID for new rows.
	SessionID string `db:"session_id" json:"-"`
	// SessionJoinedAt is when SessionName became this subscription's session (#4379): set when the
	// row is made, when another session takes the role over, and when it rejoins after leaving. NULL
	// on rows from before it existed (SubscribedAt stands in for them).
	SessionJoinedAt *string `db:"session_joined_at" json:"-"`
}

// GroupInfo holds group summary info.
type GroupInfo struct {
	GroupID     string `db:"group_id" json:"group_id"`
	MemberCount int    `db:"member_count" json:"member_count"`
}

// Task represents a board task.
type Task struct {
	GoalReopened bool `db:"-" json:"goal_reopened,omitempty"` // create response only: adding work reopened its goal (#16046)
	// RuleWarnings: the playbook rules this task missed, and those it met since (#24681); filled where one task is read, only for a task of a goal a playbook started.
	RuleWarnings []RuleWarning `db:"-" json:"rule_warnings,omitempty"`
	// Rules: the playbook rules this task answers to, each with its level and how the task stands (met, missing, waived) and the one next step; RuleWaivers: what the Operator waived, with reasons (#24790).
	Rules             []TaskRule   `db:"-" json:"playbook_rules,omitempty"`
	RuleWaivers       []RuleWaiver `db:"-" json:"rule_waivers,omitempty"`
	Version           int          `db:"version" json:"version,omitempty"`
	ID                int64        `db:"id" json:"id"`
	Revision          int          `db:"revision" json:"revision"`
	BoardID           string       `db:"board_id" json:"board_id"`
	BoardLabel        string       `db:"-" json:"board_label,omitempty"` // filled where a list spans boards (#3536)
	Title             string       `db:"title" json:"title"`
	Body              *string      `db:"body" json:"body,omitempty"`
	Status            string       `db:"status" json:"status"`
	Priority          string       `db:"priority" json:"priority"`
	CreatedBy         string       `db:"created_by" json:"created_by"`
	AssignedTo        *string      `db:"assigned_to" json:"assigned_to"`
	CompletedBy       *string      `db:"completed_by" json:"completed_by"`
	CompletionMessage *string      `db:"completion_message" json:"completion_message,omitempty"`
	CreatedAt         string       `db:"created_at" json:"created_at"`
	ClaimedAt         *string      `db:"claimed_at" json:"claimed_at,omitempty"`
	CompletedAt       *string      `db:"completed_at" json:"completed_at,omitempty"`
	SessionID         *string      `db:"session_id" json:"session_id,omitempty"`
	CostUSD           *float64     `db:"cost_usd" json:"cost_usd,omitempty"`
	InputTokens       *int         `db:"input_tokens" json:"input_tokens,omitempty"`
	OutputTokens      *int         `db:"output_tokens" json:"output_tokens,omitempty"`
	CacheReadTokens   *int         `db:"cache_read_tokens" json:"cache_read_tokens,omitempty"`
	CacheWriteTokens  *int         `db:"cache_write_tokens" json:"cache_write_tokens,omitempty"`
	// ParkedReason and ParkedUntil: a parked task (#4175 step 3, park.go). Read where the health
	// rules and the task views need them; nil elsewhere.
	ParkedReason *string `db:"parked_reason" json:"parked_reason,omitempty"`
	ParkedUntil  *string `db:"parked_until" json:"parked_until,omitempty"`
	// RemindAt: a one-time reminder of the task at that time (task add --remind-at, remind.go).
	RemindAt *string `db:"remind_at" json:"remind_at,omitempty"`
	// NotBefore: the earliest the task may start (task add --start-after, schedule.go); HandoffDeadline: the time by which someone must have claimed it. Nil for nearly every task.
	NotBefore       *string `db:"not_before" json:"not_before,omitempty"`
	HandoffDeadline *string `db:"handoff_deadline" json:"handoff_deadline,omitempty"`
	// TargetRelease: the release the task is planned for ("v2.1.33", or "next" until it is approved); ShippedIn: the first release tag that holds its change, from git (task_release.go, #25154). Filled where a task is read.
	TargetRelease string `db:"-" json:"target_release,omitempty"`
	ShippedIn     string `db:"-" json:"shipped_in,omitempty"`
	// ReleaseState: "not_found" for an approved task no release tag holds, once a newer tag exists (#25193). Empty otherwise.
	ReleaseState string `db:"-" json:"release_state,omitempty"`
	// Pool and PoolID: the pool the task is given to instead of an assignee (goal #474), or nil; never set with AssignedTo. Filled where one task is read.
	Pool   *string `db:"-" json:"pool"`
	PoolID *int64  `db:"-" json:"pool_id,omitempty"`
	// GoalID is the goal of this board the task works toward (#7087), or nil.
	GoalID *int64 `db:"goal_id" json:"goal_id,omitempty"`
	// GoalHeld: the task is not started and its goal is in the backlog (goal_backlog.go, #23898): nobody is told of it and it cannot be claimed.
	GoalHeld bool `db:"goal_held" json:"goal_held,omitempty"`
	// GoalTitle is the title of that goal, filled where a list is read for the Inbox (FillGoalTitles, #7301); absent when the task has no goal or the list did not ask.
	GoalTitle string `db:"-" json:"goal_title,omitempty"`
	// CreatedPerson, LastPerson and LastVerb: who made the task and who acted on it last (and what they did), as opaque person keys, never names (task #25367); filled where a list is read for a person's dashboard (FillTaskPersons).
	CreatedPerson string `db:"-" json:"created_person,omitempty"`
	LastPerson    string `db:"-" json:"last_person,omitempty"`
	LastVerb      string `db:"-" json:"last_verb,omitempty"`
	// Images: the Operator's pictures in the task's prose fields (description, instructions, reason, completion_message), by field; filled where one task is read (#20731).
	Images map[string][]GoalImage `db:"-" json:"images,omitempty"`
	// PicturesNotSaved is set by the server only, on the answer to a write whose words were saved but whose pictures were not (#20758): the screen says so instead of showing success.
	PicturesNotSaved bool         `db:"-" json:"pictures_not_saved,omitempty"`
	BlockedBy        []TaskDep    `db:"-" json:"blocked_by,omitempty"`
	Workflow         TaskWorkflow `db:"-" json:"workflow"`
	// WorkedBy: who did the task's work, set where the workflow is read (finishWorkflow): the author a reviewed task was handed on from (a reviewed task is assigned to the orchestrator, #3725),
	// else who completed it, else its assignee. Empty for a task nobody has. The views show it where they say who has a task or who did it.
	WorkedBy string `db:"-" json:"worked_by,omitempty"`
	// Outcome and ReviewRequested repeat Workflow.Outcome and whether Workflow.CompletionReview is set, where the workflow is read (finishWorkflow), so a full row says them under the names a task list item has.
	Outcome         string `db:"-" json:"outcome,omitempty"`
	ReviewRequested bool   `db:"-" json:"review_requested,omitempty"`
	// ArtifactCount repeats the task list item's artifact_count (#8579, #8591) where the workflow is read (finishWorkflow), so a whole row and a field list say it too.
	ArtifactCount int `db:"-" json:"artifact_count,omitempty"`
	// UpdatedAt: when the task last changed (updatedAtSQL), read with the lists that span boards and the board's whole-task list; empty where a task is read otherwise.
	UpdatedAt string `db:"updated_at" json:"updated_at,omitempty"`
	// Verification: whether a completed task's "done" is backed by an independent check (#4563); set when the workflow is
	// attached, for a completed task with outcome success only.
	Verification *Verification `db:"-" json:"verification,omitempty"`
	// FollowUps: the tasks made from this one (task add --follow-up, follow_ups.go); filled where one task is read (GetTask), never in a list.
	FollowUps []FollowUp `db:"-" json:"follow_ups,omitempty"`
}

type TaskDep struct {
	Satisfied         bool     `json:"satisfied"`
	Outcome           string   `json:"outcome,omitempty"`
	MissingArtifacts  []string `json:"missing_artifacts,omitempty"`
	BlockedReason     string   `json:"blocked_reason,omitempty"`
	TaskID            int64    `json:"task_id"`
	BoardID           string   `json:"board_id"`
	Title             string   `json:"title,omitempty"`
	Status            string   `json:"status,omitempty"`
	Condition         string   `json:"condition,omitempty"`
	RequiredArtifacts []string `json:"required_artifacts,omitempty"`
}

// Message represents a board message.
// SubscriberID is the stable poster identity (role name).
type Message struct {
	OperatorDecision *OperatorDecision `db:"-" json:"operator_decision,omitempty"`
	ID               int64             `db:"id" json:"id"`
	Project          string            `db:"project" json:"project"`
	SubscriberID     string            `db:"subscriber_id" json:"subscriber_id"`
	Content          string            `db:"content" json:"content"`
	CreatedAt        string            `db:"created_at" json:"created_at"`
	JobTitle         string            `db:"job_title" json:"job_title,omitempty"`
	TargetGroupID    *string           `db:"target_group_id" json:"target_group_id,omitempty"`
	// External is the origin envelope of a cross-team message (inbound on the
	// receiving board, outbound on the sender's mirror copy); absent otherwise.
	External RawJSON `db:"external_json" json:"external,omitempty"`
	// Origin is set by the server only: "hub_user" for a chat post a Coral Hub user made
	// ("hub_operator" when made as the Operator, #3404)
	// through the tunnel (#3377). The dashboard badges those; never inferred from a name.
	Origin *string `db:"origin" json:"origin,omitempty"`
	// HubUser is the Coral Hub user (hub-user-<8 hex>) behind a post with origin hub_user
	// or hub_operator (the Operator through Coral Hub), from the tunnel-stamped header the
	// server validated (#3404). Set by the server only.
	HubUser *string `db:"hub_user" json:"hub_user,omitempty"`
	// ViaLink and ViaHubUser are the Hub link a message arrived on (lnk-<8 hex>) and the Hub person behind it (hub-user-<8 hex>), copied from the tunnel stamp LinkStamp checked (#20387):
	// pseudonyms and attribution only, never authority. Set by the server only, absent for a local post and for every earlier message. Never in the JSON: no screen shows them yet, and one that does will show them to the owner only.
	ViaLink    *string `db:"via_link" json:"-"`
	ViaHubUser *string `db:"via_hub_user" json:"-"`
	// Person is the opaque key of the person who sent the message (hub_people.go, #25340): a Hub person's "p-<16 hex>", "local" for the Operator at this computer, absent for an agent and Coral. Never a name:
	// the browser looks the name up in GET /api/people, which an agent token is refused. Filled where messages are listed, never stored.
	Person string `db:"-" json:"person,omitempty"`
	// IsSystem is set by the server only, for Coral's own posts (the task queue, the
	// health monitor), never inferred from the sender's name (#3387). The chat
	// collapses these (#3343).
	IsSystem bool `db:"is_system" json:"is_system"`
	// SkipNotify is set by internal subsystems only (for system posts, task #28339):
	// the message stays visible in board history/UI and the next read, while skipping
	// the unread-wakeup queue.
	SkipNotify bool `db:"skip_notify" json:"skip_notify,omitempty"`
	// TaskID is the task this message replies to (POST .../tasks/{id}/reply, #5463): set by the server only, absent for every other message.
	TaskID *int64 `db:"task_id" json:"task_id,omitempty"`
	// Ask: this message is a question (post --ask, asks.go) and who has not answered it; ReplyTo: the message this one answers (post --reply-to). Filled where messages are read, never stored on the row.
	Ask     *AskInfo `db:"-" json:"ask,omitempty"`
	ReplyTo *int64   `db:"-" json:"reply_to,omitempty"`
	// PicturesNotSaved: the post was made but its pictures were not saved (#20758); set by the server only, on the answer to that post.
	PicturesNotSaved bool `db:"-" json:"pictures_not_saved,omitempty"`
	// ReplyWith: for a message from another board, the line that says how to answer it (CrossReplyLine, #9054). Built where messages are read, never stored.
	ReplyWith string `db:"-" json:"reply_with,omitempty"`
	// Legacy column — kept for DB compat, mirrors SubscriberID for new rows.
	SessionID string `db:"session_id" json:"-"`
}

// ProjectInfo holds project summary info.
type ProjectInfo struct {
	Project         string `db:"project" json:"project"`
	BoardID         string `db:"-" json:"board_id"`            // the same value as project (the board's id); the name the hub's board model uses (#5236)
	CreatedAt       string `db:"created_at" json:"created_at"` // the boards row's created_at, RFC3339 UTC; "" for a board with no row (none after a start, which makes one for every board in use)
	BoardLabel      string `db:"-" json:"board_label"`         // the board's display name (#3536)
	SubscriberCount int    `db:"subscriber_count" json:"subscriber_count"`
	MessageCount    int    `db:"message_count" json:"message_count"`
	// GoalsBrief is what the feed carries of the board's goals, with no text (#7116): how many are open and the board's change counter. A Coral Hub viewer gets it as every viewer does (the operator's decision of 2026-10-24: View sees everything but secrets).
	Goals      *GoalsBrief `db:"-" json:"goals_brief"`
	Archived   bool        `db:"-" json:"archived"`              // the team is put away (#21850): the dashboard leaves it out of the sidebar and lists it under Archived teams
	ArchivedAt string      `db:"-" json:"archived_at,omitempty"` // when, RFC3339 UTC
	GoalsKept  int         `db:"-" json:"goals_kept,omitempty"`  // an archived team's goals of every state, for its Teams row ("12 goals kept"); not read for a live team (#21924)
	GoalsOpen  int         `db:"goals_open" json:"-"`
	GoalsSeq   int64       `db:"goals_seq" json:"-"`
}

// GoalsBrief is a board's goals as the feed counts them: open (proposed, active or blocked) and the change counter, which moves on every goal write and every task change touching a goal.
type GoalsBrief struct {
	Open int   `json:"open"`
	Seq  int64 `json:"seq"`
}

type SubscriberReminder struct {
	Project         string `db:"project"`
	SubscriberID    string `db:"subscriber_id"`
	Message         string `db:"message"`
	IntervalSeconds int    `db:"interval_seconds"`
}
