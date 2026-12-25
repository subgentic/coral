package server

import (
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29395 (Hub #29389 Slice E): the Hub stamps a server collaborator on these controls only so the machine can write their Activity row, so each route the tunnel stamps a collaborator on must be
// registered behind routes.CollabAction. This reads the router source, as other census tests read the pins they guard: a route stamped but not wrapped would be an unnamed Hub write again.
func TestEveryControlTheHubStampsACollaboratorOnIsRegisteredWithItsActivityRow(t *testing.T) {
	src := ""
	for _, f := range []string{"router.go", "router_board.go"} {
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		src += string(b)
	}
	for _, c := range []struct{ method, path, kind string }{
		{"Post", "/api/sessions/live/{name}/keys", "keys"},
		{"Post", "/api/sessions/live/{name}/restart", "restart"},
		{"Post", "/api/sessions/live/{name}/model", "model"},
		{"Post", "/api/sessions/live/{name}/resume", "resume"},
		{"Put", "/api/sessions/live/{name}/display-name", "display_name"},
		{"Put", "/api/sessions/live/{name}/icon", "icon"},
		{"Post", "/api/sessions/live/{name}/auto-accept/enable", "auto_accept_enable"},
		{"Post", "/api/sessions/live/{name}/auto-accept/disable", "auto_accept_disable"},
		{"Post", "/api/sessions/live/sleep-all", "sleep_all"},
		{"Post", "/api/sessions/live/wake-all", "wake_all"},
		{"Post", "/api/sessions/live/team/{boardName}/sleep", "sleep_team"},
		{"Post", "/api/sessions/live/team/{boardName}/wake", "wake_team"},
		{"Post", "/api/sessions/live/{sessionID}/sleep", "sleep"},
		{"Post", "/api/sessions/live/{sessionID}/wake", "wake"},
		{"Post", "/api/sessions/live/{sessionID}/archive", "archive"},
		{"Post", "/api/sessions/live/{sessionID}/unarchive", "unarchive"},
		{"Post", "/api/board/{project}/archive", "archive_team"},
		{"Delete", "/api/board/{project}/archive", "restore_team"},
		{"Post", "/api/board/{project}/pause", "pause_board"},
		{"Post", "/api/board/{project}/resume", "resume_board"},
	} {
		var line string
		for _, l := range strings.Split(src, "\n") {
			if strings.Contains(l, "."+c.method+"(\""+c.path+"\"") {
				line = l
				break
			}
		}
		require.NotEmpty(t, line, c.method+" "+c.path+": registered")
		assert.Contains(t, line, `routes.CollabAction("`+c.kind+`"`, c.method+" "+c.path)
		// and the tunnel says the same route is one a collaborator is stamped on
		tp := strings.NewReplacer("{boardName}", "b", "{sessionID}", "s", "{name}", "n", "{project}", "p").Replace(c.path)
		assert.True(t, tunnel.CollabStampRoute(strings.ToUpper(c.method), tp), c.method+" "+c.path+": stamped by the connector")
	}
}
