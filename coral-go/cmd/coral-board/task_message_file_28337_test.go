package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func findRecordedRequest(t *testing.T, reqs []string, prefix string) string {
	t.Helper()
	var matches []string
	for _, r := range reqs {
		if strings.HasPrefix(r, prefix) {
			matches = append(matches, r)
		}
	}
	require.Len(t, matches, 1, "expected 1 request with prefix %q, got requests: %v", prefix, reqs)
	return matches[0]
}

// Task #28337: submit-review takes --message-file <path> (and --message - / --message-file - from stdin)
// so multi-line summaries with backticks pass cleanly without shell escaping.
func TestTaskSubmitReviewMessageFileAndStdin(t *testing.T) {
	summary := "Commit `abc1234` on `origin/feat-28337`.\n1. Root cause: stale wakeup.\n2. Tests: ok  \tgithub.com/subgentic/coral/cmd/coral-board\t1.2s\n"
	file := filepath.Join(t.TempDir(), "summary.md")
	require.NoError(t, os.WriteFile(file, []byte(summary), 0o600))

	const submitPrefix = "POST /api/board/team/tasks/42/submit-review "

	// --message-file without --reason defaults reason and sends full multi-line message
	srv := newRecordingServer(t)
	dir := subscribedDataDir(t, srv.URL)
	res := runBoard(t, srv.URL, dir, "task", "submit-review", "42", "--head", "abc1234def5678", "--message-file", file)
	require.Equal(t, 0, res.code, res.stderr)
	req := findRecordedRequest(t, srv.requests(), submitPrefix)
	var payload map[string]any
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, submitPrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])
	assert.NotEmpty(t, payload["reason"])

	// --message - reads from stdin
	srv = newRecordingServer(t)
	dir = subscribedDataDir(t, srv.URL)
	res = runBoardInput(t, srv.URL, dir, strings.NewReader(summary), "task", "submit-review", "42", "--reason", "ready", "--head", "abc1234def5678", "--message", "-")
	require.Equal(t, 0, res.code, res.stderr)
	req = findRecordedRequest(t, srv.requests(), submitPrefix)
	payload = map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, submitPrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])
	assert.Equal(t, "ready", payload["reason"])

	// --message-file - reads from stdin
	srv = newRecordingServer(t)
	dir = subscribedDataDir(t, srv.URL)
	res = runBoardInput(t, srv.URL, dir, strings.NewReader(summary), "task", "submit-review", "42", "--reason", "ready", "--head", "abc1234def5678", "--message-file", "-")
	require.Equal(t, 0, res.code, res.stderr)
	req = findRecordedRequest(t, srv.requests(), submitPrefix)
	payload = map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, submitPrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])

	// Refusals: missing file, empty file, both --message and --message-file -> nothing sent
	empty := filepath.Join(t.TempDir(), "empty.md")
	require.NoError(t, os.WriteFile(empty, []byte("  \n"), 0o600))
	for name, args := range map[string][]string{
		"missing":    {"task", "submit-review", "42", "--reason", "r", "--head", "abc1234def5678", "--message-file", filepath.Join(t.TempDir(), "none.md")},
		"empty":      {"task", "submit-review", "42", "--reason", "r", "--head", "abc1234def5678", "--message-file", empty},
		"both flags": {"task", "submit-review", "42", "--reason", "r", "--head", "abc1234def5678", "--message", "ok  \tpkg\t0.1s", "--message-file", file},
	} {
		srv = newRecordingServer(t)
		dir = subscribedDataDir(t, srv.URL)
		res = runBoard(t, srv.URL, dir, args...)
		assert.NotEqual(t, 0, res.code, "%s: expected refusal", name)
		assert.Empty(t, srv.requests(), "%s: nothing sent", name)
	}
}

// Task #28337: task complete takes --message-file <path> (and --message - / --message-file - from stdin).
func TestTaskCompleteMessageFileAndStdin(t *testing.T) {
	summary := "Completed `#42` with `git merge`.\n1. Verified tests pass.\n"
	file := filepath.Join(t.TempDir(), "done.md")
	require.NoError(t, os.WriteFile(file, []byte(summary), 0o600))

	const completePrefix = "POST /api/board/team/tasks/42/complete "

	// --message-file <path>
	srv := newRecordingServer(t)
	dir := subscribedDataDir(t, srv.URL)
	res := runBoard(t, srv.URL, dir, "task", "complete", "42", "--message-file", file)
	require.Equal(t, 0, res.code, res.stderr)
	req := findRecordedRequest(t, srv.requests(), completePrefix)
	var payload map[string]any
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, completePrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])

	// --message - reads from stdin
	srv = newRecordingServer(t)
	dir = subscribedDataDir(t, srv.URL)
	res = runBoardInput(t, srv.URL, dir, strings.NewReader(summary), "task", "complete", "42", "--message", "-")
	require.Equal(t, 0, res.code, res.stderr)
	req = findRecordedRequest(t, srv.requests(), completePrefix)
	payload = map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, completePrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])

	// --message-file - reads from stdin
	srv = newRecordingServer(t)
	dir = subscribedDataDir(t, srv.URL)
	res = runBoardInput(t, srv.URL, dir, strings.NewReader(summary), "task", "complete", "42", "--message-file", "-")
	require.Equal(t, 0, res.code, res.stderr)
	req = findRecordedRequest(t, srv.requests(), completePrefix)
	payload = map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(req, completePrefix)), &payload))
	assert.Equal(t, strings.TrimSuffix(summary, "\n"), payload["message"])

	// Refusals: missing file, empty file, both --message and --message-file -> nothing sent
	empty := filepath.Join(t.TempDir(), "empty.md")
	require.NoError(t, os.WriteFile(empty, []byte("  \n"), 0o600))
	for name, args := range map[string][]string{
		"missing":    {"task", "complete", "42", "--message-file", filepath.Join(t.TempDir(), "none.md")},
		"empty":      {"task", "complete", "42", "--message-file", empty},
		"both flags": {"task", "complete", "42", "--message", "done", "--message-file", file},
	} {
		srv = newRecordingServer(t)
		dir = subscribedDataDir(t, srv.URL)
		res = runBoard(t, srv.URL, dir, args...)
		assert.NotEqual(t, 0, res.code, "%s: expected refusal", name)
		assert.Empty(t, srv.requests(), "%s: nothing sent", name)
	}
}
