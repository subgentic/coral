// Coral Hub's half of the auto-update relaunch (#5280, section 13 of the auto-update design): GET /api/system/update and
// POST /api/system/update/relaunch.
//
// The hub can only trigger, never choose: a relaunch runs the updater's fixed apply, which re-verifies what it staged. Nothing the hub
// sends selects a version, a channel, a path, a URL or a hash. The routes answer 404 until the feature is switched on.

package routes

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/board"
	"io"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/subgentic/coral/internal/httputil"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/updatecheck"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The fixed vocabularies the hub maps (section 13): the machine emits only these.
const (
	updNone     = "none"
	updStaged   = "staged"
	updApplying = "applying"
	updFailed   = "failed"

	reasonOwnerOnly   = "owner_only"
	reasonMaxMode     = "max_mode"
	reasonSwitchOff   = "switch_off"
	reasonNothing     = "nothing_staged"
	reasonNotVerified = "not_verified"
	reasonBusy        = "busy"
	reasonTooSoon     = "too_soon"
	reasonAlready     = "already_relaunched"
	reasonUnsupported = "unsupported_install"
	reasonApplying    = "applying"
	// reasonLocalApproval: on Windows the install needs a person at this computer to allow Windows Installer (UAC), so Coral Hub can neither start it nor leave
	// Coral stopped behind a prompt nobody sees: only the local "Install update" (system_update_install.go) starts it (#166).
	reasonLocalApproval = "local_approval_needed"
	// reasonNoRunRecord: Coral could not be started again after the update ended it (no record of how it was started, and no service manager), so no relaunch is
	// offered or started: it would end Coral and not bring it back (#5419).
	reasonNoRunRecord = "no_run_record"

	// install_kind: how this Coral was installed, as the updater found it (#5388).
	installApp          = "app"
	installMSI          = "msi"
	installPortable     = "portable"
	installTarball      = "tarball"
	installHomebrew     = "homebrew"
	installUnwritable   = "unwritable"
	installUnregistered = "unregistered"

	// upgradeCommandHomebrew is what a Homebrew install is told to run: fixed text, never from the updater's record.
	upgradeCommandHomebrew = "brew upgrade --cask coral"

	resultRelaunched = "relaunched"
	resultRefused    = "refused"
	resultRolledBack = "failed_rolled_back"
)

const (
	ackTTL            = 60 * time.Second
	relaunchSpacing   = 10 * time.Minute
	relaunchBodyMax   = 1 << 10
	maxAgentNameRunes = 64
	maxRestartRows    = 200
	updatesDirName    = "updates"
	ackKeyFile        = "ack.key"
	ackUsedFile       = "ack_used.json"
)

// relaunchNeedsLocalApproval is true where installing an update needs a person at the computer (Windows). A variable so a test can stand for Windows.
var relaunchNeedsLocalApproval = runtime.GOOS == "windows"

