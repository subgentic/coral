package routes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/license"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/hubowner"
	terms "github.com/subgentic/coral/pkg/license"
)

// Setting a Coral server up on another computer over SSH, from the self-hosted hub (#11370). The routes are hub mode only and the Operator's (agent tokens are refused by the identity census).
//
// The flow is three presses, each a separate request, and the hub holds everything between them (nothing the browser sends is trusted for what is run or trusted):
//
//	POST /api/servers/provision/plan            the owner names a target; the answer is the host and the step plan to confirm. Nothing connects yet.
//	POST /api/servers/provision/{plan}/connect  the owner confirms the host and steps. The hub connects (strict host keys); a host never seen is scanned and its fingerprints are returned.
//	POST /api/servers/provision/{plan}/run      the owner presses Set up (this is the acceptance of the terms, which the dialog shows) and confirms the fingerprints shown: the hub trusts the keys
//	                                            IT scanned (held here under the plan, never a key from the browser) and runs the steps.
//	GET  /api/servers/provision/{plan}          the steps and where each is.   DELETE ...  cancels.
//
// Every line a person sees is one of this file's fixed sentences: ssh's own text, a path or a key never reaches the page.

const (
	// provisionMaxActing is how many actions may be under way at once across every computer (connecting, trusting a host key or running; task #26574): each holds
	// an SSH session, and a set up or upgrade may send the package (tens of MB) from this hub. A plan that is done, failed or waiting for its person never counts.
	provisionMaxActing = 4
	// provisionMaxPlans bounds the plans kept in memory. It never refuses a person: past it, the oldest plan that is not acting is dropped, a finished one first.
	provisionMaxPlans = 64
	provisionTTL      = 15 * time.Minute
)

// Phases of a plan.
const (
	phasePlanned    = "planned"    // shown, not confirmed
	phaseKeys       = "needs_keys" // connected; the host keys shown await the owner
	phaseConnected  = "connected"  // every host key known: ready for the run
	phaseConnecting = "connecting" // a connect is in progress (one at a time per plan)
	phaseTrusting   = "trusting"   // the confirmed keys are being written
	phaseRunning    = "running"
	phaseDone       = "done"
	phaseFailed     = "failed"
)

// Step states.
const (
	stepPending = "pending"
	stepRunning = "running"
	stepOK      = "ok"
	stepFailed  = "failed"
	stepSkipped = "skipped"
)

type provisionStep struct {
	Name   string `json:"name"`
	Title  string `json:"title"`
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
	// Help is a block of lines under a failed step: what the person can run on the far computer (shell comments and commands, built from this hub's own constants, never text from the far side) (#12947).
	Help []string `json:"help,omitempty"`
}

type provisionKey struct {
	Host        string `json:"host"`
	Type        string `json:"type"`
	Fingerprint string `json:"fingerprint"`
}

type provisionPlan struct {
	mu       sync.Mutex
	ID       string
	Target   sshprov.Target
	ServerID string
	Label    string
	Mode     string
	Kind     string // "" or "setup": a new server; "upgrade", "stop", "remove": one already registered (#11370)
	Delete   bool   // remove: also delete the data (the key, the history, the instance id)
	// remoteVersion is the Coral version that computer answered with when an upgrade was planned ("" when it did not answer); allowDowngrade is the person's choice, sent with the run, to install this hub's
	// older release over a newer one (#12217).
	remoteVersion  string
	allowDowngrade bool
	// pkgSource is where the package comes from (#15691): sshprov.SourceFar ("" is the same), SourceHub or SourceUpload; uploads holds the files the person uploaded for this plan.
	pkgSource string
	uploads   provisionUploads
	// backend is the terminal backend the person chose for a set up ("pty" when they said nothing, or "tmux"), sent with the run (#12233); tmux is what the connect step found out about that computer:
	// "yes", "no", or "" before it was asked. An upgrade keeps the backend the computer was started with.
	backend      string
	backendAsked bool // the person named a backend; unnamed, a computer with tmux gets tmux (task #26586)
	// dataDir is the data folder of a set up, relative to the home folder on that computer; "" is the default (~/.coral-server/data). An upgrade keeps the one recorded there.
	dataDir string
	// port is the port the far Coral listens on, the person's choice for a set up (1024 to 65535); 0 is the default, 8420. An upgrade uses the one stored with the computer.
	port int
	// noBootStart is true when the person unchecked "Start Coral when this computer starts" (task #26890); the default, false, adds the boot start.
	noBootStart bool
	tmux        string
	// agentsSurvive is, for an upgrade, whether the agents on that computer survive the restart: it runs with tmux (the backend recorded there, or tmux where it is installed and none was recorded). "" before
	// it was read, then "yes" or "no".
	agentsSurvive string
	phase         string
	steps         []provisionStep
	keys          []sshprov.HostKey // held here: what is trusted is THIS, never a key from a request
	// acceptance is what the far Coral is given on stdin: this hub's own terms version and digest and who. It is made by the server from the hub's own marker, never from the request; nil on a tier that skips the EULA.
	acceptance []byte
	system     string
	created    time.Time
	cancel     context.CancelFunc
	// ended is closed when this plan's run is over (nil before it starts); after is the runs of the plans a Stop or Remove took the computer from (task #26559): this plan's run waits for them to end
	// first, so two runs never act on one computer at once.
	ended        chan struct{}
	after        []chan struct{}
	failure      string
	keyChanged   bool           // the failure was a host key that no longer matches: the owner may forget the saved one (#12056)
	ownerVersion string         // an approvals plan: the release the far computer runs, whose own `hub-owner-secret` takes the secret
	forgotten    []provisionKey // the key the owner had Coral forget: shown beside the one the computer presents now, so the two can be compared
	// A connect (task #25318) after its check passed: the API key the person pasted (memory only, for the save; never in the view, a log or an error) and the instance id that Coral reported.
	checked         bool
	connectKey      string
	connectInstance string
	// checkFailure is why the last check or save of a connect failed (hub_connect_ssh.go's reasons); existingLabel and existingHow name the row it matched for "already".
	checkFailure, existingLabel, existingHow string
	keyReadReason                            string // with checkFailure connectKeyUnreadable: one of sshprov's Key* words (never text from the far computer), so the page says why the key is asked for (task #25919)
}

const (
	kindSetup   = "setup"
	kindUpgrade = "upgrade"
	kindStop    = "stop"
	kindRemove  = "remove"
	// kindApprovals sets up Approve and Request changes through this hub for a computer set up over SSH that has no secret (#13230): it installs one by the far Coral's own command.
	kindApprovals = "approvals"
	// kindStart starts the installed release of a computer set up over SSH whose Coral is not running (#15998): its kept data folder, backend and port, then it waits for the Coral to answer.
	kindStart = "start"
	// kindConnect connects this hub to a Coral that already runs on that computer (task #25318): the host-key step, then a check through the ssh -W stream with the API key the person pasted
	// (hub_connect_ssh.go). Nothing is installed, started or changed there.
	kindConnect = "connect"
)

func (p *provisionPlan) kind() string {
	if p.Kind == "" {
		return kindSetup
	}
	return p.Kind
}

func (p *provisionPlan) view() map[string]any {
	p.mu.Lock()
	defer p.mu.Unlock()
	keys := make([]provisionKey, 0, len(p.keys))
	for _, k := range p.keys {
		keys = append(keys, provisionKey{Host: k.Host, Type: k.Type, Fingerprint: k.Fingerprint})
	}
	steps := append([]provisionStep(nil), p.steps...)
	v := map[string]any{"plan": p.ID, "target": p.Target.String(), "server_id": p.ServerID, "label": p.Label, "mode": p.Mode, "kind": p.kind(), "phase": p.phase, "steps": steps}
	if p.Kind == kindRemove {
		v["delete_data"] = p.Delete
	}
	if p.kind() == kindSetup {
		v["backend"] = p.backendOrDefault()
		v["data_dir"] = p.dataDirOrDefault()
		v["port"] = p.portOrDefault()
		if p.tmux != "" {
			v["tmux"] = p.tmux == "yes" // whether that computer has tmux, so the page can say which choices are open
		}
	}
	if k := p.kind(); k == kindSetup || k == kindUpgrade {
		v["package_source"] = sshprov.SourceFar
		if p.pkgSource != "" {
			v["package_source"] = p.pkgSource
		}
		if len(p.uploads.files) > 0 {
			v["uploads"] = p.uploadsViewLocked()
		}
	}
	if p.Kind == kindUpgrade && p.agentsSurvive != "" {
		v["agents_survive"] = p.agentsSurvive == "yes"
	}
	if p.Kind == kindUpgrade { // the versions side by side, and whether this would be a downgrade, so the page can say so before anything runs
		v["hub_version"], v["remote_version"], v["downgrade"] = config.ReportedVersion(), p.remoteVersion, remoteIsNewer(p.remoteVersion, config.ReportedVersion())
	}
	if p.Kind == kindConnect {
		v["port"] = p.portOrDefault()
		v["hub_version"] = config.ReportedVersion()
		if p.remoteVersion != "" {
			v["remote_version"], v["version_differs"] = p.remoteVersion, p.remoteVersion != config.ReportedVersion()
		}
		v["checked"] = p.checked
		if p.checkFailure != "" {
			v["check_failure"] = p.checkFailure
		}
		if p.checkFailure == connectKeyUnreadable && p.keyReadReason != "" {
			v["key_read_reason"] = p.keyReadReason
		}
		if p.existingLabel != "" {
			v["existing_label"], v["existing_how"] = p.existingLabel, p.existingHow
		}
	}
	if len(keys) > 0 && p.phase == phaseKeys {
		v["host_keys"] = keys
	}
	if p.system != "" {
		v["system"] = p.system
	}
	if p.failure != "" {
		v["error"] = p.failure
	}
	if p.keyChanged && p.phase == phaseFailed {
		v["key_changed"] = true
	}
	if len(p.forgotten) > 0 {
		v["forgotten_keys"] = append([]provisionKey(nil), p.forgotten...)
	}
	return v
}

