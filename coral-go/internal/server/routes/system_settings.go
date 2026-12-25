// Reading and saving Coral's settings, and the rules a saved value must meet (moved out of system.go, #5003; no behaviour change).

package routes

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentprio"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/inputlog"
	"github.com/subgentic/coral/internal/ptymanager"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tracking"
)

// sensitiveKeys are settings that should never be returned to the frontend.
var sensitiveKeys = map[string]bool{launchDisclosureAckSetting: true} // the first-launch acknowledgement is the owner's alone (#14353): not listed to any caller of GET /api/settings

// GetSettings returns all user settings, filtering out sensitive keys.
// GET /api/settings
func (h *SystemHandler) GetSettings(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.Reader().QueryxContext(r.Context(), "SELECT key, value FROM user_settings")
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	defer rows.Close()

	settings := make(map[string]string)
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil { // a short list is not the whole list (task #28924)
			errInternalServer(w, err.Error())
			return
		}
		if !sensitiveKeys[k] {
			settings[k] = v
		}
	}
	if err := rows.Err(); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": settings})
}

// PutSettings upserts one or more settings.
// PUT /api/settings
// hubTrustSettingRoutes are the Coral Hub link's trust settings and the routes that write them
// (all of them are denied to a Coral Hub sign-in, and the dashboard writes them there).
var hubTrustSettingRoutes = map[string]string{
	setreg.CodexTrustedPublishers:   "PUT /api/system/codex-trust-hooks",
	MaxModeSetting:                  "PUT /api/cloud/max-mode",
	AllowHubAutoAcceptSetting:       "PUT /api/cloud/allow-auto-accept",
	RedactTokensSetting:             "PUT /api/cloud/redact-tokens",
	HubRelaunchSetting:              "PUT /api/cloud/hub-relaunch",               // #5280
	CodexTrustHooksSetting:          "PUT /api/system/codex-trust-hooks",         // #153
	HubDropboxShareSetting:          "PUT /api/cloud/hub-dropbox-share",          // #16109
	HubRequireTrustedDeviceSetting:  "PUT /api/cloud/hub-require-trusted-device", // #21883
	HubRelayedJoinSetting:           "PUT /api/cloud/hub-relayed-join",           // #24095
	setreg.HubCollabAreaAnalytics:   "PUT /api/cloud/collab-area",                // task #29335
	setreg.HubCollabAreaResources:   "PUT /api/cloud/collab-area",
	setreg.HubCollabAreaQueues:      "PUT /api/cloud/collab-area",
	setreg.HubCollabAreaAutomations: "PUT /api/cloud/collab-area",
	RelayRequireSignedSetting:       "PUT /api/cloud/relay-require-signed", // #21890
	store.DeviceWebModeSetting:      "PUT /api/cloud/device-web-mode",      // #19669
	store.OwnerCertAcceptSetting:    "PUT /api/cloud/owner-cert/accept",    // #21889
}

// hubSigninSettingKey: a Sign in with Coral Hub setting (server.HubSigninEnabledSetting and its
// siblings, all named hub_signin_*), never written by PUT /api/settings.
func hubSigninSettingKey(k string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(k)), "hub_signin")
}

// AutoSaveHeader marks a settings write the dashboard made on its own (it keeps the Welcome cards' done list in step with what the person did), as opposed to a click on Dismiss (#16972): Activity records the click only.
const AutoSaveHeader = "X-Coral-Auto-Save"

