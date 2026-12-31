package routes

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/jsonl"
)

func TestIsCoralNudgeTextReadsWhatTheDashboardReads(t *testing.T) {
	for _, s := range []string{
		"You have 3 unread messages on the message board. Run 'coral-board read'", "You have tasks available", "[Task #12 (high)] Goal x", "@QA Engineer [New Task #4 (low)] hi",
		"[Wait resolved] done", "[Coral UI panel request abc] open", "Stop hook feedback: Task waiting", "[Coral health check] are you there", "/plan You have unread message on the message board",
		"<pasted_content id=\"1\">[Task #9 (medium)] x</pasted_content id=\"1\">",
	} {
		assert.True(t, isCoralNudgeText(s), s)
	}
	for _, s := range []string{"Please add a toggle", "what is [Task #1]?", "You have a point", "@Dev can you look at this"} {
		assert.False(t, isCoralNudgeText(s), s)
	}
}

func TestIsHumanChatMessageTrustsTheRecordedOriginFirst(t *testing.T) {
	assert.True(t, isHumanChatMessage(map[string]any{"type": "user", "content": "go ahead"}))
	assert.False(t, isHumanChatMessage(map[string]any{"type": "assistant", "content": "go ahead"}))
	assert.False(t, isHumanChatMessage(map[string]any{"type": "user", "content": "[Task #1 (low)] x"}))
	assert.False(t, isHumanChatMessage(map[string]any{"type": "user", "content": "go ahead", "coral_notice": true}), "a delivery Coral made, whatever its words")
	assert.True(t, isHumanChatMessage(map[string]any{"type": "user", "content": "[Task #1 (low)] typed by the Operator", "coral_notice": false}), "what a person sent from the dashboard is theirs, whatever its words (#5482)")
	assert.False(t, isHumanChatMessage(map[string]any{"type": "user", "content": "  "}))
	assert.True(t, isHumanChatMessage(map[string]any{"type": "user", "content": "", "attachments": []any{}}), "a message that is only an attachment is the person's")
}

// userOnlyFixture is a sparse transcript: 200 turns (a user turn, an assistant turn with a tool call, its result), a person typing in every 20th and Coral's own notices in others.
func userOnlyFixture(t *testing.T, sid string) {
	t.Helper()
	dir := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "project"), 0o755))
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	var b strings.Builder
	for i := 0; i < 200; i++ {
		ts := fmt.Sprintf("2026-10-18T09:%02d:%02dZ", i/60, i%60)
		text := fmt.Sprintf("health-%d", i)
		switch {
		case i%20 == 0:
			text = fmt.Sprintf("person message %d", i/20)
		case i%7 == 3:
			text = fmt.Sprintf("You have %d unread messages on the message board", i)
		case i%11 == 5:
			text = fmt.Sprintf("[Task #%d (high)] Something to do", i)
		default:
			text = fmt.Sprintf("Stop hook feedback: wait %d", i)
		}
		fmt.Fprintf(&b, `{"type":"user","timestamp":%q,"message":{"content":%q}}`+"\n", ts, text)
		fmt.Fprintf(&b, `{"type":"assistant","timestamp":%q,"message":{"content":[{"type":"text","text":"answer %d"},{"type":"tool_use","id":"tu_%d","name":"Bash","input":{"command":"echo %d"}}]}}`+"\n", ts, i, i, i)
		fmt.Fprintf(&b, `{"type":"user","timestamp":%q,"message":{"content":[{"type":"tool_result","tool_use_id":"tu_%d","content":"out %d"}]}}`+"\n", ts, i, i)
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "project", sid+".jsonl"), []byte(b.String()), 0o644))
}

type userOnlyReply struct {
	Messages   []map[string]any `json:"messages"`
	UserOnly   bool             `json:"user_only"`
	Total      int              `json:"total"`
	Start      int              `json:"start"`
	NextBefore int              `json:"next_before"`
	HasMore    bool             `json:"has_more"`
}

func userOnlyGet(t *testing.T, base, sid, query string) (int, userOnlyReply, string) {
	t.Helper()
	resp, err := http.Get(fmt.Sprintf("%s/api/sessions/live/claude-%s/chat?session_id=%s&%s", base, sid, sid, query))
	require.NoError(t, err)
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	var out userOnlyReply
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out, string(raw)
}

func textsOf(msgs []map[string]any) []string {
	out := make([]string, len(msgs))
	for i, m := range msgs {
		out[i], _ = m["content"].(string)
	}
	return out
}

