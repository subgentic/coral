package routes

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	proxy "github.com/subgentic/coral/pkg/hubproxy"
)

// Connect to a Coral that already runs on another computer, over SSH (task #25318; the Operator's approved mock and note). Nothing is installed, upgraded or restarted there: the hub reaches that
// Coral the way it reaches one it set up, through `ssh -W 127.0.0.1:<port>` with the person's own SSH access, and the person pastes that Coral's API key (`coral api-key` there).
//
//	POST /api/servers/provision/plan               {kind: "connect", target | alias, port, label}   the setup flow's plan, with the connect steps
//	POST /api/servers/provision/{plan}/connect     the setup flow's host-key step: a fixed uname, and a host never seen is scanned for the person to confirm
//	POST /api/servers/connect-ssh/{plan}/check     {key, accept_keys, key_fingerprints}   trusts the confirmed host key, then asks that Coral through the stream; nothing is saved
//	POST /api/servers/connect-ssh/{plan}/save      registers it (store.AddSSHConnected) with the key the check held
//
// Security's answers on #25318: the far side runs nothing but that uname and the ssh -W stream; the key is sent only inside the stream, held in this process's memory between the two presses, sealed
// at rest, and never in argv, a log line, an error or a reply. /api/health is open with no credential, so the key is proved on an authenticated route (GET /api/sessions/live): a wrong key is 401
// there. Everything the far Coral returns is untrusted: only its version (capped) and an instance id of Coral's own form are kept. The same Coral is never added twice: its key is compared with every
// saved key (store.FindByKey), because the instance id a running Coral reports is new at each start.

// The reasons a check can fail, as the page names them (each has its own sentence and next step there).
const (
	connectNoCoral     = "no_coral"     // SSH works, but nothing that is Coral answers on that port
	connectKeyRejected = "key_rejected" // Coral answered and refused the key
	connectTooOld      = "too_old"      // a Coral older than v2.0.9: its /api/health has no instance id
	connectAlready     = "already"      // that Coral (its key) is already in this hub's list
	connectSSH         = "ssh"          // SSH itself failed during the check
	// connectKeyUnreadable: no key was pasted and this hub could not read it from that computer (task #25919); the view says why in key_read_reason and the page shows the paste field.
	connectKeyUnreadable = "key_unreadable"
)

// phaseChecked is a connect whose check passed: it waits for the person to press Connect (save).
const phaseChecked = "checked"

// connectVersionMax caps the version text kept from the far Coral.
const connectVersionMax = 40

func connectSteps() []provisionStep {
	return []provisionStep{
		{Name: "connect", Title: "Reach it over SSH and check the host key", State: stepPending},
		{Name: "check", Title: "Ask Coral on that port, with its key", State: stepPending},
		{Name: "register", Title: "Add it to this hub", State: stepPending},
	}
}

// connectProbe is what a check learned from the far Coral.
type connectProbe struct {
	failure    string // "" or one of the connect* reasons
	version    string
	instanceID string
}

// realConnectProbe asks the Coral on rs's loopback port, through a one-off stream target with key: /api/health for its version and instance id, then GET /api/sessions/live with the key, whose answer
// says whether the key is that Coral's. Only the status of the second is read; its body is drained (capped) and dropped.
func realConnectProbe(ctx context.Context, rs *store.RemoteServer, key string) connectProbe {
	t, err := newSSHTarget(rs, key)
	if err != nil {
		return connectProbe{failure: connectSSH}
	}
	defer t.Close()
	return probeConnectTarget(ctx, t)
}

// probeConnectTarget is the check through any target that carries the key (the ssh stream; a test's loopback Coral).
func probeConnectTarget(ctx context.Context, t proxy.Target) connectProbe {
	h := CheckTargetHealth(ctx, t, 15*time.Second)
	switch h.Status {
	case store.RemoteStatusOnline:
	case store.RemoteStatusUnauthorized:
		return connectProbe{failure: connectKeyRejected}
	default:
		return connectProbe{failure: connectNoCoral}
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	resp, err := proxy.Get(cctx, t, "/api/sessions/live", "")
	switch {
	case errors.Is(err, proxy.ErrRemoteRejected):
		return connectProbe{failure: connectKeyRejected, version: h.Version}
	case err != nil:
		return connectProbe{failure: connectNoCoral}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return connectProbe{failure: connectKeyRejected, version: h.Version}
	}
	if resp.StatusCode != http.StatusOK {
		return connectProbe{failure: connectNoCoral}
	}
	if h.InstanceID == "" {
		return connectProbe{failure: connectTooOld, version: h.Version}
	}
	return connectProbe{version: h.Version, instanceID: h.InstanceID}
}

// cleanRemoteVersion is the far Coral's version as the page may show it: printable, capped.
func cleanRemoteVersion(v string) string {
	v = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(v))
	if len(v) > connectVersionMax {
		v = v[:connectVersionMax]
	}
	return v
}