// portOrDefault is the port of a set up: the default unless the person chose one.
func (p *provisionPlan) portOrDefault() int {
	if p.port != 0 {
		return p.port
	}
	return sshprov.DefaultPort
}

// dataDirOrDefault is the data folder of a set up: the default unless the person named one.
func (p *provisionPlan) dataDirOrDefault() string {
	if p.dataDir != "" {
		return p.dataDir
	}
	return sshprov.DefaultDataDir
}

// backendOrDefault is the backend of a set up: tmux only when the person chose it.
func (p *provisionPlan) backendOrDefault() string {
	if p.backend == sshprov.BackendTmux {
		return sshprov.BackendTmux
	}
	return sshprov.BackendPTY
}

// setStepHelp puts the help lines under the named step.
func (p *provisionPlan) setStepHelp(name string, lines []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.steps {
		if p.steps[i].Name == name {
			p.steps[i].Help = lines
		}
	}
}

func (p *provisionPlan) setStep(name, state, detail string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.steps {
		if p.steps[i].Name == name {
			p.steps[i].State, p.steps[i].Detail = state, detail
		}
	}
}

// Provisioner holds the plans and what they need from the hub.
type Provisioner struct {
	store    *store.RemoteServerStore
	runner   sshprov.Runner
	configs  func() string // the hub user's SSH config path
	known    func() string // the known_hosts file ssh reads
	mu       sync.Mutex
	plans    map[string]*provisionPlan
	runSteps func(ctx context.Context, p *provisionPlan) // the steps after the keys are trusted
	// install puts the hub's own release on the far computer (sshprov.Installer); a variable so a test does not reach the network.
	install func(ctx context.Context, p *provisionPlan, arch sshprov.Arch) error
	// startRemote starts the installed Coral in tmux and reads the remote's instance id and API key; checkHealth asks the new server, through its SSH stream, whether it answers. Variables for tests.
	startRemote func(ctx context.Context, p *provisionPlan) (instanceID, key string, err error)
	checkHealth func(ctx context.Context, rs *store.RemoteServer, key string) RemoteHealth
	// connectProbe asks a Coral that already runs there, through the stream, for a connect's check (hub_connect_ssh.go); a variable for tests.
	connectProbe func(ctx context.Context, rs *store.RemoteServer, key string) connectProbe
	// readKey reads the API key of the Coral that already runs on a port over SSH, for a connect that was not given one (task #25919); a variable for tests.
	readKey func(ctx context.Context, t sshprov.Target, port int) (string, error)
	// installOwner puts the secret this hub signs the computer's owner stamps with on the computer (#11378), by the far Coral's own command, the secret on stdin; a variable for tests.
	installOwner       func(ctx context.Context, p *provisionPlan, secret string) error
	version            string                  // the release this hub runs and the only one it installs (config.Version; a test sets its own)
	onRemoved          func(id string)         // a remove took the server out of the registry
	reconnect          func(id string)         // restarts the hub's workers for a server and drops its pooled connections (the hub's Reconnect): after a Start that brought a computer back (#19885)
	notify             func(id, status string) // tells the hub's remote workers a server was added (the same hook the registry's edits use)
	startedAt          time.Time
	beforeUploadCommit func(p *provisionPlan) // test seam (hub_provision_upload.go)
	uploadRoot         string                 // where uploaded packages are held (SetUploadDir); "" refuses uploads
	// readSupervisor reads what keeps Coral up on the far computer (sshprov.Runner.Supervisor, a fixed command), after a good Start, setup or upgrade (task #26611); a variable for tests.
	readSupervisor func(ctx context.Context, t sshprov.Target) string
	// eula says whether this tier asks for the terms and whether this hub's own EULA marker holds the current version and digest. A variable so a test does not read the real marker.
	eula func() (required, accepted bool)
}

// hubEULAState is this hub's own acceptance: the tier (a dev build skips the EULA and installs its own build, which skips it too) and the marker the person's own acceptance wrote.
func hubEULAState() (required, accepted bool) { return config.EULARequired(), license.IsEULAAccepted() }

// portInUseSentence is the answer when 8420 on the far computer is held by something that is not this user's Coral (usually another user's: every Coral set up from here listens on 8420).
const portInUseSentence = "Port 8420 is already in use on that computer, perhaps by another user's Coral, so Coral was not started."

// portInUseSentenceFor names what holds the port when the far computer could say (#12947: an old process was still on 8420). The hub never stops it: the person is given the command. The port is the one asked for (#13081).
func portInUseSentenceFor(err error) string {
	var pe *sshprov.PortInUseError
	port := sshprov.DefaultPort
	if errors.As(err, &pe) && pe.Port != 0 {
		port = pe.Port
	}
	if pe != nil && pe.Pid > 0 {
		return fmt.Sprintf("Port %d is held by another process on that computer (pid %d, command %s), so Coral was not started. Nothing was stopped: the lines below show how to stop it yourself.", port, pe.Pid, pe.Command)
	}
	if port == sshprov.DefaultPort {
		return portInUseSentence
	}
	return fmt.Sprintf("Port %d is already in use on that computer, perhaps by another user's Coral, so Coral was not started. Choose another port.", port)
}

// noEULAMarker is the one sentence for a tier that requires the terms when this hub has no acceptance of the current ones (it cannot happen to a person who is using Coral).
const noEULAMarker = "This hub has not accepted Coral's terms yet, so it cannot record an acceptance on another computer. Open this hub's own window, accept the terms there, and try again."

// SetStatusListener sets who hears that a server was registered (the hub's remote workers, as for the registry's own edits).
func (pr *Provisioner) SetStatusListener(f func(id, status string)) { pr.notify = f }

// SetReconnector sets who restarts a server's connections once a Start brought it back.
func (pr *Provisioner) SetReconnector(f func(id string)) { pr.reconnect = f }

// NewProvisioner is the setup routes' handler. The paths are the hub user's own (never a path from a request).
func NewProvisioner(s *store.RemoteServerStore) *Provisioner {
	pr := &Provisioner{store: s, configs: sshprov.DefaultConfigPath, known: sshprov.DefaultKnownHostsPath, plans: map[string]*provisionPlan{}, startedAt: time.Now()}
	pr.version = config.Version
	pr.runSteps = pr.runPlan
	pr.install = pr.realInstall
	pr.startRemote = pr.realStartRemote
	pr.checkHealth = pr.realCheckHealth
	pr.connectProbe = realConnectProbe
	pr.readSupervisor = func(ctx context.Context, t sshprov.Target) string { return pr.runner.Supervisor(ctx, t) }
	pr.readKey = func(ctx context.Context, t sshprov.Target, port int) (string, error) {
		return pr.runner.ReadRunningKey(ctx, t, port)
	}
	pr.eula = hubEULAState
	pr.installOwner = func(ctx context.Context, p *provisionPlan, secret string) error {
		return pr.runner.InstallOwnerSecret(ctx, p.Target, pr.ownerFolder(p), p.ServerID, secret, HubLinkID(), hubDisplayName())
	}
	return pr
}

var serverIDChars = regexp.MustCompile(`[^a-z0-9-]+`)