// Task #30208: the "User messages only" read answers the same whether the reader holds the whole transcript or a small window and reads the rest from the file.
func TestChatUserOnlyPagesAPersonsMessagesAcrossTheWindow(t *testing.T) {
	sid := "00000000-0000-0000-0000-000000030208"
	userOnlyFixture(t, sid)
	check := func(t *testing.T) {
		server, _, _, _ := setupSessionsTestServer(t)
		code, first, raw := userOnlyGet(t, server.URL, sid, "user_only=1&limit=4")
		require.Equal(t, 200, code, raw)
		require.True(t, first.UserOnly, "the reply says it filtered: an older peer's would not")
		assert.Equal(t, 600, first.Total)
		assert.Equal(t, []string{"person message 6", "person message 7", "person message 8", "person message 9"}, textsOf(first.Messages), "the newest four, oldest first")
		var idx, skipped []int
		for _, m := range first.Messages {
			idx = append(idx, int(m["index"].(float64)))
			skipped = append(skipped, int(m["skipped_after"].(float64)))
			assert.NotEmpty(t, m["key"], "a key, to save or find it")
		}
		assert.Equal(t, []int{360, 420, 480, 540}, idx, "each message's number in the whole transcript")
		assert.Equal(t, []int{59, 59, 59, 59}, skipped, "what the page leaves out after each: the agent's turns, the tool results and Coral's notices")
		assert.Equal(t, 360, first.Start)
		assert.Equal(t, 360, first.NextBefore)
		assert.True(t, first.HasMore)

		// the next page is the cursor of this one, and the pages together are every message of the person's, once
		all := textsOf(first.Messages)
		before := first.NextBefore
		for pages := 0; pages < 10; pages++ {
			_, page, raw := userOnlyGet(t, server.URL, sid, fmt.Sprintf("user_only=1&limit=4&before=%d", before))
			require.True(t, page.UserOnly, raw)
			all = append(textsOf(page.Messages), all...)
			if !page.HasMore {
				assert.Equal(t, 0, page.Start, "the first message of the person's is message 0")
				break
			}
			before = page.NextBefore
		}
		assert.Len(t, all, 10)
		assert.Equal(t, "person message 0", all[0])
		assert.Equal(t, "person message 9", all[9])

		// the newest page of a limit past the cap is every one of them (limit is held to 100); the page of the whole transcript has no older
		_, everyone, _ := userOnlyGet(t, server.URL, sid, "user_only=1&limit=1000")
		assert.Len(t, everyone.Messages, 10)
		assert.False(t, everyone.HasMore)

		// jump to context: the ordinary page before index+15 holds the message at its place, the way the page asks for it
		_, ctxPage, raw := userOnlyGet(t, server.URL, sid, "after=0&before=135&limit=30")
		require.Len(t, ctxPage.Messages, 30, raw)
		assert.Equal(t, 105, ctxPage.Start)
		assert.False(t, ctxPage.UserOnly)

		// a refused cursor; without the parameter nothing changes
		code, _, _ = userOnlyGet(t, server.URL, sid, "user_only=1&before=abc")
		assert.Equal(t, 400, code)
		_, plain, _ := userOnlyGet(t, server.URL, sid, "after=0&limit=5")
		assert.False(t, plain.UserOnly)
		assert.Len(t, plain.Messages, 5)
	}
	t.Run("whole", check)
	t.Run("window of 12", func(t *testing.T) {
		restore := jsonl.SetTranscriptBoundsForTest(12, 1<<30, 900, 4096) // most of the transcript is read from the file
		defer restore()
		check(t)
	})
}

func TestChatUserOnlyOfAnEmptyTranscriptIsAnEmptyPage(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "project"), 0o755))
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	sid := "00000000-0000-0000-0000-000000030209"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "project", sid+".jsonl"), []byte(`{"type":"assistant","timestamp":"2026-10-18T09:00:00Z","message":{"content":[{"type":"text","text":"hello"}]}}`+"\n"), 0o644))
	server, _, _, _ := setupSessionsTestServer(t)
	code, page, raw := userOnlyGet(t, server.URL, sid, "user_only=1")
	require.Equal(t, 200, code, raw)
	assert.True(t, page.UserOnly)
	assert.Empty(t, page.Messages)
	assert.False(t, page.HasMore)
	assert.Contains(t, raw, `"messages":[]`)
}
