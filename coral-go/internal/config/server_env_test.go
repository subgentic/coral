package config

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The one rule every command and hook uses to read where Coral is from the environment (#25670).
func TestServerEndpointIsOneRuleForEveryCaller(t *testing.T) {
	def := strconv.Itoa(DefaultPort)
	for _, c := range []struct {
		name, url, host, port, want string
		ok                          bool
	}{
		{"nothing set", "", "", "", "", false},
		{"only spaces", "  ", " ", " ", "", false},
		{"a URL", "http://example.test:9", "", "", "http://example.test:9", true},
		{"a URL loses its trailing slash and spaces", " http://example.test:9/ ", "", "", "http://example.test:9", true},
		{"the URL wins over host and port", "http://example.test:9", "10.1.2.3", "8451", "http://example.test:9", true},
		{"host and port", "", "10.1.2.3", "8451", "http://10.1.2.3:8451", true},
		{"a host alone takes the platform's port", "", "10.1.2.3", "", "http://10.1.2.3:" + def, true},
		{"a port alone is localhost", "", "", "8451", "http://localhost:8451", true},
		{"a wildcard bind address is not dialable", "", "0.0.0.0", "8451", "http://127.0.0.1:8451", true},
		{"the IPv6 wildcard", "", "::", "8451", "http://127.0.0.1:8451", true},
		{"an IPv6 host is bracketed", "", "::1", "8451", "http://[::1]:8451", true},
	} {
		got, ok := ServerEndpoint(c.url, c.host, c.port)
		assert.Equal(t, c.want, got, c.name)
		assert.Equal(t, c.ok, ok, c.name)
	}
}

// A command and a hook given the same environment reach the same server: ClientServerURL and ClientServer agree on every environment that names one.
func TestClientServerFollowsTheEnvironmentFirst(t *testing.T) {
	t.Setenv("CORAL_DATA_DIR", t.TempDir())
	t.Setenv("CORAL_DIR", "")
	for _, env := range []map[string]string{
		{"CORAL_URL": "http://example.test:9/"},
		{"CORAL_HOST": "10.1.2.3", "CORAL_PORT": "8451"},
		{"CORAL_PORT": "8451"},
	} {
		for _, k := range []string{"CORAL_URL", "CORAL_HOST", "CORAL_PORT"} {
			t.Setenv(k, env[k])
		}
		want, ok := EnvServer()
		require.True(t, ok)
		assert.Equal(t, want, ClientServerURL(), "%v", env)
		got, err := ClientServer()
		require.NoError(t, err)
		assert.Equal(t, want, got, "%v", env)
	}
}

// With nothing in the environment the answer is the same as before: the recorded server of the data folder, else the default. CORAL_DIR names the data folder too
// (CORAL_DATA_DIR wins), so a record there is found: a live process that recorded an address nothing answers at is the error case, not the default port.
func TestClientServerFindsTheRecordOfCoralDir(t *testing.T) {
	for _, k := range []string{"CORAL_URL", "CORAL_HOST", "CORAL_PORT"} {
		t.Setenv(k, "")
	}
	want := scratchDefault(t)
	t.Setenv("CORAL_DATA_DIR", "")
	t.Setenv("CORAL_DIR", t.TempDir())
	assert.Equal(t, want, ClientServerURL(), "no record in the CORAL_DIR folder: the default")
	got, err := ClientServer()
	require.NoError(t, err)
	assert.Equal(t, want, got)

	// A record of this very process at an address nothing answers at: found through CORAL_DIR alone, and the default port is NOT tried.
	dir := os.Getenv("CORAL_DIR")
	require.NoError(t, os.WriteFile(filepath.Join(dir, ServerLockFile), []byte(strconv.Itoa(os.Getpid())+"\nhttp://127.0.0.1:1\n"), 0o600))
	assert.Equal(t, "", ClientServerURL(), "CORAL_DIR's record is read")
	_, err = ClientServer()
	assert.Error(t, err, "CORAL_DIR's record is read")

	// CORAL_DATA_DIR wins over CORAL_DIR: an empty folder there means the default again.
	t.Setenv("CORAL_DATA_DIR", t.TempDir())
	assert.Equal(t, want, ClientServerURL())
}