// serverIDFor derives the id a new server gets from its host: ssh-<host>, lower case, trimmed to the id rules.
func serverIDFor(t sshprov.Target) string {
	name := t.Alias
	if name == "" {
		name = t.Host
	}
	id := "ssh-" + strings.Trim(serverIDChars.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(id) > 32 {
		id = strings.TrimRight(id[:32], "-")
	}
	return id
}

func (pr *Provisioner) plan(id string) *provisionPlan {
	pr.mu.Lock()
	defer pr.mu.Unlock()
	pr.expireLocked()
	return pr.plans[id]
}

// actingLocked is every plan acting on a computer now (connecting, trusting a host key or running), but except, oldest first. pr.mu is held.
func (pr *Provisioner) actingLocked(except *provisionPlan) []*provisionPlan {
	var out []*provisionPlan
	for _, o := range pr.plans {
		if o != except && o.actingOnComputer() {
			out = append(out, o)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].created.Before(out[j].created) })
	return out
}

// makeRoomLocked drops the oldest plans that are not acting while provisionMaxPlans are kept, a finished one (done or failed) before one a person may still be
// looking at, so the plans kept stay bounded and nobody is refused for them (task #26574). A plan acting on a computer is never dropped. pr.mu is held.
func (pr *Provisioner) makeRoomLocked() {
	for len(pr.plans) >= provisionMaxPlans {
		var drop *provisionPlan
		dropFinished := false
		for _, o := range pr.plans {
			o.mu.Lock()
			ph := o.phase
			o.mu.Unlock()
			if ph == phaseConnecting || ph == phaseTrusting || ph == phaseRunning {
				continue
			}
			finished := ph == phaseDone || ph == phaseFailed
			if drop == nil || (finished && !dropFinished) || (finished == dropFinished && o.created.Before(drop.created)) {
				drop, dropFinished = o, finished
			}
		}
		if drop == nil {
			return // every plan kept is acting: at most provisionMaxActing of them, so this is not reached
		}
		if drop.cancel != nil {
			drop.cancel()
		}
		safego.Go("hub provision removes a dropped plan's uploads", drop.removeUploads)
		delete(pr.plans, drop.ID)
	}
}

// tooManyActing answers a plan, connect or run refused because provisionMaxActing actions are under way (task #26574): a per-action limit, marked so the
// dashboard does not take it for an overloaded server (#3434), that names each action (id, computer, label, action, phase, since when) so the page can offer to
// watch or cancel it.
func tooManyActing(w http.ResponseWriter, acting []*provisionPlan) {
	rows := make([]map[string]any, 0, len(acting))
	for _, o := range acting {
		o.mu.Lock()
		rows = append(rows, map[string]any{"plan": o.ID, "server_id": o.ServerID, "label": o.Label, "kind": o.kind(), "phase": o.phase, "started": o.created.UTC().Format(time.RFC3339)})
		o.mu.Unlock()
	}
	msg := fmt.Sprintf("Coral is already doing %d things on other computers. Watch or cancel one, or wait for one to finish.", len(acting))
	httputil.WriteActionLimitBody(w, 0, map[string]any{"error": msg, "code": "setup_in_progress", "plans": rows})
}

func (pr *Provisioner) expireLocked() {
	for id, p := range pr.plans {
		if time.Since(p.created) > provisionTTL {
			if p.cancel != nil {
				p.cancel()
			}
			safego.Go("hub provision removes an expired plan's uploads", p.removeUploads)
			delete(pr.plans, id)
		}
	}
}

type planRequest struct {
	Target string `json:"target"` // user@host[:port]
	Alias  string `json:"alias"`  // a Host name of the owner's SSH config
	Mode   string `json:"mode"`   // "daemon" (the only one: a detached process); "tmux" is the name an earlier plan used and is taken as the same
	Label  string `json:"label"`
	// ServerID and Action manage a server that is already registered and was set up over SSH: "upgrade", "stop" or "remove" (DeleteData with remove). The target is the registry's, never the request's.
	ServerID   string `json:"server_id"`
	Action     string `json:"action"`
	DeleteData bool   `json:"delete_data"`
	// Kind "connect" plans a Connect to a Coral already running there (task #25318), on Port (1024 to 65535; 0 is 8420). "" is a set up.
	Kind string `json:"kind"`
	Port int    `json:"port"`
}

// Plan handles POST /api/servers/provision/plan: validate, name the server, and return the host and the steps to confirm. Nothing connects.
func (pr *Provisioner) Plan(w http.ResponseWriter, r *http.Request) {
	var req planRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := decodeJSON(r, &req); err != nil {
		errBadRequest(w, "invalid request body")
		return
	}
	if req.ServerID != "" {
		pr.planManage(w, r, req)
		return
	}
	if req.Action != "" || req.DeleteData {
		errBadRequest(w, "an action needs the server it is for")
		return
	}
	if (req.Target == "") == (req.Alias == "") {
		errBadRequest(w, "give a target (user@host) or a name from your SSH config")
		return
	}
	var t sshprov.Target
	var err error
	if req.Alias != "" {
		names, _ := sshprov.ConfigHosts(pr.configs())
		found := false
		for _, n := range names {
			found = found || n == req.Alias
		}
		if !found {
			errBadRequest(w, "that name is not in your SSH config")
			return
		}
		t, err = sshprov.FromAlias(req.Alias)
	} else {
		t, err = sshprov.ParseTarget(req.Target)
	}
	if err != nil {
		errBadRequest(w, "that is not a valid SSH target")
		return
	}
	if req.Mode != "" && req.Mode != "daemon" && req.Mode != "tmux" {
		errBadRequest(w, "only a background process is available so far")
		return
	}
	if req.Kind != "" && req.Kind != kindConnect {
		errBadRequest(w, "the kind is connect, or none for a set up")
		return
	}
	if req.Port != 0 && (req.Kind != kindConnect || !sshprov.ValidPort(req.Port)) {
		errBadRequest(w, "the port is a number from 1024 to 65535, for a connect")
		return
	}
	id := serverIDFor(t)
	if store.ValidateRemoteID(id) != nil {
		errBadRequest(w, "that host cannot be turned into a server name")
		return
	}
	if _, err := pr.store.Get(r.Context(), id); err == nil {
		errConflict(w, "a server with that name is already registered")
		return
	} else if !errors.Is(err, store.ErrRemoteNotFound) {
		remoteErr(w, err)
		return
	}
	label := strings.TrimSpace(req.Label)
	if label == "" {
		label = id
	}
	if len(label) > 64 || strings.ContainsAny(label, "\x00\r\n") {
		errBadRequest(w, "the label is too long or has a control character")
		return
	}
	p := &provisionPlan{ID: newPlanID(), Target: t, ServerID: id, Label: label, Mode: "daemon", phase: phasePlanned, created: time.Now(), steps: planSteps()}
	if req.Kind == kindConnect {
		p.Kind, p.port, p.steps = kindConnect, req.Port, connectSteps()
	}
	pr.mu.Lock()
	pr.expireLocked()
	if acting := pr.actingLocked(nil); len(acting) >= provisionMaxActing {
		pr.mu.Unlock()
		tooManyActing(w, acting)
		return
	}
	pr.makeRoomLocked()
	pr.plans[p.ID] = p
	pr.mu.Unlock()
	writeJSON(w, http.StatusCreated, p.view())
}

func planSteps() []provisionStep {
	return []provisionStep{
		{Name: "connect", Title: "Connect over SSH and check the host key", State: stepPending},
		{Name: "detect", Title: "Check the system", State: stepPending},
		{Name: "install", Title: "Download, verify and install Coral", State: stepPending},
		{Name: "start", Title: "Start Coral in the background, listening on loopback only", State: stepPending},
		{Name: "register", Title: "Connect it to this hub", State: stepPending},
	}
}

