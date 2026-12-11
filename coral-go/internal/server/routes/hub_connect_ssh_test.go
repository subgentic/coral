package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	proxy "github.com/subgentic/coral/pkg/hubproxy"
)

// Task #25318: connect this hub to a Coral that already runs on another computer, over SSH. A fake ssh (newProvEnv) answers the host-key step; the check's probe is a stub here, and a loopback
// stub Coral below tests the real probe's reading of the answers. No real host, no real Hub.

const connectKey = "CONNECT-PASTED-API-KEY-0123456789abcdef"

func newConnectEnv(t *testing.T, mode string) (*provEnv, *atomic.Value) {
	t.Helper()
	pe := newProvEnv(t, mode, "Linux x86_64", true)
	res := &atomic.Value{}
	res.Store(connectProbe{version: "2.1.31", instanceID: provInstance})
	pe.p.connectProbe = func(_ context.Context, rs *store.RemoteServer, _ string) connectProbe {
		if rs.RemotePort < 1024 {
			panic("the probe was given no port")
		}
		return res.Load().(connectProbe)
	}
	pe.router.Post("/api/servers/connect-ssh/{plan}/check", pe.p.ConnectCheck)
	pe.router.Post("/api/servers/connect-ssh/{plan}/save", pe.p.ConnectSave)
	return pe, res
}

func connectPlan(t *testing.T, pe *provEnv, body map[string]any) string {
	t.Helper()
	code, v := pe.do("POST", "/api/servers/provision/plan", body)
	require.Equal(t, http.StatusCreated, code, "%v", v)
	assert.Equal(t, kindConnect, v["kind"])
	return v["plan"].(string)
}

// noKeyIn fails when the pasted key is anywhere in a reply.
func noKeyIn(t *testing.T, v map[string]any) {
	t.Helper()
	b, _ := json.Marshal(v)
	assert.NotContains(t, string(b), connectKey, "a reply never holds the pasted key")
}

func TestConnectSSHChecksThenSavesAConnectedRow(t *testing.T) {
	pe, _ := newConnectEnv(t, "known")
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com", "port": 8421, "label": "build-box"})
	code, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	require.Equal(t, http.StatusOK, code, "%v", v)
	assert.Equal(t, phaseConnected, v["phase"])
	logged, _ := os.ReadFile(pe.sshLog)
	assert.Contains(t, string(logged), "uname -sm")
	assert.NotContains(t, string(logged), "command -v tmux", "a connect runs nothing there but uname (Security, #25318)")

	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	require.Equal(t, http.StatusOK, code, "%v", v)
	noKeyIn(t, v)
	assert.Equal(t, phaseChecked, v["phase"])
	assert.Equal(t, true, v["checked"])
	assert.Equal(t, "2.1.31", v["remote_version"])
	assert.Equal(t, config.ReportedVersion(), v["hub_version"])
	assert.Equal(t, "2.1.31" != config.ReportedVersion(), v["version_differs"], "a different version is shown, never a refusal")
	assert.EqualValues(t, 8421, v["port"])
	_, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	assert.ErrorIs(t, err, store.ErrRemoteNotFound, "a check saves nothing")

	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/save", nil)
	require.Equal(t, http.StatusOK, code, "%v", v)
	noKeyIn(t, v)
	assert.Equal(t, phaseDone, v["phase"])
	row, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	require.NoError(t, err)
	assert.Equal(t, store.RemoteTransportSSH, row.Transport)
	assert.True(t, row.SSHConnected, "marked: this hub did not set it up")
	assert.Equal(t, "build-box", row.Label)
	assert.Equal(t, 8421, row.RemotePort)
	assert.Equal(t, "chris@box.example.com:22", row.SSHTarget, "the target as the setup flow stores it")
	key, err := pe.e.h.store.DecryptedKey(context.Background(), row.ID)
	require.NoError(t, err)
	assert.Equal(t, connectKey, key)
	pe.p.mu.Lock()
	held := pe.p.plans[id].connectKey
	pe.p.mu.Unlock()
	assert.Empty(t, held, "the key leaves the plan once saved")
	logged, _ = os.ReadFile(pe.sshLog)
	assert.NotContains(t, string(logged), connectKey, "the key is never in ssh's argv")

	// Nothing that runs Coral's own install there is offered for a connected row: the manage plans are refused.
	for _, action := range []string{kindUpgrade, kindStart, kindStop, kindRemove, kindApprovals} {
		code, v = pe.do("POST", "/api/servers/provision/plan", map[string]any{"server_id": row.ID, "action": action})
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", action, v)
	}
}

