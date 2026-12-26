// The column additions run after the schema script and the one-time data fix-ups of an existing database, moved out of connection.go (#8213, no code changed).

package store

import (
	"context"
	"database/sql"
	"github.com/subgentic/coral/internal/timefmt"
	"log/slog"
	"time"

	"github.com/subgentic/coral/internal/dbcrypt"
	"github.com/subgentic/coral/internal/gitutil"
)

var columnMigrations = []struct {
	table, column, definition string
}{
	{"device_keys", "hub_person", "TEXT NOT NULL DEFAULT ''"},    // task #29631: the Hub person's 128-bit id a key belongs to; '' is a key with none (never backfilled, never converted)
	{"device_keys", "approved_by", "TEXT NOT NULL DEFAULT ''"},   // #20515 M3: the kid of the signer or passkey that made the key; '' is a key made at this computer
	{"device_keys", "via_passkey", "TEXT NOT NULL DEFAULT ''"},   // #20515 M5: the passkey whose certificate made the device; it acts only on itself
	{"device_keys", "raised_by", "TEXT NOT NULL DEFAULT ''"},     // #20515 M4: the kid of the signer that last raised the key (PairOwner for a raise at this computer), for the owner's notice
	{"device_keys", "changed_at", "INTEGER NOT NULL DEFAULT 0"},  // #20515 M4: when the row was made or its mode last changed, for the owner's notice
	{"cloud_link_key", "via_link", "TEXT NOT NULL DEFAULT ''"},   // #20966: the link a key was made through (a relayed make), '' for one made at this computer; a Hub ends only its own link's
	{"cloud_link_request", "hub_id", "TEXT NOT NULL DEFAULT ''"}, // #21261: the hub id a self-hosted Hub's join said it is (hubowner.HubID); '' for any other request. Copied to the key link it makes
	{"cloud_link", "hub_id", "TEXT NOT NULL DEFAULT ''"},         // #21261: the hub id a key link's Hub gave at its join: only a stamp made with the secret held under exactly this id is that Hub's person; '' for a tunnel link and for a key link made before this
	{"cloud_link", "source", "TEXT NOT NULL DEFAULT 'enrollment'"},
	{"cloud_link", "key_id", "TEXT NOT NULL DEFAULT ''"},        // #21220: the request key a self-hosted Hub's link answers to (source 'key'); '' for a tunnel link // #20368: 'enrollment' is the link the one enrollment mirrors (its cap is the setting), 'added' a link added at this computer (its own cap); the enrollment's save, delete and mirror touch only the first kind
	{"gdoc_comment_map", "seen", "INTEGER NOT NULL DEFAULT 1"},  // the last pull saw this Google comment (#20012): an upgrade from a build that made the table without it
	{"chief_checks", "origin", "TEXT NOT NULL DEFAULT 'chief'"}, // who set the check (#19162): 'chief' for Chief's own checks, else 'operator', 'agent' or 'orchestrator' for a reminder
	{"chief_checks", "created_by", "TEXT NOT NULL DEFAULT ''"},  // the name of whoever set it, as the reminder's notice says it
	{"chief_checks", "paused", "INTEGER NOT NULL DEFAULT 0"},    // the Operator switched this agent's reminders off (#19288): the row stays, nothing is delivered until it is switched back on
	{"agent_asks", "open_page", "TEXT NOT NULL DEFAULT ''"},     // the page of Coral the card offers a button for (#18768)
	{"agent_asks", "dismissed_at", "TEXT"},                      // set when the Operator dismissed it: only such a question can be brought back by Undo (#18714)
	// Dropbox stage 4b, retention (#14703): a database made by a build of stages 3 and 4 has these tables without the columns.
	{"dropbox_connection", "retention_days", "INTEGER NOT NULL DEFAULT 0"},
	{"dropbox_connection", "retention_since", "TEXT"},
	{"dropbox_connection", "retention_last_pass", "TEXT"},
	{"dropbox_outbox", "account_id", "TEXT"},
	{"dropbox_shares", "remote_server", "TEXT NOT NULL DEFAULT ''"}, // task #27545: a share of another computer's file
	{"dropbox_shares", "remote_ref", "TEXT NOT NULL DEFAULT ''"},
	{"dropbox_audit", "remote_server", "TEXT NOT NULL DEFAULT ''"},
	{"dropbox_audit", "remote_ref", "TEXT NOT NULL DEFAULT ''"},
	{"dropbox_outbox", "size", "INTEGER NOT NULL DEFAULT 0"},
	{"dropbox_outbox", "delete_job", "TEXT"},
	{"dropbox_connection", "list_cursor", "TEXT"},                        // Dropbox stage 5a (#14714)
	{"dropbox_connection", "autosync_off", "INTEGER NOT NULL DEFAULT 0"}, // 5a auto-sync (#14714)
	{"dropbox_connection", "autosync_paused", "TEXT NOT NULL DEFAULT ''"},
	{"dropbox_connection", "offload_days", "INTEGER NOT NULL DEFAULT 0"}, // Dropbox stage 6b (#14845)
	{"dropbox_connection", "offload_since", "TEXT"},
	{"dropbox_connection", "offload_last_pass", "TEXT"},
	{"dropbox_connection", "app_key", "TEXT NOT NULL DEFAULT ''"}, // the person's own Dropbox app key (#15638): a public client id, not a secret
	{"dropbox_connection", "app_folder", "TEXT"},                  // the sync app's folder under /Apps, learned (#26567)
	// Where a Keep Full access choice came from (#14193): 'local' (every choice before this column, made at this computer) or 'hub'. A database made by a dev or beta build already has the table without it, and
	// CREATE TABLE IF NOT EXISTS leaves that table alone, so without this entry every restart and wake failed on the new queries.
	{"keep_full_access", "source", "TEXT NOT NULL DEFAULT 'local'"},
	{"artifact_comments", "at_s", "REAL"},
	{"artifact_comments", "end_s", "REAL"},
	// The pictures a person attached to an artifact comment (#11650): a JSON list of {hex, name, content_type}; '' for none.
	{"artifact_comments", "images_json", "TEXT NOT NULL DEFAULT ''"},
	// When the asked agent first read the comment's artifact threads or replied (seen_at), and when Coral reminded it to answer in the thread (nudged_at) (#11722); NULL: not yet.
	{"artifact_comment_asks", "seen_at", "TEXT"},
	{"artifact_comment_asks", "nudged_at", "TEXT"},
	// When the asked agent first read, with coral-board read, the board message that delivered the comment to it (#14130); NULL: not yet. The thread shows the earlier of this and seen_at.
	{"artifact_comment_asks", "read_at", "TEXT"},
	// A comment held for an agent that is busy (#14860): when it was held (NULL: not held), the board message text to post when the agent is free (several for one thread are joined), and whether the Operator said "now" (delivered at the next idle prompt even during a task, never mid-turn).
	{"artifact_comment_asks", "queued_at", "TEXT"},
	{"artifact_comment_asks", "queued_msg", "TEXT NOT NULL DEFAULT ''"},
	{"artifact_comment_asks", "queued_now", "INTEGER NOT NULL DEFAULT 0"},
	{"artifact_comment_asks", "queued_system", "INTEGER NOT NULL DEFAULT 0"}, // 1: the held message is posted as Coral's own notice (the auto delivery), 0: as the Operator (Send to agent)
	// When the Operator removed this agent's ignored wait from Needs you (#14266): the request the row names is out of /api/needs-you and its count; NULL: ignored only, still listed.
	{"agent_wait_ignored", "removed_at", "TEXT"},
	// The secret a self-hosted hub signs its owner stamps for this remote with (#11378): a "v1:" envelope under the master key like api_key, with its own AAD; "" when none. Set only by SetOwnerSecret.
	{"remote_servers", "owner_secret", "TEXT NOT NULL DEFAULT ''"},
	// A remote server the hub reaches over the owner's SSH session instead of a URL (#11370): transport is "http" (every server before this, and every one added by URL) or "ssh"; ssh_target is the
	// target the provisioner reached it by (user@host:port, or a Host name of the owner's SSH config); remote_port is the loopback port the remote listens on; instance_id is the remote's own
	// instance id, which a re-run compares so it never takes another server's place. Only the provisioner sets them (AddSSH): the registration route has no field for them.
	{"remote_servers", "transport", "TEXT NOT NULL DEFAULT 'http'"},
	{"remote_servers", "ssh_target", "TEXT NOT NULL DEFAULT ''"},
	{"remote_servers", "remote_port", "INTEGER NOT NULL DEFAULT 0"},
	{"remote_servers", "instance_id", "TEXT NOT NULL DEFAULT ''"},
	// What a server's stored key is (#21220): "api", an API key, or "link", a request key the remote's person Allowed (AddLinkKey only). A link key is sent in its own header and only over https or loopback.
	{"remote_servers", "key_kind", "TEXT NOT NULL DEFAULT 'api'"},
	// 1: an ssh server this hub connected to where Coral already ran (task #25318, ConnectSSH): this hub did not install it, so Upgrade, Start, Stop and Remove Coral are refused for it; 0: set up by this hub
	// (AddSSH), or not an ssh server.
	{"remote_servers", "ssh_connected", "INTEGER NOT NULL DEFAULT 0"},
	// What keeps Coral up on an ssh server this hub set up (task #26611): the kind read after its last good Start, setup or upgrade; '' on every older row (its page then says nothing about it).
	{"remote_servers", "supervisor", "TEXT NOT NULL DEFAULT ''"},
	// A job's runs work in a worktree of its folder (0, as every job before this did) or in the folder itself (1): a folder that is not a git repository can be one (#10276).
	{"scheduled_jobs", "no_worktree", "INTEGER NOT NULL DEFAULT 0"},
	// 1: each run trusts exactly the worktree it made for itself, so the CLI's trust card does not stop an unattended run. Set only by the person on their own dashboard, cleared when the job's folder changes (#16421).
	{"scheduled_jobs", "trust_worktree", "INTEGER NOT NULL DEFAULT 0"},
	// How far an agent's chat search reaches (#11048): own, team, all or operator. Every member is "own" until the Operator raises it.
	{"team_members", "search_reach", "TEXT NOT NULL DEFAULT 'own'"},
	// The thinking level a call ran at, kept on each usage row from now on (#8915): what the transcript recorded for the call, else the level the agent's session was set to when a live call was
	// recorded. NULL on every older row (the analytics show "Not recorded"); a rolled-up hourly row keeps it too (token_usage_hourly groups by it).
	{"token_usage", "thinking", "TEXT"},
	{"token_usage_hourly", "thinking", "TEXT"},
	// Why a run failed, as a fixed word, and the agent CLI it concerns (#5469): "not_signed_in" and "claude". NULL on every other run.
	{"workflow_runs", "error_code", "TEXT"},
	{"workflow_runs", "agent_type", "TEXT"},
	{"scheduled_runs", "error_code", "TEXT"},
	{"scheduled_runs", "agent_type", "TEXT"},
	// What the run's agent said last, kept when the run ends so a run whose chat was not kept still has a result to show (#16958). NULL on every older run and on one with no message.
	{"scheduled_runs", "result_text", "TEXT"},
	// Existing views have unknown provenance, so they migrate as "api": the dashboard asks once before running them.
	{"custom_views", "created_via", "TEXT NOT NULL DEFAULT 'api'"},
	// Where a bookmark belongs (#4792): its team (the board), and for a board message who wrote it (NULL: not looked up yet).
	{"saved_messages", "team", "TEXT NOT NULL DEFAULT ''"},
	{"saved_messages", "author", "TEXT"},
	{"agent_notes", "session_id", "TEXT"},
	{"agent_tasks", "session_id", "TEXT"},
	{"session_meta", "display_name", "TEXT"},
	{"live_sessions", "resume_from_id", "TEXT"},
	{"live_sessions", "flags", "TEXT"},
	{"live_sessions", "is_job", "INTEGER NOT NULL DEFAULT 0"},
	{"live_sessions", "prompt", "TEXT"},
	{"live_sessions", "board_name", "TEXT"},
	{"live_sessions", "board_server", "TEXT"},
	{"live_sessions", "backend", "TEXT DEFAULT 'tmux'"},
	{"live_sessions", "icon", "TEXT"},
	{"scheduled_jobs", "flags", "TEXT DEFAULT ''"},
	{"scheduled_runs", "trigger_type", "TEXT DEFAULT 'cron'"},
	{"scheduled_runs", "webhook_url", "TEXT"},
	{"scheduled_runs", "display_name", "TEXT"},
	{"live_sessions", "is_sleeping", "INTEGER NOT NULL DEFAULT 0"},
	{"live_sessions", "board_type", "TEXT"},
	{"live_sessions", "git_diff_mode", "TEXT"},
	{"live_sessions", "capabilities", "TEXT"},
	{"live_sessions", "model", "TEXT"},
	{"live_sessions", "pid", "INTEGER NOT NULL DEFAULT 0"},
	{"live_sessions", "tools", "TEXT"},
	{"live_sessions", "list_at", "TEXT"},  // the time the agent's place in the list was taken; a replacement session keeps its predecessor's (#4943)
	{"live_sessions", "thinking", "TEXT"}, // the thinking level the agent was started with; NULL or "" is the CLI's default (#4969)
	{"live_sessions", "mcp_servers", "TEXT"},
	{"scheduled_jobs", "job_type", "TEXT DEFAULT 'prompt'"},
	{"scheduled_jobs", "workflow_id", "INTEGER"},
	// The team a "knowledge" job distills the knowledge of (#13928); empty for every other kind.
	{"scheduled_jobs", "team_name", "TEXT DEFAULT ''"},
	// Why the scheduler paused a job itself (failing repeatedly); cleared when it is resumed (#3171).
	{"scheduled_jobs", "paused_reason", "TEXT DEFAULT ''"},
	// When the job was last enabled again (0 -> 1): the auto-pause counts only runs after it (#3171).
	{"scheduled_jobs", "resumed_at", "TEXT DEFAULT ''"},
	{"live_sessions", "worktree_path", "TEXT"},
	{"live_sessions", "worktree_repo", "TEXT"},
	{"live_sessions", "team_id", "INTEGER REFERENCES teams(id) ON DELETE SET NULL"},
	{"live_sessions", "status", "TEXT NOT NULL DEFAULT 'active'"},
	{"live_sessions", "context_window", "INTEGER NOT NULL DEFAULT 0"},
	// The model a CLI without a transcript model (agy) last reported in a hook payload. Kept apart from model, which a
	// restart passes back to the CLI as its --model: an observed id is for display only.
	{"live_sessions", "observed_model", "TEXT"},
	{"live_sessions", "stopped_at", "TEXT"},
	// User-chosen colour for the agent's name in the sidebar (#rrggbb); NULL = palette default.
	{"live_sessions", "name_color", "TEXT"},
	// Archived: put away by the operator. Always set together with is_sleeping=1 (so every "running" check already
	// excludes it); unlike plain sleeping it is left out of Wake All, team wake and orphan cleanup.
	{"live_sessions", "is_archived", "INTEGER NOT NULL DEFAULT 0"},
	// Why Coral put a sleeping agent to sleep, when it was not the user (#3344): 'terminal_gone'
	// when its terminal session no longer exists. NULL for a sleep the user asked for; cleared on wake.
	{"live_sessions", "sleep_reason", "TEXT"},
	// Auto-accept (#3182): answer this agent's approve-once permission prompts. A new row (launch, restart, resume)
	// starts off, and sleep/wake/archive clear it, so it is never on for a new agent run. The paused code is set when
	// Coral turns it off (loop guard, expiry, hub access withdrawn, Stop all); enabling again clears it.
	{"live_sessions", "auto_accept", "INTEGER NOT NULL DEFAULT 0"},
	{"live_sessions", "auto_accept_until", "INTEGER"},    // unix seconds; NULL = no time limit
	{"live_sessions", "auto_accept_source", "TEXT"},      // 'local' (dashboard) or 'hub' (Coral Hub)
	{"live_sessions", "auto_accept_paused_code", "TEXT"}, // why Coral turned it off (see store/auto_accept.go)
	// When Coral turned it off (#4521): unix seconds, set and cleared with the paused code. A client tells a pause it has
	// already shown from a new one by it (the code alone is the same on every reload).
	{"live_sessions", "auto_accept_paused_at", "INTEGER"},
	// The version of the CLI the agent was launched with (#3481), e.g. "2.1.300"; NULL = unknown.
	{"live_sessions", "cli_version", "TEXT"},
	// The hook set a Claude agent loaded at launch (#3665), e.g. 3; NULL = unknown.
	{"live_sessions", "hooks_rev", "INTEGER"},
	// The folder the agent was launched with its Coral tools (coral-board and the coral-hook-* programs) on its PATH, e.g. the app bundle (#6089); NULL or "" = none recorded.
	{"live_sessions", "hook_dir", "TEXT"},
	// The tag the processes of an agent started on tmux carry in their environment (CORAL_PTY_RUN, #6141): random, kept with the session (and handed on when it is restarted or resumed) so a Kill finds what an
	// earlier run of the same session left behind; NULL for an agent started before this or on the built-in terminal (which has a tag of its own per terminal).
	{"live_sessions", "run_tag", "TEXT"},
	// The proof key derived from a session token (#6103): Coral proves it is Coral to a tool holding the token before the tool sends it; NULL on a token minted before this (those tools do not ask).
	{"session_tokens", "proof_key", "TEXT"},
	{"live_sessions", "permission_mode", "TEXT"}, // the launch's effective permission mode (#5188)
	{"cloud_connection", "route_key", "TEXT"},    // the hub's routing hint for this enrollment (#3683)
	// When Coral made its data folder private while this server's key was stored; NULL once a different key is entered.
	{"remote_servers", "key_renew_since", "TEXT"},
	{"cloud_connection", "hub_owner", "TEXT"}, // the Coral Hub account that owns this enrollment (#3966)
	// The owner's hub-user-<8 hex> label as the hub stamps it, recorded at enrolment only (#5280); NULL = unknown.
	{"cloud_connection", "hub_owner_user", "TEXT"},
	// What the machine is enrolled as (#7061): "team" with the Hub organisation's id in hub_owner_org (a canonical lower-case UUID), recorded at enrolment only; NULL = personal, which is every
	// enrolment made before this existed. A new enrolment clears both.
	{"cloud_connection", "hub_owner_kind", "TEXT"},
	{"cloud_connection", "hub_owner_org", "TEXT"},
	{"cloud_connection", "hub_owner_adopted_at", "TEXT"}, // set only when the owner label was adopted locally by the person at this computer (#6108)
	// A Hub sign-in's grant (#3966): empty for every other browser session.
	{"browser_sessions", "hub_grant", "TEXT NOT NULL DEFAULT ''"},
	{"browser_sessions", "hub_account", "TEXT NOT NULL DEFAULT ''"},
	{"browser_sessions", "hub_display", "TEXT NOT NULL DEFAULT ''"},
	{"browser_sessions", "hub_last_ok", "INTEGER NOT NULL DEFAULT 0"},
	{"session_index", "agent_name", "TEXT"},
	{"session_index", "display_name", "TEXT"},
	{"session_index", "index_version", "INTEGER NOT NULL DEFAULT 0"},
	{"session_index", "first_user_message", "TEXT NOT NULL DEFAULT ''"}, // what the person typed first, for History titles (#6207)
	{"token_usage", "cache_read_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"token_usage", "cache_write_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"token_usage", "session_start_at", "TEXT"},
	{"token_usage", "last_activity_at", "TEXT"},
	{"token_usage", "source", "TEXT NOT NULL DEFAULT 'jsonl'"},
	// The model that produced the row's tokens, as reported by the agent. NULL
	// when it was not observed, and for every row written before this column
	// existed. Without it a stored cost cannot be re-derived from its tokens.
	{"token_usage", "model", "TEXT"},
	{"agent_tasks", "started_at", "TEXT"},
	{"agent_tasks", "completed_at", "TEXT"},
	{"agent_tasks", "cost_usd", "REAL NOT NULL DEFAULT 0"},
	{"agent_tasks", "input_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"agent_tasks", "output_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"agent_tasks", "cache_read_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"agent_tasks", "cache_write_tokens", "INTEGER NOT NULL DEFAULT 0"},
	{"agent_tasks", "display_name", "TEXT"},
	// The task's details, for tasks the operator gives an agent (shown when
	// the agent claims it).
	{"agent_tasks", "body", "TEXT"},
	// Board-task parity for the coral-agent CLI (task add --priority,
	// complete/cancel --message).
	{"agent_tasks", "priority", "TEXT DEFAULT 'medium'"},
	{"agent_tasks", "completion_message", "TEXT"},
	// Databases created before `finished` was part of the subagents table.
	{"subagents", "finished", "INTEGER NOT NULL DEFAULT 0"},
	{"subagents", "transcript_path", "TEXT"},
	{"git_snapshots", "pr_number", "INTEGER"},
	{"git_snapshots", "is_worktree", "INTEGER DEFAULT 0"},
	{"git_snapshots", "base_branch", "TEXT DEFAULT ''"},
	{"git_snapshots", "ahead", "INTEGER DEFAULT 0"},
	{"git_snapshots", "behind", "INTEGER DEFAULT 0"},
	{"git_snapshots", "dirty_count", "INTEGER DEFAULT 0"},
	// who made the commit, and the git identity of the checkout the snapshot was taken in (#8996): a name, and a short hash of the email (never the email), so the efficiency read credits a commit
	// only to a session whose identity it matches
	{"git_snapshots", "author_name", "TEXT DEFAULT ''"},
	{"git_snapshots", "author_hash", "TEXT DEFAULT ''"},
	{"git_snapshots", "ident_name", "TEXT DEFAULT ''"},
	{"git_snapshots", "ident_hash", "TEXT DEFAULT ''"},
	{"git_changed_files", "diff_mode", "TEXT DEFAULT ''"},
	// How long the activity took, and the id it is known by at its source
	// (tool_use_id for tool calls, API request id for thinking turns).
	{"agent_events", "duration_ms", "INTEGER"},
	{"agent_events", "ref_id", "TEXT"},
	// Why the last start of the agent was refused ('cli_missing': its CLI is missing or can't be run, #353), kept apart from sleep_reason so an agent Coral stopped still auto-wakes at the next start once
	// the CLI is fixed. NULL when the last start worked; cleared on wake. launched_at is when Coral last typed the agent's launch line (a wake included); NULL means created_at.
	{"live_sessions", "start_failure", "TEXT"},
	{"live_sessions", "launched_at", "TEXT"},
}

// reportForeignKeyOrphans logs rows of an encrypted database that break a foreign key
// (#3454). Until then encrypted databases ran with foreign keys OFF (the driver ignored
// the setting), so cascades didn't apply and orphans may exist. They are kept, never
// a reason to refuse to start; foreign keys are enforced from now on. The check runs on
// its own read-only connection, so it never holds the writer, within a time budget.
func reportForeignKeyOrphans(ctx context.Context, dbPath, key string) {
	ctx, cancel := context.WithTimeout(ctx, fkCheckBudget)
	defer cancel()
	db, err := sql.Open(dbcrypt.EncryptedDriver, dbcrypt.EncryptedDSN(dbPath, key, dbcrypt.DSNOptions{ReadOnly: true}))
	if err != nil {
		slog.Warn("[store] foreign key check skipped", "error", err)
		return
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		slog.Warn("[store] foreign key check skipped", "error", err)
		return
	}
	defer rows.Close()
	byTable := map[string]int{}
	total := 0
	for rows.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var fkid int
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			slog.Warn("[store] foreign key check skipped", "error", err)
			return
		}
		byTable[table+"->"+parent]++
		total++
	}
	if err := rows.Err(); err != nil {
		slog.Warn("[store] foreign key check incomplete", "error", err, "rows_so_far", total)
		return
	}
	if total > 0 {
		slog.Warn("[store] rows that break a foreign key were found and kept; foreign keys are enforced from now on", "rows", total, "by_table", byTable)
	}
}

