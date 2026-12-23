package routes

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28774 (coral-hub 370009, case 1): a cross-team post that ends a registered wait is told once: one notice that names the message and says how to answer it, and the message is noted as told so the
// board notifier does not add an unread-count line.
func TestCrossTeamWaitNoticeNamesTheMessageAndStandsForTheNudge(t *testing.T) {
	_, handler := setupBoardTestServer(t)
	mockTerm := newMockTerminal()
	sess := "claude-00000006-3864-4864-8864-000000000006"
	mockTerm.addSession(sess, "/tmp/orch")
	handler.SetTerminal(mockTerm)
	ctx := context.Background()
	_, err := handler.bs.Subscribe(ctx, "src", "Orchestrator", "Orchestrator", "claude-00000007-3864-4864-8864-000000000007", nil, "all")
	require.NoError(t, err)
	_, err = handler.bs.Subscribe(ctx, "target", "Orchestrator", "Orchestrator", sess, nil, "all")
	require.NoError(t, err)
	_, err = handler.bs.RegisterWait(ctx, "target", "Orchestrator", sess, "message", "Orchestrator", "", time.Hour)
	require.NoError(t, err)

	inbound, _, err := handler.bs.PostCrossTeamMessage(ctx, board.CrossTeamPost{
		Origin:   board.MessageOrigin{ServerID: "local", Board: "src", Sender: "Orchestrator", SenderRole: "Orchestrator", TargetServerID: "local", TargetBoard: "target"},
		Mentions: []string{"Orchestrator"}, Content: "can you expose the tokens API?"})
	require.NoError(t, err)

	notices := handler.resolveMessageWaitsForMessage("target", inbound)
	assert.Equal(t, inbound.ID, handler.bs.WaitToldThrough("target", "Orchestrator"), "noted before the notice is typed, so the notifier's pass sees it")
	notices()

	mockTerm.mu.Lock()
	inputs := append([]string(nil), mockTerm.sent[sess]...)
	mockTerm.mu.Unlock()
	require.Len(t, inputs, 1)
	assert.Contains(t, inputs[0], "[Wait resolved]")
	assert.Contains(t, inputs[0], "Message #"+itoa(inbound.ID)+" is from another board; 'coral-board read' shows how to answer it.")
	assert.NotContains(t, inputs[0], "\n")
}

// A notice that cannot be typed lifts the note, so the notifier still tells the agent.
func TestCrossTeamWaitNoteIsLiftedWhenTheNoticeCannotBeTyped(t *testing.T) {
	_, handler := setupBoardTestServer(t)
	mockTerm := newMockTerminal() // the session is not live: the notice is refused
	handler.SetTerminal(mockTerm)
	ctx := context.Background()
	sess := "claude-00000006-3864-4864-8864-000000000006"
	_, err := handler.bs.Subscribe(ctx, "target", "Orchestrator", "Orchestrator", sess, nil, "all")
	require.NoError(t, err)
	_, err = handler.bs.RegisterWait(ctx, "target", "Orchestrator", sess, "message", "Dev", "", time.Hour)
	require.NoError(t, err)
	msg, err := handler.bs.PostMessage(ctx, "target", "Dev", "@Orchestrator hello", nil)
	require.NoError(t, err)
	handler.resolveMessageWaitsForMessage("target", msg)()
	assert.Equal(t, int64(0), handler.bs.WaitToldThrough("target", "Orchestrator"))
}
