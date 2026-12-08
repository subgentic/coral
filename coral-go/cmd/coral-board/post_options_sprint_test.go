package main

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CLI sprint item c: a local-model agent ran  post --ask "@Operator approve?" --yes-no --body - <<'EOF'  and the question was posted
// as "@Operator approve? --body -": the plan in the heredoc was dropped, with no error. An option-shaped word that post does not have is
// refused wherever it stands, nothing is sent, and the error lists post's options. After -- every word is text.
func TestPostRefusesAnUnknownOptionAnywhere(t *testing.T) {
	for _, args := range [][]string{
		{"post", "--bogus", "@Dev A hi"},
		{"post", "@Dev A hi", "--bogus"},
		{"post", "--ask", "@Operator approve?", "--yes-no", "--bodyy", "-"},
		{"post", "@Dev", "A", "use", "--force", "here"},
		{"post", "--to", "Dev A", "hello", "-o"},
		{"post", "--ask", "--yes-no", "--bogus", "@Operator ok?"}, // --yes-no is a switch: the word after it is not its value
		{"post", "--intro", "--bogus", "hello all"},
		{"post", "--to=Dev A", "hi"},
		{"post", "@Dev A hi", "--frobnicate=1"},
	} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		assert.Equal(t, 2, res.code, "%v: %q", args, res.stderr)
		assert.Empty(t, srv.requests(), "%v: a refused post sends nothing", args)
		if strings.Contains(args[1], "=") {
			assert.Contains(t, res.stderr, "write --to <value>", "%v", args)
		} else {
			assert.Contains(t, res.stderr, "Its options: --to --file", "%v: the valid options are listed", args)
			assert.Contains(t, res.stderr, "after --", "%v", args)
		}
	}

	// A typo of a real option is named.
	srv := newRecordingServer(t)
	res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "post", "--ask", "@Operator ok?", "--yse-no")
	assert.Equal(t, 2, res.code)
	assert.Contains(t, res.stderr, "Did you mean --yes-no?")

	// After --, an ordinary message that holds option-like words still posts, as written.
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"post", "@Dev A", "--", "run", "--force", "--x", "now"}, "@Dev A run --force --x now"},
		{[]string{"post", "--to", "Dev A", "--", "--bogus", "is", "text"}, "@Dev A --bogus is text"},
		{[]string{"post", "@Dev A run go test --count=1 -v"}, "@Dev A run go test --count=1 -v"}, // one argument: its words are text
	} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), c.args...)
		require.Equal(t, 0, res.code, "%v: %q", c.args, res.stderr)
		assert.Equal(t, c.want, postedContent(t, srv), "%v", c.args)
	}
}

// CLI sprint item c: post --ask takes a body from stdin (--body -, or a - after the question) or as text (--body "..."); it is posted under
// the question after a blank line, which is how Needs you shows it: the question's text whole, its first lines in the row, the rest with Show all.
func TestPostAskTakesABody(t *testing.T) {
	plan := "1. Ship the fix.\r\n2. Rerun QA.\r\n"
	for name, c := range map[string]struct {
		args  []string
		stdin string
	}{
		"--body - from stdin":          {[]string{"post", "--ask", "--yes-no", "@Operator approve the plan?", "--body", "-"}, plan},
		"--body - before the question": {[]string{"post", "--ask", "--body", "-", "--yes-no", "@Operator approve the plan?"}, plan},
		"a - after the question":       {[]string{"post", "--ask", "--yes-no", "@Operator approve the plan?", "-"}, plan},
		"--body as text":               {[]string{"post", "--ask", "--yes-no", "@Operator approve the plan?", "--BODY", "1. Ship the fix.\n2. Rerun QA."}, ""},
	} {
		srv := newRecordingServer(t)
		res := runBoardInput(t, srv.URL, subscribedDataDir(t, srv.URL), strings.NewReader(c.stdin), c.args...)
		require.Equal(t, 0, res.code, "%s: %q", name, res.stderr)
		assert.Equal(t, "@Operator approve the plan?\n\n1. Ship the fix.\n2. Rerun QA.", postedContent(t, srv), name)
		assert.Contains(t, srv.requests()[0], `"ask":true`, name)
		assert.Contains(t, srv.requests()[0], `"buttons":["Yes=reply","No=reply"]`, name)
	}

	// A plain post takes a body too.
	srv := newRecordingServer(t)
	res := runBoardInput(t, srv.URL, subscribedDataDir(t, srv.URL), strings.NewReader("details\n"), "post", "@Dev A see below", "--body", "-")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Equal(t, "@Dev A see below\n\ndetails", postedContent(t, srv))

	// A --body argument that starts with an unexpanded $(...) is refused as the post's own words are: double quotes let the shell run it (Security's NIT on #642).
	srv = newRecordingServer(t)
	res = runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "post", "--ask", "@Operator ok?", "--body", "$(cat plan.md)")
	assert.NotEqual(t, 0, res.code, res.stderr)
	assert.Empty(t, srv.requests(), "nothing is sent")

	// Refused, nothing sent: a body with no words above it, with --file, given twice, or empty.
	for name, c := range map[string]struct {
		args  []string
		stdin string
	}{
		"no question":               {[]string{"post", "--ask", "--body", "-"}, plan},
		"whole post from - as well": {[]string{"post", "--ask", "-", "--body", "x"}, plan},
		"with --file":               {[]string{"post", "--file", "nofile.md", "--body", "x"}, ""},
		"twice":                     {[]string{"post", "--ask", "@Operator ok?", "--body", "a", "--body", "b"}, ""},
		"--body and a trailing -":   {[]string{"post", "--ask", "@Operator ok?", "--body", "a", "-"}, plan},
		"an empty body":             {[]string{"post", "--ask", "@Operator ok?", "--body", "-"}, " \n"},
	} {
		srv := newRecordingServer(t)
		res := runBoardInput(t, srv.URL, subscribedDataDir(t, srv.URL), strings.NewReader(c.stdin), c.args...)
		assert.Equal(t, 2, res.code, "%s: %q", name, res.stderr)
		assert.Empty(t, srv.requests(), "%s: nothing is sent", name)
	}
}
