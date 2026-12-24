package routes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/consoletest"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/license"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/hubowner"
	terms "github.com/subgentic/coral/pkg/license"
)

const (
	provInstance = "0123456789abcdef0123456789abcdef"
	provKey      = "PROVISION-REMOTE-KEY-0123456789abcdef"
)

type provEnv struct {
	ownerGiven []string // the secrets installOwner was handed
	ownerErr   error    // what installOwner answers
	e          *rsEnv
	p          *Provisioner
	dir        string
	router     chi.Router
	known      string
	sshLog     string
	keyBlob    string
}

// newProvEnv wires a Provisioner to a fake ssh and a fake ssh-keyscan. mode: "known" (the host key is in known_hosts: ssh answers), "unknown" (ssh exits 255 with the host key refusal until the key is trusted),
// "changed" (the key has changed).
func newProvEnv(t *testing.T, mode, uname string, tmux bool) *provEnv {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake ssh is a shell script")
	}
	e := newRSEnv(t)
	dir := t.TempDir()
	known := filepath.Join(dir, "known_hosts")
	log := filepath.Join(dir, "ssh.log")
	blob := make([]byte, 4, 64)
	binary.BigEndian.PutUint32(blob, 11)
	blob = append(blob, "ssh-ed25519"...)
	blob = append(blob, 0, 0, 0, 8, 1, 2, 3, 4, 5, 6, 7, 8)
	b64 := base64.StdEncoding.EncodeToString(blob)
	tm := "1"
	if tmux {
		tm = "0"
	}
	script := `#!/bin/sh
for a in "$@"; do last="$a"; echo "$a" >> '` + log + `'; done
if [ -e '` + filepath.Join(dir, "winhost") + `' ]; then
  case "$last" in
    *"uname -sm"*) echo "'sh' is not recognized as an internal or external command," >&2; exit 1;;
    *"cmd /d /c"*) cat '` + filepath.Join(dir, "windetect") + `'; exit 0;;
    *"-EncodedCommand"*) cat '` + filepath.Join(dir, "wininfo") + `' 2>/dev/null; exit 0;;
  esac
fi
case "$last" in
  *"uname -sm"*)
    case "` + mode + `" in
      known) echo '` + uname + `'; exit 0;;
      gone) if [ ! -e '` + filepath.Join(dir, "seen") + `' ]; then touch '` + filepath.Join(dir, "seen") + `'; echo '` + uname + `'; exit 0; fi; cat '` + filepath.Join(dir, "stderr") + `' >&2; exit 255;;
      changed) echo '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@' >&2; exit 255;;
      unknown) if grep -q 'box.example.com' '` + known + `' 2>/dev/null; then echo '` + uname + `'; exit 0; fi; echo 'Host key verification failed.' >&2; exit 255;;
    esac;;
  *urandom*) echo 0123456789abcdef0123456789abcdef; exit 0;; # the instance id the far computer makes (task #24448: it is made before the start)
  *"command -v tmux"*) exit ` + tm + `;;
  *"sw_vers -productVersion"*) cat '` + filepath.Join(dir, "macver") + `' 2>/dev/null || echo 14.6.1; exit 0;;
  *"%04X"*) [ -e '` + filepath.Join(dir, "portheld") + `' ] && exit 2; exit 0;;
  *" api-key --home "*) [ -e '` + filepath.Join(dir, "haskey") + `' ] && echo ` + provKey + `; exit 0;;
esac
exit 0
`
	require.NoError(t, os.WriteFile(filepath.Join(dir, "ssh"), []byte(script), 0o700))
	scan := "#!/bin/sh\necho 'box.example.com ssh-ed25519 " + b64 + "'\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "ssh-keyscan"), []byte(scan), 0o700))
	pe := &provEnv{}
	pr := NewProvisioner(e.h.store)
	pr.runner = sshprov.Runner{SSH: filepath.Join(dir, "ssh"), KeyScan: filepath.Join(dir, "ssh-keyscan")}
	pr.configs = func() string { return filepath.Join(dir, "config") }
	pr.eula = func() (bool, bool) { return true, true } // a tier that asks for the terms, and a hub whose own marker holds the current ones
	pr.known = func() string { return known }
	pr.install = func(_ context.Context, p *provisionPlan, _ sshprov.Arch) error { // no network in a route test: the installer has its own tests
		p.setStep("install", stepOK, "Installed.")
		return nil
	}
	pr.startRemote = func(context.Context, *provisionPlan) (string, string, error) { return provInstance, provKey, nil }
	pr.installOwner = func(_ context.Context, _ *provisionPlan, secret string) error { // what the far Coral's hub-owner-secret would be given on stdin
		pe.ownerGiven = append(pe.ownerGiven, secret)
		return pe.ownerErr
	}
	pr.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: "9.9.9"}
	}
	r := chi.NewRouter()
	r.Post("/api/servers/provision/plan", pr.Plan)
	r.Post("/api/servers/provision/{plan}/connect", pr.Connect)
	r.Post("/api/servers/provision/{plan}/run", pr.Run)
	r.Post("/api/servers/provision/{plan}/upload", pr.Upload)
	r.Get("/api/servers/provision/options", pr.Options)
	r.Get("/api/servers/provision", pr.List)
	r.Get("/api/servers/provision/{plan}", pr.Status)
	r.Post("/api/servers/provision/{plan}/forget-key", pr.ForgetKey)
	r.Delete("/api/servers/provision/{plan}", pr.Cancel)
	pe.e, pe.p, pe.dir, pe.router, pe.known, pe.sshLog, pe.keyBlob = e, pr, dir, r, known, log, b64
	// A run is a background writer in the folder above (ssh.log, config): a test that does not wait for it leaves it writing when the folder is removed ('TempDir RemoveAll cleanup: directory not empty', #13709, #11635). Cleanups run last in, first out, so this one runs before that removal.
	t.Cleanup(pe.quiesce)
	return pe
}

// do sends the request as the dashboard's person (the identity layer's classification of a signed-in browser).
func (pe *provEnv) do(method, path string, body any) (int, map[string]any) {
	return pe.send(true, method, path, body)
}

func (pe *provEnv) send(person bool, method, path string, body any) (int, map[string]any) {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	if person {
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
	}
	w := httptest.NewRecorder()
	pe.router.ServeHTTP(w, req)
	return w.Code, decodeMap(w)
}

func decodeMap(w *httptest.ResponseRecorder) map[string]any {
	m := map[string]any{}
	_ = jsonUnmarshal(w.Body.Bytes(), &m)
	return m
}

// quiesce waits (up to 30 s) until no plan is connecting, trusting or running, so no goroutine of the Provisioner still writes into the test's folder.
func (pe *provEnv) quiesce() {
	busy := func() bool {
		pe.p.mu.Lock()
		plans := make([]*provisionPlan, 0, len(pe.p.plans))
		for _, p := range pe.p.plans {
			plans = append(plans, p)
		}
		pe.p.mu.Unlock()
		for _, p := range plans {
			p.mu.Lock()
			ph := p.phase
			p.mu.Unlock()
			if ph == phaseRunning || ph == phaseTrusting || ph == phaseConnecting {
				return true
			}
		}
		return false
	}
	for end := time.Now().Add(30 * time.Second); busy() && time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
	}
}

