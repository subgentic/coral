package routes

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
)

// A board nudge Coral is typing into an agent (its text typed, its Enter not yet) and the Operator's chat message must not be typed into the same input line: the Operator's send waits for the nudge's Enter, then types its own (#28737,
// "...Run 'coral-board read' to see them.coral://artifacts/... my words" in one line).
func TestAPersonsSendWaitsForANudgeThatIsBeingTypedAndNeverJoinsItsLine(t *testing.T) {
	_, handler, mock, _ := setupSessionsTestServer(t)
	sid := "eeeeeeee-4587-4000-8000-000000000737"
	const agent = "claude"
	name := naming.SessionName(agent, sid)
	mock.addSession(name, "/tmp/project")
	handler.terminal = mock

	typing, release, nudgeDone := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(nudgeDone)
		_, err := ptymanager.DeliverAutomated(context.Background(), ptymanager.AutomatedInput{Name: name, AgentType: agent, SessionID: sid, Text: "nudge", What: "board message", Send: func(context.Context) error {
			mock.mu.Lock()
			mock.sent[name] = append(mock.sent[name], "nudge")
			mock.mu.Unlock()
			close(typing) // the nudge's text is typed; its Enter has not been
			<-release
			return nil
		}})
		assert.NoError(t, err)
	}()
	<-typing

	personDone := make(chan error, 1)
	go func() { personDone <- handler.deliverHumanSend(context.Background(), name, agent, sid, "my words") }()
	select {
	case err := <-personDone:
		t.Fatalf("the person's send went through while the nudge was being typed: %v", err)
	default:
	}
	mock.mu.Lock()
	assert.Equal(t, []string{"nudge"}, mock.sent[name], "nothing is typed beside the nudge")
	mock.mu.Unlock()

	close(release) // the nudge's Enter is done
	<-nudgeDone
	select {
	case err := <-personDone:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("the person's send never went after the nudge")
	}
	mock.mu.Lock()
	assert.Equal(t, []string{"nudge", "my words"}, mock.sent[name], "the nudge first, then the person's own message")
	mock.mu.Unlock()
}
