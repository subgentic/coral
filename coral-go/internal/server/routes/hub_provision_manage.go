package routes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/semverorder"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/hubowner"
)

// Managing a server that was set up over SSH (#11370): upgrade it to this hub's release, stop it, or remove it. It is the same three-step flow as a setup (plan, connect, run) on the same routes: the plan
// names a registered ssh server, and the target is the REGISTRY's, never the request's. Before anything is changed the hub reads the far computer's instance id and compares it with the one recorded at
// setup, so an address that now belongs to another computer is never acted on.

var instanceRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

func manageSteps(kind string) []provisionStep {
	s := func(name, title string) provisionStep {
		return provisionStep{Name: name, Title: title, State: stepPending}
	}
	switch kind {
	case kindUpgrade:
		return []provisionStep{s("connect", "Connect over SSH and check the host key"), s("identity", "Check it is the computer that was set up"), s("detect", "Check the system"),
			s("install", "Download, verify and install this hub's release"), s("restart", "Restart Coral on the new release"), s("verify", "Check that it answers")}
	case kindStop:
		return []provisionStep{s("connect", "Connect over SSH and check the host key"), s("identity", "Check it is the computer that was set up"), s("stop", "Stop Coral")}
	case kindStart:
		return []provisionStep{s("connect", "Connect over SSH and check the host key"), s("identity", "Check it is the computer that was set up"), s("start", "Start Coral"), s("verify", "Check that it answers")}
	case kindApprovals:
		return []provisionStep{s("connect", "Connect over SSH and check the host key"), s("identity", "Check it is the computer that was set up"), s("approvals", "Set up Approve through this hub")}
	}
	return []provisionStep{s("connect", "Connect over SSH and check the host key"), s("identity", "Check it is the computer that was set up"), s("stop", "Stop Coral"),
		s("remove", "Delete the installed files"), s("forget", "Remove it from this hub")}
}