func (pe *provEnv) waitPhase(t *testing.T, plan, want string) map[string]any {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		_, v := pe.do("GET", "/api/servers/provision/"+plan, nil)
		if v["phase"] == want || time.Now().After(deadline) {
			require.Equal(t, want, v["phase"], "%v", v)
			return v
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestProvisionPlanValidatesAndConnectsNothing(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	for _, bad := range []map[string]any{
		{}, {"target": "x"}, {"target": "user@-oProxyCommand=x"}, {"target": "user@box.example.com;id"}, {"target": "user@box.example.com", "alias": "x"},
		{"alias": "not-in-config"}, {"alias": "-oProxyCommand=x"}, {"target": "user@box.example.com", "mode": "systemd"},
	} {
		code, v := pe.do("POST", "/api/servers/provision/plan", bad)
		assert.Equal(t, 400, code, "%v %v", bad, v)
	}
	code, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com:2222", "label": "Build box"})
	require.Equal(t, 201, code, "%v", v)
	assert.Equal(t, "planned", v["phase"])
	assert.Equal(t, "ssh-box-example-com", v["server_id"])
	assert.Equal(t, "user@box.example.com:2222", v["target"])
	assert.Len(t, v["steps"], 5)
	if b, err := os.ReadFile(pe.sshLog); err == nil && len(b) > 0 {
		t.Errorf("a plan started ssh: %s", b)
	}
}

func TestProvisionRefusesAnIdThatIsTaken(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, err := pe.e.h.store.AddSSH(context.Background(), "ssh-box-example-com", "Taken", "u@other", 8420, "inst-1", routeSecret)
	require.NoError(t, err)
	code, _ := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	assert.Equal(t, 409, code)
}

func TestProvisionUnknownHostShowsTheScannedKeyAndTrustsOnlyThatAfterAccept(t *testing.T) {
	pe := newProvEnv(t, "unknown", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)

	code, v := pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, 200, code)
	require.Equal(t, "needs_keys", v["phase"], "%v", v)
	keys := v["host_keys"].([]any)
	require.Len(t, keys, 1)
	sum := sha256.Sum256(mustB64(t, pe.keyBlob))
	assert.Equal(t, "SHA256:"+base64.RawStdEncoding.EncodeToString(sum[:]), keys[0].(map[string]any)["fingerprint"])
	_, err := os.Stat(pe.known)
	assert.True(t, os.IsNotExist(err), "a key was trusted before the owner accepted it")

	// no acceptance of the keys: nothing runs, whatever else the request says
	code, _ = pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
	assert.Equal(t, 400, code)
	code, _ = pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	assert.Equal(t, 400, code)
	_, err = os.Stat(pe.known)
	assert.True(t, os.IsNotExist(err))

	// a bare accept_keys, or one that echoes other fingerprints than the ones shown, is refused whatever else it says (#13088): the confirmation is of THESE keys
	shown := keys[0].(map[string]any)["fingerprint"].(string)
	base := map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "accept_keys": true}
	withFPs := func(f ...string) map[string]any {
		m := map[string]any{}
		for k, v := range base {
			m[k] = v
		}
		m["key_fingerprints"] = f
		return m
	}
	for name, body := range map[string]map[string]any{
		"bare true":          base,
		"empty list":         withFPs(),
		"another key":        withFPs("SHA256:" + base64.RawStdEncoding.EncodeToString(make([]byte, 32))),
		"shown plus another": withFPs(shown, "SHA256:other"),
		"shown twice":        withFPs(shown, shown),
		"a prefix":           withFPs(shown[:len(shown)-1]),
		"wrong case":         withFPs(strings.ToLower(shown)),
	} {
		code, rv := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
		assert.Equal(t, 400, code, name)
		assert.Contains(t, rv["error"], "not the ones this computer has now", name)
		_, err = os.Stat(pe.known)
		assert.True(t, os.IsNotExist(err), name+": a key was trusted on a confirmation of other keys")
	}
	_, vv := pe.do("GET", "/api/servers/provision/"+plan, nil)
	assert.Equal(t, "needs_keys", vv["phase"], "a refused confirmation leaves the plan waiting for the real one")
	// a key that changed between the scan and the click: the plan now holds another key, so the fingerprint the person confirmed is stale and nothing is trusted
	pl := pe.p.plan(plan)
	pl.mu.Lock()
	held := pl.keys
	pl.keys = []sshprov.HostKey{{Host: "box.example.com", Type: "ssh-ed25519", Blob: "AAAA", Fingerprint: "SHA256:changedkey"}}
	pl.mu.Unlock()
	code, rv := pe.do("POST", "/api/servers/provision/"+plan+"/run", withFPs(shown))
	assert.Equal(t, 400, code, "a confirmation of the key that was shown, for a plan that now holds another")
	assert.Contains(t, rv["error"], "not the ones this computer has now")
	pl.mu.Lock()
	pl.keys = held
	pl.mu.Unlock()

	// a key sent by the browser is not read at all: the one trusted is the scanned one
	code, v = pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "accept_keys": true, "key_fingerprints": []string{shown}, "host_keys": []map[string]string{{"host": "evil", "type": "ssh-ed25519", "blob": "AAAA"}}})
	require.Equal(t, 202, code, "%v", v)
	b, err := os.ReadFile(pe.known)
	require.NoError(t, err)
	assert.Equal(t, "box.example.com ssh-ed25519 "+pe.keyBlob+"\n", string(b))
	st, _ := os.Stat(pe.known)
	assert.Equal(t, os.FileMode(0o600), st.Mode().Perm())

	done := pe.waitPhase(t, plan, "done")
	steps := done["steps"].([]any)
	assert.Equal(t, "ok", steps[0].(map[string]any)["state"])
	assert.Equal(t, "ok", steps[1].(map[string]any)["state"])
	assert.Equal(t, "ok", steps[2].(map[string]any)["state"])
	assert.Equal(t, "ok", steps[3].(map[string]any)["state"])
	assert.Equal(t, "ok", steps[4].(map[string]any)["state"])
	srv, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	require.NoError(t, err)
	assert.Equal(t, "ssh", srv.Transport)
	assert.Equal(t, "user@box.example.com:22", srv.SSHTarget)
	assert.Equal(t, 8420, srv.RemotePort)
	assert.Equal(t, provInstance, srv.InstanceID)
	assert.Equal(t, "online", srv.Status)
	key, err := pe.e.h.store.DecryptedKey(context.Background(), "ssh-box-example-com")
	require.NoError(t, err)
	assert.Equal(t, provKey, key)
	raw, _ := json.Marshal(done)
	assert.NotContains(t, string(raw), provKey, "the remote's key is in the plan's answer")
	assert.NotContains(t, string(raw), provInstance)
}

func TestProvisionRefusesAChangedHostKeyAndNeverOffersIt(t *testing.T) {
	pe := newProvEnv(t, "changed", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	code, v := pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, "failed", v["phase"])
	assert.Nil(t, v["host_keys"])
	assert.Contains(t, v["error"], "has changed")
	assert.Contains(t, v["error"], "ssh_known_hosts in Coral's data folder", "the changed-key sentence names the hub's own file, not the person's")
	assert.NotContains(t, v["error"], "fix known_hosts yourself")
	code, _ = pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "accept_keys": true})
	assert.Equal(t, 409, code)
	_, err := os.Stat(pe.known)
	assert.True(t, os.IsNotExist(err))
}