func (h *SystemHandler) PutSettings(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if !readJSON(w, r, &body) {
		return
	}
	// Every check comes before anything is saved, in this order: the first one a request fails is its answer.
	if msg := normalizeSettingTypes(body); msg != "" {
		errBadRequest(w, msg)
		return
	}
	if msg := settingWithItsOwnRoute(body); msg != "" {
		errBadRequest(w, msg)
		return
	}
	// Every key must be one the registry knows, with a value it accepts (Security's #4431 SHOULD 3).
	for _, check := range []func(map[string]any) error{
		checkSettingKeys,
		validateHubLimitSettings,  // the Coral Hub request pools' sizes (#3642): whole numbers in range, or empty for the default
		validateAutoWakeSettings,  // the auto-wake setting and cap (#3636): a boolean, and a whole number from 1 to 50
		validateAutoSleepSettings, // the auto-sleep switch and its idle minutes (#12111): a boolean, and a whole number from 15 to 1440
		validateAutoResumeSetting, // resume agents stopped by an API error (#3613): a boolean
		validateInboxSettings,     // what reaches Needs you (#12144): the kind switches, the included teams and the time of the daily items
	} {
		if err := check(body); err != nil {
			errBadRequest(w, err.Error())
			return
		}
	}
	if msg := h.normalizeSettingValues(r.Context(), body); msg != "" {
		errBadRequest(w, msg)
		return
	}
	if msg := h.checkCLIPaths(r.Context(), body); msg != "" {
		errBadRequest(w, msg)
		return
	}
	values := settingStrings(body)
	legacyTelemetryAnswer(values)
	before, _ := h.ss.GetSettings(r.Context()) // read before the write: the Activity row for a welcome Dismiss names the item the write closed
	// One request's settings are written together (one transaction): a later PUT can never
	// land between two of its keys and be half overwritten by the rest (#3547: the dashboard
	// saved welcome_choice and welcome_pending, and a PUT in between lost its welcome_pending).
	dismissed, restored := h.welcomeDismissal(r.Context(), values) // read before the save: what this write adds to the dismissed list (#17410)
	if err := h.saveSettings(r.Context(), values); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	applyLiveSettings(values)
	if setreg.Has(values, setreg.GoalDoneHidden) { // the Inbox's "goal looks done" row hidden (Not yet, Dismiss): the Inbox's numbers (#7512)
		inboxActioned(r, tracking.InboxGoalDone, "", "hide", time.Time{})
	}
	if dismissed != "" { // a Dismiss that names the items: the Activity row says which (#17410)
		noteActivity(r, board.ActInboxHide, "setting", "inbox_welcome_dismissed", "", dismissed, "")
	}
	for _, key := range []string{"goal_done_hidden", "inbox_welcome", "inbox_welcome_done"} { // a Dismiss or a Not yet kept in the settings is the Operator's click too (#13609)
		if r.Header.Get(AutoSaveHeader) != "" { // the page keeping its own count (a Welcome step the person did elsewhere is marked done, #16972): not a click, so not a row of Activity
			break
		}
		if _, ok := values[key]; ok && dismissed == "" && !restored { // a restore (Undo, Restore) is not a dismissal; a write that names the dismissed items already has its row
			noteActivity(r, board.ActInboxHide, "setting", key, "", welcomeDismissTitle(key, before, values), "")
			break
		}
	}
	if r.Header.Get(AutoSaveHeader) == "" {
		noteSettingChange(r, values)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// pageKeptSettings are the settings the dashboard writes for itself, not as a person's change (#17574): the first-launch answer marked when the person had already connected, and a notice remembered as shown. A save of
// only these is no row; the header the Welcome cards send (AutoSaveHeader) cannot be added to these callers without growing the page's start code.
var pageKeptSettings = map[string]bool{"welcome_choice": true, "welcome_pending": true, "received_cap_notice_ack": true}

// noteSettingChange asks for a "Changed settings" row naming the settings saved (their names, never their values: a value may be a path or a secret), unless the request already asked for an inbox_hide row (#16972).
func noteSettingChange(r *http.Request, values map[string]string) {
	if p, _ := r.Context().Value(activityPendingKey{}).(*activityPending); p != nil && p.set {
		return
	}
	names := make([]string, 0, len(values))
	for k := range values {
		if !pageKeptSettings[k] {
			names = append(names, k)
		}
	}
	sort.Strings(names)
	if len(names) == 0 {
		return
	}
	noteActivity(r, board.ActSettingChange, "setting", names[0], "", "", strings.Join(names, ", "))
}

// normalizeSettingTypes: a setting is a string, a boolean or a number (Security's #4431 SHOULD 1). null is empty, as
// the request-pool sizes already took it: it was stored as the text "<nil>", which as a CLI path broke every launch.
// A number is stored as a whole number with all its digits. An array or an object is refused, with nothing saved.
func normalizeSettingTypes(body map[string]any) string {
	for k, v := range body {
		switch x := v.(type) {
		case nil:
			body[k] = ""
		case float64:
			// A whole number, stored with all its digits: %v wrote 1e6 and over in exponent form, which the
			// artifact store's cap then read as 0, no cap (Security's #4431 SHOULD 2).
			if x != math.Trunc(x) || math.Abs(x) > 1<<53 {
				return k + " must be a whole number"
			}
			body[k] = strconv.FormatInt(int64(x), 10)
		case string, bool:
		default:
			return k + " must be a string, true or false, or a number"
		}
	}
	return ""
}

// settingWithItsOwnRoute refuses a setting that only its own route writes, naming that route.
func settingWithItsOwnRoute(body map[string]any) string {
	// The terminal backend is written only by its own route, which needs a person (#3634).
	for k := range body {
		if isTerminalBackendKey(k) {
			return "terminal_backend is set with Settings > Defaults (PUT /api/system/terminal-backend)"
		}
	}
	// The Hub-as-Operator opt-out has its own route, which logs every change (#3377, #3404).
	if _, ok := body[HubOperatorDisabledSetting]; ok {
		return HubOperatorDisabledSetting + " is set with PUT /api/system/hub-operator"
	}
	for k := range body {
		// Sign in with Coral Hub's settings have their own routes (#3966, Security condition 4):
		// only a local Operator may change them, and turning it off ends Hub sessions.
		if hubSigninSettingKey(k) {
			return k + " is set in Settings > Security and privacy > Browser sign-in (PUT /api/auth/hub-signin or /api/auth/hub-origins)"
		}
		// The Coral Hub link's trust settings have their own routes, which a Coral Hub sign-in
		// can't reach (#3966 round 1): never through the generic PUT, for any caller.
		if route, ok := hubTrustSettingRoutes[strings.ToLower(strings.TrimSpace(k))]; ok {
			return k + " is set with " + route
		}
	}
	// The identity mode is the Operator's switch, written only by its own route (#4255).
	for k := range body {
		if strings.EqualFold(strings.TrimSpace(k), IdentityActorSetting) {
			return k + " is set with PUT /api/system/identity-actor"
		}
	}
	// Run as a hub has its own route, on this computer only (#3460).
	if _, ok := body[HubModeSetting]; ok {
		return HubModeSetting + " is set with PUT /api/system/hub-mode"
	}
	return ""
}

// settingRule is one setting's check: its normalised value, or false with msg the reason. v is a string, bool or
// whole-number string by now (normalizeSettingTypes).
type settingRule struct {
	key, msg string
	norm     func(v any) (string, bool)
}

// capSetting: a whole number of bytes, 0 for none (and, unless emptyOK, not empty).
func capSetting(emptyOK bool) func(v any) (string, bool) {
	return func(v any) (string, bool) {
		s, isString := v.(string)
		n, valid := parseStoreCap(s)
		if !isString || !valid || (!emptyOK && s == "") {
			return "", false
		}
		return strconv.FormatInt(n, 10), true
	}
}

// boolRule: a boolean, normalised to "true"/"false".
func boolRule(v any) (string, bool) {
	on, valid := validBoolSetting(v)
	return strconv.FormatBool(on), valid
}

// settingRulesBeforeRetention and settingRulesAfterRetention, in the order they are checked.
var (
	settingRulesBeforeRetention = []settingRule{
		// agent_priority is "low" or "normal" (#3437); anything else was stored and silently taken as low (#3470).
		{agentprio.SettingKey, agentprio.SettingKey + " must be \"" + agentprio.Low + "\" or \"" + agentprio.Normal + "\"", func(v any) (string, bool) {
			s, isString := v.(string)
			lvl, valid := agentprio.Parse(s)
			return lvl, isString && valid
		}},
		// The artifact store's cap.
		{ArtifactStoreMaxBytesSetting, ArtifactStoreMaxBytesSetting + " must be a whole number of bytes (0 for no cap)", capSetting(true)},
		// The cap on received files (#4441); and the notice's acknowledgement, the cap it was shown for.
		{ReceivedArtifactsMaxBytesSetting, ReceivedArtifactsMaxBytesSetting + " must be a whole number of bytes (0 for no cap)", capSetting(false)},
		{ReceivedCapNoticeAckSetting, ReceivedCapNoticeAckSetting + " must be a whole number of bytes", func(v any) (string, bool) {
			s, isString := v.(string)
			n, err := strconv.ParseInt(s, 10, 64)
			return s, isString && err == nil && n >= 0
		}},
	}
	settingRulesAfterRetention = []settingRule{
		{RetentionKindsSetting, RetentionKindsSetting + " must list diffs, objects, diff-objects or all", validRetentionKinds},
		// require_auth_on_loopback (#3585). This route is Operator-only and not reachable through the Coral Hub
		// (operatorOnlyRoutes), so the setting is too.
		{auth.RequireAuthOnLoopbackSetting, auth.RequireAuthOnLoopbackSetting + " must be true or false", boolRule},
		{background.GoalSettingKey, background.GoalSettingKey + " must be true or false", boolRule}, // auto_goals (#4204)
	}
)

// applySettingRules checks and normalises the body's settings that have a rule, in the rules' order.
func applySettingRules(body map[string]any, rules []settingRule) string {
	for _, rule := range rules {
		if v, ok := body[rule.key]; ok {
			s, valid := rule.norm(v)
			if !valid {
				return rule.msg
			}
			body[rule.key] = s
		}
	}
	return ""
}

// normalizeSettingValues checks and normalises the settings with a value rule, artifact retention among them:
// whole days from 0 (off) to 3650, and a list of kinds (#3554). Retention's bookkeeping keys are Coral's own; a
// changed number of days starts its wait now, so Settings can offer the review at once (an acknowledgement has to
// come after this moment to count).
func (h *SystemHandler) normalizeSettingValues(ctx context.Context, body map[string]any) string {
	if msg := applySettingRules(body, settingRulesBeforeRetention); msg != "" {
		return msg
	}
	// Retention's bookkeeping keys (retentionEnabledAtKey, retentionSeenDaysKey, RetentionAckAtKey, RetentionLastKey) are Coral's own and are
	// refused by checkSettingKeys before this runs, so a body that reaches here never holds one; this function only adds the first two below.
	if v, ok := body[RetentionDaysSetting]; ok {
		s, valid := validRetentionDays(v)
		if !valid {
			return RetentionDaysSetting + " must be a whole number of days from 0 (off) to 3650"
		}
		body[RetentionDaysSetting] = s
		if cur, _ := h.ss.GetSettings(ctx); cur == nil || setreg.Raw(cur, RetentionDaysSetting) != s {
			if s == "0" {
				body[retentionEnabledAtKey], body[retentionSeenDaysKey] = "", ""
			} else {
				body[retentionEnabledAtKey], body[retentionSeenDaysKey] = time.Now().UTC().Format(time.RFC3339), s
			}
		}
	}
	return applySettingRules(body, settingRulesAfterRetention)
}

// checkCLIPaths: cli_path_<type> (Settings > Providers) is the program Coral runs for that agent type: only a known
// type, and only an absolute path to an executable file with no shell metacharacters (#3364). A value that is
// unchanged is not re-checked, so a CLI that was uninstalled since doesn't block saving other settings.
func (h *SystemHandler) checkCLIPaths(ctx context.Context, body map[string]any) string {
	var current map[string]string
	for k, v := range body {
		agentType, isCLIPath := agent.IsCLIPathSetting(k)
		if !isCLIPath {
			continue
		}
		path, isString := v.(string)
		if !isString && v != nil {
			return k + " must be a string"
		}
		if !agent.KnownCLIAgentType(agentType) {
			return "unknown agent type in " + k
		}
		if current == nil {
			if current, _ = h.ss.GetSettings(ctx); current == nil {
				current = map[string]string{}
			}
		}
		path = strings.TrimSpace(path)
		if path == current[k] {
			continue
		}
		if err := agent.ValidateCLIPath(path); err != nil {
			return k + ": " + err.Error()
		}
		// A Claude or Codex path is asked for its version once, here, so a file that is not that CLI is refused with the reason instead of saved and shown as found (#24752). Only an answer
		// that ran and was not the CLI refuses: a CLI that cannot be run or is slow is saved as before (the check card says so), as is an unchanged value, which never reaches this line.
		if path != "" && cliWhat(agentType) != "" {
			if line, probe := probeCLIVersion(ctx, path); probe == probeOK && !cliOutputRecognised(agentType, line) {
				return k + ": " + notThatCLIMessage(agentType)
			}
		}
		body[k] = path
	}
	return ""
}

// legacyTelemetryAnswer turns a write of the old telemetry_enabled into the answer it can still give (task #25263): off is telemetry_consent no (a script
// or site_docs' "coral-board settings set telemetry_enabled false" keeps working). On is not a yes: an older dashboard sent it with every Save as the
// default, so only telemetry_consent yes turns usage statistics on. A write that names telemetry_consent itself wins.
func legacyTelemetryAnswer(values map[string]string) {
	if setreg.Has(values, setreg.TelemetryConsent) || !setreg.Has(values, setreg.TelemetryEnabled) || setreg.Bool(values, setreg.TelemetryEnabled) {
		return
	}
	values[setreg.TelemetryConsent] = "no"
}

// settingStrings is each setting as stored: a boolean as Python's str() wrote it ("True", "False"), anything else
// as its text.
func settingStrings(body map[string]any) map[string]string {
	values := make(map[string]string, len(body))
	for k, v := range body {
		switch val := v.(type) {
		case bool:
			if val {
				values[k] = "True"
			} else {
				values[k] = "False"
			}
		default:
			values[k] = fmt.Sprintf("%v", v)
		}
	}
	return values
}

// saveSettings writes the settings in one transaction.
func (h *SystemHandler) saveSettings(ctx context.Context, values map[string]string) error {
	return store.NewSessionStore(h.db).SaveSettings(ctx, values) // under the lock the Inbox's list edits take (#13834)
}

// applyLiveSettings applies the settings that take effect at once (new WebSocket attaches, agents started from now
// on, the next request) without a server restart.
func applyLiveSettings(values map[string]string) {
	funnelWelcomeSettings(values) // the welcome items a write closed (#7455)
	for k, s := range values {
		switch k {
		case "terminal_replay_bytes":
			if n, err := strconv.Atoi(s); err == nil {
				ptymanager.SetReplayBytes(n)
			}
		case setreg.TelemetryConsent:
			tracking.SetTelemetryEnabled(setreg.TelemetryConsented(values)) // only yes sends (task #25263)
		case agentprio.SettingKey:
			agentprio.SetSetting(s) // agents started from now on (#3437)
		case inputlog.SettingKey:
			inputlog.SetSetting(setreg.Bool(values, k))
		case auth.RequireAuthOnLoopbackSetting:
			auth.SetRequireAuthOnLoopback(setreg.Bool(values, k) || auth.HubOnly()) // hub-only keeps it on; #3585: takes effect for the next request
		}
	}
}

// DeleteDebugInputLog deletes the terminal input debug log and its rotated copy
// (#3256). It holds typed text, so only someone at this machine may delete it: the
// request must come from a loopback address and not through the Coral Hub tunnel
// (the route is also absent from the tunnel's table). While the log is on it answers 409: turn it off first.
// DELETE /api/system/debug-input-log
func (h *SystemHandler) DeleteDebugInputLog(w http.ResponseWriter, r *http.Request) {
	// Coral Hub tunnel traffic also arrives from loopback (the connector proxies to
	// 127.0.0.1), so a tunnel-stamped request is refused too, not only by the table.
	if viaTunnel(r) || !auth.IsDirectLocal(r) {
		errForbidden(w, "Delete the terminal input log from the computer running Coral.")
		return
	}
	n, err := inputlog.Delete()
	if errors.Is(err, inputlog.ErrOn) {
		errConflict(w, err.Error())
		return
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": n, "debug_input_log": inputlog.State()})
}

// gitDiffModes are the comparison bases the changed-files panel offers.
var gitDiffModes = map[string]bool{"branch_point": true, "uncommitted": true, "last_commit": true, "previous_commit": true, "main_head": true}

// PutGitDiffMode sets only the git_diff_mode setting, validated against the comparisons the dashboard offers. It exists so
// the changed-files panel can change the comparison base through the Cloud Hub without exposing PUT /api/settings (which can
// set CLI paths and other machine settings and stays unreachable through the hub).
// PUT /api/settings/git-diff-mode {"mode": "branch_point" | "uncommitted" | "last_commit" | "previous_commit" | "main_head"}
func (h *SystemHandler) PutGitDiffMode(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<10)
	var body struct {
		Mode string `json:"mode"`
	}
	if err := decodeJSON(r, &body); err != nil || !gitDiffModes[body.Mode] {
		errBadRequest(w, "mode must be branch_point, uncommitted, last_commit, previous_commit or main_head")
		return
	}
	if _, err := h.db.ExecContext(r.Context(),
		"INSERT INTO user_settings (key, value) VALUES ('git_diff_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", body.Mode); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mode": body.Mode})
}

// validBoolSetting normalises a settings value that should be a boolean. It accepts a JSON bool
// or the strings true/false/1/0/yes/no/on/off (any case); anything else is invalid (#3585).
func validBoolSetting(v any) (on bool, valid bool) {
	switch t := v.(type) {
	case bool:
		return t, true
	case string:
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "1", "true", "yes", "on":
			return true, true
		case "0", "false", "no", "off", "":
			return false, true
		}
	}
	return false, false
}

// welcomeTitles are the Getting started items' names as the Inbox says them: none now (task #24471: Coral makes no Getting started checklist; "Launch your first team" has no Dismiss), kept so
// an old dismissed list still reads, and so a title is added here only with its item in welcome_items.js (TestWelcomeTitlesAreTheInboxsOwn).
var welcomeTitles = map[string]string{}

// welcomeDismissTitle is what a welcome Dismiss in the settings dismissed: the items this write added to inbox_welcome_done, or the whole Getting started block when
// inbox_welcome went off. Empty for anything else (a goal-looks-done row names itself elsewhere), so the row keeps the kind's words, as old rows do.
func welcomeDismissTitle(key string, before, values map[string]string) string {
	switch key {
	case "inbox_welcome":
		if setreg.Raw(values, "inbox_welcome") == "off" {
			return "Getting started"
		}
	case "inbox_welcome_done":
		had := map[string]bool{}
		for _, id := range strings.Split(setreg.Raw(before, "inbox_welcome_done"), ",") {
			had[strings.TrimSpace(id)] = true
		}
		var names []string
		for _, id := range strings.Split(setreg.Raw(values, "inbox_welcome_done"), ",") {
			if id = strings.TrimSpace(id); !had[id] && welcomeTitles[id] != "" {
				names = append(names, welcomeTitles[id])
				had[id] = true
			}
		}
		return strings.Join(names, ", ")
	}
	return ""
}

// welcomeDismissal compares the dismissed list a write carries with the saved one: the titles of the items it adds ("" when it adds none), and whether it only takes some away (a restore).
func (h *SystemHandler) welcomeDismissal(ctx context.Context, values map[string]string) (added string, restored bool) {
	if !setreg.Has(values, "inbox_welcome_dismissed") {
		return "", false
	}
	old, _ := h.ss.GetSettings(ctx)
	had := map[string]bool{}
	for _, id := range strings.Split(old["inbox_welcome_dismissed"], ",") {
		had[strings.TrimSpace(id)] = true
	}
	var names []string
	kept := map[string]bool{}
	for _, id := range strings.Split(setreg.Raw(values, "inbox_welcome_dismissed"), ",") {
		id = strings.TrimSpace(id)
		kept[id] = true
		if title, ok := welcomeTitles[id]; ok && !had[id] {
			names = append(names, title)
		}
	}
	removed := false
	for id := range had {
		if id != "" && !kept[id] {
			removed = true
		}
	}
	return strings.Join(names, ", "), removed && len(names) == 0 // a list that only lost items is a restore; one that did not change adds nothing and is not one (the done list may still have closed an item)
}
