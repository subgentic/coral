package routes

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28585 (Security's stage 2c): a write that arrives cut short, because the Hub revoked the person mid-stream or the connection dropped, changes nothing: both routes read the whole body before they write.

// A PUT of a file whose JSON body stops half-way is refused and the file on disk is as it was; no new file appears.
func TestATruncatedFileSaveChangesNothing(t *testing.T) {
	e := newBoundsEnv(t)
	keep := filepath.Join(e.repo, "keep.txt")
	require.NoError(t, os.WriteFile(keep, []byte("original"), 0o644))
	fc := "/api/sessions/live/claude-fb/file-content"
	q := func(fp string) url.Values { return url.Values{"filepath": {fp}, "session_id": {"fb-1"}} }

	for _, body := range []string{`{"content":"half of a fi`, `{"content":`, `{"content":"x"`, ``} {
		code, _ := e.doAs("PUT", fc, q("keep.txt"), body, kindTunnel)
		assert.Equal(t, http.StatusBadRequest, code, "body %q", body)
		b, err := os.ReadFile(keep)
		require.NoError(t, err)
		assert.Equal(t, "original", string(b), "the existing file is untouched by %q", body)
		code, _ = e.doAs("PUT", fc, q("new-from-truncated.txt"), body, kindTunnel)
		assert.Equal(t, http.StatusBadRequest, code)
		_, err = os.Stat(filepath.Join(e.repo, "new-from-truncated.txt"))
		assert.True(t, os.IsNotExist(err), "no file is made from %q", body)
	}
	// the whole body does write it, so the refusals above are about the cut, not the route
	code, _ := e.doAs("PUT", fc, q("keep.txt"), `{"content":"whole"}`, kindTunnel)
	assert.Equal(t, http.StatusOK, code)
	b, _ := os.ReadFile(keep)
	assert.Equal(t, "whole", string(b))
}

// An upload whose multipart body stops before its closing boundary is refused and nothing is stored.
func TestATruncatedUploadStoresNothing(t *testing.T) {
	rig := uploadRig(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", "report.txt")
	require.NoError(t, err)
	_, err = fw.Write(bytes.Repeat([]byte("data "), 2000))
	require.NoError(t, err)
	require.NoError(t, mw.WriteField("session_id", "s1"))
	require.NoError(t, mw.Close())
	full := buf.Bytes()

	for _, cut := range []int{len(full) - 10, len(full) / 2, 100} {
		req := httptest.NewRequest(http.MethodPost, "/api/upload", bytes.NewReader(full[:cut]))
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set(tunnel.ViaHeader, "1")
		rec := httptest.NewRecorder()
		UploadFile(rec, req)
		assert.Equal(t, http.StatusBadRequest, rec.Code, "cut at %d of %d", cut, len(full))
	}
	dir, _ := uploadDirs()
	entries, _ := os.ReadDir(dir)
	assert.Empty(t, entries, "no upload file was written")
	_ = rig
}
