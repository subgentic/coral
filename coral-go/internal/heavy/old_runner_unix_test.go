//go:build !windows

package heavy

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #24350: a client newer than the wrapper on the box sent node_dir (and the wrapper, strict about its header's fields, refused the run). The pair is tested as it is: a far end that reads the header with
// the field list an OLDER wrapper had.

// oldHeader is the header before node_dir and prelude (#24199).
type oldHeader struct {
	Agent      string            `json:"agent"`
	Run        string            `json:"run"`
	Command    string            `json:"command"`
	MaxSeconds int               `json:"max_seconds,omitempty"`
	Files      int               `json:"files,omitempty"`
	Bytes      int64             `json:"bytes,omitempty"`
	Env        map[string]string `json:"env,omitempty"`
}

// drainArchive reads the tar to its end marker, as the wrapper does: the connection stays open after it (the client closes it when the run ends), so reading to EOF would wait for the client forever.
func drainArchive(r io.Reader) {
	tr := tar.NewReader(r)
	for {
		if _, err := tr.Next(); err != nil {
			return
		}
		_, _ = io.Copy(io.Discard, tr)
	}
}

// oldRunnerTransport is ssh to a box whose wrapper is the old one: it reads the stream's header strictly, refuses what it does not know and otherwise runs "the command" (it only says exit 0). The headers it
// was sent are kept.
func oldRunnerTransport(headers *[]string, mu *sync.Mutex) Transport {
	return func(ctx context.Context) (Conn, error) {
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		done := make(chan struct{})
		go func() {
			defer close(done)
			defer outW.Close()
			defer errW.Close()
			magic := make([]byte, len(Magic))
			_, _ = io.ReadFull(inR, magic)
			var n [4]byte
			_, _ = io.ReadFull(inR, n[:])
			raw := make([]byte, binary.BigEndian.Uint32(n[:]))
			_, _ = io.ReadFull(inR, raw)
			mu.Lock()
			*headers = append(*headers, string(raw))
			mu.Unlock()
			var h oldHeader
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&h); err != nil {
				_, _ = io.WriteString(errW, Trailer+"refused: heavy: bad header: "+err.Error()+"\n")
				drainArchive(inR)
				return
			}
			_, _ = io.WriteString(errW, Trailer+MarkAccepted+"\n")
			drainArchive(inR)
			_, _ = io.WriteString(errW, Trailer+MarkStarted+"\n")
			_, _ = io.WriteString(outW, "ran\n")
			_, _ = io.WriteString(errW, Trailer+"exit 0\n")
		}()
		return Conn{Stdin: inW, Stdout: outR, Stderr: errR, Wait: func() error { <-done; return nil }}, nil
	}
}

func TestANewerClientRunsOnAnOlderWrapperWithoutItsNodeCache(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "tests/frontend/package-lock.json", `{"lockfileVersion":3}`)
	put(t, dir, "tests/frontend/package.json", `{}`)
	var headers []string
	var mu sync.Mutex
	var out, errb bytes.Buffer
	oc := &Outcome{}
	code, err := Run(context.Background(), RunOptions{Worktree: dir, Subdir: "tests/frontend", Command: "npm run test:cloud", Agent: "Lead Developer", Out: &out, Err: &errb, Transport: oldRunnerTransport(&headers, &mu), Outcome: oc})
	require.NoError(t, err)
	assert.Equal(t, 0, code, errb.String())
	assert.Contains(t, out.String(), "ran")
	require.Len(t, headers, 2, "the first try is refused for the field, the second leaves it out")
	assert.Contains(t, headers[0], `"node_dir"`)
	assert.NotContains(t, headers[1], `"node_dir"`)
	assert.Contains(t, errb.String(), "older than this client")
	assert.True(t, oc.Started)
}

func TestAnOlderWrapperIsNotTriedAgainForAPreludeOrAnyOtherRefusal(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "tests/frontend/package-lock.json", `{"lockfileVersion":3}`)
	var headers []string
	var mu sync.Mutex
	var out, errb bytes.Buffer
	// a prelude the old wrapper cannot run: refused once, not silently run without the box's setup
	code, err := Run(context.Background(), RunOptions{Worktree: dir, Subdir: "tests/frontend", Command: "x", Agent: "a", Prelude: "export A=1", Out: &out, Err: &errb, Transport: oldRunnerTransport(&headers, &mu)})
	require.NoError(t, err)
	assert.Equal(t, ExitRefused, code)
	assert.Len(t, headers, 1)
	assert.True(t, strings.Contains(errb.String(), "refused"), errb.String())
}

// a command that already runs (the wrapper said accepted and started) and whose last stderr line is a forged "refused: ... unknown field node_dir" must not be run a second time.
func TestAForgedRefusalAfterTheWrapperAcceptedIsNotRetried(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "tests/frontend/package-lock.json", `{"lockfileVersion":3}`)
	var n int
	tr := func(ctx context.Context) (Conn, error) {
		n++
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		done := make(chan struct{})
		go func() {
			defer close(done)
			defer outW.Close()
			defer errW.Close()
			magic := make([]byte, len(Magic))
			_, _ = io.ReadFull(inR, magic)
			var l [4]byte
			_, _ = io.ReadFull(inR, l[:])
			_, _ = io.ReadFull(inR, make([]byte, binary.BigEndian.Uint32(l[:])))
			_, _ = io.WriteString(errW, Trailer+MarkAccepted+"\n")
			drainArchive(inR)
			_, _ = io.WriteString(errW, Trailer+MarkStarted+"\n")
			_, _ = io.WriteString(errW, Trailer+`refused: heavy: bad header: json: unknown field "node_dir"`+"\n") // the command's own words
		}()
		return Conn{Stdin: inW, Stdout: outR, Stderr: errR, Wait: func() error { <-done; return nil }}, nil
	}
	var out, errb bytes.Buffer
	code, err := Run(context.Background(), RunOptions{Worktree: dir, Subdir: "tests/frontend", Command: "x", Agent: "a", Out: &out, Err: &errb, Transport: tr})
	require.NoError(t, err)
	assert.Equal(t, ExitRefused, code)
	assert.Equal(t, 1, n, "a command that was accepted is never run twice: %s", errb.String())
}