func TestProvisionDetectStopsOnAnUnsupportedSystem(t *testing.T) {
	for name, c := range map[string]struct {
		uname string
		tmux  bool
		want  string
	}{
		"freebsd":        {"FreeBSD amd64", true, "not supported"},
		"mac on powerpc": {"Darwin ppc", true, "not supported"},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", c.uname, c.tmux)
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			require.Equal(t, "connected", v["phase"], "%v", v)
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
			require.Equal(t, 202, code)
			failed := pe.waitPhase(t, plan, "failed")
			assert.Contains(t, failed["error"], c.want)
		})
	}
}

// A Mac (task #23910): macOS 13 or later is set up; an older one stops at the check with the sentence that points to the Mac app and says plain HTTP; a version that is not one is refused too (Security's SHOULD 8 and 9).
func TestProvisionDetectMac(t *testing.T) {
	for name, c := range map[string]struct{ ver, phase, want string }{
		"macOS 14":       {"14.6.1", "done", "Darwin arm64"},
		"macOS 13":       {"13.0", "done", "Darwin arm64"},
		"macOS 12":       {"12.7.6", "failed", "older than 13"},
		"plain HTTP":     {"12.7.6", "failed", "plain HTTP unless the Mac serves TLS"},
		"not a version":  {"macOS Sonoma", "failed", "could not read that Mac's macOS version"},
		"hostile answer": {"14.0; reboot", "failed", "could not read that Mac's macOS version"},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Darwin arm64", false) // the Mac package carries its own tmux, so none there is no obstacle
			require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "macver"), []byte(c.ver+"\n"), 0o600))
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			require.Equal(t, "connected", v["phase"], "%v", v)
			assert.Equal(t, true, v["tmux"], "a Mac has the bundled tmux")
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "backend": "tmux"})
			require.Equal(t, 202, code)
			got := pe.waitPhase(t, plan, c.phase)
			if c.phase == "failed" {
				assert.Contains(t, got["error"], c.want)
			} else {
				assert.Contains(t, fmt.Sprint(got["steps"]), c.want)
			}
		})
	}
}

// The backend is the person's choice (#12233), and unchosen it is tmux where the computer has it, pty where it has not (#26586); tmux when chosen and installed there; tmux chosen where it is not installed stops at the check,
// before anything is installed. The connect step tells the page whether the computer has tmux.
func TestProvisionBackendChoice(t *testing.T) {
	for name, c := range map[string]struct {
		tmux    bool
		backend string
		phase   string
		want    string
	}{
		"default, no tmux":    {false, "", "done", "tmux isn't installed on that computer, so Coral uses its own terminal."},
		"default, tmux there": {true, "", "done", "tmux found: its agents survive a restart of Coral."},
		"pty chosen":          {true, "pty", "done", "pty backend"},
		"tmux chosen":         {true, "tmux", "done", "tmux found: its agents survive a restart of Coral."},
		"tmux chosen, none":   {false, "tmux", "failed", "tmux was chosen, but it is not installed on that computer."},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Linux x86_64", c.tmux)
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			assert.Equal(t, "pty", v["backend"], "the default")
			_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			require.Equal(t, "connected", v["phase"], "%v", v)
			assert.Equal(t, c.tmux, v["tmux"], "the page is told whether that computer has tmux")
			body := map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}
			if c.backend != "" {
				body["backend"] = c.backend
			}
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
			require.Equal(t, 202, code)
			got := pe.waitPhase(t, plan, c.phase)
			var detect map[string]any
			for _, st := range got["steps"].([]any) {
				if m := st.(map[string]any); m["name"] == "detect" {
					detect = m
				}
			}
			require.NotNil(t, detect, "%v", got)
			if c.phase == "done" {
				assert.Equal(t, "ok", detect["state"], "%v", detect)
				assert.Contains(t, detect["detail"], c.want)
			} else {
				assert.Contains(t, got["error"], c.want)
			}
		})
	}
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"backend": "screen"})
	assert.Equal(t, 400, code, "only pty or tmux")
}

func TestProvisionLimitsPlansAndCancels(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	first := pe.hold(t, provisionMaxActing, phaseRunning)[0] // task #26574: only actions under way count
	code, _ := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@one-more.example.com"})
	assert.Equal(t, http.StatusTooManyRequests, code)
	code, _ = pe.do("DELETE", "/api/servers/provision/"+first, nil)
	assert.Equal(t, 200, code)
	code, _ = pe.do("GET", "/api/servers/provision/"+first, nil)
	assert.Equal(t, 404, code)
	code, _ = pe.do("POST", "/api/servers/provision/nope/connect", nil)
	assert.Equal(t, 404, code)
}

func TestProvisionAliasMustBeInTheOwnersSSHConfig(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "config"), []byte("Host build-box\n  HostName 10.0.0.2\n"), 0o600))
	code, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"alias": "build-box"})
	require.Equal(t, 201, code, "%v", v)
	assert.Equal(t, "ssh-build-box", v["server_id"])
	assert.Equal(t, "build-box (from your SSH config)", v["target"])
}

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }

func mustB64(t *testing.T, s string) []byte {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(s)
	require.NoError(t, err)
	return b
}

// A script with the hub's API key is automation, not the person who accepts the terms or pins a host key.
func TestProvisionConnectAndRunAreAPersonsNotAScripts(t *testing.T) {
	pe := newProvEnv(t, "unknown", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	code, v := pe.send(false, "POST", "/api/servers/provision/"+plan+"/connect", nil)
	assert.Equal(t, 403, code, "%v", v)
	assert.Equal(t, "operator_only", v["code"])
	_, st := pe.do("GET", "/api/servers/provision/"+plan, nil)
	assert.Equal(t, "planned", st["phase"], "a refused connect changed the plan")
	if b, err := os.ReadFile(pe.sshLog); err == nil && len(b) > 0 {
		t.Errorf("a script's connect started ssh: %s", b)
	}
	_, _ = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	code, _ = pe.send(false, "POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "accept_keys": true})
	assert.Equal(t, 403, code)
	_, err := os.Stat(pe.known)
	assert.True(t, os.IsNotExist(err), "a script pinned a host key")
}

// Two Set up requests at once start one run, and the keys are written once.
func TestProvisionTwoRunsAtOnceStartOne(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", v["phase"], "%v", v)
	var mu sync.Mutex
	codes := map[int]int{}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
			mu.Lock()
			codes[code]++
			mu.Unlock()
		}()
	}
	wg.Wait()
	assert.Equal(t, 1, codes[202], "%v", codes)
	assert.Equal(t, 7, codes[409], "%v", codes)
}