// Connect handles POST /api/servers/provision/{plan}/connect: the owner confirmed the host and the steps. The hub connects with strict host-key checking. A host it has never seen is scanned and
// its fingerprints returned for the owner to confirm; a host whose key has CHANGED is refused and never offered for trust.
func (pr *Provisioner) Connect(w http.ResponseWriter, r *http.Request) {
	if !humanInputCaller(r) { // a script with the hub's API key is not the person who confirms a host
		provisionPersonOnly(w)
		return
	}
	p := pr.plan(chi.URLParam(r, "plan"))
	if p == nil {
		errNotFound(w, "no such setup")
		return
	}
	pr.mu.Lock() // the limit is checked again where the plan starts to act (task #26574), in one step with the move: two connects cannot both take the last place
	acting := pr.actingLocked(p)
	full := len(acting) >= provisionMaxActing && !takeOver(p.kind())
	ok := false
	if !full {
		_, ok = p.moveFrom(phasePlanned, phaseKeys, phaseConnecting)
	}
	pr.mu.Unlock()
	if full {
		tooManyActing(w, acting)
		return
	}
	if !ok {
		errConflict(w, "this setup is already past that step, or a connect is in progress")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	p.setStep("connect", stepRunning, "")
	res, err := pr.runner.Uname(ctx, p.Target)
	switch {
	case err == nil:
		var tm sshprov.Result
		terr := errors.New("not asked")
		if p.Kind != kindConnect { // a connect runs nothing more there than this uname (Security, task #25318)
			tm, terr = pr.runner.Run(ctx, p.Target, sshprov.CmdHasTmux) // what the page needs to say which backends are open; a failure here only leaves it unknown
		}
		p.mu.Lock()
		p.phase, p.keys, p.system = phaseConnected, nil, knownSystem(res.Stdout)
		if osName, _, ok := sshprov.PlatformOf(res.Stdout); ok {
			p.Target.OS = osName // the commands of a Mac are not those of Linux (a manage run knows its server's system from here on)
		}
		if terr == nil {
			p.tmux = map[bool]string{true: "yes", false: "no"}[tm.ExitCode == 0]
		}
		if p.Target.OS == sshprov.OSDarwin {
			p.tmux = "yes" // the Mac package carries its own tmux
		}
		if p.Target.OS == sshprov.OSWindows {
			p.tmux = "no" // Coral on Windows uses its own terminal backend (pty)
		}
		isWindows := p.Target.OS == sshprov.OSWindows
		p.mu.Unlock()
		if p.Kind == kindUpgrade && terr == nil { // what a restart for the upgrade does to that computer's agents, said before the person presses Upgrade
			rb, berr := pr.runner.Run(ctx, p.Target, sshprov.CmdReadBackend)
			if berr == nil {
				b := strings.TrimSpace(rb.Stdout)
				if b != sshprov.BackendPTY && b != sshprov.BackendTmux {
					b = map[bool]string{true: sshprov.BackendTmux, false: sshprov.BackendPTY}[tm.ExitCode == 0] // no record: it was set up in tmux, and keeps tmux where it is installed
				}
				p.mu.Lock()
				p.agentsSurvive = map[bool]string{true: "yes", false: "no"}[b == sshprov.BackendTmux]
				p.mu.Unlock()
			}
		}
		if isWindows {
			p.setStep("connect", stepOK, "Connected; the host key is already known. "+windowsNotice)
		} else {
			p.setStep("connect", stepOK, "Connected; the host key is already known.")
		}
	case errors.Is(err, sshprov.ErrHostKeyChanged):
		p.mu.Lock()
		p.keyChanged = true
		p.mu.Unlock()
		pr.fail(p, "connect", "The host key has changed since you confirmed it. This may be a different computer. If you expected it, remove this computer's line from ssh_known_hosts in Coral's data folder, then run Set up again.")
	case errors.Is(err, sshprov.ErrHostKey):
		keys, kerr := pr.scan(ctx, p.Target)
		if kerr != nil {
			slog.Info("[provision] host key scan failed", "plan", p.ID, "error", kerr.Error())
			pr.fail(p, "connect", scanSentence(kerr))
			break
		}
		p.mu.Lock()
		p.phase, p.keys = phaseKeys, keys
		p.mu.Unlock()
		p.setStep("connect", stepPending, "Confirm the host key below.")
	default:
		pr.failConnect(p, "connect", err)
	}
	writeJSON(w, http.StatusOK, p.view())
}

// scan reads the keys to show: one host for a typed target, every host of the path for an alias.
func (pr *Provisioner) scan(ctx context.Context, t sshprov.Target) ([]sshprov.HostKey, error) {
	if t.Alias != "" {
		return pr.runner.ScanAlias(ctx, t)
	}
	k, err := pr.runner.Scan(ctx, t.Host, t.Port)
	if err != nil {
		return nil, err
	}
	return []sshprov.HostKey{k}, nil
}

func (pr *Provisioner) fail(p *provisionPlan, step, sentence string) {
	p.setStep(step, stepFailed, sentence)
	p.mu.Lock()
	p.phase, p.failure = phaseFailed, sentence
	p.mu.Unlock()
}

type runRequest struct {
	AcceptKeys bool `json:"accept_keys"` // the fingerprints shown are the ones the owner means to trust
	// KeyFingerprints are the SHA256 fingerprints of the host keys the page showed the person and they confirmed. With accept_keys they must be exactly the fingerprints of the keys held under the plan (#13088): a script or
	// a page bug that sends a bare true, or a key that changed between the scan and the click, is refused (400) and nothing is trusted.
	KeyFingerprints []string `json:"key_fingerprints"`
	// AcceptTerms and TermsSHA256 are what an older page sent. They are ignored: the acceptance the far computer records is this hub's own, from its EULA marker, never one a request names.
	AcceptTerms bool   `json:"accept_terms"`
	TermsSHA256 string `json:"terms_sha256"`
	// Confirm is the server's id, typed by the person, for a remove.
	Confirm string `json:"confirm"`
	// Backend is the terminal backend of a set up: "pty" (the default: agents end when Coral restarts or is upgraded) or "tmux" (they survive; the computer must have tmux). Ignored for other plans.
	Backend string `json:"backend"`
	// DataDir is the folder Coral keeps its data in on that computer, relative to its home folder (a Coral set up by hand keeps its data in ".coral"): "" is the default, ".coral-server/data". Set up only.
	DataDir string `json:"data_dir"`
	// Port is the port Coral listens on over there (loopback only), 1024 to 65535; 0 is the default, 8420. Set up only.
	Port int `json:"port"`
	// StartAtBoot is the setup's "Start Coral when this computer starts" (task #26890): checked unless the request says false. Unchecked, setup adds no boot start of any kind. Set up only.
	StartAtBoot *bool `json:"start_at_boot"`
	// AllowDowngrade lets an upgrade install this hub's release over a NEWER one on that computer; without it that is refused before anything is changed (#12217).
	AllowDowngrade bool `json:"allow_downgrade"`
	// PackageSource is where the release package comes from (#15691): "far" (or empty: the other computer downloads it), "hub" (this hub downloads it and sends it) or "upload" (the one uploaded for this plan). Set up and upgrade only.
	PackageSource string `json:"package_source"`
}

// Run handles POST /api/servers/provision/{plan}/run. A setup or an upgrade carries the acceptance this hub's own EULA marker holds (the person accepted when they opened Coral; the far computer records it as
// hub-owner@<this computer>), made here and never taken from the request; keys held under the plan are trusted only when the owner accepted them (accept_keys), and it is THOSE keys, scanned by the hub, that are written.
func (pr *Provisioner) Run(w http.ResponseWriter, r *http.Request) {
	if !humanInputCaller(r) { // Set up is the person's acceptance of the terms and of the host keys: never a script's
		provisionPersonOnly(w)
		return
	}
	p := pr.plan(chi.URLParam(r, "plan"))
	if p == nil {
		errNotFound(w, "no such setup")
		return
	}
	if p.Kind == kindConnect {
		errBadRequest(w, "a connect is checked and saved with /api/servers/connect-ssh")
		return
	}
	var req runRequest
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if err := decodeJSON(r, &req); err != nil {
		errBadRequest(w, "invalid request body")
		return
	}
	if req.Backend != "" && req.Backend != sshprov.BackendPTY && req.Backend != sshprov.BackendTmux {
		errBadRequest(w, "the backend is pty or tmux")
		return
	}
	if req.DataDir != "" && !sshprov.ValidDataDir(req.DataDir) {
		errBadRequest(w, sshprov.DataDirProblem(req.DataDir))
		return
	}
	if req.Port != 0 && !sshprov.ValidPort(req.Port) {
		errBadRequest(w, "the port is a number from 1024 to 65535")
		return
	}
	if !sshprov.ValidSource(req.PackageSource) {
		errBadRequest(w, "the package comes from far, hub or upload")
		return
	}
	if req.PackageSource == sshprov.SourceUpload {
		p.mu.Lock()
		_, have := p.uploads.files["package"]
		p.mu.Unlock()
		if !have {
			errBadRequest(w, "upload the package first")
			return
		}
	}
	// A setup and an upgrade put Coral on the computer and record this hub's acceptance of the terms there. Stop and remove do not touch the terms. On a tier that requires the EULA the marker must hold the
	// current version and digest, else nothing is done; on a tier that skips it (dev) the build on the far computer skips it too, so nothing is recorded and nothing is refused.
	var acceptance []byte
	if k := p.kind(); k == kindSetup || k == kindUpgrade {
		required, accepted := pr.eula()
		if required && !accepted {
			errConflict(w, noEULAMarker)
			return
		}
		if required {
			acceptance = termsPayload(setupAcceptanceLabel())
		}
	}
	if p.kind() == kindRemove && req.Confirm != p.ServerID {
		errBadRequest(w, "Remove needs the server's name typed to confirm")
		return
	}
	// One critical section decides what happens: two requests cannot both start a run, or both trust the keys. The limit on actions under way (task #26574) is
	// checked in it, under the hub's lock first (the order every path takes: the hub's, then a plan's).
	pr.mu.Lock()
	if acting := pr.actingLocked(p); len(acting) >= provisionMaxActing && !takeOver(p.kind()) {
		pr.mu.Unlock()
		tooManyActing(w, acting)
		return
	}
	p.mu.Lock()
	pr.mu.Unlock()
	var keys []sshprov.HostKey
	switch {
	case p.phase == phaseConnected:
		p.phase, p.acceptance = phaseRunning, acceptance
	case p.phase == phaseKeys && req.AcceptKeys && !sameKeyFingerprints(p.keys, req.KeyFingerprints):
		p.mu.Unlock()
		errBadRequest(w, "the host keys shown are not the ones this computer has now: check the fingerprints again before confirming")
		return
	case p.phase == phaseKeys && req.AcceptKeys:
		keys = append(keys, p.keys...)
		p.phase, p.acceptance = phaseTrusting, acceptance
	case p.phase == phaseKeys:
		p.mu.Unlock()
		errBadRequest(w, "confirm the host key first")
		return
	default:
		p.mu.Unlock()
		errConflict(w, "this setup is not ready to run, or is already running")
		return
	}
	if p.Kind == kindUpgrade {
		p.allowDowngrade = req.AllowDowngrade
	}
	if k := p.kind(); k == kindSetup || k == kindUpgrade {
		p.pkgSource = req.PackageSource
	}
	if p.kind() == kindSetup {
		p.backendAsked = req.Backend != ""
		if req.Backend == sshprov.BackendTmux {
			p.backend = sshprov.BackendTmux
		}
	}
	if p.kind() == kindSetup && req.DataDir != "" && req.DataDir != sshprov.DefaultDataDir {
		p.dataDir = req.DataDir
	}
	if p.kind() == kindSetup && req.Port != 0 && req.Port != sshprov.DefaultPort {
		p.port = req.Port
	}
	if p.kind() == kindSetup && req.StartAtBoot != nil && !*req.StartAtBoot {
		p.noBootStart = true
	}
	p.mu.Unlock()
	if len(keys) > 0 {
		for _, k := range keys {
			if err := sshprov.Trust(pr.known(), k); err != nil {
				slog.Info("[provision] could not trust a host key", "plan", p.ID, "error", err.Error())
				pr.fail(p, "connect", "Could not save the host key.")
				writeJSON(w, http.StatusOK, p.view())
				return
			}
		}
		if _, ok := p.moveFrom(phaseTrusting, phaseTrusting, phaseRunning); !ok { // a Stop or Remove took the computer meanwhile (task #26559): this plan runs nothing
			writeJSON(w, http.StatusOK, p.view())
			return
		}
		p.mu.Lock()
		p.keys = nil
		p.mu.Unlock()
		p.setStep("connect", stepOK, "Host key saved.")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	p.mu.Lock()
	if p.phase != phaseRunning { // a Stop or Remove took the computer between the move to running and here (task #26559)
		p.mu.Unlock()
		cancel()
		writeJSON(w, http.StatusOK, p.view())
		return
	}
	p.cancel, p.ended = cancel, make(chan struct{})
	ended, after := p.ended, p.after
	p.mu.Unlock()
	safego.Go("provision run", func() {
		defer close(ended)
		defer cancel()
		defer p.removeUploads() // the uploaded package is not kept once the run is over
		// A panic in a step must not leave the plan "running" until it expires (15 minutes): the plan fails with one fixed sentence, then the panic goes on to safego, which logs it and keeps the server up.
		defer func() {
			if r := recover(); r != nil {
				pr.failPanicked(p)
				panic(r)
			}
		}()
		for _, prev := range after { // the run a Stop or Remove took the computer from ends first: it was cancelled, so this is the time its current command takes to stop
			select {
			case <-prev:
			case <-ctx.Done():
				pr.fail(p, "connect", "The action this one replaced did not stop in time, so nothing was done. Try again.")
				return
			}
		}
		pr.runSteps(ctx, p)
	})
	writeJSON(w, http.StatusAccepted, p.view())
}

func provisionPersonOnly(w http.ResponseWriter) {
	writeError(w, http.StatusForbidden, "operator_only", "only a person at the dashboard can set a server up")
}

var linuxSystemRe = regexp.MustCompile(`^(Linux (x86_64|aarch64)|Darwin (x86_64|arm64)|Windows_NT (AMD64|ARM64))$`)

// knownSystem is the remote's system text only when it is one we support, else empty: nothing else the far computer printed is kept or shown.
func knownSystem(s string) string {
	s = strings.TrimSpace(s)
	if linuxSystemRe.MatchString(s) {
		return s
	}
	return ""
}

// moveFrom sets the phase to next when it is one of from, in one critical section, and says what it was.
func (p *provisionPlan) moveFrom(from1, from2, next string) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.phase != from1 && p.phase != from2 {
		return "", false
	}
	prev := p.phase
	p.phase = next
	return prev, true
}

// scanSentence is the fixed sentence for a host-key scan that failed: a jump host whose key the owner has not pinned is named (the hop's text is validated as a host, never markup).
func scanSentence(err error) string {
	var he *sshprov.HopKeyError
	if errors.As(err, &he) {
		if he.LookupFailed && len(he.Hops) == 0 {
			return "Coral could not look up which jump host this was, so it cannot say which key is missing. Try again; if it keeps happening, connect through your jump hosts once with ssh in a terminal, then set up again."
		}
		which := he.Unknown
		if len(which) == 0 {
			which = he.Hops
		}
		if len(which) > 0 {
			return "A jump host on the way (" + strings.Join(which, ", ") + ") is not in your known_hosts, or its key has changed. Connect through it once with ssh in a terminal, then set up again."
		}
		return "A jump host on the way is not in your known_hosts, or its key has changed. Connect through it once with ssh in a terminal, then set up again."
	}
	return "Could not read the host's key."
}

// failConnect fails step with a sentence that says why ssh could not connect or sign in, and logs the kind and the cleaned start of ssh's own message (#12027: every failure said "Could not connect." and
// logged nothing). The person sees a fixed sentence per kind, never ssh's text.
func (pr *Provisioner) failConnect(p *provisionPlan, step string, err error) {
	var ce *sshprov.ConnectError
	kind, detail := sshprov.KindOther, ""
	if errors.As(err, &ce) {
		kind, detail = ce.Kind, ce.Stderr
	}
	if errors.Is(err, sshprov.ErrHostKeyChanged) {
		p.mu.Lock()
		p.keyChanged = true
		p.mu.Unlock()
	}
	slog.Info("[provision] could not reach the computer", "plan", p.ID, "step", step, "kind", string(kind), "ssh", detail, "error", err.Error())
	pr.fail(p, step, connectSentence(err))
}

// connectSentence is the fixed sentence for a failed ssh run.
func connectSentence(err error) string { return sshprov.ConnectSentence(err) }

// detectSteps is the first real step of the run: the system and tmux. The install steps follow in later commits; until they exist the run says so and stops, and registers nothing.
func (pr *Provisioner) detectSteps(ctx context.Context, p *provisionPlan) {
	arch, ok := pr.detect(ctx, p)
	if !ok {
		return
	}
	pr.setupSteps(ctx, p, arch)
}

// detect checks the far computer's system and tmux; on a failure it has failed the plan and says false.
func (pr *Provisioner) detect(ctx context.Context, p *provisionPlan) (sshprov.Arch, bool) {
	p.setStep("detect", stepRunning, "")
	res, err := pr.runner.Uname(ctx, p.Target)
	if err != nil {
		pr.failConnect(p, "detect", err)
		return "", false
	}
	sys := strings.TrimSpace(res.Stdout)
	osName, _, supported := sshprov.PlatformOf(sys)
	if !supported {
		if sshprov.IsWindowsArm(sys) {
			pr.fail(p, "detect", "A Windows on Arm computer is not supported yet.")
			return "", false
		}
		pr.fail(p, "detect", "This computer is not supported yet (Linux x86_64 or arm64, a Mac with macOS 13 or later, or Windows 10 or later on x64).")
		return "", false
	}
	p.mu.Lock()
	p.Target.OS = osName
	p.mu.Unlock()
	if osName == sshprov.OSWindows {
		return pr.detectWindows(ctx, p, sys)
	}
	hasBundledTmux := false
	if osName == sshprov.OSDarwin {
		if !pr.detectMac(ctx, p) {
			return "", false
		}
		hasBundledTmux = true // the Mac package carries its own tmux
	}
	tm := sshprov.Result{}
	if !hasBundledTmux {
		var err error
		tm, err = pr.runner.Run(ctx, p.Target, sshprov.CmdHasTmux)
		if err != nil {
			pr.failConnect(p, "detect", err)
			return "", false
		}
	}
	p.mu.Lock()
	p.system = knownSystem(sys)
	p.mu.Unlock()
	hasTmux := hasBundledTmux || tm.ExitCode == 0
	p.mu.Lock()
	p.tmux = map[bool]string{true: "yes", false: "no"}[hasTmux]
	p.mu.Unlock()
	if p.kind() == kindSetup && !p.backendAsked && hasTmux { // nothing chosen: tmux where it is there, so the agents survive a restart of Coral (task #26586)
		p.mu.Lock()
		p.backend = sshprov.BackendTmux
		p.mu.Unlock()
	}
	switch {
	case p.kind() != kindSetup: // an upgrade starts the new release the way the old one was started
		p.setStep("detect", stepOK, sys+".")
	case p.backendOrDefault() == sshprov.BackendTmux && !hasTmux:
		pr.fail(p, "detect", "tmux was chosen, but it is not installed on that computer. Choose the background process (pty), or install tmux there and set up again.")
		return "", false
	case p.backendOrDefault() == sshprov.BackendTmux:
		p.setStep("detect", stepOK, sys+", tmux found: its agents survive a restart of Coral.")
	case hasTmux && !p.backendAsked:
		p.setStep("detect", stepOK, sys+", tmux found: its agents survive a restart of Coral.")
	case hasTmux:
		p.setStep("detect", stepOK, sys+". Coral will run in the background with the pty backend: its agents end when Coral restarts or is upgraded. tmux is installed there; choose it to keep agents running.")
	default:
		p.setStep("detect", stepOK, sys+". Coral will run in the background with the pty backend: its agents end when Coral restarts or is upgraded. tmux isn't installed on that computer, so Coral uses its own terminal.")
	}
	_, arch, _ := sshprov.PlatformOf(sys)
	return arch, true
}

// macTooOld is the sentence for a Mac below macOS 13: the Mac package and its tmux are built for 13. The way that works there is the Mac app with remote access, added here by its address and API key (that is plain HTTP unless
// the Mac serves TLS, so use a trusted network or a tailnet).
const macTooOld = "That Mac runs a macOS older than 13, which the Mac package does not support. Instead, install Coral for Mac on it if its macOS allows, turn on remote access there and restart it, then choose Add computer here and enter its address and API key. That connection is plain HTTP unless the Mac serves TLS, so use a trusted network or a tailnet."

// detectMac checks that a Mac runs macOS 13 or later (its version is read with a fixed pattern, anything else is a refusal); on a refusal it has failed the plan and says false.
func (pr *Provisioner) detectMac(ctx context.Context, p *provisionPlan) bool {
	res, err := pr.runner.Run(ctx, p.Target, sshprov.CmdMacVersion)
	if err != nil {
		pr.failConnect(p, "detect", err)
		return false
	}
	ok, known := sshprov.MacVersionOK(res.Stdout)
	switch {
	case !known:
		pr.fail(p, "detect", "Coral could not read that Mac's macOS version, so nothing was installed.")
	case !ok:
		pr.fail(p, "detect", macTooOld)
	default:
		return true
	}
	return false
}

// windowsNotice is said to the person before the start (Security's MUST 6 of #23907): what runs on that PC, as whom, and how to turn it off.
const windowsNotice = "On Windows, Coral runs as a scheduled task named Coral Server, as this user, from the moment this user logs on. Its agents can use this user's saved sign-ins. No administrator is needed, and Stop and Remove turn it off."

// windowsTooOld is the sentence for a Windows without what the package needs (Windows 10 version 1809 or later, with tar.exe).
const windowsTooOld = "That Windows is older than Windows 10 version 1809 (or has no tar.exe), which the Windows package does not support."

// detectWindows checks a Windows PC: its build (1809 or later, with tar.exe) is read with a fixed pattern, anything else is a refusal. There is no tmux on Windows: Coral uses its own terminal backend, so the
// choice of tmux is refused. On a refusal it has failed the plan and says false.
func (pr *Provisioner) detectWindows(ctx context.Context, p *provisionPlan, sys string) (sshprov.Arch, bool) {
	res, err := pr.runner.Run(ctx, p.Target, sshprov.CmdWinInfo)
	if err != nil {
		pr.failConnect(p, "detect", err)
		return "", false
	}
	ok, known, _, _ := sshprov.WindowsInfoOK(res.Stdout)
	switch {
	case !known:
		pr.fail(p, "detect", "Coral could not read that Windows PC's version, so nothing was installed.")
		return "", false
	case !ok:
		pr.fail(p, "detect", windowsTooOld)
		return "", false
	}
	p.mu.Lock()
	p.system = knownSystem(sys)
	p.tmux = "no"
	p.mu.Unlock()
	if p.kind() == kindSetup && p.backendOrDefault() == sshprov.BackendTmux {
		pr.fail(p, "detect", "tmux is not available on Windows. Choose the background process (pty), which is what Coral uses there.")
		return "", false
	}
	p.setStep("detect", stepOK, "Windows (x64). Coral will run in the background with the pty backend: its agents end when Coral restarts or is upgraded. "+windowsNotice)
	return sshprov.ArchAMD64, true
}

// setupSteps is the rest of a setup: install, start, register.
func (pr *Provisioner) setupSteps(ctx context.Context, p *provisionPlan, arch sshprov.Arch) {
	if err := pr.install(ctx, p, arch); err != nil {
		var ie *sshprov.ErrInstall
		msg := "Could not install Coral on that computer."
		if errors.As(err, &ie) {
			msg = ie.Msg // a fixed sentence of the installer's, never text from the far side or the network
		}
		kind, detail := sshprov.KindOther, ""
		var ce *sshprov.ConnectError
		if errors.As(err, &ce) {
			kind, detail = ce.Kind, ce.Stderr
		}
		slog.Info("[provision] install failed", "plan", p.ID, "step", "install", "kind", string(kind), "ssh", detail)
		pr.fail(p, "install", msg)
		return
	}
	if err := pr.finish(ctx, p); err != nil {
		var ie *sshprov.ErrInstall
		step, msg := "start", "Could not start Coral on that computer."
		if errors.As(err, &ie) {
			step, msg = ie.Step, ie.Msg
		}
		slog.Info("[provision] failed", "plan", p.ID, "step", step)
		pr.fail(p, step, msg)
		return
	}
	p.mu.Lock()
	p.phase = phaseDone
	p.mu.Unlock()
}

// finish starts the installed Coral, reads what the hub needs and registers it. Every sentence is fixed: the key is held in a local variable, never in a log, an error, a step or the plan.
func (pr *Provisioner) finish(ctx context.Context, p *provisionPlan) error {
	p.setStep("start", stepRunning, "Starting Coral in the background, listening on this computer's loopback only.")
	instanceID, key, err := pr.startRemote(ctx, p)
	if err != nil {
		return err
	}
	if p.Target.OS == sshprov.OSWindows {
		p.setStep("start", stepOK, "Coral is running in the background as the scheduled task Coral Server.")
	} else {
		p.setStep("start", stepOK, "Coral is running in the background (its log is ~/.coral-server/coral.log).")
	}

	p.setStep("register", stepRunning, "Connecting it to this hub over SSH.")
	rs := &store.RemoteServer{ID: p.ServerID, SSHTarget: p.Target.Stored(), RemotePort: p.portOrDefault()}
	if h := pr.checkHealth(ctx, rs, key); h.Status != store.RemoteStatusOnline {
		return &sshprov.ErrInstall{Step: "register", Msg: "Coral started, but this hub could not reach it over SSH."}
	}
	if existing, err := pr.store.FindByInstance(ctx, instanceID); err != nil {
		return &sshprov.ErrInstall{Step: "register", Msg: "Could not read this hub's server list."}
	} else if existing != "" {
		if existing != p.ServerID {
			return &sshprov.ErrInstall{Step: "register", Msg: "That computer is already registered under another name."}
		}
		p.setStep("register", stepOK, "Already registered; nothing was changed.") // a re-run: the key and the row stay as they are
		pr.noteSupervisor(ctx, p)
		return nil
	}
	// The owner stamp (#11378): a new secret for this computer, installed on it by its own command line before it is registered, so Approve and Request changes can work through this hub. A failure here does
	// not stop the registration; the page says the stamp is not set up.
	ownerSecret, serr := hubowner.NewSecret()
	ownerOK := serr == nil && pr.installOwnerLogged(ctx, p, ownerSecret) == nil
	if _, err := pr.store.AddSSH(ctx, p.ServerID, p.Label, rs.SSHTarget, rs.RemotePort, instanceID, key); err != nil {
		switch {
		case errors.Is(err, store.ErrRemoteExists):
			return &sshprov.ErrInstall{Step: "register", Msg: "A server with that name is already registered."}
		case errors.Is(err, store.ErrRemoteInstanceExists):
			return &sshprov.ErrInstall{Step: "register", Msg: "That computer is already registered under another name."}
		}
		return &sshprov.ErrInstall{Step: "register", Msg: "Could not save the server."}
	}
	if ownerOK {
		ownerOK = pr.store.SetOwnerSecret(ctx, p.ServerID, ownerSecret) == nil
	}
	_ = pr.store.SetStatus(ctx, p.ServerID, store.RemoteStatusOnline, "")
	if pr.notify != nil {
		pr.notify(p.ServerID, store.RemoteStatusOnline)
	}
	detail := "Registered. It appears in your server list."
	if !ownerOK {
		detail += " Approve and Request changes through this hub are not set up for it."
	}
	p.setStep("register", stepOK, detail)
	pr.noteSupervisor(ctx, p)
	return nil
}

// noteSupervisor records what keeps Coral up on the plan's computer, for the one line on its page (task #26611). It runs only after Coral there started and answered; a read that says nothing, or a
// kind sshprov does not know, only warns and keeps what was stored: it never fails the Start, setup or upgrade it follows.
func (pr *Provisioner) noteSupervisor(ctx context.Context, p *provisionPlan) {
	if pr.readSupervisor == nil {
		return
	}
	kind := pr.readSupervisor(ctx, p.Target)
	if sshprov.SupervisorNote(kind) == "" {
		slog.Warn("[provision] could not tell how Coral restarts on that computer; its page says nothing about it", "plan", p.ID)
		return
	}
	if err := pr.store.SetSupervisor(ctx, p.ServerID, kind); err != nil {
		slog.Warn("[provision] could not save how Coral restarts on that computer", "plan", p.ID, "err", err)
	}
}

func (pr *Provisioner) realStartRemote(ctx context.Context, p *provisionPlan) (string, string, error) {
	fail := func(msg string) error { return &sshprov.ErrInstall{Step: "start", Msg: msg} }
	// The far Coral is given this hub's own acceptance (Run made it from the hub's EULA marker), on stdin, bound to this release's terms. It is the only way a first start with no terminal gets past them. A tier
	// that skips the EULA has none to give, and its build on the far computer skips it too.
	if p.acceptance != nil {
		if err := pr.runner.AcceptTerms(ctx, p.Target, pr.version, p.acceptance); err != nil {
			return "", "", fail("Could not record your acceptance of the terms on that computer.")
		}
		slog.Info("[provision] terms acceptance recorded for a setup", "plan", p.ID, "version", license.EULAVersion, "by", setupAcceptanceLabel(), "at", time.Now().UTC().Format(time.RFC3339))
	}
	// The instance id is made BEFORE the start: a Mac's start script refuses (exit 9) when the install folder has none, so on a computer that never had Coral the start could never succeed (task #24448). An id that is there is read, never changed.
	id, err := pr.runner.EnsureInstanceID(ctx, p.Target)
	if err != nil {
		return "", "", fail("Could not make this server's identity on that computer.")
	}
	if err := pr.runner.SetBootStart(ctx, p.Target, !p.noBootStart); err != nil { // the setup's choice, kept on that computer so every later start and upgrade follows it (task #26890)
		return "", "", fail("Could not record on that computer whether Coral starts when it starts.")
	}
	if err := pr.runner.StartOn(ctx, p.Target, pr.version, p.backendOrDefault(), p.dataDir, p.portOrDefault()); err != nil {
		if errors.Is(err, sshprov.ErrPortInUse) {
			if p.Target.OS == sshprov.OSWindows {
				return "", "", fail(windowsPortInUse(err))
			}
			return "", "", fail(portInUseSentenceFor(err))
		}
		if errors.Is(err, sshprov.ErrNoTmux) {
			return "", "", fail("tmux is not installed on that computer.")
		}
		if sentence := macRefusalSentence(err, "run Set up again"); sentence != "" {
			return "", "", fail(sentence)
		}
		var se *sshprov.StartError
		if errors.As(err, &se) { // the start ran and said no: name the code, so a person (or a report) can tell which refusal it was
			return "", "", fail(fmt.Sprintf("Could not start Coral on that computer (its start stopped with exit code %d).", se.ExitCode))
		}
		return "", "", fail("Could not start Coral on that computer.")
	}
	key, err := pr.runner.ReadAPIKey(ctx, p.Target, pr.version)
	if err != nil {
		return "", "", fail("Coral started, but it did not make its key in time.")
	}
	return id, key, nil
}

// realCheckHealth asks the new server's /api/health through a one-off stream target, for up to 40 s (a Coral that has just made its key may not be listening yet).
func (pr *Provisioner) realCheckHealth(ctx context.Context, rs *store.RemoteServer, key string) RemoteHealth {
	t, err := newSSHTarget(rs, key)
	if err != nil {
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: "could not connect"}
	}
	defer t.Close()
	deadline := time.Now().Add(40 * time.Second)
	for {
		h := CheckTargetHealth(ctx, t, 10*time.Second)
		if h.Status == store.RemoteStatusOnline || time.Now().After(deadline) || ctx.Err() != nil {
			return h
		}
		time.Sleep(3500 * time.Millisecond) // past the stream target's 3 s backoff after a failed dial
	}
}