// planManage handles a plan for an upgrade, a stop or a remove.
func (pr *Provisioner) planManage(w http.ResponseWriter, r *http.Request, req planRequest) {
	if req.Target != "" || req.Alias != "" || req.Mode != "" || req.Label != "" {
		errBadRequest(w, "a server to manage is named by its id only")
		return
	}
	if req.Action != kindUpgrade && req.Action != kindStop && req.Action != kindRemove && req.Action != kindApprovals && req.Action != kindStart {
		errBadRequest(w, "the action is upgrade, start, stop, remove or approvals")
		return
	}
	if req.DeleteData && req.Action != kindRemove {
		errBadRequest(w, "only a remove deletes the data")
		return
	}
	row, err := pr.store.Get(r.Context(), req.ServerID)
	if err != nil {
		remoteErr(w, err)
		return
	}
	if row.Transport != store.RemoteTransportSSH || row.InstanceID == "" {
		errBadRequest(w, "only a server that was set up over SSH can be managed here")
		return
	}
	if row.SSHConnected { // this hub connected to a Coral that already ran there (task #25318): it did not install it, so it never upgrades, starts, stops, removes it or installs a secret there
		errBadRequest(w, "this hub connected to the Coral already running on that computer and did not set it up: upgrade, start, stop or remove it there")
		return
	}
	t, err := sshTargetOf(row.SSHTarget)
	if err != nil {
		errBadRequest(w, "this server's SSH target is not valid")
		return
	}
	p := &provisionPlan{ID: newPlanID(), Target: t, ServerID: row.ID, Label: row.Label, Mode: "daemon", Kind: req.Action, Delete: req.DeleteData, phase: phasePlanned, created: time.Now(), steps: manageSteps(req.Action)}
	pr.mu.Lock()
	pr.expireLocked()
	// Only a plan that is acting on the computer holds it (task #26559): a plan that is Done or Failed holds nothing (#12263), and one that was planned but never run (a closed tab, a dialog left open, a
	// failed page) is replaced by this one, so a person is never locked out by a setup that is not doing anything. One that is connecting or running is named in the answer: which action, since when, its id.
	var replaced []*provisionPlan
	var busy *provisionPlan
	for id, o := range pr.plans {
		if o.ServerID != row.ID {
			continue
		}
		if o.retireIfWaiting() { // one check and move under the plan's lock: a plan cannot start connecting between the two
			replaced = append(replaced, o)
			delete(pr.plans, id)
		} else if takeOver(req.Action) {
			if ended, ok := o.stopForTakeover(req.Action); ok { // Stop and Remove are always the way out (task #26559): what was acting there is cancelled, and this plan's run waits for it to end
				replaced = append(replaced, o)
				delete(pr.plans, id)
				if ended != nil {
					p.after = append(p.after, ended)
				}
			}
		} else if o.actingOnComputer() {
			busy = o
		}
	}
	if busy != nil {
		pr.mu.Unlock()
		for _, o := range replaced {
			safego.Go("hub provision removes a replaced plan's uploads", o.removeUploads)
		}
		busyConflict(w, busy)
		return
	}
	if acting := pr.actingLocked(nil); len(acting) >= provisionMaxActing && !takeOver(req.Action) { // task #26574: only actions under way count; Stop and Remove are always the way out (task #26559)
		pr.mu.Unlock()
		for _, o := range replaced {
			safego.Go("hub provision removes a replaced plan's uploads", o.removeUploads)
		}
		tooManyActing(w, acting)
		return
	}
	pr.makeRoomLocked()
	pr.plans[p.ID] = p
	pr.mu.Unlock()
	for _, o := range replaced {
		safego.Go("hub provision removes a replaced plan's uploads", o.removeUploads)
	}
	if req.Action == kindUpgrade { // what that computer runs now, for the page to show beside this hub's own; best effort, and the run reads it again before it decides anything
		if key, kerr := pr.store.DecryptedKey(r.Context(), row.ID); kerr == nil {
			hctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			if h := pr.checkHealth(hctx, row, key); h.Status == store.RemoteStatusOnline {
				p.mu.Lock()
				p.remoteVersion = cleanVersionText(h.Version)
				p.mu.Unlock()
			}
			cancel()
		}
	}
	writeJSON(w, http.StatusCreated, p.view())
}

// buildMetadata is what semver allows after a version's plus.
var buildMetadata = regexp.MustCompile(`^[0-9A-Za-z.-]+$`)

// cleanVersionText is a version string a far computer answered with, kept only when it is a plain release version (it is shown on the page): anything else is "".
func cleanVersionText(v string) string {
	if i := strings.IndexByte(v, '+'); i >= 0 && !buildMetadata.MatchString(v[i+1:]) {
		return "" // what follows the plus is semver's characters only, never empty: the far computer chose these bytes
	}
	if _, ok := semverorder.Parse(withoutBuild(v)); ok && len(v) <= 40 && !strings.ContainsAny(v, " \t\r\n<>&\"'") {
		return v
	}
	return ""
}

// withoutBuild drops semver build metadata ("2.0.35+relaunchfixture", "...+abc1234"): it does not change which release a version is, and left on it made a hub or a computer that carries it unreadable, so a downgrade was not refused.
func withoutBuild(v string) string {
	if i := strings.IndexByte(v, '+'); i >= 0 {
		return v[:i]
	}
	return v
}

// remoteIsNewer is whether the computer's version is newer than the hub's: both must be readable versions, else it is not known to be (a computer that did not answer is not refused).
func remoteIsNewer(remote, hub string) bool {
	r, ok1 := semverorder.Parse(withoutBuild(remote))
	h, ok2 := semverorder.Parse(withoutBuild(hub))
	return ok1 && ok2 && semverorder.Compare(r, h) > 0
}

