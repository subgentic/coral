package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/safego"
)

// The check driver (#5280 step 3 B): POST /api/system/update/check (a person's "Check now"), PUT /api/system/update/settings {"auto": bool} (check automatically) and the background job
// that runs "coral-update check" on a schedule. A check finds the newest promoted release, verifies it and stages it; it never installs. Installing always needs a person's relaunch with its
// acknowledgement. Both routes are local only (never through Coral Hub, and an agent's token is refused), answer 404 while the feature is off, and the job does nothing then either.

const (
	// manualCheckSpacing is the least time between two checks a person starts.
	manualCheckSpacing = time.Minute
	// checkRunLimit is how long one check may run (coral-update's own cap).
	checkRunLimit = 30 * time.Minute
	// the job's schedule: the first check a few minutes after Coral starts, then every six hours with up to half an hour of jitter; failures double the wait up to a day.
	firstCheckAfter = 5 * time.Minute
	checkEvery      = 6 * time.Hour
	checkJitter     = 30 * time.Minute
	checkBackoffMax = 24 * time.Hour
	autoBodyMax     = 1 << 10
)

// checkTimes is the background job's timing and clock (a test replaces them).
type checkTimes struct {
	first, every, jitter, backoffMax time.Duration
	after                            func(time.Duration) <-chan time.Time
	jitterOf                         func(max time.Duration) time.Duration
}

func (t checkTimes) get() checkTimes {
	if t.first == 0 {
		t.first = firstCheckAfter
	}
	if t.every == 0 {
		t.every = checkEvery
	}
	if t.jitter == 0 {
		t.jitter = checkJitter
	}
	if t.backoffMax == 0 {
		t.backoffMax = checkBackoffMax
	}
	if t.after == nil {
		t.after = time.After
	}
	if t.jitterOf == nil {
		t.jitterOf = func(max time.Duration) time.Duration { return time.Duration(rand.Int64N(int64(max) + 1)) }
	}
	return t
}

// nextCheckWait is how long until the next background check: the interval, doubled for each failure in a row (at most a day), and the jitter.
func (t checkTimes) nextCheckWait(failures int) time.Duration {
	w := t.every
	for i := 0; i < failures && w < t.backoffMax; i++ {
		w *= 2
	}
	return min(w, t.backoffMax) + t.jitterOf(t.jitter)
}

// notCheckable says why a check would be pointless or refused now: the updater is off, or this install is one the updater does not update (Homebrew's cask, a package manager's folder).
func notCheckable(rec UpdaterRecord) string {
	switch {
	case !rec.Enabled:
		return reasonSwitchOff
	case !rec.Supported:
		return reasonUnsupported
	}
	return ""
}

func (h *UpdateRelaunchHandler) localOnly(w http.ResponseWriter, r *http.Request) bool {
	if viaTunnel(r) {
		writeError(w, http.StatusForbidden, "local_only", "this is for this computer's own dashboard and command line")
		return false
	}
	return true
}

// CheckNow: POST /api/system/update/check. Starts one check in the background (202), at most one at a time and one a minute.
func (h *UpdateRelaunchHandler) CheckNow(w http.ResponseWriter, r *http.Request) {
	if !h.localOn() {
		errNotFound(w, "not found")
		return
	}
	if !h.localOnly(w, r) {
		return
	}
	h.startCheck(w, r, nil, map[string]any{"ok": true})
}

// startCheck is the one place a check starts (a person's Check now and the Hub owner's check-hub): not checkable is a 409 with the reason, one a minute and one at a time, in the background; started runs once
// the check is accepted (the Hub's audit row); accepted is the 202 body.
func (h *UpdateRelaunchHandler) startCheck(w http.ResponseWriter, r *http.Request, started func(), accepted map[string]any) {
	rec, err := h.Updater.Record(r.Context())
	if err != nil {
		slog.Warn("[update] status unavailable for a check", "error", err)
		errInternalServer(w, "the update check is unavailable")
		return
	}
	if why := notCheckable(rec); why != "" {
		body := map[string]any{"code": why, "error": "this computer does not check for updates itself"}
		if rec.InstallKind != "" && installKinds[rec.InstallKind] {
			body["install_kind"] = rec.InstallKind
		}
		if rec.InstallKind == installHomebrew {
			body["upgrade_command"] = upgradeCommandHomebrew
		}
		writeJSON(w, http.StatusConflict, body)
		return
	}
	if rec.Checking { // another program's check holds the updater's lock (the background one, or the command line): a second would only find it busy
		writeErrorWith(w, http.StatusConflict, "a check is already running", map[string]any{"code": reasonBusy})
		return
	}
	h.checkMu.Lock()
	now := h.now()
	if wait := manualCheckSpacing - now.Sub(h.lastManual); !h.lastManual.IsZero() && wait > 0 {
		h.checkMu.Unlock()
		httputil.WriteActionLimit(w, int(wait/time.Second)+1, reasonTooSoon, "a check was started a moment ago")
		return
	}
	if !h.checking.CompareAndSwap(false, true) {
		h.checkMu.Unlock()
		writeErrorWith(w, http.StatusConflict, "a check is already running", map[string]any{"code": reasonBusy})
		return
	}
	h.lastManual = now
	h.checkMu.Unlock()
	if started != nil {
		started()
	}
	safego.Go("update check", func() {
		defer h.checking.Store(false)
		ctx, cancel := context.WithTimeout(context.Background(), checkRunLimit)
		defer cancel()
		if res, err := h.Updater.Check(ctx); err != nil {
			slog.Warn("[update] the check could not run", "error", err)
		} else {
			slog.Info("[update] check finished", "result", res)
		}
	})
	writeJSON(w, http.StatusAccepted, accepted)
}