func TestKnownSystemKeepsOnlyWhatWeSupport(t *testing.T) {
	assert.Equal(t, "Linux x86_64", knownSystem("Linux x86_64\n"))
	assert.Equal(t, "Linux aarch64", knownSystem("Linux aarch64"))
	assert.Equal(t, "Darwin arm64", knownSystem("Darwin arm64\n"), "a Mac (task #23910)")
	assert.Equal(t, "Darwin x86_64", knownSystem("Darwin x86_64"))
	for _, s := range []string{"", "Darwin ppc", "Darwin arm64; reboot", "Darwin arm64\nwelcome", "Linux x86_64; rm -rf ~", "Linux x86_64\nwelcome to box", "\x1b[31mLinux x86_64", "Linux armv7l"} {
		assert.Equal(t, "", knownSystem(s), "%q", s)
	}
}

func TestProvisionInstallFailureIsAFixedSentence(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.install = func(context.Context, *provisionPlan, sshprov.Arch) error {
		return &sshprov.ErrInstall{Step: "install", Msg: "The release could not be verified, so nothing was installed."}
	}
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	require.Equal(t, 202, code)
	failed := pe.waitPhase(t, plan, "failed")
	assert.Equal(t, "The release could not be verified, so nothing was installed.", failed["error"])
	steps := failed["steps"].([]any)
	assert.Equal(t, "failed", steps[2].(map[string]any)["state"])

	// an error that is not the installer's own words is not shown
	pe2 := newProvEnv(t, "known", "Linux x86_64", true)
	pe2.p.install = func(context.Context, *provisionPlan, sshprov.Arch) error {
		return errors.New("scp: /home/user/.ssh/id_rsa: permission denied")
	}
	_, v = pe2.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan = v["plan"].(string)
	pe2.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	pe2.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	failed = pe2.waitPhase(t, plan, "failed")
	assert.Equal(t, "Could not install Coral on that computer.", failed["error"])
	b, _ := json.Marshal(failed)
	assert.NotContains(t, string(b), "id_rsa")
}

func runToEnd(t *testing.T, pe *provEnv, want string) map[string]any {
	t.Helper()
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", v["phase"], "%v", v)
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	require.Equal(t, 202, code)
	return pe.waitPhase(t, plan, want)
}

func TestProvisionTellsTheHubWhenItRegistersAServer(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	var mu sync.Mutex
	var heard []string
	pe.p.SetStatusListener(func(id, status string) { mu.Lock(); heard = append(heard, id+":"+status); mu.Unlock() })
	runToEnd(t, pe, "done")
	mu.Lock()
	defer mu.Unlock()
	assert.Equal(t, []string{"ssh-box-example-com:online"}, heard)
}

func TestProvisionRegistersNothingWhenTheHubCannotReachTheNewServer(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: "ssh: connect to host box.example.com port 22: Connection refused"}
	}
	failed := runToEnd(t, pe, "failed")
	assert.Equal(t, "Coral started, but this hub could not reach it over SSH.", failed["error"])
	_, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	assert.Error(t, err)
	b, _ := json.Marshal(failed)
	assert.NotContains(t, string(b), "Connection refused")
}

func TestProvisionNeverTakesAnotherServersPlaceOrKey(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, err := pe.e.h.store.AddSSH(context.Background(), "old-name", "Old", "u@other.example.com:22", 8420, provInstance, "the-old-servers-key-0123456789")
	require.NoError(t, err)
	failed := runToEnd(t, pe, "failed")
	assert.Equal(t, "That computer is already registered under another name.", failed["error"])
	key, _ := pe.e.h.store.DecryptedKey(context.Background(), "old-name")
	assert.Equal(t, "the-old-servers-key-0123456789", key, "the existing server's key was replaced")
	_, err = pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	assert.Error(t, err)
}

func TestProvisionStartFailureIsAFixedSentenceAndHidesTheCause(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.startRemote = func(context.Context, *provisionPlan) (string, string, error) {
		return "", "", errors.New("tmux: /home/user/.ssh/secret: no server running " + provKey)
	}
	failed := runToEnd(t, pe, "failed")
	assert.Equal(t, "Could not start Coral on that computer.", failed["error"])
	b, _ := json.Marshal(failed)
	assert.NotContains(t, string(b), provKey)
	assert.NotContains(t, string(b), "secret")
	steps := failed["steps"].([]any)
	assert.Equal(t, "failed", steps[3].(map[string]any)["state"])
	assert.Equal(t, "pending", steps[4].(map[string]any)["state"])
}

func TestTermsPayloadAndLabelMatchWhatTheFarSideAccepts(t *testing.T) {
	label := setupAcceptanceLabel()
	assert.Regexp(t, `^[A-Za-z0-9._@-]{1,64}$`, label)
	assert.True(t, strings.HasPrefix(label, "hub-owner@"))
	var p map[string]string
	require.NoError(t, json.Unmarshal(termsPayload(label), &p))
	assert.Equal(t, license.EULAVersion, p["version"])
	assert.Equal(t, terms.EULADigest(), p["sha256"])
	assert.Equal(t, label, p["by"])
	assert.Len(t, p, 3, "no other field: the far side refuses one")
}

// The acceptance the far computer records is this hub's own, made by the server from its EULA marker: a request that names its own terms, or none, changes nothing (Security's #138835).
func TestProvisionRunUsesTheHubsOwnAcceptanceWhateverTheRequestSends(t *testing.T) {
	for name, body := range map[string]map[string]any{
		"none":       {},
		"wrong":      {"accept_terms": true, "terms_sha256": strings.Repeat("0", 64)},
		"upper case": {"accept_terms": true, "terms_sha256": strings.ToUpper(terms.EULADigest())},
		"a version":  {"accept_terms": true, "terms_sha256": terms.EULADigest(), "version": "1999-01-01", "by": "someone-else"},
	} {
		pe := newProvEnv(t, "known", "Linux x86_64", true)
		_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
		plan := v["plan"].(string)
		pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
		code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
		require.Equal(t, 202, code, name)
		pl := pe.p.plan(plan)
		pl.mu.Lock()
		got := pl.acceptance
		pl.mu.Unlock()
		assert.Equal(t, string(termsPayload(setupAcceptanceLabel())), string(got), "%s: the far Coral is given the hub's own version, digest and label", name)
	}
}

// A tier that requires the terms, with no marker for the current ones, does nothing and says one fixed sentence; the request's own digest does not stand in for the marker.
func TestProvisionRunWithoutTheHubsEULAMarkerDoesNothing(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.eula = func() (bool, bool) { return true, false }
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	for _, body := range []map[string]any{{}, {"accept_terms": true, "terms_sha256": terms.EULADigest()}} {
		code, v := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
		assert.Equal(t, 409, code)
		assert.Contains(t, fmt.Sprint(v), noEULAMarker)
	}
	_, st := pe.do("GET", "/api/servers/provision/"+plan, nil)
	assert.Equal(t, "connected", st["phase"], "a refused run changed the plan")
	assert.Nil(t, pe.p.plan(plan).acceptance)
	if b, err := os.ReadFile(pe.sshLog); err == nil && strings.Contains(string(b), "package.tar.gz") {
		t.Error("a run with no marker started work")
	}
	// once the hub's own marker is there, the same plan runs
	pe.p.eula = func() (bool, bool) { return true, true }
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
	assert.Equal(t, 202, code)
	pe.waitPhase(t, plan, "done") // the run is a background writer in the test's folder: wait for it, or the folder is removed under it (#11635)
}