// runPlan is what a run does after the host keys are settled, by the kind of plan.
func (pr *Provisioner) runPlan(ctx context.Context, p *provisionPlan) {
	switch p.kind() {
	case kindSetup:
		pr.detectSteps(ctx, p)
	case kindUpgrade:
		pr.upgradeSteps(ctx, p)
	case kindStart:
		pr.startSteps(ctx, p)
	case kindStop:
		pr.stopSteps(ctx, p)
	case kindApprovals:
		pr.approvalsSteps(ctx, p)
	case kindRemove:
		pr.removeSteps(ctx, p)
	}
}

// removeRefusedExit is CmdRemoveAll's exit when the folder is a link or not a Coral's (sshprov): nothing was deleted.
const removeRefusedExit = 7

// actingOnComputer is whether the plan is connecting to, trusting the keys of, or running steps on its computer: only such a plan holds that computer (task #26559).
func (p *provisionPlan) actingOnComputer() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.phase == phaseConnecting || p.phase == phaseTrusting || p.phase == phaseRunning
}

// retireIfWaiting ends a plan that is waiting for its owner (planned, keys shown, or connected and not run) because a newer plan for the same computer replaces it, and says whether it did. The phase moves
// under the plan's own lock, so a connect or run of the old plan that comes after it finds a failed plan and does nothing. A Done or Failed plan is left alone (it holds nothing); one that is acting is
// never retired.
func (p *provisionPlan) retireIfWaiting() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.phase != phasePlanned && p.phase != phaseKeys && p.phase != phaseConnected {
		return false
	}
	p.phase, p.failure = phaseFailed, planReplaced
	if p.cancel != nil {
		p.cancel()
	}
	return true
}

// takeOver is whether an action takes a computer from a plan that is acting on it: Stop and Remove do (task #26559), so a stuck or failing start or upgrade never locks a person out of stopping it.
func takeOver(action string) bool { return action == kindStop || action == kindRemove }

// stopForTakeover ends a plan that is acting on its computer because a Stop or Remove takes it: the phase moves to failed and its run is cancelled under the plan's lock, so a connect, trust or run that
// comes after finds a failed plan and does nothing. It returns the plan's run's end (nil when no run started) and whether it was acting.
func (p *provisionPlan) stopForTakeover(action string) (chan struct{}, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.phase != phaseConnecting && p.phase != phaseTrusting && p.phase != phaseRunning {
		return nil, false
	}
	p.phase, p.failure = phaseFailed, planTakenOver[action]
	if p.cancel != nil {
		p.cancel()
	}
	return p.ended, true
}

var planTakenOver = map[string]string{kindStop: "You chose Stop Coral, so this was cancelled.", kindRemove: "You chose Remove, so this was cancelled."}

const planReplaced = "A newer action for this computer replaced this one, so nothing was done."

// busyConflict answers a plan for a computer that another plan is acting on: a 409 that names it (its id, action, phase and start), so the page shows what is happening and offers to watch or cancel it.
func busyConflict(w http.ResponseWriter, o *provisionPlan) {
	o.mu.Lock()
	extra := map[string]any{"code": "in_progress", "plan": o.ID, "kind": o.kind(), "phase": o.phase, "started": o.created.UTC().Format(time.RFC3339)}
	o.mu.Unlock()
	writeErrorWith(w, http.StatusConflict, "Coral is already doing something on this computer.", extra)
}

func (pr *Provisioner) done(p *provisionPlan) {
	p.mu.Lock()
	p.phase = phaseDone
	p.mu.Unlock()
}

// identity reads the far computer's instance id and compares it with the registry's. On a mismatch, or no id, nothing has been changed and the plan is failed.
func (pr *Provisioner) identity(ctx context.Context, p *provisionPlan, row *store.RemoteServer) bool {
	p.setStep("identity", stepRunning, "")
	res, err := pr.runner.Run(ctx, p.Target, sshprov.CmdReadInstanceID)
	if err != nil {
		pr.failConnect(p, "identity", err)
		return false
	}
	if id := strings.TrimSpace(res.Stdout); res.ExitCode != 0 || !instanceRe.MatchString(id) || id != row.InstanceID {
		pr.fail(p, "identity", "That is not the computer that was set up, so nothing was changed.")
		return false
	}
	p.setStep("identity", stepOK, "It is the computer that was set up.")
	return true
}

