package routes

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/ptymanager"
)

// #28326: advancing a subscriber's read cursor via coral-board read (GET /messages)
// or coral-board read --last (POST /messages/mark-read) clears any pending held board
// nudge and stale board-nudge skip memo for that subscriber's session.
func TestBoardReadClearsPendingBoardNudgeAndSkipMemo(t *testing.T) {
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	t.Cleanup(h.WaitBackground)
	r := chi.NewRouter()
	r.Get("/api/board/{project}/messages", h.ReadMessages)
	r.Post("/api/board/{project}/messages/mark-read", h.MarkRead)

	ctx := context.Background()
	const (
		project = "nudge-clear-28326"
		sid     = "28326000-0000-4000-8000-000000000001"
		sess    = "claude-" + sid
	)
	t.Cleanup(func() { ptymanager.ForgetSession(sess) })

	_, err = bs.Subscribe(ctx, project, "Worker", "Worker", sess, nil, "")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, project, "Poster", "Poster", "claude-28326000-0000-4000-8000-000000000002", nil, "")
	require.NoError(t, err)
	_, err = bs.PostMessage(ctx, project, "Poster", "@Worker hello", nil)
	require.NoError(t, err)

	// 1. Hold a board nudge under PauseNotices and verify GET /messages clears it.
	ptymanager.PauseNotices(sid, time.Hour)
	delivery, err := ptymanager.DeliverAutomated(ctx, ptymanager.AutomatedInput{
		Name:      sess,
		AgentType: "claude",
		SessionID: sid,
		Text:      board.NudgeText(),
		What:      "board nudge",
		Send:      func(context.Context) error { return nil },
	})
	require.NoError(t, err)
	require.Equal(t, ptymanager.Skipped, delivery)
	_, _, waiting, _ := ptymanager.NoticeStatus(sid)
	require.Equal(t, 1, waiting, "board nudge is held before coral-board read")

	req := httptest.NewRequest(http.MethodGet, "/api/board/"+project+"/messages?subscriber_id=Worker", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	_, _, waiting, _ = ptymanager.NoticeStatus(sid)
	assert.Zero(t, waiting, "coral-board read must clear the held board nudge once unread is drained")

	// 2. Post another message, hold a nudge again, and verify POST /messages/mark-read clears it.
	msg2, err := bs.PostMessage(ctx, project, "Poster", "@Worker second", nil)
	require.NoError(t, err)
	delivery, err = ptymanager.DeliverAutomated(ctx, ptymanager.AutomatedInput{
		Name:      sess,
		AgentType: "claude",
		SessionID: sid,
		Text:      board.NudgeText(),
		What:      "board nudge",
		Send:      func(context.Context) error { return nil },
	})
	require.NoError(t, err)
	require.Equal(t, ptymanager.Skipped, delivery)
	_, _, waiting, _ = ptymanager.NoticeStatus(sid)
	require.Equal(t, 1, waiting)

	body := fmt.Sprintf(`{"subscriber_id":"Worker","through_id":%d,"from_id":%d}`, msg2.ID, msg2.ID)
	req2 := httptest.NewRequest(http.MethodPost, "/api/board/"+project+"/messages/mark-read", strings.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, req2)
	require.Equal(t, http.StatusOK, rec2.Code)

	_, _, waiting, _ = ptymanager.NoticeStatus(sid)
	assert.Zero(t, waiting, "mark-read must clear the held board nudge once unread is drained")
}