// startBriefly runs the real start step against the fake ssh, which starts nothing and so never has a key: the step is cut after a second, and what it asked of ssh is in the log.
func startBriefly(pe *provEnv, plan string) {
	// Run already started this plan's own goroutine, which writes the plan (Target.OS) and reads the Provisioner's version: the start step below is that goroutine's job in production, never a second one's.
	// Wait for it to end first, so this call is the only one touching the plan (a data race under -race otherwise, #29215).
	pl := pe.p.plan(plan)
	pl.mu.Lock()
	ended := pl.ended
	pl.mu.Unlock()
	if ended != nil {
		select {
		case <-ended:
		case <-time.After(30 * time.Second):
			panic("startBriefly: the plan's run did not end")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	pe.p.version = "2.0.10" // a release name the remote command list accepts
	_, _, _ = pe.p.realStartRemote(ctx, pe.p.plan(plan))
}

// A tier that skips the EULA installs its own build on the far computer, which skips it too: setup goes ahead with no acceptance passed and no refusal, and the far side is not asked to record one.
func TestProvisionRunOnATierThatSkipsTheEULAPassesNoAcceptance(t *testing.T) {
	for name, marker := range map[string]bool{"no marker": false, "a marker": true} {
		pe := newProvEnv(t, "known", "Linux x86_64", true)
		pe.p.eula = func() (bool, bool) { return false, marker }
		_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
		plan := v["plan"].(string)
		pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
		code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
		require.Equal(t, 202, code, name)
		assert.Nil(t, pe.p.plan(plan).acceptance, name)
		_, o := pe.do("GET", "/api/servers/provision/options", nil)
		assert.Equal(t, false, o["records_acceptance"], name)

		// the start step asks the far Coral to record an acceptance only when Run made one
		startBriefly(pe, plan)
		b, _ := os.ReadFile(pe.sshLog)
		assert.Contains(t, string(b), "tmux has-session", name+": the start step reached ssh, so the absence below means something")
		assert.NotContains(t, string(b), "accept-terms", name)
	}
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
	startBriefly(pe, plan)
	b, _ := os.ReadFile(pe.sshLog)
	assert.Contains(t, string(b), "accept-terms", "a tier that asks for the terms records the hub's acceptance")
}

func TestProvisionOptionsListHostsAndTheLabelTheAcceptanceIsRecordedUnder(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "config"), []byte("Host build-box *.wild !no\nHost -oProxyCommand=x\nHost second\n"), 0o600))
	code, v := pe.do("GET", "/api/servers/provision/options", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, []any{"build-box", "second"}, v["hosts"])
	assert.NotContains(t, v, "terms", "the dialog shows no terms and asks for no acceptance")
	assert.Equal(t, true, v["records_acceptance"])
	assert.Equal(t, setupAcceptanceLabel(), v["acceptance_label"])
	// an empty config is an empty list, not null
	require.NoError(t, os.Remove(filepath.Join(pe.dir, "config")))
	_, v = pe.do("GET", "/api/servers/provision/options", nil)
	assert.Equal(t, []any{}, v["hosts"])
}

// The 429 for too many setups at once is a per-action limit: marked, so the dashboard does not pause every poller for it (#3434).
func TestProvisionTooManyPlansIsAMarkedActionLimit(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.hold(t, provisionMaxActing, phaseRunning) // task #26574: only actions under way count
	req := httptest.NewRequest("POST", "/api/servers/provision/plan", strings.NewReader(`{"target":"user@one-more.example.com"}`))
	req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
	w := httptest.NewRecorder()
	pe.router.ServeHTTP(w, req)
	require.Equal(t, http.StatusTooManyRequests, w.Code)
	assert.Equal(t, "action", w.Header().Get(httputil.ActionLimitHeader), "an unmarked 429 pauses every poller on the page")
	assert.Contains(t, w.Body.String(), "setup_in_progress")
}

func TestProvisionGivesANewComputerItsOwnerSecretAndStoresTheOtherHalf(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	done := runToEnd(t, pe, "done")
	require.Len(t, pe.ownerGiven, 1, "the secret was installed once")
	secret := pe.ownerGiven[0]
	assert.True(t, hubowner.ValidSecret(secret))
	got, ok, err := pe.e.h.store.OwnerSecret(context.Background(), "ssh-box-example-com")
	require.NoError(t, err)
	assert.True(t, ok)
	assert.Equal(t, secret, got, "the hub holds what the computer was given")
	srv, _ := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	assert.True(t, srv.OwnerStamp)
	raw, _ := json.Marshal(done)
	assert.NotContains(t, string(raw), secret, "the secret is in the plan's answer")
	assert.NotContains(t, done["steps"].([]any)[4].(map[string]any)["detail"], "not set up")
}

func TestProvisionRegistersWithoutTheStampWhenTheComputerWillNotTakeTheSecret(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.ownerErr = errors.New("coral: hub-owner-secret: refused: /home/rich/.coral-server/secret detail")
	done := runToEnd(t, pe, "done")
	srv, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	require.NoError(t, err, "the registration stopped for a missing stamp")
	assert.False(t, srv.OwnerStamp, "a secret the computer did not take was stored")
	_, ok, _ := pe.e.h.store.OwnerSecret(context.Background(), "ssh-box-example-com")
	assert.False(t, ok)
	detail := done["steps"].([]any)[4].(map[string]any)["detail"].(string)
	assert.Contains(t, detail, "not set up")
	assert.NotContains(t, detail, "refused", "the cause is not echoed")
	assert.NotContains(t, detail, "/home/rich")
}

// A panic in a step fails the plan with one fixed sentence at once, instead of leaving it running until it expires (Security's INFO on #11370); safego still logs it and the server stays up.
func TestProvisionAPanickingStepFailsThePlanWithAFixedSentence(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.runSteps = func(context.Context, *provisionPlan) { panic("boom: /home/user/.ssh/id_rsa " + provKey) }
	panicsBefore := safego.Panics()
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	require.Equal(t, 202, code)
	failed := pe.waitPhase(t, plan, "failed")
	assert.Equal(t, "Something went wrong inside this hub, so the setup stopped. Nothing more was done.", failed["error"])
	raw, _ := json.Marshal(failed)
	assert.NotContains(t, string(raw), "boom")
	assert.NotContains(t, string(raw), "id_rsa")
	assert.NotContains(t, string(raw), provKey)
	var failedSteps int
	for _, s := range failed["steps"].([]any) {
		if s.(map[string]any)["state"] == "failed" {
			failedSteps++
		}
	}
	assert.Equal(t, 1, failedSteps, "one step is shown as the one that failed")
	// the panic still reaches safego (QA Engineer's SHOULD): a guard that swallowed it would leave the count where it was and the server's crash log empty
	deadline := time.Now().Add(5 * time.Second)
	for safego.Panics() <= panicsBefore && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	assert.Greater(t, safego.Panics(), panicsBefore, "the recovered panic was swallowed instead of going on to safego")
	// the plan can be cancelled and the hub still answers
	code, _ = pe.do("DELETE", "/api/servers/provision/"+plan, nil)
	assert.Equal(t, 200, code)
}

