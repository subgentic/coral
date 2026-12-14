package routes

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26424: a PDF opened from an agent's Files or Browse tab showed its source ("%PDF-1.4 ... obj ... stream") in the preview. The raw preview now serves a real PDF inline, as the
// artifact route does (untrusted_content.go), so the browser draws its pages; and the text read says a binary file is binary instead of sending its bytes as text.

const tinyPDF = "%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [] /Count 0>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n"

func TestRawPreviewServesAPDFInlineWithNoScript(t *testing.T) {
	rec := httptest.NewRecorder()
	writeRawFilePreview(rec, "docs/SensiML Invoice 0002.pdf", []byte(tinyPDF))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	h := rec.Header()
	assert.Equal(t, "application/pdf", h.Get("Content-Type"))
	assert.Equal(t, "nosniff", h.Get("X-Content-Type-Options"))
	assert.Equal(t, "no-store", h.Get("Cache-Control"), "the file can change under the agent")
	assert.True(t, strings.HasPrefix(h.Get("Content-Disposition"), "inline"), "drawn in the frame, not saved: %q", h.Get("Content-Disposition"))
	assert.Contains(t, h.Get("Content-Disposition"), "SensiML_Invoice_0002.pdf", "its own name, sanitised as every inline file is")
	csp := h.Get("Content-Security-Policy")
	assert.Equal(t, previewPDFCSP, csp)
	assert.Contains(t, csp, "default-src 'none'", "nothing loads from the PDF's document: no script, no connections")
	assert.Contains(t, csp, "frame-ancestors 'self'", "only Coral's own page may frame it")
	assert.NotContains(t, csp, "script-src")
	assert.Equal(t, tinyPDF, rec.Body.String())
}

func TestRawPreviewRefusesAFileNamedPDFThatIsNotOne(t *testing.T) {
	for _, body := range []string{"<html><script>alert(1)</script></html>", "%!PS-Adobe-3.0", ""} {
		rec := httptest.NewRecorder()
		writeRawFilePreview(rec, "trap.pdf", []byte(body))
		assert.Equal(t, http.StatusBadRequest, rec.Code, "%q is not served as a PDF", body)
		assert.NotEqual(t, "application/pdf", rec.Header().Get("Content-Type"))
		assert.NotContains(t, rec.Body.String(), "<script>")
	}
}

func TestFileTextSaysBinaryInsteadOfSendingTheBytes(t *testing.T) {
	bin := fileContentJSON("a.bin", []byte("PK\x03\x04\x00\x00binary"), "/w")
	assert.Equal(t, true, bin["binary"])
	assert.Equal(t, "", bin["content"], "no raw bytes as text")
	assert.Equal(t, "a.bin is a binary file, so it cannot be previewed here. Download it to open it.", bin["error"], "every reader shows the error, so none draws the bytes")
	pdf := fileContentJSON("a.pdf", []byte("%PDF-1.4\n%\xe2\xe3\xcf\xd3\nstream\x00\x01x"), "/w")
	assert.Equal(t, true, pdf["binary"])
	text := fileContentJSON("a.go", []byte("package main\n"), "/w")
	assert.Equal(t, "package main\n", text["content"])
	_, has := text["binary"]
	_, hasErr := text["error"]
	assert.False(t, has || hasErr, "a text file reads as before")
	assert.Equal(t, "a.go", text["filepath"])
	assert.Equal(t, "/w", text["working_directory"])
}