// fkCheckBudget bounds the startup foreign key check (a test seam).
var fkCheckBudget = 5 * time.Second

// detailJSONFixupKey marks, in store_meta, that agent_events' double-encoded detail_json rows
// (written before makeToolDetail was fixed) were repaired.
const detailJSONFixupKey = "agent_events_detail_json_fixed"

// fixDoubleEncodedDetailJSON repairs those rows once. New rows are never double-encoded, so the
// marker is set only after the update succeeded; a failure is retried at the next start.
func fixDoubleEncodedDetailJSON(ctx context.Context, d *DB) {
	var done int
	if err := d.GetContext(ctx, &done, `SELECT COUNT(*) FROM store_meta WHERE key = ?`, detailJSONFixupKey); err != nil || done > 0 {
		return
	}
	if _, err := d.ExecContext(ctx, `UPDATE agent_events SET detail_json = json_extract(detail_json, '$')
		WHERE detail_json IS NOT NULL AND typeof(json_extract(detail_json, '$')) = 'text'
		AND json_valid(json_extract(detail_json, '$'))`); err != nil {
		slog.Warn("[store] repairing double-encoded event details", "error", err)
		return
	}
	if _, err := d.ExecContext(ctx, `INSERT OR IGNORE INTO store_meta (key, value) VALUES (?, ?)`, detailJSONFixupKey, time.Now().UTC().Format(timefmt.Layout)); err != nil {
		slog.Warn("[store] repairing double-encoded event details: write marker", "error", err)
	}
}

