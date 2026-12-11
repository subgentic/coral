package artifactjson

import (
	"os"
	"path/filepath"
	"strings"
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

// Task #25057 (windows-link msg #318870): an agent wrote the HTTP API body shape, {"artifacts":[...]}, and was told 'artifact 1: field "name" is missing'; it took two retries to try a bare list.
func TestTheAPIBodyShapeIsReadAsItsList(t *testing.T) {
	rows, err := Parse([]byte(`{"artifacts":[{"name":"result","uri":"coral://artifacts/abc"},{"name":"notes","content":"ok"}]}`))
	require.NoError(t, err)
	require.Len(t, rows, 2)
	assert.Equal(t, "result", rows[0]["name"])
	assert.Equal(t, "notes", rows[1]["name"])

	_, err = Parse([]byte(`{"artifacts":[{"name":"result","url":"coral://artifacts/abc"}]}`))
	require.Error(t, err)
	assert.Contains(t, err.Error(), `artifact 1 ("result"): field "url" is not read; did you mean "uri"?`, "an artifact inside the wrapper is checked as in a list")
}

func TestAnObjectThatIsNeitherAnArtifactNorTheWrapperNamesTheShapes(t *testing.T) {
	for _, in := range []string{
		`{"artifacts":[{"name":"result","uri":"coral://artifacts/abc"}],"task_id":7}`, // the wrapper with another key
		`{"artifacts":{"name":"result","uri":"coral://artifacts/abc"}}`,               // the wrapper around one object, not a list
		`{"outputs":[{"name":"result","uri":"coral://artifacts/abc"}]}`,               // another wrapper word
		`{"uri":"coral://artifacts/abc"}`,                                             // one artifact without its name
	} {
		_, err := Parse([]byte(in))
		require.Error(t, err, in)
		for _, shape := range []string{`a JSON list of artifacts`, `one artifact object`, `{"artifacts": [...]}`} {
			assert.Contains(t, err.Error(), shape, in)
		}
	}
	_, err := Parse([]byte(`{"artifacts":[],"task_id":7}`))
	require.Error(t, err)
	assert.Contains(t, err.Error(), `keys artifacts, task_id`, "the error names the keys it found")
}

func TestReadTakesAFileOrStdinAndRefusesTheJSONItself(t *testing.T) {
	file := filepath.Join(t.TempDir(), "m.json")
	require.NoError(t, os.WriteFile(file, []byte(`[{"name":"a"}]`), 0600))
	got, err := Read(file)
	require.NoError(t, err)
	assert.Equal(t, `[{"name":"a"}]`, string(got))

	SetStdin(strings.NewReader(`[{"name":"b"}]`))
	defer SetStdin(os.Stdin)
	first, err := Read("-")
	require.NoError(t, err)
	again, err := Read("-")
	require.NoError(t, err)
	assert.Equal(t, `[{"name":"b"}]`, string(first))
	assert.Equal(t, string(first), string(again), "stdin is read once: a second look sees the same bytes")

	for _, v := range []string{`{"name":"a"}`, ` [{"name":"a"}]`} {
		_, err = Read(v)
		require.Error(t, err)
		assert.Contains(t, err.Error(), "takes a file path, or - for stdin, not the JSON itself")
		assert.NotContains(t, err.Error(), "cannot find")
	}
	_, err = Read(filepath.Join(t.TempDir(), "none.json"))
	assert.True(t, os.IsNotExist(err), "a plain missing file keeps its open error")
}