// Status handles GET /api/servers/provision/{plan}.
func (pr *Provisioner) Status(w http.ResponseWriter, r *http.Request) {
	p := pr.plan(chi.URLParam(r, "plan"))
	if p == nil {
		errNotFound(w, "no such setup")
		return
	}
	writeJSON(w, http.StatusOK, p.view())
}

// List handles GET /api/servers/provision: the plans that manage a registered computer (a stop, an upgrade, an uninstall) and are running or just finished, one short row each, so a page that was left, refreshed or opened in another tab finds the one its computer has (#12372). A plan that is only planned or waiting for the owner's keys is not listed: nothing is happening to that computer yet. The full plan is GET /api/servers/provision/{plan}.
func (pr *Provisioner) List(w http.ResponseWriter, r *http.Request) {
	pr.mu.Lock()
	pr.expireLocked()
	plans := make([]*provisionPlan, 0, len(pr.plans))
	for _, p := range pr.plans {
		plans = append(plans, p)
	}
	pr.mu.Unlock()
	rows := make([]map[string]any, 0, len(plans))
	for _, p := range plans {
		p.mu.Lock()
		ok := p.ServerID != "" && (p.phase == phaseRunning || p.phase == phaseDone || p.phase == phaseFailed)
		row := map[string]any{"plan": p.ID, "server_id": p.ServerID, "kind": p.kind(), "phase": p.phase}
		created := p.created
		p.mu.Unlock()
		if ok {
			row["started"] = created.UTC().Format(time.RFC3339)
			rows = append(rows, row)
		}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i]["started"].(string) < rows[j]["started"].(string) })
	writeJSON(w, http.StatusOK, map[string]any{"plans": rows})
}