// Port 8420 held by another user's Coral: the start step answers with the one sentence that names the port (QA Engineer's gap on #11429), not the general "could not start", and starts nothing.
func TestProvisionStartStepNamesPort8420WhenAnotherHoldsIt(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "portheld"), nil, 0o600))
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	pe.p.version = "2.0.10"
	_, _, err := pe.p.realStartRemote(context.Background(), pe.p.plan(plan))
	var ie *sshprov.ErrInstall
	require.ErrorAs(t, err, &ie)
	assert.Equal(t, portInUseSentence, ie.Msg)
	assert.Contains(t, portInUseSentence, "8420")
	if b, rerr := os.ReadFile(pe.sshLog); rerr == nil {
		assert.NotContains(t, string(b), "new-session", "nothing was started")
	}
	// the same step with 8420 free reaches the start (it is cut short by the fake ssh, which starts nothing): the sentence is for the held port only
	require.NoError(t, os.Remove(filepath.Join(pe.dir, "portheld")))
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, _, err = pe.p.realStartRemote(ctx, pe.p.plan(plan))
	if errors.As(err, &ie) {
		assert.NotEqual(t, portInUseSentence, ie.Msg)
	}
}

// #12027: the connect step passed and the next ssh fails: the setup says why (a fixed sentence per kind) instead of "Could not connect.", and the hub's log has the kind and ssh's own words.
func TestProvisionDetectSaysWhySshFailedAfterTheConnectStepPassed(t *testing.T) {
	for name, c := range map[string]struct{ stderr, want string }{
		"host key not found under that name": {"Host key verification failed.\n", "does not have this computer's host key"},
		"sign-in refused":                    {"user@box: Permission denied (publickey).\n", "refused the sign-in"},
		"timed out":                          {"ssh: connect to host box port 22: Connection timed out\n", "timed out"},
		"refused":                            {"ssh: connect to host box port 22: Connection refused\n", "refused the connection"},
		"something else":                     {"unheard of\n", "Could not connect."},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "gone", "Linux x86_64", true)
			require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "stderr"), []byte(c.stderr), 0o600))
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			require.Equal(t, "connected", v["phase"], "%v", v)
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
			require.Equal(t, 202, code)
			failed := pe.waitPhase(t, plan, "failed")
			assert.Contains(t, failed["error"], c.want)
			assert.NotContains(t, failed["error"], "Permission denied", "ssh's own words are for the log, never the person")
		})
	}
}

// #12031: a scan that stopped on a jump host's key says which hop (a validated host, never markup), and any other scan failure keeps the old sentence.
func TestScanSentenceNamesTheJumpHostsTheOwnerHasNotPinned(t *testing.T) {
	assert.Contains(t, scanSentence(&sshprov.HopKeyError{Hops: []string{"a", "ops@b:2200"}, Unknown: []string{"ops@b:2200"}}), "(ops@b:2200) is not in your known_hosts")
	assert.Contains(t, scanSentence(&sshprov.HopKeyError{Hops: []string{"a", "b"}}), "(a, b) is not in your known_hosts", "when it cannot be told which, the whole chain is named")
	assert.Contains(t, scanSentence(&sshprov.HopKeyError{}), "A jump host on the way is not in your known_hosts")
	assert.Equal(t, "Could not read the host's key.", scanSentence(sshprov.ErrHostKeyScan))
	// #15812: a lookup of the jump hosts that was killed or failed says so, and does not read as a plain unknown key
	lost := scanSentence(&sshprov.HopKeyError{LookupFailed: true})
	assert.Contains(t, lost, "could not look up which jump host")
	assert.Contains(t, lost, "Try again")
	assert.NotContains(t, lost, "is not in your known_hosts")
	assert.Contains(t, scanSentence(&sshprov.HopKeyError{Hops: []string{"a"}, Unknown: []string{"a"}, LookupFailed: true}), "(a) is not in your known_hosts", "hops that were named keep the named sentence")
}

// #12056: a setup that stopped on a changed host key offers Forget this host key: only a person, only for that failure, it removes the hub's own saved key for that computer (and no other), puts the setup back at the
// start, and accepts nothing: the next connect scans and the owner confirms.
func TestProvisionForgetKeyRemovesTheSavedKeyAndStartsOver(t *testing.T) {
	keygen, err := exec.LookPath("ssh-keygen")
	if err != nil {
		t.Skip("no ssh-keygen on this computer")
	}
	pe := newProvEnv(t, "changed", "Linux x86_64", true)
	gen := func() []string {
		key := filepath.Join(t.TempDir(), "k")
		out, gerr := consoletest.HiddenCommand(keygen, "-q", "-t", "ed25519", "-N", "", "-f", key).CombinedOutput()
		require.NoError(t, gerr, string(out))
		pub, _ := os.ReadFile(key + ".pub")
		return strings.Fields(string(pub))
	}
	a, b := gen(), gen()
	require.NoError(t, os.WriteFile(pe.known, []byte("box.example.com "+a[0]+" "+a[1]+"\nother.example.com "+b[0]+" "+b[1]+"\n"), 0o600))
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	code, v := pe.do("POST", "/api/servers/provision/"+plan+"/forget-key", nil)
	assert.Equal(t, 409, code, "nothing has failed yet")
	_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "failed", v["phase"])
	assert.Equal(t, true, v["key_changed"], "the page is told it may offer the button")
	code, _ = pe.send(false, "POST", "/api/servers/provision/"+plan+"/forget-key", nil)
	assert.Equal(t, 403, code, "only a person at the dashboard")
	left, _ := os.ReadFile(pe.known)
	assert.Contains(t, string(left), "box.example.com", "refused: nothing removed")

	// sharing on: the forget also asks the shared session to that computer to exit, so it is not used again under the key that was forgotten (#12221)
	ctl := sshprov.UseControlDir(filepath.Join(t.TempDir(), "c"))
	require.NotEmpty(t, ctl)
	t.Cleanup(func() { sshprov.UseControlDir(""); _ = os.RemoveAll(ctl) })
	before, _ := os.ReadFile(pe.sshLog)
	code, v = pe.do("POST", "/api/servers/provision/"+plan+"/forget-key", nil)
	require.Equal(t, 200, code, "%v", v)
	after, _ := os.ReadFile(pe.sshLog)
	assert.Contains(t, strings.TrimPrefix(string(after), string(before)), "-O\nexit\n", "the shared session was closed")
	assert.Equal(t, "planned", v["phase"], "back at the start: the next connect shows what it finds")
	assert.NotContains(t, v, "key_changed")
	assert.NotContains(t, v, "error")
	forgotten, _ := v["forgotten_keys"].([]any)
	require.Len(t, forgotten, 1, "the key that was forgotten is shown, so the owner can set it beside the new one")
	assert.Equal(t, "box.example.com", forgotten[0].(map[string]any)["host"])
	assert.Equal(t, "ssh-ed25519", forgotten[0].(map[string]any)["type"])
	assert.Regexp(t, `^SHA256:[A-Za-z0-9+/]{43}$`, forgotten[0].(map[string]any)["fingerprint"])
	assert.NotContains(t, forgotten[0], "blob", "the fingerprint, never the key")
	_, again := pe.do("GET", "/api/servers/provision/"+plan, nil)
	assert.NotContains(t, again, "key_changed", "the status read after the reset no longer says the key changed")
	assert.Equal(t, "planned", again["phase"])
	left, _ = os.ReadFile(pe.known)
	assert.NotContains(t, string(left), "box.example.com", "this computer's saved key is gone")
	assert.Contains(t, string(left), "other.example.com", "no other host's key is touched")
	_, err = os.Stat(pe.known + ".old")
	assert.NoError(t, err, "ssh-keygen keeps the file as it was")
	// nothing was trusted: the file holds no key for the host
	code, _ = pe.do("POST", "/api/servers/provision/"+plan+"/forget-key", nil)
	assert.Equal(t, 409, code, "and there is nothing left to forget on a setup that is not failed")
}