// ownerFolder is the release folder whose own `hub-owner-secret` takes the secret: the release the computer runs when an approvals plan read it (and it is a plain version), else this hub's.
func (pr *Provisioner) ownerFolder(p *provisionPlan) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if sshprov.ValidVersion(p.ownerVersion) {
		return p.ownerVersion
	}
	return pr.version
}

// installOwnerLogged installs the secret and, when that fails, logs why (#13230: an owner install that failed was silent, and the person was left with Send to agent hidden and no way to see why). The exit code and
// the start of the far computer's stderr go to the hub's log; the person is shown a fixed sentence.
func (pr *Provisioner) installOwnerLogged(ctx context.Context, p *provisionPlan, secret string) error {
	err := pr.installOwner(ctx, p, secret)
	if err != nil {
		attrs := []any{"plan", p.ID, "server", p.ServerID, "error", err.Error()}
		var oe *sshprov.OwnerSecretError
		if errors.As(err, &oe) {
			attrs = append(attrs, "exit_code", oe.ExitCode, "stderr", oe.Stderr)
		}
		var ce *sshprov.ConnectError
		if errors.As(err, &ce) {
			attrs = append(attrs, "ssh", ce.Stderr)
		}
		slog.Warn("[provision] the owner secret was not installed on the computer", attrs...)
	}
	return err
}

// approvalsSteps gives a computer set up over SSH its Approve secret (#13230): a computer whose setup could not install it, or one set up before it existed, has Approve, Request changes and Send to agent
// hidden here. The release folder is the one the computer's own Coral runs from (read by its health answer), else this hub's. A computer that already has one keeps it: a new secret is a person's act.
func (pr *Provisioner) approvalsSteps(ctx context.Context, p *provisionPlan) {
	row, err := pr.store.Get(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "That server is no longer registered.")
		return
	}
	key, err := pr.store.DecryptedKey(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "This hub cannot read that server's key.")
		return
	}
	if !pr.identity(ctx, p, row) {
		return
	}
	if row.OwnerStamp {
		p.setStep("approvals", stepSkipped, "Approve through this hub is already set up for it.")
		pr.done(p)
		return
	}
	p.setStep("approvals", stepRunning, "")
	if h := pr.checkHealth(ctx, row, key); h.Status == store.RemoteStatusOnline {
		if v := cleanVersionText(h.Version); sshprov.ValidVersion(v) {
			p.mu.Lock()
			p.ownerVersion = v
			p.mu.Unlock()
		}
	}
	secret, err := hubowner.NewSecret()
	if err != nil {
		pr.fail(p, "approvals", "Could not make a secret.")
		return
	}
	if err := pr.installOwnerLogged(ctx, p, secret); err != nil {
		if isConnectFailure(err) {
			pr.failConnect(p, "approvals", err)
			return
		}
		pr.fail(p, "approvals", "That computer did not take the secret. Nothing was changed. The reason is in this hub's log.")
		return
	}
	if err := pr.store.SetOwnerSecret(ctx, p.ServerID, secret); err != nil {
		slog.Warn("[provision] could not save the owner secret", "plan", p.ID, "server", p.ServerID, "error", err.Error())
		pr.fail(p, "approvals", "The computer took the secret but this hub could not save it. Try again.")
		return
	}
	p.setStep("approvals", stepOK, "Approve and Request changes now work through this hub. It takes a minute to show.")
	pr.done(p)
}

func (pr *Provisioner) stopSteps(ctx context.Context, p *provisionPlan) {
	row, err := pr.store.Get(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "That server is no longer registered.")
		return
	}
	if !pr.identity(ctx, p, row) {
		return
	}
	if !pr.stopRemote(ctx, p) {
		return
	}
	pr.done(p)
}