// Cancel handles DELETE /api/servers/provision/{plan}.
func (pr *Provisioner) Cancel(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "plan")
	pr.mu.Lock()
	p := pr.plans[id]
	delete(pr.plans, id)
	pr.mu.Unlock()
	if p == nil {
		errNotFound(w, "no such setup")
		return
	}
	p.mu.Lock()
	if p.cancel != nil {
		p.cancel()
	}
	p.mu.Unlock()
	p.removeUploads()
	writeJSON(w, http.StatusOK, map[string]string{"status": "cancelled"})
}

// realInstall installs the hub's own release: the version is the one this hub runs (never a request's), the verifier is coral-update next to this executable, and each step is a fixed sentence.
func (pr *Provisioner) realInstall(ctx context.Context, p *provisionPlan, arch sshprov.Arch) error {
	_, err := pr.installerFor(p).Install(ctx, p.Target, arch)
	return err
}

// installerFor is the installer for a plan: the package source and the uploaded files are the plan's own (the person's choice at the run, the files this hub saved), never a path from a request.
func (pr *Provisioner) installerFor(p *provisionPlan) sshprov.Installer {
	in := sshprov.Installer{
		Runner:   pr.runner,
		Version:  pr.version,
		Helper:   sshprov.HelperPath(),
		Progress: func(_, state, detail string) { p.setStep("install", state, detail) },
	}
	p.mu.Lock()
	in.Source = p.pkgSource
	p.mu.Unlock()
	if in.Source == sshprov.SourceUpload {
		in.Upload = p.uploadedFor()
	}
	return in
}