func TestConnectSSHUnknownHostKeyIsConfirmedFirst(t *testing.T) {
	pe, _ := newConnectEnv(t, "unknown")
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	code, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, phaseKeys, v["phase"])
	keys := v["host_keys"].([]any)
	require.Len(t, keys, 1)
	fp := keys[0].(map[string]any)["fingerprint"].(string)

	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	assert.Equal(t, http.StatusBadRequest, code, "the host key is confirmed first: %v", v)
	code, _ = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey, "accept_keys": true, "key_fingerprints": []string{"SHA256:not-it"}})
	assert.Equal(t, http.StatusBadRequest, code, "only the key shown is trusted")
	known, _ := os.ReadFile(pe.known)
	assert.Empty(t, strings.TrimSpace(string(known)))

	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey, "accept_keys": true, "key_fingerprints": []string{fp}})
	require.Equal(t, http.StatusOK, code, "%v", v)
	assert.Equal(t, phaseChecked, v["phase"])
	known, _ = os.ReadFile(pe.known)
	assert.Contains(t, string(known), pe.keyBlob, "the scanned key, and only it, is saved")
}

func TestConnectSSHFailuresKeepThePlanToTryAgain(t *testing.T) {
	pe, res := newConnectEnv(t, "known")
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	_, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	require.Equal(t, phaseConnected, v["phase"])
	for _, fail := range []connectProbe{
		{failure: connectNoCoral},
		{failure: connectKeyRejected, version: "2.1.30"},
		{failure: connectTooOld, version: "1.9.4"},
		{failure: connectSSH},
	} {
		res.Store(fail)
		code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
		require.Equal(t, http.StatusOK, code, "%v", v)
		noKeyIn(t, v)
		assert.Equal(t, fail.failure, v["check_failure"])
		assert.Equal(t, phaseConnected, v["phase"], "%s: the person can try again", fail.failure)
		assert.Equal(t, false, v["checked"])
		code, _ = pe.do("POST", "/api/servers/connect-ssh/"+id+"/save", nil)
		assert.Equal(t, http.StatusConflict, code, "%s: nothing is saved after a failed check", fail.failure)
	}
	res.Store(connectProbe{failure: connectTooOld, version: "1.9.4"})
	_, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	assert.Equal(t, "1.9.4", v["remote_version"], "a too-old Coral's version is shown with its failure")

	res.Store(connectProbe{version: config.ReportedVersion(), instanceID: provInstance})
	code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, phaseChecked, v["phase"])
	assert.Nil(t, v["check_failure"], "a passing check clears the last failure")
	assert.Equal(t, false, v["version_differs"])
}

func TestConnectSSHSameCoralIsNotAddedTwice(t *testing.T) {
	pe, _ := newConnectEnv(t, "known")
	_, err := pe.e.h.store.Add(context.Background(), "studio", "studio", "http://127.0.0.1:8420", connectKey, true)
	require.NoError(t, err)
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	require.Equal(t, http.StatusOK, code)
	noKeyIn(t, v)
	assert.Equal(t, connectAlready, v["check_failure"])
	assert.Equal(t, "studio", v["existing_label"])
	assert.Equal(t, "address", v["existing_how"])

	// The same Coral added after a check passed (another tab): the save finds it and saves nothing.
	other := "ANOTHER-PASTED-KEY-0123456789abcdef"
	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": other})
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, phaseChecked, v["phase"], "%v", v)
	_, err = pe.e.h.store.Add(context.Background(), "studio2", "studio two", "http://127.0.0.1:8421", other, true)
	require.NoError(t, err)
	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/save", nil)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, connectAlready, v["check_failure"])
	assert.Equal(t, "studio two", v["existing_label"])
	_, err = pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	assert.ErrorIs(t, err, store.ErrRemoteNotFound)
}