// startSteps starts the Coral of a computer whose Coral is not running (#15998): the newest release installed under its install folder, with the data folder and backend recorded at its last start and the port it
// was set up on, then it waits for it to answer. A Coral that already answers is left alone. Nothing outside the install folder is touched and no release is installed or downloaded here.
func (pr *Provisioner) startSteps(ctx context.Context, p *provisionPlan) {
	row, err := pr.store.Get(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "That server is no longer registered.")
		return
	}
	key, err := pr.store.DecryptedKey(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "This hub cannot read that server's key.")
		return
	}
	if !pr.identity(ctx, p, row) {
		return
	}
	if h := pr.checkHealth(ctx, row, key); h.Status == store.RemoteStatusOnline {
		p.setStep("start", stepSkipped, "Coral is already running there.")
		p.setStep("verify", stepSkipped, "")
		pr.answers(ctx, p.ServerID) // it answers here but the hub may still show it down: the hub's own connections to it are what went stale (#19885)
		pr.done(p)
		return
	}
	farPort := row.RemotePort
	if !sshprov.ValidPort(farPort) {
		farPort = sshprov.DefaultPort
	}
	p.setStep("start", stepRunning, "")
	version, err := pr.runner.LatestInstalled(ctx, p.Target)
	if err != nil {
		if errors.Is(err, sshprov.ErrNothingInstalled) {
			pr.fail(p, "start", "No release of Coral is installed on that computer, so there is nothing to start. Use Upgrade to install this hub's release.")
		} else if isConnectFailure(err) {
			pr.failConnect(p, "start", err)
		} else {
			pr.fail(p, "start", "Could not look for the installed release on that computer.")
		}
		return
	}
	if err := pr.runner.StartOn(ctx, p.Target, version, sshprov.BackendKeep, "", farPort); err != nil {
		var se *sshprov.StartError
		note := restartNote{port: farPort}
		switch {
		case errors.Is(err, sshprov.ErrPortInUse):
			var pe *sshprov.PortInUseError
			if errors.As(err, &pe) {
				note.holderPid = pe.Pid
			}
			pr.failRestart(ctx, p, "start", portInUseSentenceFor(err), err, note)
		case errors.Is(err, sshprov.ErrNoTmux):
			note.noTmux = true
			pr.failRestart(ctx, p, "start", "Coral on that computer was set up to run its agents in tmux, but tmux is not installed there now, so Coral was not started. The last lines below start it without tmux.", err, note)
		case macRefusalSentence(err, "start it again") != "":
			pr.failRestart(ctx, p, "start", macRefusalSentence(err, "start it again"), err, note)
		case errors.As(err, &se):
			pr.failRestart(ctx, p, "start", fmt.Sprintf("Coral could not be started on that computer: its start command ended with code %d.", se.ExitCode), err, note)
		case isConnectFailure(err):
			pr.failRestart(ctx, p, "start", connectSentence(err), err, note)
		default:
			pr.failRestart(ctx, p, "start", "Coral could not be started on that computer.", err, note)
		}
		return
	}
	p.setStep("start", stepOK, "Started Coral "+version+".")
	p.setStep("verify", stepRunning, "")
	if h := pr.checkHealth(ctx, row, key); h.Status != store.RemoteStatusOnline {
		slog.Info("[provision] the started Coral did not answer", "plan", p.ID)
		pr.failRestart(ctx, p, "verify", "Coral was started, but it did not answer as expected.", errors.New("the started Coral did not answer"), restartNote{port: farPort, stoppedAgain: true})
		return
	}
	p.setStep("verify", stepOK, "Coral is running.")
	pr.answers(ctx, p.ServerID)
	pr.noteSupervisor(ctx, p)
	pr.done(p)
}

// answers is what a Start does once the computer answers (#19885): the stored status is online with a fresh Last seen, the hub's workers hear it and dial the computer again from scratch (an ssh stream the outage left
// half-dead is dropped), so the main window changes by itself, with no Test and no reload.
func (pr *Provisioner) answers(ctx context.Context, id string) {
	_ = pr.store.SetStatus(ctx, id, store.RemoteStatusOnline, "")
	if pr.notify != nil {
		pr.notify(id, store.RemoteStatusOnline)
	}
	if pr.reconnect != nil {
		pr.reconnect(id)
	}
}