var labelUnsafe = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// setupAcceptanceLabel is who the acceptance is recorded for: the hub's owner at this hub's computer, "hub-owner@<host>", in the label alphabet the far side checks.
func setupAcceptanceLabel() string {
	host, _ := os.Hostname()
	host = strings.Trim(labelUnsafe.ReplaceAllString(host, "-"), "-.")
	if host == "" {
		host = "hub"
	}
	l := "hub-owner@" + host
	if len(l) > 64 {
		l = l[:64]
	}
	return l
}

// termsPayload is the acceptance the far Coral reads on stdin: this hub's terms version and the digest of its text (the far Coral is the same release and refuses anything else), and who.
func termsPayload(by string) []byte {
	b, _ := json.Marshal(map[string]string{"version": license.EULAVersion, "sha256": terms.EULADigest(), "by": by})
	return b
}

func newPlanID() string {
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}

// Options handles GET /api/servers/provision/options: what the setup dialog needs before a plan: the Host names of the hub user's SSH config (names only, concrete ones), the label the acceptance is recorded
// under, and whether one is recorded at all (not on a tier that skips the EULA).
func (pr *Provisioner) Options(w http.ResponseWriter, r *http.Request) {
	hosts, _ := sshprov.ConfigHosts(pr.configs())
	if hosts == nil {
		hosts = []string{}
	}
	required, _ := pr.eula()
	writeJSON(w, http.StatusOK, map[string]any{
		"hosts":              hosts,
		"acceptance_label":   setupAcceptanceLabel(),
		"records_acceptance": required,
	})
}