// #12056 (QA's pin): a failure that is not a changed host key (the computer refused the connection) offers no forgetting: the route answers 409 and the saved key is left as it is.
func TestProvisionForgetKeyIsRefusedForAFailureThatIsNotAChangedKey(t *testing.T) {
	pe := newProvEnv(t, "gone", "Linux x86_64", true)
	require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "stderr"), []byte("ssh: connect to host box port 22: Connection refused\n"), 0o600))
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", v["phase"]) // the first uname answers: the failure comes at the next step
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
	require.Equal(t, 202, code)
	failed := pe.waitPhase(t, plan, "failed")
	assert.NotContains(t, failed, "key_changed", "a refused connection is not a changed key")
	require.NoError(t, os.WriteFile(pe.known, []byte("box.example.com ssh-ed25519 AAAA\n"), 0o600))
	code, _ = pe.do("POST", "/api/servers/provision/"+plan+"/forget-key", nil)
	assert.Equal(t, 409, code)
	left, _ := os.ReadFile(pe.known)
	assert.Contains(t, string(left), "box.example.com", "nothing was removed")
}

// The data folder of a set up is the person's choice (a Coral set up by hand keeps its data in .coral): a plain relative folder is taken and shown in the plan, anything else is refused before it runs.
func TestProvisionDataDirChoice(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	assert.Equal(t, ".coral-server/data", v["data_dir"], "the default")
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	for _, bad := range []string{"../x", "/etc", "a b", "a;rm -rf x", "~/x", "@keep", "$HOME", ".ssh", ".gnupg/x", ".config"} {
		code, v := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"data_dir": bad})
		assert.Equal(t, 400, code, bad)
		assert.NotEmpty(t, v["error"], "it says why: "+bad)
	}
	code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "data_dir": ".coral"})
	require.Equal(t, 202, code)
	got := pe.waitPhase(t, plan, "done")
	assert.Equal(t, ".coral", got["data_dir"], "the plan says where Coral keeps its data")
}

// Task #26890: "Start Coral when this computer starts" is checked unless the request says start_at_boot=false; the plan keeps the choice the start step records on that computer.
func TestProvisionStartAtBootChoice(t *testing.T) {
	for _, tc := range []struct {
		name string
		body map[string]any
		want bool // noBootStart
	}{
		{"absent means checked", map[string]any{}, false},
		{"true means checked", map[string]any{"start_at_boot": true}, false},
		{"false is the unchecked box", map[string]any{"start_at_boot": false}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Linux x86_64", true)
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			body := map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}
			for k, val := range tc.body {
				body[k] = val
			}
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
			require.Equal(t, 202, code)
			pe.waitPhase(t, plan, "done")
			pl := pe.p.plan(plan)
			pl.mu.Lock()
			got := pl.noBootStart
			pl.mu.Unlock()
			assert.Equal(t, tc.want, got)
		})
	}
}

// Two keys held (QA Engineer's case on #13088): the echo is the same SET, each once. A,A is refused, B,A is accepted.
func TestProvisionTwoHeldKeysAreConfirmedAsTheSetNotACount(t *testing.T) {
	fp := func(blob string) string {
		s := sha256.Sum256(mustB64(t, blob))
		return "SHA256:" + base64.RawStdEncoding.EncodeToString(s[:])
	}
	pe := newProvEnv(t, "unknown", "Linux x86_64", true)
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "needs_keys", v["phase"], "%v", v)
	blobA := pe.keyBlob
	raw := mustB64(t, blobA)
	raw[len(raw)-1] ^= 0xff
	blobB := base64.StdEncoding.EncodeToString(raw)
	require.NotEqual(t, fp(blobA), fp(blobB))
	pl := pe.p.plan(plan)
	pl.mu.Lock()
	pl.keys = []sshprov.HostKey{{Host: "box.example.com", Type: "ssh-ed25519", Blob: blobA, Fingerprint: fp(blobA)}, {Host: "box.example.com", Type: "ssh-ed25519", Blob: blobB, Fingerprint: fp(blobB)}}
	pl.mu.Unlock()
	run := func(f ...string) (int, map[string]any) {
		return pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest(), "accept_keys": true, "key_fingerprints": f})
	}
	code, rv := run(fp(blobA), fp(blobA))
	assert.Equal(t, 400, code, "A twice is two keys' worth of one key")
	assert.Contains(t, rv["error"], "not the ones this computer has now")
	code, _ = run(fp(blobA))
	assert.Equal(t, 400, code, "one of two")
	_, err := os.Stat(pe.known)
	assert.True(t, os.IsNotExist(err), "nothing was trusted on those")
	code, rv = run(fp(blobB), fp(blobA))
	assert.NotEqual(t, 400, code, "B then A is the same set as A then B, so the confirmation is accepted: %v", rv)
	assert.NotContains(t, fmt.Sprint(rv["error"]), "not the ones this computer has now", "it got past the fingerprint check (the fake second key is not one the trust step can save, so the run itself ends there)")
}

// #13709: a test that starts a run and ends does not leave it writing into the folder that is removed: the env waits for the run before the removal. The install step here finishes 300 ms after the test body is over.
func TestProvEnvWaitsForARunBeforeItsFolderIsRemoved(t *testing.T) {
	var finished atomic.Bool
	var sub *testing.T
	t.Run("a run is left going", func(t *testing.T) {
		sub = t
		pe := newProvEnv(t, "known", "Linux x86_64", true)
		pe.p.install = func(_ context.Context, p *provisionPlan, _ sshprov.Arch) error {
			time.Sleep(300 * time.Millisecond)
			_ = os.WriteFile(filepath.Join(pe.dir, "late-write"), []byte("x"), 0o600) // what the run writes into the folder
			finished.Store(true)
			p.setStep("install", stepOK, "Installed.")
			return nil
		}
		_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
		plan := v["plan"].(string)
		pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
		code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{})
		require.Equal(t, 202, code)
	})
	if sub.Skipped() {
		t.Skip("the run was not started: its subtest skipped (where the fake ssh can't run)")
	}
	assert.True(t, finished.Load(), "the run was waited for before the test's folder went")
}