func (pr *Provisioner) stopRemote(ctx context.Context, p *provisionPlan) bool {
	p.setStep("stop", stepRunning, "")
	if err := pr.runner.StopAndConfirm(ctx, p.Target); err != nil {
		pr.fail(p, "stop", "Coral on that computer did not stop, or that could not be checked, so nothing was deleted.")
		return false
	}
	p.setStep("stop", stepOK, "Coral is stopped. Its files are still there.")
	return true
}

func (pr *Provisioner) removeSteps(ctx context.Context, p *provisionPlan) {
	row, err := pr.store.Get(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "That server is no longer registered.")
		return
	}
	if !pr.identity(ctx, p, row) || !pr.stopRemote(ctx, p) {
		return
	}
	p.setStep("remove", stepRunning, "")
	cmd, detail := sshprov.CmdRemoveInstalls, "The installed releases are deleted. The data and the key are kept."
	if p.Delete {
		cmd, detail = sshprov.CmdRemoveAll, "Everything under ~/"+sshprov.InstallDir+" is deleted, including the data."
	}
	r, err := pr.runner.Run(ctx, p.Target, cmd)
	if err == nil && r.ExitCode == removeRefusedExit {
		pr.fail(p, "remove", "The install folder on that computer is a link, or is not a Coral install folder, so nothing was deleted. Look at it there.")
		return
	}
	if err == nil && r.ExitCode == 12 && p.Target.OS == sshprov.OSDarwin { // task #26890: Coral's start-at-boot service is there and sudo there asks for a password: nothing was deleted
		pr.fail(p, "remove", "Coral on that Mac starts when the Mac starts, and removing that service needs an administrator (sudo without a password), so nothing was deleted. Run on that Mac: sudo launchctl bootout system/dev.coral.server.boot && sudo rm /Library/LaunchDaemons/dev.coral.server.boot.plist, then remove it again from here.")
		return
	}
	if err != nil || r.ExitCode != 0 {
		pr.fail(p, "remove", "Could not delete the files on that computer.")
		return
	}
	p.setStep("remove", stepOK, detail)
	p.setStep("forget", stepRunning, "")
	if err := pr.store.Delete(ctx, p.ServerID); err != nil && !errors.Is(err, store.ErrRemoteNotFound) {
		pr.fail(p, "forget", "The files are gone, but this hub could not remove the server from its list.")
		return
	}
	if pr.onRemoved != nil {
		pr.onRemoved(p.ServerID)
	}
	p.setStep("forget", stepOK, "Removed from this hub.")
	pr.done(p)
}