// remoteURLScrubKey marks, in store_meta, that remote URLs recorded before #3558 were cleaned.
// A new key makes the scrub run once more when it learns a new form: "_2" adds scp-style
// user:pass@host:path rows (#3561 (a)).
const remoteURLScrubKey = "remote_url_credentials_scrubbed_2"

// scrubRemoteURLCredentials removes credentials (and any ?query or #fragment) from remote URLs
// recorded before #3558 (https://user:TOKEN@host/...). Rows recorded now are stored without
// them, so this runs once: a store_meta row marks it done, and it is set only when every row
// was cleaned, so a failure is retried at the next start.
func scrubRemoteURLCredentials(ctx context.Context, d *DB) {
	var done int
	if err := d.GetContext(ctx, &done, `SELECT COUNT(*) FROM store_meta WHERE key = ?`, remoteURLScrubKey); err != nil {
		slog.Warn("[store] removing credentials from stored git remote URLs: read marker", "error", err)
		return
	}
	if done > 0 {
		return
	}
	var rows []struct {
		ID  int64  `db:"id"`
		URL string `db:"remote_url"`
	}
	if err := d.SelectContext(ctx, &rows, `SELECT id, remote_url FROM git_snapshots WHERE remote_url LIKE '%://%' OR remote_url LIKE '%@%'`); err != nil {
		slog.Warn("[store] removing credentials from stored git remote URLs: read rows", "error", err)
		return
	}
	n := 0
	for _, r := range rows {
		if clean := gitutil.StripURLCredentials(r.URL); clean != r.URL {
			if _, err := d.ExecContext(ctx, `UPDATE git_snapshots SET remote_url = ? WHERE id = ?`, clean, r.ID); err != nil {
				slog.Warn("[store] removing credentials from stored git remote URLs: update", "id", r.ID, "error", err)
				return
			}
			n++
		}
	}
	if _, err := d.ExecContext(ctx, `INSERT OR IGNORE INTO store_meta (key, value) VALUES (?, ?)`, remoteURLScrubKey, time.Now().UTC().Format(timefmt.Layout)); err != nil {
		slog.Warn("[store] removing credentials from stored git remote URLs: write marker", "error", err)
	}
	if n > 0 {
		slog.Info("[store] removed credentials from stored git remote URLs", "rows", n)
	}
}
