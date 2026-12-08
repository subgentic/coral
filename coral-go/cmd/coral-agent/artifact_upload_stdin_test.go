package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/subgentic/coral/internal/mediatype"
)

// stdinUpload is one upload the test server received.
type stdinUpload struct {
	name, mediaType string
	tags            []string
	question        string
	body            []byte
}

func stdinUploadServer(t *testing.T, status int, reply string) (*httptest.Server, func() []stdinUpload) {
	t.Helper()
	var mu sync.Mutex
	var got []stdinUpload
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, stdinUpload{r.Header.Get("X-Artifact-Name"), r.Header.Get("X-Artifact-Media-Type"), r.URL.Query()["tag"], r.URL.Query().Get("question"), b})
		mu.Unlock()
		w.WriteHeader(status)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []stdinUpload { mu.Lock(); defer mu.Unlock(); return append([]stdinUpload(nil), got...) }
}

func runUploadStdin(t *testing.T, serverURL string, stdin io.Reader, args ...string) (int, string, string) {
	t.Helper()
	return runAgentEnvStdin(t, serverURL, []string{"CORAL_SESSION_TOKEN=test-session-token"}, stdin, append([]string{"artifact", "upload"}, args...)...)
}

// Task #25026: artifact upload - reads the file from standard input, so an agent needs no temporary file (the Windows team's agent
// wrote a plan to one temp path and uploaded another, twice). --name names it and gives its media type; the bytes travel as a file's do.
func TestArtifactUploadDashReadsTheFileFromStandardInput(t *testing.T) {
	srv, got := stdinUploadServer(t, http.StatusOK, `{"uri":"coral://artifacts/abc123"}`)
	plan := "# Plan\n\n1. Read the findings.\n2. Fix them.\n"
	code, out, errOut := runUploadStdin(t, srv.URL, strings.NewReader(plan), "-", "--name", "plan.md", "--no-task")
	if code != 0 || !strings.Contains(out, "coral://artifacts/abc123") {
		t.Fatalf("exit %d\nstdout: %q\nstderr: %q", code, out, errOut)
	}
	ups := got()
	if len(ups) != 1 {
		t.Fatalf("uploads: %d, want 1", len(ups))
	}
	if string(ups[0].body) != plan {
		t.Errorf("body %q, want what was piped in", ups[0].body)
	}
	if ups[0].name != "plan.md" {
		t.Errorf("name %q, want plan.md", ups[0].name)
	}
	if want := mediatype.FromName("plan.md"); want == "" || ups[0].mediaType != want {
		t.Errorf("media type %q, want %q from the name", ups[0].mediaType, want)
	}
}

// The same --tag/--question rules: the tag and the question travel as a file's do, and the server's refusal (here of a tag with no
// question, or of a file too large) is an error with Coral's words and no link.
func TestArtifactUploadDashKeepsTheTagQuestionAndSizeRules(t *testing.T) {
	t.Run("tag and question are sent", func(t *testing.T) {
		srv, got := stdinUploadServer(t, http.StatusOK, `{"uri":"coral://artifacts/abc123"}`)
		code, _, errOut := runUploadStdin(t, srv.URL, strings.NewReader("<p>mock</p>"), "-", "--name", "mock.html", "--no-task",
			"--tag", "for review", "--question", "Approve this mock?")
		if code != 0 {
			t.Fatalf("exit %d: %s", code, errOut)
		}
		ups := got()
		if len(ups) != 1 || strings.Join(ups[0].tags, ",") != "for review" || ups[0].question != "Approve this mock?" {
			t.Fatalf("uploads %+v", ups)
		}
		if want := mediatype.FromName("mock.html"); ups[0].mediaType != want {
			t.Errorf("media type %q, want %q", ups[0].mediaType, want)
		}
	})
	t.Run("a refusal is an error with no link", func(t *testing.T) {
		srv, _ := stdinUploadServer(t, http.StatusRequestEntityTooLarge, `{"error":"the file is larger than 64 MiB"}`)
		code, out, errOut := runUploadStdin(t, srv.URL, strings.NewReader("x"), "-", "--name", "big.txt", "--no-task")
		if code == 0 || strings.Contains(out, "coral://") || !strings.Contains(errOut, "the file is larger than 64 MiB") {
			t.Fatalf("exit %d\nstdout: %q\nstderr: %q", code, out, errOut)
		}
	})
	t.Run("input past the first MiB is streamed whole", func(t *testing.T) {
		srv, got := stdinUploadServer(t, http.StatusOK, `{"uri":"coral://artifacts/abc123"}`)
		big := bytes.Repeat([]byte("0123456789abcdef"), (3<<20)/16+5)
		code, _, errOut := runUploadStdin(t, srv.URL, bytes.NewReader(big), "-", "--name", "log.txt", "--no-task")
		if code != 0 {
			t.Fatalf("exit %d: %s", code, errOut)
		}
		if ups := got(); len(ups) != 1 || !bytes.Equal(ups[0].body, big) {
			t.Fatalf("the server got %d uploads, first %d bytes, want %d", len(ups), func() int {
				if len(ups) == 0 {
					return 0
				}
				return len(ups[0].body)
			}(), len(big))
		}
	})
}

// - without --name is a usage error, and empty input is refused: neither sends anything.
func TestArtifactUploadDashNeedsANameAndSomeInput(t *testing.T) {
	srv, got := stdinUploadServer(t, http.StatusOK, `{"uri":"coral://artifacts/abc123"}`)
	code, _, errOut := runUploadStdin(t, srv.URL, strings.NewReader("text"), "-", "--no-task")
	if code != 2 || !strings.Contains(errOut, "needs --name NAME") {
		t.Errorf("no --name: exit %d, stderr %q; want the usage error 2 naming --name", code, errOut)
	}
	code, out, errOut := runUploadStdin(t, srv.URL, strings.NewReader(""), "-", "--name", "plan.md", "--no-task")
	if code == 0 || strings.Contains(out, "coral://") || !strings.Contains(errOut, "read nothing from standard input") {
		t.Errorf("empty input: exit %d\nstdout: %q\nstderr: %q", code, out, errOut)
	}
	if ups := got(); len(ups) != 0 {
		t.Errorf("nothing is sent: %d uploads", len(ups))
	}
}