// A Mac's own refusals read as plain sentences, in setup, never "Could not start Coral" (task #23945). A wrapper around the fake ssh answers the Mac's port check and start with the exit code each refusal has.
func TestProvisionMacStartRefusalsAreSentences(t *testing.T) {
	for name, c := range map[string]struct{ match, code, want string }{
		"nobody logged in": {"dev.coral.server", "8", "Log in on that Mac as this user, then run Set up again."},
		"port unknown":     {"netstat", "3", "could not tell whether the port is free on that Mac"},
		"not ours":         {"dev.coral.server", "10", "dev.coral.server.plist"},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Darwin arm64", false)
			real := filepath.Join(pe.dir, "ssh")
			wrap := filepath.Join(pe.dir, "ssh-mac")
			body := "#!/bin/sh\ncase \"$*\" in *'" + c.match + "'*) exit " + c.code + ";; esac\nexec '" + real + "' \"$@\"\n"
			require.NoError(t, os.WriteFile(wrap, []byte(body), 0o755))
			pe.p.runner.SSH = wrap
			pe.p.version = "2.1.27"
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
			plan := v["plan"].(string)
			pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			_, _, err := pe.p.realStartRemote(context.Background(), pe.p.plan(plan))
			var ie *sshprov.ErrInstall
			require.ErrorAs(t, err, &ie)
			assert.Contains(t, ie.Msg, c.want)
			assert.NotEqual(t, "Could not start Coral on that computer.", ie.Msg)
		})
	}
}

func TestMacRefusalSentenceOnlyForTheThree(t *testing.T) {
	for _, e := range []error{sshprov.ErrNobodyLoggedIn, sshprov.ErrPortUnknown, sshprov.ErrNotOurs} {
		s := macRefusalSentence(e, "start it again")
		assert.NotEmpty(t, s, e)
		assert.True(t, strings.HasSuffix(s, "start it again."), s)
	}
	assert.Equal(t, "", macRefusalSentence(errors.New("other"), "x"))
	assert.Equal(t, "", macRefusalSentence(sshprov.ErrNoTmux, "x"))
}

// A Windows PC (task #24046): its default shell cannot run sh, so the hub asks the one fixed Windows line, reads the answer with a closed pattern, and checks the build; a Windows on Arm, an old build and a
// hostile answer are refused with their own sentences, and tmux is refused (Windows has its own terminal backend). The scripts are not run here (no Windows): the real run is the Operator's yes.
func TestProvisionDetectWindows(t *testing.T) {
	for name, c := range map[string]struct{ detect, info, backend, phase, want string }{
		"x64":             {"Windows_NT AMD64 %PROCESSOR_ARCHITEW6432%", "build=26300 admin=0 tar=1", "", "done", "scheduled task named Coral Server"},
		"x64 from 32-bit": {"Windows_NT x86 AMD64", "build=22631 admin=1 tar=1", "pty", "done", "Windows (x64)"},
		"arm":             {"Windows_NT ARM64 ", "build=26300 admin=0 tar=1", "", "failed", "Windows on Arm computer is not supported yet"},
		"old build":       {"Windows_NT AMD64 ", "build=17134 admin=0 tar=1", "", "failed", "older than Windows 10 version 1809"},
		"no tar":          {"Windows_NT AMD64 ", "build=26300 admin=0 tar=0", "", "failed", "older than Windows 10 version 1809"},
		"info not read":   {"Windows_NT AMD64 ", "who knows", "", "failed", "could not read that Windows PC's version"},
		"hostile detect":  {"Windows_NT AMD64; calc", "build=26300 admin=0 tar=1", "", "failed", "not supported yet"},
		"tmux chosen":     {"Windows_NT AMD64 ", "build=26300 admin=0 tar=1", "tmux", "failed", "tmux is not available on Windows"},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Linux x86_64", true)
			require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "winhost"), nil, 0o600))
			require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "windetect"), []byte(c.detect+"\r\n"), 0o600))
			require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "wininfo"), []byte(c.info), 0o600))
			_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "Chris@box.example.com"})
			plan := v["plan"].(string)
			_, v = pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
			require.Equal(t, "connected", v["phase"], "%v", v)
			if strings.HasPrefix(c.detect, "Windows_NT AMD64") && !strings.Contains(c.detect, ";") || strings.Contains(c.detect, "x86 AMD64") {
				assert.Equal(t, false, v["tmux"], "no tmux on Windows")
				assert.Contains(t, fmt.Sprint(v["steps"]), "scheduled task named Coral Server", "the person is told what runs, as whom, before the start")
				assert.Contains(t, fmt.Sprint(v["steps"]), "No administrator is needed")
			}
			body := map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}
			if c.backend != "" {
				body["backend"] = c.backend
			}
			code, _ := pe.do("POST", "/api/servers/provision/"+plan+"/run", body)
			require.Equal(t, 202, code)
			got := pe.waitPhase(t, plan, c.phase)
			if c.phase == "failed" {
				assert.Contains(t, got["error"], c.want)
			} else {
				assert.Contains(t, fmt.Sprint(got["steps"]), c.want)
			}
		})
	}
}

func TestWindowsRefusalSentences(t *testing.T) {
	for _, e := range []error{sshprov.ErrWinNobodyLoggedIn, sshprov.ErrWinPortUnknown, sshprov.ErrWinNotOurs, sshprov.ErrWinFolderOpen} {
		s := macRefusalSentence(e, "start it again")
		assert.NotEmpty(t, s, e)
		assert.Contains(t, s, "Windows")
		assert.NotContains(t, s, "Mac")
		assert.True(t, strings.HasSuffix(s, "start it again."), s)
	}
	assert.Equal(t, "Windows_NT AMD64", knownSystem("Windows_NT AMD64\r\n"))
	assert.Equal(t, "", knownSystem("Windows_NT x86"))
	assert.Equal(t, "", knownSystem("Windows_NT AMD64; calc"))
	s := windowsPortInUse(&sshprov.PortInUseError{Port: 9500, Pid: 4, Command: "x"})
	assert.Contains(t, s, "Port 9500")
	assert.NotContains(t, s, "pid", "the lines that stop a process are not for Windows")
}

// A failed restart on a Windows PC gets PowerShell lines about its scheduled task, never the shell lines of a Linux or a Mac (#24047); and the data folder there is fixed, so an upgrade reads and records none.
func TestWindowsRestartHelpIsPowerShellAboutTheTask(t *testing.T) {
	pr := NewProvisioner(nil)
	pr.version = "2.1.28"
	win := &provisionPlan{}
	win.Target.OS = sshprov.OSWindows
	text := strings.Join(pr.restartHelpFor(win, restartNote{stoppedAgain: true, holderPid: 4, port: 9500}), "\n")
	for _, want := range []string{"Get-ScheduledTask -TaskName 'Coral Server'", "Stop-ScheduledTask -TaskName 'Coral Server'", "Start-ScheduledTask -TaskName 'Coral Server'", "Get-NetTCPConnection -State Listen -LocalPort 9500", "PowerShell"} {
		assert.Contains(t, text, want)
	}
	for _, bad := range []string{"nohup", "kill ", "tmux", "~/.coral-server", "$HOME", "ps -u"} {
		assert.NotContains(t, text, bad)
	}
	assert.Contains(t, strings.Join(pr.restartHelpFor(&provisionPlan{}, restartNote{}), "\n"), "nohup", "a Linux keeps its shell lines")

	kept, ok := pr.keepRunningDataDir(context.Background(), win)
	assert.True(t, ok)
	assert.Empty(t, kept)
}
