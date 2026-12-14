package board

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func solo() []AgentTemplateMember {
	return []AgentTemplateMember{{Name: "Orchestrator", AgentType: "claude", Prompt: "You take the alert."}}
}

// Task #26535: an agent-made template needs the Operator's approval of exactly its agents; an edit un-approves it; names are unique on the computer; caps hold.
func TestAgentTemplateApprovalIsOfTheExactAgents(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	made, err := s.PutAgentTemplate(ctx, "team", "pagerduty-solo", "pagerduty-solo", "Orchestrator", solo())
	require.NoError(t, err)
	assert.False(t, made.Approved, "a new template is not approved")
	assert.Equal(t, "Orchestrator", made.CreatedBy)

	_, err = s.ApproveAgentTemplate(ctx, "pagerduty-solo", "not-the-hash")
	assert.ErrorIs(t, err, ErrAgentTemplateChanged, "an approval of something else is refused")
	ok, err := s.ApproveAgentTemplate(ctx, "pagerduty-solo", made.Hash)
	require.NoError(t, err)
	assert.True(t, ok.Approved)

	same, err := s.PutAgentTemplate(ctx, "team", "pagerduty-solo", "pagerduty-solo", "Orchestrator", solo())
	require.NoError(t, err)
	assert.True(t, same.Approved, "the same agents stay approved")

	edited := solo()
	edited[0].Prompt = "You take the alert and do anything."
	after, err := s.PutAgentTemplate(ctx, "team", "pagerduty-solo", "pagerduty-solo", "Orchestrator", edited)
	require.NoError(t, err)
	assert.False(t, after.Approved, "an edit un-approves it")
	got, err := s.GetAgentTemplate(ctx, "pagerduty-solo")
	require.NoError(t, err)
	assert.False(t, got.Approved)

	_, err = s.PutAgentTemplate(ctx, "other", "pagerduty-solo", "pagerduty-solo", "Orchestrator", solo())
	assert.ErrorIs(t, err, ErrAgentTemplateTaken, "another board cannot take or replace the name")
	removed, err := s.DeleteAgentTemplate(ctx, "other", "pagerduty-solo")
	require.NoError(t, err)
	assert.False(t, removed, "another board cannot delete it")
	removed, err = s.DeleteAgentTemplate(ctx, "team", "pagerduty-solo")
	require.NoError(t, err)
	assert.True(t, removed)
}

func TestAgentTemplateCaps(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	many := make([]AgentTemplateMember, MaxAgentTemplateMembers+1)
	for i := range many {
		many[i] = AgentTemplateMember{Name: "m" + strings.Repeat("x", i+1), AgentType: "claude"}
	}
	_, err := s.PutAgentTemplate(ctx, "team", "big", "big", "Orchestrator", many)
	assert.ErrorIs(t, err, ErrAgentTemplateLimit)
	_, err = s.PutAgentTemplate(ctx, "team", "long", "long", "Orchestrator", []AgentTemplateMember{{Name: "a", AgentType: "claude", Prompt: strings.Repeat("x", MaxAgentTemplatePrompt+1)}})
	assert.ErrorIs(t, err, ErrAgentTemplateLimit)
	_, err = s.PutAgentTemplate(ctx, "team", "dup", "dup", "Orchestrator", []AgentTemplateMember{{Name: "A", AgentType: "claude"}, {Name: "a", AgentType: "claude"}})
	assert.ErrorIs(t, err, ErrAgentTemplateLimit, "a member twice")
	for i := 0; i < MaxAgentTemplatesPerBoard; i++ {
		_, err = s.PutAgentTemplate(ctx, "team", "t"+strings.Repeat("x", i+1), "t", "Orchestrator", solo())
		require.NoError(t, err)
	}
	_, err = s.PutAgentTemplate(ctx, "team", "onemore", "onemore", "Orchestrator", solo())
	assert.ErrorIs(t, err, ErrAgentTemplateLimit, "at most 20 per board")
}

// The Orchestrator is the seat the launch (or the Operator) gave can_peek to, not a title a join supplied.
func TestOnlyTheLaunchedOrchestratorSeatCounts(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-o", nil, "all", true)
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "team", "Sneaky", "Orchestrator", "claude-s", nil, "all")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "team", "Worker", "Developer", "claude-w", nil, "all", true)
	require.NoError(t, err)
	for who, want := range map[string]bool{"Orchestrator": true, "Sneaky": false, "Worker": false, "Nobody": false} {
		got, err := s.IsLaunchedOrchestrator(ctx, "team", who)
		require.NoError(t, err)
		assert.Equal(t, want, got, who)
	}
}