var (
	updateVersionRe = regexp.MustCompile(`^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,4}$`)
	// installedVersionRe: the version this Coral is running, which may be a prerelease build (2.1.46-rc1, 2.1.46-dev: the tags CLAUDE.md lists), so the Updates page names it and not "unknown" (#26435). The suffix is bounded letters, digits, dots and hyphens. Versions an update is offered for stay plain X.Y.Z (updateVersionRe); updatecheck orders an -rc below its release.
	installedVersionRe = regexp.MustCompile(`^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,4}(-[0-9A-Za-z][0-9A-Za-z.-]{0,31})?$`)
	sourceRe           = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$`)
	hubByRe            = regexp.MustCompile(`^(local|hub:hub-user-[0-9a-f]{8})$`)
)

// StagedUpdate is what the updater staged and verified.
type StagedUpdate struct {
	Version  string
	StagedAt time.Time
	Verified bool
	// Source is the pinned repository the update came from, as the updater reported it after verification; sent only in the shape owner/name (sourceRe).
	Source string
}

// UpdateTrust is what the staged version was verified against, for display.
type UpdateTrust struct {
	Issuer, Signer       string
	ManifestSequence     int64
	PromotedAt, ExpireAt time.Time
}

// installKinds, notReadyReasons and rollbackReasons are the vocabularies the status sends for the #5388 fields: anything else is not sent (or, for a roll-back's reason, is "other").
var (
	installKinds    = map[string]bool{installApp: true, installMSI: true, installPortable: true, installTarball: true, installHomebrew: true, installUnwritable: true, installUnregistered: true}
	checkedResults  = map[string]bool{"up_to_date": true, "staged": true, "already_staged": true, "not_promoted": true, "failed": true, "rate_limited": true, "unknown": true}
	notReadyReasons = map[string]bool{"not_checked": true, "up_to_date": true, "not_promoted": true, "backoff": true, "rate_limited": true, "check_failed": true, "unsupported_install": true, "switch_off": true, "applying": true}
	rollbackReasons = map[string]bool{"did_not_start": true, "not_healthy": true, "swap_failed": true, "verify_failed": true, "interrupted": true}
	// updaterRollbackWords are the reasons the updater writes into its apply history that have a different word in the routes' vocabulary (#17686): its health check failing is not_healthy, and an MSI install whose folder could not be found is swap_failed. The merge is on purpose (#18201): swap_failed means the swap did not happen, whether the swap itself failed or the installed folder was missing, and it is a closed set Coral Hub reads from GET /api/system/update, so a new word needs coral-hub told first.
	updaterRollbackWords = map[string]string{"health": "not_healthy", "installed_folder": "swap_failed"}
	rollbackOtherTag     = "other"
)

// UpdateRollback is the last apply that was rolled back: the previous version was put back.
type UpdateRollback struct {
	At       time.Time
	From, To string
	Reason   string // one of rollbackReasons, else shown as "other"
	// RestartFailed: the previous Coral could not be started again after the roll-back, so nothing was running (#5419).
	RestartFailed bool
}

// UpdateResult is the last relaunch's outcome.
type UpdateResult struct {
	At       time.Time
	From, To string
	Result   string // resultRelaunched, resultRefused or resultRolledBack
	By       string // "local" or "hub:<pseudonym>"
}

// UpdaterRecord is the updater's own record, read fresh for every request.
type UpdaterRecord struct {
	Enabled   bool
	Installed string
	State     string // none, staged, applying, failed
	Staged    *StagedUpdate
	Trust     UpdateTrust
	// Supported is false for an install the updater can't update (Homebrew, a package manager, not writable).
	Supported bool
	// TmuxAgentsRestart: the bundled tmux changed, so tmux agents restart too.
	TmuxAgentsRestart bool
	// HubRelaunched is the staged version a hub relaunch was already started for; LastHubRelaunch is when.
	HubRelaunched   string
	LastHubRelaunch time.Time
	LastResult      *UpdateResult
	// The fields of the #5388 status: when the last check ran (a failed one counts), how Coral was installed, why nothing is staged
	// (one of notReadyReasons) with the newer version when one is known, and the last roll-back. Zero or empty: not sent.
	CheckedAt   time.Time
	InstallKind string
	NotReady    string
	Latest      string
	// What the last check found (#9726): its result word (one of checkedResults) and the newest product release it saw (X.Y.Z). Empty: no check has recorded one.
	CheckResult  string
	Newest       string
	LastRollback *UpdateRollback
	// Checking: a check is running now (it holds the updater's check lock), whoever started it (#15770).
	Checking bool
}

// RestartAgent is one pty agent a relaunch would restart.
type RestartAgent struct {
	SessionID, Name, State string
	// AgentType is the agent's CLI (claude, codex, ...); After is what happens to it after the restart (afterRestart).
	AgentType, After string
}

// RelaunchAudit is one attempt, allowed or refused: no email or name, the hub user's pseudonym, ids and a count.
type RelaunchAudit struct {
	At                time.Time
	Installed, Staged string
	AgentIDs          []string
	By                string
	Epoch             string `json:"Epoch,omitempty"` // a server collaborator's epoch (By is then collab:<id>), task #29424
	// Source is who asked: "local" (the person at this computer), "hub" (the Hub's owner) or "auto" (Coral itself, once idle, #11170): the history no longer calls an automatic install a Hub relaunch.
	Source string
	Code   string // the refusal code, or "started"
}

// RelaunchUpdater is what the relaunch routes need from the updater (the updater implements it; tests stub it). It owns state.json:
// the routes read it through Record and ask it to change it.
type RelaunchUpdater interface {
	Record(ctx context.Context) (UpdaterRecord, error)
	// Apply starts the fixed "apply" for a hub relaunch by the pseudonym by, and records hub_relaunched. The updater re-verifies.
	Apply(ctx context.Context, by string) (operation string, err error)
	// Audit appends an attempt to the history (capped at 50 there).
	Audit(ctx context.Context, a RelaunchAudit) error
	// Check runs one check ("coral-update check": find the newest promoted release, verify it, stage it) and waits for it. The result is the updater's own word for how it ended
	// ("" when it could not say); an error is a check that could not run at all. It never installs.
	Check(ctx context.Context) (result string, err error)
}

// UpdateRelaunchHandler serves the two routes.
type UpdateRelaunchHandler struct {
	nonceRead func([]byte) (int, error) // the source of a token's nonce: crypto/rand when nil; a test sets it (#12094)
	// Enabled is the off flag: false answers both routes 404.
	Enabled func() bool
	Updater RelaunchUpdater
	// Settings reads the settings store (the mode cap, the switch, the Operator opt-out) on every request.
	Settings func(ctx context.Context) (map[string]string, error)
	// OwnerUser is the owner's hub-user label recorded at enrolment; "" when none was.
	OwnerUser func(ctx context.Context) (string, error)
	// OwnerRecord is what the machine is enrolled as (#7061): the kind and, for a team's machine, the organisation. Nil: personal.
	OwnerRecord func(ctx context.Context) (kind, org string, err error)
	// Agents lists the pty agents a relaunch would restart.
	Agents func(ctx context.Context) ([]RestartAgent, error)
	// CanRestart says whether Coral can be started again once it has ended (the server's own record of how it was started, or a service manager that restarts it);
	// nil is yes. A relaunch is not offered, and the route answers 409, while it says no (#5419).
	CanRestart func() bool
	// Activity writes a row of the Operator's record (board.Store.RecordActivity): Coral Hub's owner had this computer check for an update, or relaunch into one (#13340). Nil: no row (a test, or a server with no board store). A
	// row that cannot be written is logged and never stops the request: the record does not block an update.
	Activity func(ctx context.Context, m board.ActivityMeta, action, kind, item, version, team string) error
	// Notify shows the person at this computer a notice on the dashboard (a Notification): told of every check or relaunch a server collaborator starts (task #29424). Nil: no notice (a test, or a server with no
	// notice store).
	Notify func(Notification)
	// Dir is <data dir>/updates.
	Dir string
	Now func() time.Time
	// Feeds names the release feeds the channel facts (approved, past_approved, waiting) are read from; nil adds the channel only and asks nothing
	// (#5557). The server sets releaseFeeds; a test that does not mean to reach a feed leaves it nil, so it never reaches GitHub.
	Feeds func() updatecheck.Feeds

	// Idle says why the install-when-idle rule must wait (an agent working), "" when none; InFlight is whether Coral is typing into an agent; LastPerson is when a person last typed to one
	// (#11170). Nil: nothing says Coral is busy. AutoTimes: the rule's timings, nil for the defaults.
	Idle       func(ctx context.Context) string
	InFlight   func() bool
	LastPerson func() time.Time
	// Work says why a running scheduled job or workflow run keeps the rule waiting (they end when Coral restarts), "" when none runs.
	Work      func() string
	AutoTimes *autoInstallTimes
	auto      autoInstallState

	// SetSetting writes a setting (the update_auto switch's own route uses it).
	SetSetting func(ctx context.Context, key, value string) error

	// checking is true while a check runs (a person's "Check now" and the background job share it: one at a time); lastManual is when a person's check was last started.
	checking   atomic.Bool
	checkMu    sync.Mutex
	lastManual time.Time
	// checkTimes are the background job's timing (the defaults unless a test says otherwise).
	checkTimes checkTimes

	mu            sync.Mutex
	noLabelLogged sync.Once
	// keyMu makes the first creation of the acknowledgement key one creation: two first requests at once (the status takes no other lock)
	// would each make a key and the later rename would leave tokens made with the first unverifiable (#5290).
	keyMu sync.Mutex
	// startedVersion and startedAt are this process's own memory of the last relaunch it asked the updater to start: the once-per-version
	// and spacing rules hold even when the updater's record has not caught up yet (#5290).
	startedVersion string
	startedAt      time.Time
}

func (h *UpdateRelaunchHandler) now() time.Time {
	if h.Now != nil {
		return h.Now()
	}
	return time.Now()
}

func (h *UpdateRelaunchHandler) on() bool {
	return h.Enabled != nil && h.Enabled() && h.Updater != nil
}

// localOn is whether this computer's own update routes are on: the status the dashboard reads, Check now, the automatic switch, the person's own relaunch and (in system_update_install.go)
// Install update. They are on in every build once the updater is there (#7343): the person at this computer is never behind the Hub's feature. on() above is the Hub's relaunch feature
// alone (updateRelaunchFeature): POST /api/system/update/relaunch and what a request through Coral Hub is told. The job that checks by itself is local too (#7343).
func (h *UpdateRelaunchHandler) localOn() bool { return h.Updater != nil }

// identify runs the stamp and owner checks (identifyOwner with this handler's own label source).
func (h *UpdateRelaunchHandler) identify(r *http.Request) callerIdentity {
	return ownerIdentityWith(r, h.OwnerUser, h.OwnerRecord, &h.noLabelLogged)
}

// relinkNeeded: the request carries a stamped owner marker for a personal machine, but this computer was linked to Coral Hub before it recorded its owner label, so the routes that need the label (the relaunch and the
// Hub's check) refuse even the owner until the computer is linked again. A distinct answer (#13258, Security's INFO): the Hub user is told what to do, not that they are not the owner.
func (h *UpdateRelaunchHandler) relinkNeeded(r *http.Request) bool {
	id := stampedOwnerOf(r, h.OwnerUser, h.OwnerRecord, &h.noLabelLogged) // the stamp checks live in hub_owner.go only (TestTheOwnerDecisionHasOneImplementation)
	return id.Owner && !id.Team && routeNeedsOwnerLabel(r) && !ownerLabelRecordedWith(r, h.OwnerUser)
}

const (
	codeRelinkNeeded = "relink_needed"
	textRelinkNeeded = "this computer was linked to Coral Hub before it recorded its owner: link this computer to Coral Hub again to update it from there"
)

// gate is the status of the checks that don't depend on the update's state, as the reason the relaunch is unavailable ("" = pass).
func (h *UpdateRelaunchHandler) gate(ctx context.Context, id callerIdentity) (reason string, code string) {
	if id.Local {
		return "", "" // the owner at this computer: the Hub's mode cap, Operator opt-out and switch are about what Coral Hub may do, not about the person here
	}
	if !id.Owner {
		return reasonOwnerOnly, "owner_only"
	}
	s, err := h.Settings(ctx)
	if err != nil {
		return reasonSwitchOff, "hub_relaunch_off" // fail closed
	}
	if HubOperatorDisabled(s) {
		return reasonSwitchOff, "hub_relaunch_off"
	}
	if mode, ok := tunnel.ParseMode(setreg.Raw(s, MaxModeSetting)); !ok || mode < tunnel.TierLaunch {
		return reasonMaxMode, "max_mode"
	}
	if !HubRelaunchAllowed(s) {
		return reasonSwitchOff, "hub_relaunch_off"
	}
	return "", ""
}

// -- state files --

func (h *UpdateRelaunchHandler) ensureDir() error { return updatesDir{h.Dir}.ensure() }

// readPrivate reads a state file that must be a plain file only this user can read. A missing file is (nil, ErrNotExist).
func (h *UpdateRelaunchHandler) readPrivate(name string, max int64) ([]byte, error) {
	return updatesDir{h.Dir}.read(name, max)
}

// writePrivate replaces a state file atomically: a temp file made 0600, written, synced, renamed.
func (h *UpdateRelaunchHandler) writePrivate(name string, data []byte) error {
	return updatesDir{h.Dir}.write(name, data)
}

// ackKey is the per-install HMAC key (32 random bytes, created on first use). An unreadable or odd key is an error, never a new key:
// replacing it would let a swapped file mint tokens.
func (h *UpdateRelaunchHandler) ackKey() ([]byte, error) {
	h.keyMu.Lock()
	defer h.keyMu.Unlock()
	if err := h.ensureDir(); err != nil {
		return nil, err
	}
	b, err := h.readPrivate(ackKeyFile, 256)
	if errors.Is(err, os.ErrNotExist) {
		k := make([]byte, 32)
		if _, err := rand.Read(k); err != nil {
			return nil, err
		}
		if err := h.writePrivate(ackKeyFile, []byte(hex.EncodeToString(k))); err != nil {
			return nil, err
		}
		return k, nil
	}
	if err != nil {
		return nil, err
	}
	k, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(k) != 32 {
		return nil, errors.New("the acknowledgement key is damaged")
	}
	return k, nil
}

// usedAck is a token that was used: until it would have expired.
type usedAck struct {
	Exp       int64  `json:"exp"`
	TokenHash string `json:"token"`
	Operation string `json:"operation"`
}

func (h *UpdateRelaunchHandler) readUsed() (map[string]usedAck, error) {
	b, err := h.readPrivate(ackUsedFile, 1<<20)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]usedAck{}, nil
	}
	if err != nil {
		return nil, err
	}
	m := map[string]usedAck{}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, errors.New("the used-token record is damaged")
	}
	return m, nil
}

func (h *UpdateRelaunchHandler) writeUsed(m map[string]usedAck) error {
	now := h.now().Unix()
	for k, v := range m {
		if v.Exp < now {
			delete(m, k)
		}
	}
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return h.writePrivate(ackUsedFile, b)
}

// -- the bound token --

// ackDigest is what the token is bound to besides who asked: the staged version, the pty agents (id and state, sorted) and whether
// tmux agents restart too.
func ackDigest(version string, agents []RestartAgent, tmux bool) string {
	rows := make([]string, 0, len(agents))
	for _, a := range agents {
		rows = append(rows, a.SessionID+"="+a.State)
	}
	sort.Strings(rows)
	sum := sha256.Sum256([]byte(version + "\n" + strings.Join(rows, "\n") + "\n" + strconv.FormatBool(tmux)))
	return hex.EncodeToString(sum[:])
}

type ackPayload struct {
	Nonce  string `json:"n"`
	Exp    int64  `json:"e"`
	Digest string `json:"d"`
}

// ackMAC covers the payload and the identity the token was issued to: the owner marker and the label are inside it. A server collaborator's token (task #29424) is bound to their id and epoch instead, under
// its own role word, so it is no good for the owner, for another collaborator, or for the same collaborator at another epoch (a revoked or re-invited person). The owner's bytes are unchanged.
func ackMAC(key []byte, p ackPayload, id callerIdentity) []byte {
	m := hmac.New(sha256.New, key)
	if id.Collab {
		fmt.Fprintf(m, "coral-relaunch-ack-1\nrole=collab\nuser=%s\nepoch=%s\nlabel=%s\nnonce=%s\nexp=%d\ndigest=%s", id.HubUserID, id.CollabEpoch, id.Pseudo, p.Nonce, p.Exp, p.Digest)
		return m.Sum(nil)
	}
	fmt.Fprintf(m, "coral-relaunch-ack-1\nrole=owner\nuser=%s\nnonce=%s\nexp=%d\ndigest=%s", id.Pseudo, p.Nonce, p.Exp, p.Digest)
	return m.Sum(nil)
}

func (h *UpdateRelaunchHandler) issue(key []byte, id callerIdentity, digest string) (string, error) {
	n := make([]byte, 16)
	read := rand.Read
	if h.nonceRead != nil { // a test pins the nonce so a token is the same every run (#12094)
		read = h.nonceRead
	}
	if _, err := read(n); err != nil {
		return "", err
	}
	p := ackPayload{Nonce: hex.EncodeToString(n), Exp: h.now().Add(ackTTL).Unix(), Digest: digest}
	pj, _ := json.Marshal(p)
	return base64.RawURLEncoding.EncodeToString(pj) + "." + base64.RawURLEncoding.EncodeToString(ackMAC(key, p, id)), nil
}

// parseAck verifies the token's MAC for the identity; it says nothing about the digest or the expiry.
func parseAck(key []byte, id callerIdentity, tok string) (ackPayload, bool) {
	var p ackPayload
	pb, mb, ok := strings.Cut(tok, ".")
	if !ok || len(tok) > 512 {
		return p, false
	}
	pj, err1 := base64.RawURLEncoding.DecodeString(pb)
	mac, err2 := base64.RawURLEncoding.DecodeString(mb)
	if err1 != nil || err2 != nil || json.Unmarshal(pj, &p) != nil || p.Nonce == "" || len(p.Nonce) > 64 {
		return p, false
	}
	return p, hmac.Equal(mac, ackMAC(key, p, id))
}

// -- the view --

func cleanName(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == 0x2028 || r == 0x2029 {
			return -1
		}
		return r
	}, s)
	if r := []rune(s); len(r) > maxAgentNameRunes {
		s = string(r[:maxAgentNameRunes])
	}
	return s
}

func cleanState(s string) string {
	switch s {
	case "working", "idle", "waiting":
		return s
	}
	return "working"
}

// printable keeps display text of at most max runes with no control or format characters.
func printable(s string, max int) string {
	return func() string {
		out := strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
				return -1
			}
			return r
		}, s)
		if r := []rune(out); len(r) > max {
			out = string(r[:max])
		}
		return out
	}()
}

// relaunchView is the status with the reason a relaunch is unavailable ("" when it is available), computed in the order of the checks.
type relaunchView struct {
	reason  string
	code    string // the refusal code of the POST for the same reason
	rec     UpdaterRecord
	agents  []RestartAgent
	wakeCap int // auto_wake_cap: the dialog names it for agents that "asks"
	digest  string
	version string // the staged version when it has the pattern
	// hubAllowed is whether the Hub's owner may relaunch this Coral by the settings alone (the cap, the Operator opt-out, the switch): the same whoever asks, so the person here sees it too.
	hubAllowed bool
}

func (h *UpdateRelaunchHandler) view(ctx context.Context, id callerIdentity) (relaunchView, error) {
	var v relaunchView
	rec, err := h.Updater.Record(ctx)
	if err != nil {
		return v, err
	}
	v.rec = rec
	if rec.Staged != nil && updateVersionRe.MatchString(rec.Staged.Version) {
		v.version = rec.Staged.Version
	}
	if h.Agents != nil {
		got, err := h.Agents(ctx)
		if err != nil {
			return v, err
		}
		// A copy: afterRestart sets After on each row, and two status requests at once must not write the same rows (a provider may return storage it keeps: a DATA RACE under -race, #14280).
		v.agents = append([]RestartAgent(nil), got...)
		var settings map[string]string
		if h.Settings != nil {
			settings, _ = h.Settings(ctx) // unreadable settings: their defaults, as auto_wake reads them
		}
		afterRestart(v.agents, len(v.agents), settings)
		v.wakeCap = autoWakeCap(settings)
		if len(v.agents) > maxRestartRows {
			v.agents = v.agents[:maxRestartRows]
		}
	}
	v.digest = ackDigest(v.version, v.agents, rec.TmuxAgentsRestart)
	hubReason, _ := h.gate(ctx, callerIdentity{Owner: true})
	v.hubAllowed = hubReason == ""
	switch reason, code := h.gate(ctx, id); {
	case reason != "":
		v.reason, v.code = reason, code
	case relaunchNeedsLocalApproval:
		v.reason, v.code = reasonLocalApproval, reasonLocalApproval
	case rec.State == updApplying:
		v.reason, v.code = reasonApplying, reasonBusy
	case !rec.Supported:
		v.reason, v.code = reasonUnsupported, reasonNothing
	case h.CanRestart != nil && !h.CanRestart():
		v.reason, v.code = reasonNoRunRecord, reasonNoRunRecord
	case rec.Staged == nil || v.version == "":
		v.reason, v.code = reasonNothing, reasonNothing
	case !rec.Staged.Verified:
		v.reason, v.code = reasonNotVerified, reasonNotVerified
	case rec.HubRelaunched == v.version:
		v.reason, v.code = reasonAlready, reasonAlready
	case !rec.LastHubRelaunch.IsZero() && h.now().Sub(rec.LastHubRelaunch) < relaunchSpacing:
		v.reason, v.code = reasonTooSoon, reasonTooSoon
	}
	return v, nil
}

func (h *UpdateRelaunchHandler) relaunchJSON(key []byte, id callerIdentity, v relaunchView) (map[string]any, error) {
	restarts := make([]map[string]any, 0, len(v.agents))
	for _, a := range v.agents {
		row := map[string]any{"session_id": printable(a.SessionID, 64), "name": cleanName(a.Name), "state": cleanState(a.State)}
		if a.After != "" {
			row["after"] = a.After
		}
		// resumes is the older dashboard's field: true reads "starts again afterwards", false "starts a new conversation", so it is sent only when one of those is so
		switch a.After {
		case afterWakes:
			row["resumes"] = true
		case afterNewConv, afterNewTerminal:
			row["resumes"] = false
		}
		restarts = append(restarts, row)
	}
	out := map[string]any{
		"available": v.reason == "", "reason": v.reason, "hub_allowed": v.hubAllowed,
		"restarts": restarts, "tmux_agents_restart": v.rec.TmuxAgentsRestart,
	}
	if v.wakeCap > 0 {
		out["wake_cap"] = v.wakeCap
	}
	if v.reason == "" {
		tok, err := h.issue(key, id, v.digest)
		if err != nil {
			return nil, err
		}
		out["ack"], out["ack_expires_in"] = tok, int(ackTTL/time.Second)
	}
	return out, nil
}

func (h *UpdateRelaunchHandler) statusJSON(id callerIdentity, v relaunchView, key []byte) (map[string]any, error) {
	rec := v.rec
	state := rec.State
	switch state {
	case updNone, updStaged, updApplying, updFailed:
	default:
		state = updFailed
	}
	out := map[string]any{"enabled": rec.Enabled}
	if installedVersionRe.MatchString(rec.Installed) {
		out["installed"] = rec.Installed
	} else {
		out["installed"] = nil
		state = updFailed
	}
	if rec.Staged != nil {
		if v.version != "" {
			days := int(h.now().Sub(rec.Staged.StagedAt).Hours() / 24)
			if days < 0 {
				days = 0
			}
			staged := map[string]any{"version": v.version, "staged_at": rec.Staged.StagedAt.UTC().Format(time.RFC3339), "days_ready": days, "verified": rec.Staged.Verified}
			if rec.Staged.Verified && sourceRe.MatchString(rec.Staged.Source) {
				staged["source"] = rec.Staged.Source // text for the dialog; the page builds any link from its own constant
			}
			out["staged"] = staged
		} else {
			state = updFailed
		}
	}
	out["state"] = state
	if rec.Staged != nil && v.version != "" {
		out["trust"] = map[string]any{
			"issuer": printable(rec.Trust.Issuer, 200), "signer": printable(rec.Trust.Signer, 300),
			"manifest_sequence": rec.Trust.ManifestSequence,
			"promoted_at":       rec.Trust.PromotedAt.UTC().Format(time.RFC3339), "expires_at": rec.Trust.ExpireAt.UTC().Format(time.RFC3339),
		}
	}
	rj, err := h.relaunchJSON(key, id, v)
	if err != nil {
		return nil, err
	}
	out["relaunch"] = rj
	if lr := rec.LastResult; lr != nil && (hubByRe.MatchString(lr.By) || collabBy(lr.By)) && updateVersionRe.MatchString(lr.From) && updateVersionRe.MatchString(lr.To) &&
		(lr.Result == resultRelaunched || lr.Result == resultRefused || lr.Result == resultRolledBack) {
		by := lr.By
		if collabBy(by) {
			by = "collaborator" // a fixed wire value: the collaborator's id stays on this computer's audit and Activity (task #29494)
		}
		out["last_result"] = map[string]any{"at": lr.At.UTC().Format(time.RFC3339), "from": lr.From, "to": lr.To, "result": lr.Result, "by": by}
	}
	h.addUpdateFacts(out, rec)
	return out, nil
}

// addUpdateFacts adds the fields the screens and the docs need beyond the design's (#5388), each only when known and only in its fixed vocabulary:
// no free text, path or URL from the updater's record reaches the reply.
func (h *UpdateRelaunchHandler) addUpdateFacts(out map[string]any, rec UpdaterRecord) {
	if rec.Checking || h.checking.Load() {
		out["checking"] = true // a check is running (this server's own, or the updater's lock held by another); the page says so and does not offer a second one (#15770)
	}
	if !rec.CheckedAt.IsZero() {
		out["checked_at"] = rec.CheckedAt.UTC().Format(time.RFC3339)
	}
	if installKinds[rec.InstallKind] {
		out["install_kind"] = rec.InstallKind
		if rec.InstallKind == installHomebrew {
			out["upgrade_command"] = upgradeCommandHomebrew
		}
	}
	if checkedResults[rec.CheckResult] {
		out["checked_result"] = rec.CheckResult // the last check's own word (closed set); what it found, not a guess from the dashboard's own request to GitHub (#9726)
		if updateVersionRe.MatchString(rec.Newest) {
			out["newest"] = rec.Newest
		}
	}
	if rec.Staged == nil && notReadyReasons[rec.NotReady] {
		out["not_ready_reason"] = rec.NotReady
		if updateVersionRe.MatchString(rec.Latest) {
			out["latest"] = rec.Latest
		}
	}
	if rb := rec.LastRollback; rb != nil && !rb.At.IsZero() && updateVersionRe.MatchString(rb.From) && updateVersionRe.MatchString(rb.To) {
		reason := rollbackOtherTag
		if rollbackReasons[rb.Reason] {
			reason = rb.Reason
		}
		lr := map[string]any{"at": rb.At.UTC().Format(time.RFC3339), "from": rb.From, "to": rb.To, "reason": reason}
		if rb.RestartFailed {
			lr["restart_failed"] = true // present only when true: Coral was stopped by an update that could not start it again
		}
		out["last_rollback"] = lr
	}
}

// Status: GET /api/system/update.
func (h *UpdateRelaunchHandler) Status(w http.ResponseWriter, r *http.Request) {
	// This computer's own dashboard is answered in every build; a request through Coral Hub only while the Hub's relaunch feature is on (#7343)
	if (viaTunnel(r) && !h.on()) || !h.localOn() {
		errNotFound(w, "not found")
		return
	}
	id := h.identify(r)
	if !viaTunnel(r) {
		id = localIdentity // the local dashboard gets the acknowledgement for its own relaunch (RelaunchLocal)
	}
	v, err := h.view(r.Context(), id)
	if err != nil {
		slog.Warn("[update] status unavailable", "error", err)
		errInternalServer(w, "update status is unavailable")
		return
	}
	var key []byte
	if v.reason == "" { // a token only for a request that may use it
		if key, err = h.ackKey(); err != nil {
			slog.Warn("[update] acknowledgement key unavailable", "error", err)
			errInternalServer(w, "update status is unavailable")
			return
		}
	}
	out, err := h.statusJSON(id, v, key)
	if err != nil {
		errInternalServer(w, "update status is unavailable")
		return
	}
	h.addChannelFacts(r, out)
	if viaTunnel(r) {
		out["hub_state"] = h.hubState(v, out["state"])
	}
	// What the page may promise (#7343): the Hub's relaunch exists only while the Hub's feature is on
	out["relaunch_available"] = h.on()
	if relaunchNeedsLocalApproval && !viaTunnel(r) {
		out["local_install"] = true // #7338: this computer's own dashboard may install (POST /api/system/update/install); a request through Coral Hub is never told so
	}
	if !viaTunnel(r) { // the local dashboard's "install when idle" facts (#11170); the Hub's shape is unchanged
		out["auto_install"] = h.AutoInstallFactsNow(r.Context())
	}
	if !viaTunnel(r) { // the local dashboard's "check automatically" switch; the Hub's shape is unchanged
		if settings, err := h.Settings(r.Context()); err == nil {
			out["auto"] = UpdateAutoOn(settings)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// The closed set of words coral-hub's Computers page reads for a computer's update (#13258): nothing else, no path and no updater text. staged is told with the staged version and its verified flag (the existing
// staged object); the switch words come first, so a computer that does not let the Hub update it says so whatever else is true.
const (
	hubStateRelaunchOff = "hub_relaunch_off"
	hubStateChecking    = "checking"
	hubStateFailed      = "failed"
	hubStateStaged      = "staged"
	hubStateNotChecked  = "not_checked"
	hubStateUpToDate    = "up_to_date"
)

func (h *UpdateRelaunchHandler) hubState(v relaunchView, state any) string {
	switch {
	case !v.hubAllowed:
		return hubStateRelaunchOff
	case h.checking.Load():
		return hubStateChecking
	case state == updFailed:
		return hubStateFailed
	case v.version != "":
		return hubStateStaged
	case v.rec.CheckedAt.IsZero():
		return hubStateNotChecked
	default:
		return hubStateUpToDate
	}
}

// -- the relaunch --

func (h *UpdateRelaunchHandler) refuse(w http.ResponseWriter, r *http.Request, id callerIdentity, v *relaunchView, status int, code, msg string, extra map[string]any) {
	body := map[string]any{"code": code, "error": msg}
	for k, e := range extra {
		body[k] = e
	}
	h.audit(r.Context(), id, v, code)
	writeJSON(w, status, body)
}

func (h *UpdateRelaunchHandler) audit(ctx context.Context, id callerIdentity, v *relaunchView, code string) {
	h.auditAs(ctx, id, v, code, relaunchSource(id.Pseudo))
	h.noteCollab(id, code)
	switch code { // the two things the Hub did that the Operator may want to find in their record (#13340); a refusal is in the update audit above, not here
	case "check_started":
		h.hubActivity(ctx, id, board.ActHubUpdateCheck, "", "")
	case "started":
		version, from := "", ""
		if v != nil {
			version, from = v.version, v.rec.Installed
		}
		h.hubActivity(ctx, id, board.ActHubUpdateRelaunch, version, from)
	}
}

// noteCollab tells the person at this computer, on the dashboard, that a server collaborator started a check or a relaunch (task #29424, Security): a person the owner invited changed what this computer
// runs, and the owner is never left to find that in a log. Only the two accepted actions, once each; a refusal is in the audit. Nothing is said for the owner or for the person here.
func (h *UpdateRelaunchHandler) noteCollab(id callerIdentity, code string) {
	if !id.Collab || h.Notify == nil {
		return
	}
	var what string
	switch code {
	case "check_started":
		what = "asked this computer to check for an update"
	case "started":
		what = "started an update on this computer: Coral restarts"
	default:
		return
	}
	h.Notify(Notification{Title: "An invited collaborator updated this computer", Message: activityActor(id) + " (" + printable(id.Pseudo, 64) + ") " + what + ".", Level: "warning"})
}

// hubActivity writes the row for something Coral Hub's owner had this computer do: by the Hub user (the record's opaque "hub:" label), source "hub", the update as the item and the staged version. Only a request
// that came through the Hub is Coral Hub's: this computer's own person and Coral's own idle install are not.
func (h *UpdateRelaunchHandler) hubActivity(ctx context.Context, id callerIdentity, action, version, installed string) {
	if h.Activity == nil || relaunchSource(id.Pseudo) != "hub" {
		return
	}
	note := ""
	if installedVersionRe.MatchString(installed) && updateVersionRe.MatchString(version) { // only a version the status reply would also show (Security's INFO a on #13340): anything else is no note
		note = "from " + installed
	}
	if !updateVersionRe.MatchString(version) {
		version = "" // and the same for the version column
	}
	if id.Collab {
		if note != "" {
			note += ", "
		}
		note += "by an invited collaborator, epoch " + id.CollabEpoch
	}
	m := board.ActivityMeta{Actor: activityActor(id), Source: "hub", Title: "Coral update", Note: note}
	if err := h.Activity(context.WithoutCancel(ctx), m, action, "update", "coral", version, ""); err != nil {
		slog.Warn("[update] could not record the Hub's update action in the Operator's record", "action", action, "error", err)
	}
}

// relaunchSource is the source word for whoever asked: the Hub's owner is a pseudonym, the person here is "local", Coral's own idle install is "auto".
func relaunchSource(by string) string {
	switch by {
	case "local", "auto":
		return by
	}
	return "hub"
}

func (h *UpdateRelaunchHandler) auditAs(ctx context.Context, id callerIdentity, v *relaunchView, code, source string) {
	a := RelaunchAudit{At: h.now().UTC(), By: id.Pseudo, Source: source, Code: code}
	if id.Collab {
		a.By, a.Epoch = activityActor(id), id.CollabEpoch // task #29424: the audit names the collaborator and their epoch, never the owner's label
	}
	if v != nil {
		a.Installed = v.rec.Installed
		a.Staged = v.version
		for _, ag := range v.agents {
			a.AgentIDs = append(a.AgentIDs, ag.SessionID)
		}
	}
	slog.Info("[update] hub relaunch attempt", "result", code, "user", a.By, "epoch", a.Epoch, "installed", a.Installed, "staged", a.Staged, "agents", len(a.AgentIDs))
	if err := h.Updater.Audit(ctx, a); err != nil {
		slog.Warn("[update] could not record the attempt", "error", err)
	}
}

// The field is called "ack", not "ack_token": the redactors (the hub's, and the base one for some values) take any value under a
// key named for a token as a secret and replace it, which would send the hub "[redacted token]" and make every relaunch stale (#5290).
type relaunchBody struct {
	AckToken string `json:"ack"`
}

// readRelaunchBody is the strict body: one object of exactly ack, at most 1 KB.
func readRelaunchBody(w http.ResponseWriter, r *http.Request) (string, bool) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, relaunchBodyMax))
	if err != nil || len(bytes.TrimSpace(b)) == 0 {
		return "", false
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var body relaunchBody
	if err := dec.Decode(&body); err != nil || dec.More() {
		return "", false
	}
	if _, err := dec.Token(); err != io.EOF || body.AckToken == "" {
		return "", false
	}
	return body.AckToken, true
}

// Relaunch: POST /api/system/update/relaunch.
func (h *UpdateRelaunchHandler) Relaunch(w http.ResponseWriter, r *http.Request) {
	if !h.on() {
		errNotFound(w, "not found")
		return
	}
	// 1 and 2: the stamp is authentic and the caller is the owner. (A local caller is not: the local control relaunches locally.)
	id := h.identify(r)
	if !id.Owner {
		if h.relinkNeeded(r) {
			h.refuse(w, r, id, nil, http.StatusForbidden, codeRelinkNeeded, textRelinkNeeded, nil)
			return
		}
		h.refuse(w, r, id, nil, http.StatusForbidden, "owner_only", "only the account this computer is linked to can relaunch it from Coral Hub", nil)
		return
	}
	// 3 and 4, read now: the cap, the Operator opt-out and the switch.
	if reason, code := h.gate(r.Context(), id); reason != "" {
		h.refuse(w, r, id, nil, http.StatusForbidden, code, "this computer does not allow Coral Hub to relaunch it for an update", nil)
		return
	}
	// Windows: the install asks the person at this computer (UAC); a relaunch from Coral Hub is refused before anything is read or started (#166).
	if relaunchNeedsLocalApproval {
		h.refuse(w, r, id, nil, http.StatusConflict, reasonLocalApproval, "installing an update on Windows needs someone at this computer to approve it: use Install update in Settings there", nil)
		return
	}
	h.relaunch(w, r, id)
}

// localIdentity is the owner at this computer's own dashboard or command line.
var localIdentity = callerIdentity{Owner: true, Pseudo: "local", Local: true}

// RelaunchLocal: POST /api/system/update/relaunch-local. The same relaunch for the person at this computer, with the same acknowledgement token (issued by the local GET
// /api/system/update, bound to "local" so it is no good on the Hub's route and a Hub token is no good here). Local only: through Coral Hub it is refused, and an agent's token is
// refused before it gets here.
func (h *UpdateRelaunchHandler) RelaunchLocal(w http.ResponseWriter, r *http.Request) {
	if !h.localOn() { // the person at this computer is not behind the Hub's feature (#7343)
		errNotFound(w, "not found")
		return
	}
	if relaunchNeedsLocalApproval { // Windows installs through its own local route (POST /api/system/update/install, #166)
		errNotFound(w, "not found")
		return
	}
	if !h.localOnly(w, r) {
		return
	}
	// The yes is a person's: an agent's session token (or anything that is not the dashboard or the signed command line) never installs, whatever else the request carries (#6290).
	if !humanInputCaller(r) {
		writeError(w, http.StatusForbidden, "operator_only", "only the Operator can install an update")
		return
	}
	h.relaunch(w, r, localIdentity)
}

// relaunch is the rest of a relaunch once the caller is known and, for the Hub, has passed the owner and gate checks.
func (h *UpdateRelaunchHandler) relaunch(w http.ResponseWriter, r *http.Request, id callerIdentity) {
	// 5: the strict body.
	tok, ok := readRelaunchBody(w, r)
	if !ok {
		h.audit(r.Context(), id, nil, "bad_request")
		errBadRequest(w, `the body is exactly {"ack": "<token from the update status>"}`)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	key, err := h.ackKey()
	if err != nil {
		slog.Warn("[update] acknowledgement key unavailable", "error", err)
		errInternalServer(w, "the relaunch is unavailable")
		return
	}
	used, err := h.readUsed()
	if err != nil {
		slog.Warn("[update] used-token record unavailable", "error", err)
		errInternalServer(w, "the relaunch is unavailable")
		return
	}
	tokHash := sha256.Sum256([]byte(tok))
	p, macOK := parseAck(key, id, tok)
	// A token that was used and is sent again (a retry, a double click, a hub that did not see the reply) starts nothing.
	if macOK {
		if u, seen := used[p.Nonce]; seen && u.TokenHash == hex.EncodeToString(tokHash[:]) && u.Exp >= h.now().Unix() {
			h.audit(r.Context(), id, nil, "repeat")
			writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "operation": u.Operation})
			return
		}
	}
	v, err := h.view(r.Context(), id)
	if err != nil {
		slog.Warn("[update] status unavailable", "error", err)
		errInternalServer(w, "the relaunch is unavailable")
		return
	}
	// 6 to 8, in the status' own order; the token is the last of them that needs the list.
	switch v.reason {
	case "":
	case reasonApplying:
		h.refuse(w, r, id, &v, http.StatusConflict, reasonBusy, "an update is being applied", nil)
		return
	case reasonTooSoon:
		// A per-action limit: marked, so the dashboard does not take it for an overloaded server.
		h.audit(r.Context(), id, &v, reasonTooSoon)
		wait := int((relaunchSpacing - h.now().Sub(v.rec.LastHubRelaunch)) / time.Second)
		httputil.WriteActionLimit(w, max(wait, 1), reasonTooSoon, "a relaunch was started a moment ago")
		return
	default:
		h.refuse(w, r, id, &v, http.StatusConflict, v.code, "there is no verified update this computer can relaunch into", nil)
		return
	}
	// 7: the token verifies, is unexpired, unused, and matches what the machine sees now.
	_, spent := used[p.Nonce]
	if !macOK || spent || p.Exp < h.now().Unix() || p.Digest != v.digest {
		fresh, err := h.relaunchJSON(key, id, v)
		if err != nil {
			errInternalServer(w, "the relaunch is unavailable")
			return
		}
		h.refuse(w, r, id, &v, http.StatusConflict, "stale_ack", "what a relaunch would restart changed: check the list and confirm again", map[string]any{"relaunch": fresh})
		return
	}
	// An attempt this process started that has since ended without an update (the updater recorded a result for it and nothing is running) is over: its version may be tried again,
	// after the spacing below.
	if h.startedVersion != "" && v.rec.State != updApplying && v.rec.LastResult != nil && v.rec.LastResult.At.After(h.startedAt) {
		h.startedVersion = ""
	}
	// The same two rules as the status', from this process's own memory: whatever the updater's record says, a version already started
	// is not started twice and a second start inside the spacing is refused.
	if h.startedVersion != "" && h.startedVersion == v.version {
		h.refuse(w, r, id, &v, http.StatusConflict, reasonAlready, "a relaunch into this version was already started", nil)
		return
	}
	if !h.startedAt.IsZero() && h.now().Sub(h.startedAt) < relaunchSpacing {
		h.audit(r.Context(), id, &v, reasonTooSoon)
		httputil.WriteActionLimit(w, max(int((relaunchSpacing-h.now().Sub(h.startedAt))/time.Second), 1), reasonTooSoon, "a relaunch was started a moment ago")
		return
	}
	op, err := h.Updater.Apply(r.Context(), id.Pseudo)
	if err != nil {
		slog.Warn("[update] the updater did not start", "error", err)
		h.audit(r.Context(), id, &v, "failed_to_start")
		errInternalServer(w, "the update could not be started")
		return
	}
	h.startedVersion, h.startedAt = v.version, h.now()
	used[p.Nonce] = usedAck{Exp: p.Exp, TokenHash: hex.EncodeToString(tokHash[:]), Operation: printable(op, 64)}
	if err := h.writeUsed(used); err != nil {
		// The updater already runs, and records that a hub relaunch started for this version (one per version).
		slog.Warn("[update] could not record the used token", "error", err)
	}
	h.audit(r.Context(), id, &v, "started")
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "operation": used[p.Nonce].Operation})
}

// collabBy reports whether by is what activityActor records for a server collaborator, collab:<their Hub user id> (hub-uid- and 32 lower-case hex digits). The status shows it as the fixed word
// "collaborator" and never the id (task #29494); anything else stays dropped.
func collabBy(by string) bool {
	id, ok := strings.CutPrefix(by, "collab:")
	return ok && tunnel.ValidHubUserID(id)
}