func TestConnectSSHRefusals(t *testing.T) {
	pe, _ := newConnectEnv(t, "known")
	for name, body := range map[string]map[string]any{
		"port below 1024":      {"kind": "connect", "target": "chris@box.example.com", "port": 80},
		"port above 65535":     {"kind": "connect", "target": "chris@box.example.com", "port": 70000},
		"a port for a set up":  {"target": "chris@box.example.com", "port": 8421},
		"an unknown kind":      {"kind": "attach", "target": "chris@box.example.com"},
		"an option as target":  {"kind": "connect", "target": "-oProxyCommand=x@box"},
		"no target":            {"kind": "connect"},
		"a path as a target":   {"kind": "connect", "target": "chris@box/../x"},
		"a control char label": {"kind": "connect", "target": "chris@box.example.com", "label": "a\nb"},
	} {
		code, v := pe.do("POST", "/api/servers/provision/plan", body)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", name, v)
	}
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	code, _ := pe.do("POST", "/api/servers/provision/"+id+"/run", map[string]any{})
	assert.Equal(t, http.StatusBadRequest, code, "a connect never runs the set-up steps")
	// (an empty key is no longer refused: the hub reads the key itself, task #25919)
	for name, key := range map[string]string{"a space": "a b", "a newline": "ab\ncd", "too long": strings.Repeat("k", 300)} {
		code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": key})
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", name, v)
	}
	// An agent token, or a script with the hub's key, is not the person who connects a computer.
	code, _ = pe.send(false, "POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
	assert.Equal(t, http.StatusForbidden, code)
	code, _ = pe.send(false, "POST", "/api/servers/connect-ssh/"+id+"/save", nil)
	assert.Equal(t, http.StatusForbidden, code)
	// A set-up plan is not a connect.
	setup := connectPlan2(t, pe)
	code, _ = pe.do("POST", "/api/servers/connect-ssh/"+setup+"/check", map[string]any{"key": connectKey})
	assert.Equal(t, http.StatusNotFound, code)
}

func connectPlan2(t *testing.T, pe *provEnv) string {
	t.Helper()
	code, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "chris@other.example.com"})
	require.Equal(t, http.StatusCreated, code, "%v", v)
	return v["plan"].(string)
}

// The real probe, through a target that carries the key to a loopback stub Coral: health first (version, instance id), then the key on an authenticated route.
func TestConnectProbeReadsAStubCoral(t *testing.T) {
	type far struct {
		health      string
		healthCode  int
		liveCode    int
		liveRefusal bool
	}
	run := func(f far) (connectProbe, string) {
		var gotKey atomic.Value
		gotKey.Store("")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/health":
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(f.healthCode)
				_, _ = w.Write([]byte(f.health))
			case "/api/sessions/live":
				gotKey.Store(r.Header.Get("Authorization"))
				if f.liveRefusal {
					w.Header().Set(proxy.RefusedHeader, "key")
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(f.liveCode)
				_, _ = w.Write([]byte(`{"error":"invalid_credential"}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		p := probeConnectTarget(context.Background(), proxy.HTTPTarget{URL: srv.URL, APIKey: connectKey, AllowPrivate: true})
		return p, gotKey.Load().(string)
	}
	ok := `{"status":"ok","version":"2.1.31","instance_id":"` + provInstance + `"}`
	p, sent := run(far{health: ok, healthCode: 200, liveCode: 200})
	assert.Equal(t, connectProbe{version: "2.1.31", instanceID: provInstance}, p)
	assert.Equal(t, "Bearer "+connectKey, sent, "the key is sent on the authenticated route")

	p, _ = run(far{health: ok, healthCode: 200, liveCode: 401})
	assert.Equal(t, connectKeyRejected, p.failure, "a wrong key is 401 there (strict local auth): Key rejected")
	p, _ = run(far{health: ok, healthCode: 200, liveCode: 401, liveRefusal: true})
	assert.Equal(t, connectKeyRejected, p.failure)
	p, _ = run(far{health: `{"status":"ok","version":"1.9.4"}`, healthCode: 200, liveCode: 200})
	assert.Equal(t, connectProbe{failure: connectTooOld, version: "1.9.4"}, p, "no instance id: older than v2.0.9")
	p, _ = run(far{health: `{"status":"ok","version":"2.1.31","instance_id":"../../not-an-id"}`, healthCode: 200, liveCode: 200})
	assert.Equal(t, connectTooOld, p.failure, "an instance id not of Coral's form is not kept")
	p, _ = run(far{health: `<html>nginx</html>`, healthCode: 200, liveCode: 200})
	assert.Equal(t, connectNoCoral, p.failure, "something that is not Coral answers on that port")
	p, _ = run(far{health: ``, healthCode: 502, liveCode: 200})
	assert.Equal(t, connectNoCoral, p.failure)

	// Nothing listens: the port is closed.
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close()
	p = probeConnectTarget(context.Background(), proxy.HTTPTarget{URL: url, APIKey: connectKey, AllowPrivate: true})
	assert.Equal(t, connectNoCoral, p.failure)

	assert.Equal(t, "2.1.31", cleanRemoteVersion(" 2.1.31\x07 "))
	assert.Len(t, cleanRemoteVersion(strings.Repeat("9", 200)), connectVersionMax)
}
