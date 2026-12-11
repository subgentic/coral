package hooks

import (
	"os"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/agentenv"
	"github.com/subgentic/coral/internal/config"
)

// C7 (#13695): the hooks find Coral the way coral-board does, so CORAL_HOST counts when CORAL_URL is not set.
func TestCoralBaseHonoursCoralHostLikeCoralBoard(t *testing.T) {
	t.Setenv("CORAL_URL", "")
	t.Setenv("CORAL_HOST", "10.1.2.3")
	t.Setenv("CORAL_PORT", "8451")
	assert.Equal(t, "http://10.1.2.3:8451", CoralBase())
	t.Setenv("CORAL_PORT", "")
	assert.Equal(t, "http://10.1.2.3:"+strconv.Itoa(config.DefaultPort), CoralBase(), "a host alone takes the default port")
	t.Setenv("CORAL_HOST", "0.0.0.0")
	t.Setenv("CORAL_PORT", "8451")
	assert.Equal(t, "http://127.0.0.1:8451", CoralBase(), "a wildcard bind address is not dialable")
	t.Setenv("CORAL_HOST", "")
	assert.Equal(t, "http://localhost:8451", CoralBase(), "a port alone is as before")
	t.Setenv("CORAL_URL", "http://example.test:9/")
	t.Setenv("CORAL_HOST", "10.1.2.3")
	assert.Equal(t, "http://example.test:9", CoralBase(), "CORAL_URL still wins")
}

// #25670: the same rule as coral-board, spaces included.
func TestCoralBaseTrimsTheURLLikeCoralBoard(t *testing.T) {
	t.Setenv("CORAL_HOST", "")
	t.Setenv("CORAL_PORT", "")
	t.Setenv("CORAL_URL", " http://example.test:9/ ")
	assert.Equal(t, "http://example.test:9", CoralBase())
}

// #25670, never break on upgrade: an agent launched by v2.1.37 gets CORAL_HOST, CORAL_PORT, CORAL_URL, CORAL_DIR and CORAL_DATA_DIR from agentenv.UseServerEnv, and an older
// launch only some of them. Every one of those environments still reaches the server it was launched for, exactly as before.
func TestCoralBaseReachesTheServerAnAgentWasLaunchedFor(t *testing.T) {
	data := t.TempDir()
	for _, k := range agentenv.LocationVars {
		t.Setenv(k, "") // restored when the test ends; UseServerEnv below sets what v2.1.37 sets
	}
	agentenv.UseServerEnv("0.0.0.0", 9123, data) // a server bound to every address: the agent is told 127.0.0.1
	assert.Equal(t, "http://127.0.0.1:9123", CoralBase(), "all five variables, as v2.1.37 sets them")
	os.Unsetenv("CORAL_URL")
	assert.Equal(t, "http://127.0.0.1:9123", CoralBase(), "an older launch: host and port")
	os.Unsetenv("CORAL_HOST")
	assert.Equal(t, "http://localhost:9123", CoralBase(), "an older launch: the port alone")
	os.Unsetenv("CORAL_PORT")
	for _, k := range agentenv.LocationVars {
		os.Setenv(k, "") // t.Setenv's cleanup restores them
	}
}