// failPanicked fails a plan whose run panicked: the step that was running is failed and the plan says, in one fixed sentence, that it stopped. Nothing of the panic is in the sentence.
func (pr *Provisioner) failPanicked(p *provisionPlan) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range p.steps {
		if p.steps[i].State == stepRunning || p.steps[i].State == stepPending {
			p.steps[i].State, p.steps[i].Detail = stepFailed, "Something went wrong inside this hub."
			break
		}
	}
	p.phase, p.failure = phaseFailed, "Something went wrong inside this hub, so the setup stopped. Nothing more was done."
}

// ForgetKey handles POST /api/servers/provision/{plan}/forget-key: the owner's answer to a host key that changed. Only a person at the dashboard. It removes the key the hub's OWN ssh_known_hosts holds for this computer
// (never the person's ~/.ssh/known_hosts, and no other host), then puts the setup back at the start so the next connect scans the computer again and shows its current key to confirm: the key is never accepted here.
func (pr *Provisioner) ForgetKey(w http.ResponseWriter, r *http.Request) {
	if !humanInputCaller(r) {
		provisionPersonOnly(w)
		return
	}
	p := pr.plan(chi.URLParam(r, "plan"))
	if p == nil {
		errNotFound(w, "no such setup")
		return
	}
	p.mu.Lock()
	ok := p.phase == phaseFailed && p.keyChanged
	p.mu.Unlock()
	if !ok {
		errConflict(w, "this setup did not stop on a changed host key")
		return
	}
	name := pr.runner.HostKeyName(r.Context(), p.Target)
	if name == "" {
		errBadRequest(w, "the name this computer's key is kept under could not be worked out: remove its line from ssh_known_hosts in Coral's data folder")
		return
	}
	saved, _ := sshprov.SavedHostKeys(r.Context(), pr.known(), name) // what is about to go, for the owner to compare with what the computer presents next
	if err := sshprov.ForgetHostKey(r.Context(), pr.known(), name); err != nil {
		slog.Info("[provision] could not forget a host key", "plan", p.ID, "error", err.Error())
		errInternalServer(w, "could not remove the saved host key")
		return
	}
	pr.runner.CloseShared(r.Context(), p.Target)                                     // a session made under the key that was just forgotten is not used again (#12221)
	slog.Info("[provision] the owner forgot a host key", "plan", p.ID, "host", name) // the host is a name the owner typed or their own ssh config names, never a key
	p.mu.Lock()
	p.phase, p.keyChanged, p.failure, p.keys = phasePlanned, false, "", nil
	p.forgotten = p.forgotten[:0]
	for _, k := range saved {
		p.forgotten = append(p.forgotten, provisionKey{Host: k.Host, Type: k.Type, Fingerprint: k.Fingerprint})
	}
	p.steps = planSteps()
	if p.Kind == kindConnect {
		p.steps = connectSteps()
	}
	p.mu.Unlock()
	writeJSON(w, http.StatusOK, p.view())
}

// sameKeyFingerprints reports whether the fingerprints the page echoed are exactly those of the keys held under the plan: the same set, each one once, none missing and none extra, and at least one. Nothing is trusted on less.
func sameKeyFingerprints(held []sshprov.HostKey, echoed []string) bool {
	if len(held) == 0 || len(echoed) != len(held) {
		return false
	}
	want := map[string]int{}
	for _, k := range held {
		want[k.Fingerprint]++
	}
	for _, f := range echoed {
		if want[f] == 0 {
			return false
		}
		want[f]--
	}
	return true
}

// macRefusalSentence is what a person reads when a Mac's or a Windows PC's start refused for one of its own reasons (tasks #23945, #24046); "" for any other error. again is how the sentence ends: what to do once it is fixed.
func macRefusalSentence(err error, again string) string {
	switch {
	case errors.Is(err, sshprov.ErrWinNobodyLoggedIn):
		return "Nobody is logged on at that Windows PC as this user, so Coral was not started: it runs in that user's own session, where its agents' sign-ins are. Log on to that PC as this user, then " + again + "."
	case errors.Is(err, sshprov.ErrWinPortUnknown):
		return "Coral could not tell whether the port is free on that Windows PC, so it was not started. Choose another port or check what is using this one, then " + again + "."
	case errors.Is(err, sshprov.ErrWinNotOurs):
		return "That Windows PC has a scheduled task named Coral Server that this Coral did not make, or that was changed outside Coral (for example its restart file is gone), so it was left alone and Coral was not started. Delete that task in Task Scheduler on that PC (or rename it), then " + again + "."
	case errors.Is(err, sshprov.ErrWinFolderOpen):
		return "The Coral folder on that Windows PC (in this user's AppData\\Local) is not private to this user, or its path is not one Coral can use, so nothing was started. Delete the folder Coral-server there, then " + again + "."
	case errors.Is(err, sshprov.ErrNobodyLoggedIn):
		return "Nobody is logged in at that Mac as this user, so Coral was not started: its agents need that login. Log in on that Mac as this user, then " + again + "."
	case errors.Is(err, sshprov.ErrPortUnknown):
		return "Coral could not tell whether the port is free on that Mac, so it was not started. Choose another port or check what is using this one, then " + again + "."
	case errors.Is(err, sshprov.ErrNoInstanceID):
		return "Coral on that computer has no instance id yet, so it was not started. Please " + again + "."
	case errors.Is(err, sshprov.ErrMacDaemonNeedsAdmin):
		return "Coral on that Mac starts when the Mac starts, through a service only an administrator can change, and sudo there asks for a password, so it could not be started or updated from here. Run on that Mac: sudo launchctl kickstart -k system/dev.coral.server.boot (to start it), or turn off \"Start Coral when this computer starts\" after removing the service by hand with: sudo launchctl bootout system/dev.coral.server.boot && sudo rm /Library/LaunchDaemons/dev.coral.server.boot.plist. Then " + again + "."
	case errors.Is(err, sshprov.ErrNotOurs):
		return "That Mac has a start-up file for Coral that this Coral did not write, so it was left alone and Coral was not started. Remove or rename ~/Library/LaunchAgents/dev.coral.server.plist on that Mac, then " + again + "."
	}
	return ""
}

// windowsPortInUse is the sentence for a port another program holds on a Windows PC: the lines the page shows to stop a process are for Linux and Mac, so it names the port and says to choose another.
func windowsPortInUse(err error) string {
	var pe *sshprov.PortInUseError
	port := sshprov.DefaultPort
	if errors.As(err, &pe) && pe.Port != 0 {
		port = pe.Port
	}
	return fmt.Sprintf("Port %d is already in use on that Windows PC, so Coral was not started. Nothing was stopped. Choose another port.", port)
}
