package remoteroutes

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #26611: the computer list says what keeps Coral up on a computer as its kind, and says nothing for a row that has none (every row from before).
func TestTheComputerListCarriesTheSupervisorKindAndNothingForAnOldRow(t *testing.T) {
	b, err := json.Marshal(viewRemote(&store.RemoteServer{ID: "ssh-box", Transport: store.RemoteTransportSSH, Supervisor: "nohup"}))
	require.NoError(t, err)
	assert.Contains(t, string(b), `"supervisor":"nohup"`)
	b, err = json.Marshal(viewRemote(&store.RemoteServer{ID: "old-box", Transport: store.RemoteTransportSSH}))
	require.NoError(t, err)
	assert.NotContains(t, string(b), `"supervisor"`)
}