func (pr *Provisioner) upgradeSteps(ctx context.Context, p *provisionPlan) {
	row, err := pr.store.Get(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "That server is no longer registered.")
		return
	}
	key, err := pr.store.DecryptedKey(ctx, p.ServerID)
	if err != nil {
		pr.fail(p, "identity", "This hub cannot read that server's key.")
		return
	}
	if !pr.identity(ctx, p, row) {
		return
	}
	arch, ok := pr.detect(ctx, p)
	if !ok {
		return
	}
	// The running version is read before anything is left alone or replaced: the same version needs nothing.
	want := config.ReportedVersion()
	if h := pr.checkHealth(ctx, row, key); h.Status == store.RemoteStatusOnline && h.Version == want {
		for _, s := range []string{"install", "restart", "verify"} {
			p.setStep(s, stepSkipped, "Already running this hub's release.")
		}
		pr.done(p)
		return
	}
	p.mu.Lock()
	allow := p.allowDowngrade
	p.mu.Unlock()
	if h := pr.checkHealth(ctx, row, key); h.Status == store.RemoteStatusOnline && remoteIsNewer(h.Version, want) && !allow {
		pr.fail(p, "install", "That computer runs a newer Coral than this hub ("+cleanVersionText(h.Version)+", this hub runs "+want+"). Nothing was changed. To install this hub's release over it anyway, choose to allow a downgrade.")
		return
	}
	kept, ok := pr.keepRunningDataDir(ctx, p)
	if !ok {
		return
	}
	if err := pr.install(ctx, p, arch); err != nil {
		var ie *sshprov.ErrInstall
		msg := "Could not install Coral on that computer."
		if errors.As(err, &ie) {
			msg = ie.Msg
		}
		pr.fail(p, "install", msg)
		return
	}
	farPort := row.RemotePort // the port this computer was set up on; an old row with none is the default
	if !sshprov.ValidPort(farPort) {
		farPort = sshprov.DefaultPort
	}
	p.setStep("restart", stepRunning, "Stopping Coral and starting the new release."+kept)
	if err := pr.runner.StopAndConfirm(ctx, p.Target); err != nil {
		pr.failRestart(ctx, p, "restart", stopFailureSentence(err), err, restartNote{port: farPort})
		return
	}
	if p.acceptance != nil { // this hub's own acceptance, made by Run; none on a tier that skips the EULA
		if err := pr.runner.AcceptTerms(ctx, p.Target, pr.version, p.acceptance); err != nil {
			pr.failRestart(ctx, p, "restart", "Could not record your acceptance of the terms on that computer. The new release was not started.", err, restartNote{port: farPort})
			return
		}
	}
	if err := pr.runner.StartOn(ctx, p.Target, pr.version, sshprov.BackendKeep, "", farPort); err != nil {
		var se *sshprov.StartError
		switch {
		case errors.Is(err, sshprov.ErrPortInUse):
			note := restartNote{port: farPort}
			var pe *sshprov.PortInUseError
			if errors.As(err, &pe) {
				note.holderPid = pe.Pid
			}
			pr.failRestart(ctx, p, "restart", portInUseSentenceFor(err), err, note)
		case errors.Is(err, sshprov.ErrNoTmux):
			pr.failRestart(ctx, p, "restart", "Coral on that computer was set up to run its agents in tmux, but tmux is not installed there now, so the new release was not started. The last lines below start it without tmux.", err, restartNote{port: farPort, noTmux: true})
		case macRefusalSentence(err, "restart again") != "":
			pr.failRestart(ctx, p, "restart", macRefusalSentence(err, "restart again"), err, restartNote{port: farPort})
		case errors.As(err, &se):
			pr.failRestart(ctx, p, "restart", fmt.Sprintf("The new release could not be started on that computer: its start command ended with code %d. The old release was stopped and the new one is installed.", se.ExitCode), err, restartNote{port: farPort})
		case errors.Is(err, sshprov.ErrConnect) || errors.Is(err, sshprov.ErrHostKey) || errors.Is(err, sshprov.ErrHostKeyChanged):
			pr.failRestart(ctx, p, "restart", connectSentence(err), err, restartNote{port: farPort})
		default:
			pr.failRestart(ctx, p, "restart", "The new release could not be started on that computer.", err, restartNote{port: farPort})
		}
		return
	}
	p.setStep("restart", stepOK, "Started."+kept)
	p.setStep("verify", stepRunning, "")
	if h := pr.checkHealth(ctx, row, key); h.Status != store.RemoteStatusOnline || h.Version != want {
		slog.Info("[provision] upgrade did not come back", "plan", p.ID)
		pr.failRestart(ctx, p, "verify", "The new release was started, but it did not answer as expected.", errors.New("the new release did not answer after the start"), restartNote{port: farPort, stoppedAgain: true})
		return
	}
	p.setStep("verify", stepOK, "It answers on the new release."+pr.ensureOwnerSecret(ctx, p, row))
	_ = pr.store.SetStatus(ctx, p.ServerID, store.RemoteStatusOnline, "")
	if pr.notify != nil {
		pr.notify(p.ServerID, store.RemoteStatusOnline)
	}
	pr.noteSupervisor(ctx, p)
	pr.done(p)
}

