package routes

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/safefs"
)

// Task #27640: Add File accepts any file type under the same 20 MB cap, 0o600 permissions,
// and MakeRoom eviction, keeps it on disk for the agent only (no image artifact), and
// GET /api/upload/{name} never serves non-image files inline (415).
func TestUploadAcceptsGenericFilesUnderLimitsAndNeverServesInline(t *testing.T) {
	rig := uploadRig(t)
	r := chi.NewRouter()
	r.Get("/api/upload/{name}", GetUpload)

	cases := []struct {
		name string
		body []byte
	}{
		{"notes.txt", []byte("hello from add file\n")},
		{"report.pdf", []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")},
		{"page.html", []byte("<!doctype html><script>alert(1)</script>")},
		{"data.json", []byte(`{"ok":true}`)},
		{"Makefile", []byte("all:\n\t@echo ok\n")},
	}
	for _, tc := range cases {
		code, out := postImage(t, tc.name, tc.body, "s1")
		require.Equal(t, http.StatusOK, code, "%s: %v", tc.name, out)
		assert.Equal(t, true, out["ok"], tc.name)
		assert.Equal(t, "file", out["kind"], tc.name)
		assert.Equal(t, tc.name, out["filename"], tc.name)
		assert.Nil(t, out["artifact"], "%s: non-image is never stored as a shared image artifact", tc.name)
		assert.Nil(t, out["artifact_error"], "%s: non-image emits no false artifact_error", tc.name)

		savedPath, ok := out["path"].(string)
		require.True(t, ok && savedPath != "", tc.name)
		diskPath := filepath.FromSlash(savedPath)
		assert.Equal(t, filepath.Clean(filepath.Join(rig.coralDir, "uploads")), filepath.Dir(diskPath), tc.name)

		got, err := os.ReadFile(diskPath)
		require.NoError(t, err, tc.name)
		assert.Equal(t, tc.body, got, tc.name)

		if runtime.GOOS != "windows" {
			fi, err := os.Stat(diskPath)
			require.NoError(t, err, tc.name)
			assert.Equal(t, os.FileMode(0o600), fi.Mode().Perm(), "%s: uploaded file is 0o600", tc.name)
		}

		// Never served inline by GET /api/upload/{name}.
		req := httptest.NewRequest(http.MethodGet, "/api/upload/"+filepath.Base(diskPath), nil)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		assert.Equal(t, http.StatusUnsupportedMediaType, rec.Code, "%s must not be served inline", tc.name)
		assert.NotContains(t, rec.Body.String(), "alert(1)", tc.name)
	}
}

func TestUploadGenericFileSanitizesHostileFilenames(t *testing.T) {
	rig := uploadRig(t)
	uploadsRoot := filepath.Clean(filepath.Join(rig.coralDir, "uploads"))

	hostile := []string{
		"../../etc/passwd",
		`C:\Users\alice\secret.txt`,
		"..",
		".",
		".env",
		"CON.txt",
		"trailing.",
		"has?wild*chars:name.txt",
		strings.Repeat("a", 300) + ".csv",
	}
	for _, name := range hostile {
		code, out := postImage(t, name, []byte("payload"), "s1")
		require.Equal(t, http.StatusOK, code, "%q: %v", name, out)
		saved := filepath.FromSlash(out["path"].(string))
		base := filepath.Base(saved)
		assert.Equal(t, uploadsRoot, filepath.Dir(saved), "%q must stay inside uploads dir", name)
		assert.LessOrEqual(t, len(base), maxUploadNameLen, "%q must not exceed 255 bytes", name)
		assert.NoError(t, safefs.CheckName(base), "%q base %q must pass safefs.CheckName", name, base)
		assert.False(t, strings.HasPrefix(base, "."), "%q must not be hidden", name)
		assert.False(t, strings.ContainsAny(base, "/\\\x00\n\r<>:\"|?*"), "%q base %q has unsafe chars", name, base)
	}

	// Direct check for NUL/newline control characters (multipart rejects raw newlines in headers).
	cleaned := safeUploadName("has\x00nul\nline.txt", ".txt", false)
	assert.NoError(t, safefs.CheckName(cleaned))
	assert.False(t, strings.ContainsAny(cleaned, "/\\\x00\n\r"))
}

func TestUploadGenericFileEnforcesSizeLimitAndSignInLinkRefusal(t *testing.T) {
	oldDir, oldMax := uploadDir, maxFileSize
	t.Cleanup(func() { uploadDir, maxFileSize = oldDir, oldMax })
	uploadRig(t)
	maxFileSize = 64

	code, out := postImage(t, "big.bin", bytes.Repeat([]byte{'b'}, 65), "s1")
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Contains(t, out["error"], "File too large")

	code, out = postImage(t, "notes login_token="+secretToken+".txt", []byte("hi"), "s1")
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Equal(t, "sign_in_link", out["code"])
}
