package artifactjson

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25025: each manifest a worker on a local model sent, and was refused for, in the Windows team's runs (findings coral://artifacts/c570747960f2…).

func TestASingleObjectIsAListOfOne(t *testing.T) {
	rows, err := Parse([]byte(`{"name": "fix branch", "uri": "coral://artifacts/abc"}`))
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, "fix branch", rows[0]["name"])
}

func TestWindowsLineEndsAndALineBreakInsideAStringAreReadAsTheTextTheyMean(t *testing.T) {
	data := "\xef\xbb\xbf[\r\n  {\r\n    \"name\": \"report\",\r\n    \"content\": \"line one\r\nline two\ttabbed\"\r\n  }\r\n]\r\n"
	rows, err := Parse([]byte(data))
	require.NoError(t, err, "a byte-order mark, CRLF between values and a raw CRLF inside the content")
	assert.Equal(t, "line one\nline two\ttabbed", rows[0]["content"])

	rows, err = Parse([]byte("[{\"name\":\"a\",\"content\":\"x\\\r\ny\"}]"))
	require.NoError(t, err, "a backslash at a Windows line end")
	assert.Equal(t, "x\ny", rows[0]["content"])
}

func TestValidJSONIsReadUnchanged(t *testing.T) {
	rows, err := Parse([]byte(`[{"name":"a","content":"say \"hi\"\\n","exit_code":0,"tags":["for review"]},{"name":"b","uri":"https://x.example/b"}]`))
	require.NoError(t, err)
	require.Len(t, rows, 2)
	assert.Equal(t, `say "hi"\n`, rows[0]["content"])
	assert.Equal(t, []any{"for review"}, rows[0]["tags"])
}

func TestAnErrorNamesTheArtifactAndTheField(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{`[{"name":"build","url":"coral://artifacts/abc"}]`, `artifact 1 ("build"): field "url" is not read; did you mean "uri"?`},
		{`[{"name":"build","text":"done"}]`, `artifact 1 ("build"): field "text" is not read; did you mean "content"?`},
		{`[{"name":"a","content":"x"},{"name":"b","content":42}]`, `artifact 2 ("b"): field "content" must be a string, not a number`},
		{`[{"content":"x"}]`, `artifact 1: field "name" is missing`},
		{`[{"name":"build"}]`, `artifact 1 ("build"): give field "uri" (a coral://artifacts/<digest> link) or field "content"`},
		{`["build"]`, `artifact 1 is a string, not an object`},
		{`"build"`, `the manifest is a string`},
		{"[\n  {\"name\": \"a\",\n   \"content\": \"x\" \"y\"}]", `not valid JSON at line 3, column`},
		{`[{"name":"a","content":"x"}`, `the file ends before the list or object is closed`},
		{``, `the file is empty`},
		{`[] []`, `more than one JSON value`},
	} {
		_, err := Parse([]byte(c.in))
		require.Error(t, err, c.in)
		assert.Contains(t, err.Error(), c.want, c.in)
	}
}
