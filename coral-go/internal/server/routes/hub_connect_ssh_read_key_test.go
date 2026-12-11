package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/sshprov"
)

// Task #25919: Connect over SSH reads the API key itself; the paste field is only the fallback. The read is a stub here (the real one is sshprov.ReadRunningKey, tested there with a stand-in ssh); no real host.

type keyReads struct {
	ports []int
	key   string
	err   error
}

func (k *keyReads) read(_ context.Context, _ sshprov.Target, port int) (string, error) {
	k.ports = append(k.ports, port)
	return k.key, k.err
}

func TestConnectSSHReadsTheKeyItselfAndTheReplyNeverHoldsIt(t *testing.T) {
	pe, _ := newConnectEnv(t, "known")
	kr := &keyReads{key: connectKey}
	pe.p.readKey = kr.read
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com", "port": 8421, "label": "build-box"})
	code, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	require.Equal(t, http.StatusOK, code, "%v", v)
	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{})
	require.Equal(t, http.StatusOK, code, "%v", v)
	noKeyIn(t, v)
	assert.Equal(t, phaseChecked, v["phase"])
	assert.Equal(t, []int{8421}, kr.ports, "the key is read from the Coral on the port the person gave")
	assert.Nil(t, v["key_read_reason"])
	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/save", nil)
	require.Equal(t, http.StatusOK, code, "%v", v)
	noKeyIn(t, v)
	row, err := pe.e.h.store.Get(context.Background(), "ssh-box-example-com")
	require.NoError(t, err)
	key, err := pe.e.h.store.DecryptedKey(context.Background(), row.ID)
	require.NoError(t, err)
	assert.Equal(t, connectKey, key, "the key that was read is the one saved")
}

func TestConnectSSHReadsNothingBeforeTheHostKeyIsTrusted(t *testing.T) {
	pe, _ := newConnectEnv(t, "unknown")
	kr := &keyReads{key: connectKey}
	pe.p.readKey = kr.read
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	code, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, phaseKeys, v["phase"])
	fp := v["host_keys"].([]any)[0].(map[string]any)["fingerprint"].(string)
	code, _ = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{})
	assert.Equal(t, http.StatusBadRequest, code)
	code, _ = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"accept_keys": true, "key_fingerprints": []string{"SHA256:not-it"}})
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Empty(t, kr.ports, "nothing is read until the key shown is confirmed")
	code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"accept_keys": true, "key_fingerprints": []string{fp}})
	require.Equal(t, http.StatusOK, code, "%v", v)
	assert.Equal(t, phaseChecked, v["phase"])
	assert.Equal(t, []int{8420}, kr.ports, "the default port when the person gave none")
}

func TestConnectSSHAKeyThatCannotBeReadShowsWhyAndThePastedKeyStillWorks(t *testing.T) {
	for _, reason := range []string{sshprov.KeyNoCoralFound, sshprov.KeyNotRunning, sshprov.KeyNoKeyYet, sshprov.KeyBadOutput, sshprov.KeySSHFailed, sshprov.KeyUnsupportedOS} {
		pe, _ := newConnectEnv(t, "known")
		kr := &keyReads{err: &sshprov.KeyReadError{Reason: reason}}
		pe.p.readKey = kr.read
		id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
		_, v := pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
		require.Equal(t, phaseConnected, v["phase"])
		code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{})
		require.Equal(t, http.StatusOK, code, "%v", v)
		assert.Equal(t, phaseConnected, v["phase"], "the plan stays so the person can paste the key")
		assert.Equal(t, connectKeyUnreadable, v["check_failure"])
		assert.Equal(t, reason, v["key_read_reason"])
		assert.Equal(t, false, v["checked"])
		// the fallback: a pasted key goes through the same check, and the reason is gone
		code, v = pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{"key": connectKey})
		require.Equal(t, http.StatusOK, code, "%v", v)
		assert.Equal(t, phaseChecked, v["phase"])
		assert.Nil(t, v["key_read_reason"])
		assert.Nil(t, v["check_failure"])
		assert.Len(t, kr.ports, 1, "a pasted key is never read for")
	}
}

func TestConnectSSHAnErrorThatIsNotAKeyReadErrorIsAnSSHFailureAndHoldsNoText(t *testing.T) {
	pe, _ := newConnectEnv(t, "known")
	pe.p.readKey = (&keyReads{err: assert.AnError}).read
	id := connectPlan(t, pe, map[string]any{"kind": "connect", "target": "chris@box.example.com"})
	_, _ = pe.do("POST", "/api/servers/provision/"+id+"/connect", nil)
	code, v := pe.do("POST", "/api/servers/connect-ssh/"+id+"/check", map[string]any{})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, sshprov.KeySSHFailed, v["key_read_reason"])
	bb, _ := json.Marshal(v)
	b := string(bb)
	assert.NotContains(t, b, assert.AnError.Error())
}
