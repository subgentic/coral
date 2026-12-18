package routes

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
)

// #27679: the Operator's automations switch of the Orchestrator grant, and what the seat is told of it.

func TestTheAutomationsSwitchIsTheOperatorsAndALaterSaveWithoutItKeepsIt(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, grant := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, grant["automations_enabled"], "off by default")

	code, grant = r.operatorGrant("Orchestrator", map[string]any{"automations_enabled": true})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, grant["automations_enabled"])

	code, grant = r.operatorGrant("Orchestrator", map[string]any{"max_per_hour": 9}) // an older page does not send the field
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, grant["automations_enabled"], "a save that leaves it out keeps it")

	code, grant = r.operatorGrant("Orchestrator", map[string]any{"automations_enabled": false})
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, grant["automations_enabled"])

	// no agent can write it, not even the seat
	code, _ = r.do("PUT", "/api/board/"+orchBoard+"/orchestrator-grant", `{"enabled":true,"automations_enabled":true,"seat_session":"`+r.sid["Orchestrator"]+`"}`, nil, r.tok["Orchestrator"])
	assert.NotEqual(t, http.StatusOK, code)
	g, err := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	require.NoError(t, err)
	assert.False(t, g.AutomationsEnabled, "the seat's own request changed nothing")
}

func TestTheSeatIsToldWhenTheAutomationsSwitchFlipsAndItsPromptSaysTheSame(t *testing.T) {
	r := newOrchRig(t)
	ctx := context.Background()
	r.usualBoard()
	section := BoardAbilitiesSection(r.h.bs, r.ss)
	p := agent.LaunchParams{BoardName: orchBoard, WorkingDir: r.work, Role: "Orchestrator"}
	code, _ := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	assert.Contains(t, section(p, "claude"), "has not let you make scheduled jobs or workflows yourself")

	notices := func() []string {
		msgs, err := r.h.bs.ListMessages(ctx, orchBoard, 100, 0, 0)
		require.NoError(t, err)
		var out []string
		for _, m := range msgs {
			if strings.Contains(m.Content, "The Operator changed a setting of your team") && strings.Contains(m.Content, "Automations:") {
				out = append(out, m.Content)
			}
		}
		return out
	}
	assert.Empty(t, notices(), "the switch-on of the main grant says the launch line")
	code, _ = r.operatorGrant("Orchestrator", map[string]any{"automations_enabled": true})
	require.Equal(t, http.StatusOK, code)
	got := notices()
	require.Len(t, got, 1)
	assert.Contains(t, got[0], "@Orchestrator ")
	assert.Contains(t, got[0], "at most 10")
	assert.Contains(t, section(p, "claude"), "you may make and manage this team's scheduled prompt jobs", "the next restart or wake says the same")

	code, _ = r.operatorGrant("Orchestrator", map[string]any{"automations_enabled": true, "max_per_hour": 9})
	require.Equal(t, http.StatusOK, code)
	assert.Len(t, notices(), 1, "nothing changed, so nothing more is said")
	code, _ = r.operatorGrant("Orchestrator", map[string]any{"automations_enabled": false})
	require.Equal(t, http.StatusOK, code)
	assert.Len(t, notices(), 2)
}