type connectCheckRequest struct {
	Key             string   `json:"key"`
	AcceptKeys      bool     `json:"accept_keys"`
	KeyFingerprints []string `json:"key_fingerprints"`
}

// validConnectKey is an API key as a person pastes it: printable, no spaces, not too long. Its value is never echoed.
func validConnectKey(k string) bool {
	if k == "" || len(k) > 256 {
		return false
	}
	for _, r := range k {
		if r <= 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func (pr *Provisioner) connectPlan(w http.ResponseWriter, r *http.Request) *provisionPlan {
	if !humanInputCaller(r) { // the person at the dashboard connects a computer, never a script with the hub's key
		provisionPersonOnly(w)
		return nil
	}
	p := pr.plan(chi.URLParam(r, "plan"))
	if p == nil || p.Kind != kindConnect {
		errNotFound(w, "no such connect")
		return nil
	}
	return p
}

// ConnectCheck handles POST /api/servers/connect-ssh/{plan}/check. A check that fails leaves the plan connected, so the person can paste another key or try again; it never saves anything.
func (pr *Provisioner) ConnectCheck(w http.ResponseWriter, r *http.Request) {
	p := pr.connectPlan(w, r)
	if p == nil {
		return
	}
	var req connectCheckRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := decodeJSON(r, &req); err != nil {
		errBadRequest(w, "invalid request body")
		return
	}
	key := strings.TrimSpace(req.Key)
	readIt := key == "" // no key pasted: this hub reads it from that computer over SSH, once the host key is trusted (task #25919)
	if !readIt && !validConnectKey(key) {
		errBadRequest(w, "that API key is not valid: paste it from Settings > Coral Hub and remote access on that computer")
		return
	}
	p.mu.Lock()
	var keys []sshprov.HostKey
	switch {
	case p.phase == phaseConnected || p.phase == phaseChecked:
		p.phase = phaseRunning
	case p.phase == phaseKeys && req.AcceptKeys && !sameKeyFingerprints(p.keys, req.KeyFingerprints):
		p.mu.Unlock()
		errBadRequest(w, "the host keys shown are not the ones this computer has now: check the fingerprints again before confirming")
		return
	case p.phase == phaseKeys && req.AcceptKeys:
		keys = append(keys, p.keys...)
		p.phase = phaseTrusting
	case p.phase == phaseKeys:
		p.mu.Unlock()
		errBadRequest(w, "confirm the host key first")
		return
	default:
		p.mu.Unlock()
		errConflict(w, "this connect is not ready to check, or a check is in progress")
		return
	}
	p.checked, p.connectKey, p.connectInstance, p.checkFailure, p.existingLabel, p.existingHow, p.keyReadReason = false, "", "", "", "", "", ""
	p.mu.Unlock()
	for _, k := range keys {
		if err := sshprov.Trust(pr.known(), k); err != nil {
			slog.Info("[connect-ssh] could not trust a host key", "plan", p.ID, "error", err.Error())
			pr.fail(p, "connect", "Could not save the host key.")
			writeJSON(w, http.StatusOK, p.view())
			return
		}
	}
	if len(keys) > 0 {
		p.mu.Lock()
		p.keys = nil
		p.mu.Unlock()
		p.setStep("connect", stepOK, "Host key saved.")
	}
	p.setStep("check", stepRunning, "")
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	failed := func(reason string) {
		p.mu.Lock()
		p.phase, p.checkFailure = phaseConnected, reason
		p.mu.Unlock()
		p.setStep("check", stepFailed, "")
		writeJSON(w, http.StatusOK, p.view())
	}
	if readIt {
		read, err := pr.readKey(ctx, p.Target, p.portOrDefault())
		if err != nil {
			reason := sshprov.KeySSHFailed
			var ke *sshprov.KeyReadError
			if errors.As(err, &ke) {
				reason = ke.Reason
			}
			slog.Info("[connect-ssh] could not read the API key over SSH", "plan", p.ID, "reason", reason) // the reason word only, never anything the far computer printed
			p.mu.Lock()
			p.keyReadReason = reason
			p.mu.Unlock()
			failed(connectKeyUnreadable)
			return
		}
		key = read
	}
	if other, err := pr.store.FindByKey(ctx, key); err != nil {
		failed(connectNoCoral)
		return
	} else if other != nil {
		p.mu.Lock()
		p.existingLabel, p.existingHow = other.Label, remoteHow(other)
		p.mu.Unlock()
		failed(connectAlready)
		return
	}
	rs := &store.RemoteServer{ID: p.ServerID, SSHTarget: p.Target.Stored(), RemotePort: p.portOrDefault()}
	res := pr.connectProbe(ctx, rs, key)
	p.mu.Lock()
	p.remoteVersion = cleanRemoteVersion(res.version)
	p.mu.Unlock()
	if res.failure != "" {
		failed(res.failure)
		return
	}
	p.mu.Lock()
	p.phase, p.checked, p.connectKey, p.connectInstance = phaseChecked, true, key, res.instanceID
	p.mu.Unlock()
	p.setStep("check", stepOK, "")
	writeJSON(w, http.StatusOK, p.view())
}

// remoteHow names how a registered server is reached, for "already in your list as …".
func remoteHow(s *store.RemoteServer) string {
	switch {
	case s.Transport == store.RemoteTransportSSH && s.SSHConnected:
		return "ssh-connected"
	case s.Transport == store.RemoteTransportSSH:
		return "ssh-setup"
	}
	return "address"
}

// ConnectSave handles POST /api/servers/connect-ssh/{plan}/save: the person pressed Connect after a check passed. The computer is registered with the key the check held; the key then leaves the plan.
func (pr *Provisioner) ConnectSave(w http.ResponseWriter, r *http.Request) {
	p := pr.connectPlan(w, r)
	if p == nil {
		return
	}
	p.mu.Lock()
	if p.phase != phaseChecked || !p.checked || p.connectKey == "" {
		p.mu.Unlock()
		errConflict(w, "check the connection first")
		return
	}
	key, instance := p.connectKey, p.connectInstance
	p.phase, p.connectKey = phaseRunning, ""
	p.mu.Unlock()
	p.setStep("register", stepRunning, "")
	ctx := r.Context()
	fail := func(reason string, other *store.RemoteServer) {
		p.mu.Lock()
		p.phase, p.checked, p.checkFailure = phaseConnected, false, reason
		if other != nil {
			p.existingLabel, p.existingHow = other.Label, remoteHow(other)
		}
		p.mu.Unlock()
		p.setStep("register", stepFailed, "")
		writeJSON(w, http.StatusOK, p.view())
	}
	if other, err := pr.store.FindByKey(ctx, key); err == nil && other != nil { // added another way since the check
		fail(connectAlready, other)
		return
	}
	if _, err := pr.store.AddSSHConnected(ctx, p.ServerID, p.Label, p.Target.Stored(), p.portOrDefault(), instance, key); err != nil {
		if errors.Is(err, store.ErrRemoteExists) || errors.Is(err, store.ErrRemoteInstanceExists) {
			other, _ := pr.store.Get(ctx, p.ServerID)
			fail(connectAlready, other)
			return
		}
		slog.Warn("[connect-ssh] could not save the server", "plan", p.ID, "server", p.ServerID, "error", err.Error())
		p.mu.Lock()
		p.phase, p.checked = phaseConnected, false
		p.mu.Unlock()
		p.setStep("register", stepFailed, "Could not save the computer.")
		writeJSON(w, http.StatusOK, p.view())
		return
	}
	_ = pr.store.SetStatus(ctx, p.ServerID, store.RemoteStatusOnline, "")
	if pr.notify != nil {
		pr.notify(p.ServerID, store.RemoteStatusOnline)
	}
	p.mu.Lock()
	p.phase = phaseDone
	p.mu.Unlock()
	p.setStep("register", stepOK, "")
	slog.Info("[connect-ssh] connected a computer already running Coral", "server", p.ServerID, "remote_version", p.remoteVersion, "hub_version", config.ReportedVersion())
	writeJSON(w, http.StatusOK, p.view())
}