// SetOnRemoved sets who hears the id of a server a remove took out of the registry (what is kept for it in memory goes too).
func (pr *Provisioner) SetOnRemoved(f func(id string)) { pr.onRemoved = f }

// ensureOwnerSecret gives a computer set up before the owner stamp existed (#11378) its secret, once: a computer this hub already holds one for keeps it (a rotation is a person's act, not an upgrade's).
// It returns the words to add to the step, empty when nothing needs saying.
func (pr *Provisioner) ensureOwnerSecret(ctx context.Context, p *provisionPlan, row *store.RemoteServer) string {
	if row.OwnerStamp {
		return ""
	}
	secret, err := hubowner.NewSecret()
	if err != nil || pr.installOwnerLogged(ctx, p, secret) != nil || pr.store.SetOwnerSecret(ctx, p.ServerID, secret) != nil {
		return " Approve and Request changes through this hub are not set up for it."
	}
	return " Approve and Request changes now work through this hub."
}

// keepRunningDataDir makes the upgrade keep the data folder the running Coral actually uses (#16021): its --home, read from its command line before anything is stopped. A folder under the home folder there is
// recorded as the relative path the start reads; one outside it is kept only when it is a Coral data folder (a sessions.db in it), and is named in the steps. A Coral that was started with no --home, or none that
// runs (the recorded folder then stands), changes nothing. What it cannot place or keep stops the upgrade before anything is changed: never a silent fall back to the default folder. It returns the sentence the
// steps show ("" when nothing is kept) and false when the run was failed.
func (pr *Provisioner) keepRunningDataDir(ctx context.Context, p *provisionPlan) (string, bool) {
	p.mu.Lock()
	isWindows := p.Target.OS == sshprov.OSWindows
	p.mu.Unlock()
	if isWindows { // the data folder there is the install folder's own `data`, never the person's choice (#24046): nothing to read, nothing to carry over
		return "", true
	}
	kind, path, err := pr.runner.RunningHome(ctx, p.Target)
	if err != nil {
		pr.fail(p, "install", "Could not read which data folder that Coral uses, so nothing was changed.")
		return "", false
	}
	switch kind {
	case "rel":
		if sshprov.DataDirProblem(path) != "" {
			pr.fail(p, "install", "That Coral keeps its data in ~/"+remoteFolderText(path)+", a folder this hub will not carry over. Nothing was changed.")
			return "", false
		}
	case "abs":
		if !pr.runner.IsCoralDataDir(ctx, p.Target, path) {
			pr.fail(p, "install", "That Coral keeps its data in "+remoteFolderText(path)+", which is not a Coral data folder this hub can keep (no sessions.db there, or it is not yours). Nothing was changed.")
			return "", false
		}
	case "relative":
		pr.fail(p, "install", "That Coral was started with a data folder given as a relative path, so this hub cannot tell where it is. Nothing was changed.")
		return "", false
	default:
		return "", true
	}
	if err := pr.runner.RecordDataDir(ctx, p.Target, path); err != nil {
		pr.fail(p, "install", "Could not record that Coral's data folder, so nothing was changed.")
		return "", false
	}
	if kind == "rel" {
		return " Keeping its data folder ~/" + remoteFolderText(path) + ".", true
	}
	return " Keeping its data folder " + remoteFolderText(path) + ".", true
}

// remoteFolderText is a folder as the far computer's command line gave it, made fit for a sentence the person reads (#16047): printable ASCII only (no control characters, no escape sequences, nothing that
// reads as markup in another script) and at most 80 characters, the rest cut with "...". The record kept for the start is never this text, only a path the checks passed.
func remoteFolderText(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range s {
		if r < 0x20 || r > 0x7e {
			r = '?'
		}
		if n == 80 {
			b.WriteString("...")
			break
		}
		b.WriteRune(r)
		n++
	}
	return b.String()
}