// CheckHub: POST /api/system/update/check-hub (#13258). Coral Hub's owner asks this computer to check for an update now and stage it; it never installs (the relaunch, with its acknowledgement, is a separate step). It
// takes nothing: no body, no query (a version, a URL, a channel or anything else named is a 400), and what to fetch is decided by this computer's own updater from its fixed source and its signature pins. It is the
// relaunch's own gate: the stamped owner, the person's switch (hub_relaunch_updates, off until they turn it on), the cap and the Operator opt-out; with the switch off it does nothing. One a minute, one at a time, 202, in the
// background; each call is an audit row with the Hub user. The answer is a closed set of words: no path, no updater text.
func (h *UpdateRelaunchHandler) CheckHub(w http.ResponseWriter, r *http.Request) {
	if !h.on() {
		errNotFound(w, "not found")
		return
	}
	id := h.identify(r)
	if !id.Owner {
		if h.relinkNeeded(r) {
			h.refuse(w, r, id, nil, http.StatusForbidden, codeRelinkNeeded, textRelinkNeeded, nil)
			return
		}
		h.refuse(w, r, id, nil, http.StatusForbidden, "owner_only", "only the account this computer is linked to can ask it to check for an update from Coral Hub", nil)
		return
	}
	if reason, code := h.gate(r.Context(), id); reason != "" {
		h.refuse(w, r, id, nil, http.StatusForbidden, code, "this computer does not allow Coral Hub to check for or install updates", nil)
		return
	}
	if r.URL.RawQuery != "" || r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		h.refuse(w, r, id, nil, http.StatusBadRequest, "no_arguments", "this takes no arguments: Coral decides what to fetch", nil)
		return
	}
	h.startCheck(w, r, func() { h.audit(r.Context(), id, nil, "check_started") }, map[string]any{"ok": true, "state": "checking"})
}

// SetAuto: PUT /api/system/update/settings {"auto": bool}: whether Coral checks for updates (and keeps one staged) by itself. The one object, one field, at most 1 KB.
func (h *UpdateRelaunchHandler) SetAuto(w http.ResponseWriter, r *http.Request) {
	if !h.localOn() {
		errNotFound(w, "not found")
		return
	}
	if !systemSettingCaller(w, r, systemSettingNeed{JSON: true, Person: "only the Operator can change whether Coral checks for updates", TunnelCode: "local_only", TunnelText: "this is for this computer's own dashboard and command line"}) {
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, autoBodyMax))
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var body struct {
		Auto *bool `json:"auto"`
	}
	if err != nil || dec.Decode(&body) != nil || body.Auto == nil {
		errBadRequest(w, `the body is exactly {"auto": true or false}`)
		return
	}
	if _, err := dec.Token(); err != io.EOF {
		errBadRequest(w, `the body is exactly {"auto": true or false}`)
		return
	}
	if h.SetSetting == nil {
		errInternalServer(w, "Could not save the setting")
		return
	}
	if err := h.SetSetting(r.Context(), UpdateAutoSetting, strconv.FormatBool(*body.Auto)); err != nil {
		errInternalServer(w, "Could not save the setting")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"auto": *body.Auto})
}

// RunBackgroundChecks is the job: it returns at once without an updater (nothing runs), else waits for ctx and checks on the schedule, only when the owner has not turned automatic
// checks off, the updater is on and this install is one it updates. A failure doubles the wait (up to a day); a check that is already running (a person's) is not doubled.
func (h *UpdateRelaunchHandler) RunBackgroundChecks(ctx context.Context) { // on in every build with an updater (#7343, the Operator's decision for the auto-updater): the Hub's feature is not needed
	if !h.localOn() {
		return
	}
	t := h.checkTimes.get()
	wait, failures := t.first, 0
	for {
		if ctx.Err() != nil {
			return // checked first: a timer that is already due must not outvote the end
		}
		select {
		case <-ctx.Done():
			return
		case <-t.after(wait):
		}
		if ctx.Err() != nil {
			return
		}
		if h.backgroundCheck(ctx) {
			failures = 0
		} else {
			failures++
		}
		wait = t.nextCheckWait(failures)
	}
}

// backgroundCheck runs one scheduled check when it should; false only when a check ran and failed.
func (h *UpdateRelaunchHandler) backgroundCheck(ctx context.Context) bool {
	settings, err := h.Settings(ctx)
	if err != nil || !UpdateAutoOn(settings) {
		return true
	}
	rec, err := h.Updater.Record(ctx)
	if err != nil {
		return false
	}
	if notCheckable(rec) != "" {
		return true
	}
	if !h.checking.CompareAndSwap(false, true) {
		return true // a check is running already
	}
	defer h.checking.Store(false)
	cctx, cancel := context.WithTimeout(ctx, checkRunLimit)
	defer cancel()
	res, err := h.Updater.Check(cctx)
	if err != nil {
		slog.Warn("[update] the scheduled check could not run", "error", err)
		return false
	}
	slog.Info("[update] scheduled check finished", "result", res)
	return res != "failed"
}
