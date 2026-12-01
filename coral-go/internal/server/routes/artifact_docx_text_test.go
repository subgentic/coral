package routes

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #23285: the words of a .docx for the preview. The documents here are invented.

const docxW = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`

func docxBody(inner string) string {
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ` + docxW + `><w:body>` + inner + `</w:body></w:document>`
}

// docxFixture is a zip with the parts a Word file has; extra parts are added as given.
func docxFixture(t *testing.T, document string, extra map[string]string) []byte {
	t.Helper()
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	parts := map[string]string{
		"[Content_Types].xml":          `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
		"word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="http://example.invalid/track" TargetMode="External"/></Relationships>`,
	}
	if document != "" {
		parts["word/document.xml"] = document
	}
	for k, v := range extra {
		parts[k] = v
	}
	for _, name := range []string{"[Content_Types].xml", "word/_rels/document.xml.rels", "word/document.xml", "word/vbaProject.bin"} {
		if v, ok := parts[name]; ok {
			w, err := zw.Create(name)
			require.NoError(t, err)
			_, err = w.Write([]byte(v))
			require.NoError(t, err)
		}
	}
	require.NoError(t, zw.Close())
	return b.Bytes()
}

func extract(t *testing.T, raw []byte) (docxText, error) {
	t.Helper()
	return extractDocxText(bytes.NewReader(raw), int64(len(raw)))
}

func TestDocxTextParagraphs(t *testing.T) {
	doc := docxBody(`<w:p><w:r><w:t>Quarterly plan</w:t></w:r></w:p>` +
		`<w:p><w:r><w:t xml:space="preserve">Ship the </w:t></w:r><w:hyperlink r:id="rId9" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:r><w:t>reef view</w:t></w:r></w:hyperlink><w:r><w:t> by Friday</w:t></w:r></w:p>` +
		`<w:p></w:p><w:p></w:p><w:p></w:p>` +
		`<w:p><w:r><w:t>Owner</w:t><w:tab/><w:t>Sam &amp; Lee</w:t><w:br/><w:t>second line</w:t></w:r></w:p>` +
		`<w:p><w:r><w:delText>removed words</w:delText><w:instrText>HYPERLINK "http://example.invalid"</w:instrText><w:t>kept</w:t></w:r></w:p>` +
		`<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:t>box text</w:t></mc:Choice><mc:Fallback><w:t>box text again</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>` +
		"<w:p><w:r><w:t>left\u202eright\u200bjoined</w:t></w:r></w:p>")
	out, err := extract(t, docxFixture(t, doc, map[string]string{"word/vbaProject.bin": "macro bytes that are never opened"}))
	require.NoError(t, err)
	require.False(t, out.Truncated)
	require.Equal(t, []string{"Quarterly plan", "Ship the reef view by Friday", "", "Owner\tSam & Lee\nsecond line", "kept", "box text", "leftrightjoined"}, out.Paragraphs,
		"text runs only: no deleted text, no field code, no link target, no fallback copy, no invisible or bidi control characters, one blank line at most")
}

func TestDocxTextRefusals(t *testing.T) {
	plain := docxBody(`<w:p><w:r><w:t>hello</w:t></w:r></w:p>`)
	cases := map[string][]byte{
		"not a zip":         []byte("Plain notes for the plan."),
		"no document part":  docxFixture(t, "", nil),
		"no Word body":      docxFixture(t, `<?xml version="1.0"?><note>hello</note>`, nil),
		"broken XML":        docxFixture(t, docxBody(`<w:p><w:t>open`), nil),
		"a DOCTYPE":         docxFixture(t, `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document `+docxW+`><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>`, nil),
		"an unknown entity": docxFixture(t, docxBody(`<w:p><w:r><w:t>&x;</w:t></w:r></w:p>`), nil),
	}
	// two parts named word/document.xml: which one Word reads is not ours to guess
	var dup bytes.Buffer
	zw := zip.NewWriter(&dup)
	for i := 0; i < 2; i++ {
		w, err := zw.Create("word/document.xml")
		require.NoError(t, err)
		_, _ = w.Write([]byte(plain))
	}
	require.NoError(t, zw.Close())
	cases["a duplicate part"] = dup.Bytes()
	for name, raw := range cases {
		_, err := extract(t, raw)
		require.Error(t, err, name)
	}
	_, err := extract(t, docxFixture(t, plain, nil))
	require.NoError(t, err, "the control passes")
}

// A zip bomb stops at the cap: a part that says it is big, one that compresses too well, and one that lies about its size and inflates past the cap.
func TestDocxTextZipBombLimits(t *testing.T) {
	huge := docxBody(`<w:p><w:r><w:t>` + strings.Repeat("a", docxDocumentLimit+10) + `</w:t></w:r></w:p>`)
	_, err := extract(t, docxFixture(t, huge, nil))
	require.Error(t, err, "declared size over the cap")

	raw := func(doc string, claimed func(compressed int) uint64) []byte { // a part written by hand, so its header says what the test wants
		var deflated bytes.Buffer
		fw, err := flate.NewWriter(&deflated, flate.BestCompression)
		require.NoError(t, err)
		_, _ = fw.Write([]byte(doc))
		require.NoError(t, fw.Close())
		var b bytes.Buffer
		zw := zip.NewWriter(&b)
		w, err := zw.CreateRaw(&zip.FileHeader{Name: "word/document.xml", Method: zip.Deflate, CompressedSize64: uint64(deflated.Len()), UncompressedSize64: claimed(deflated.Len())})
		require.NoError(t, err)
		_, err = w.Write(deflated.Bytes())
		require.NoError(t, err)
		require.NoError(t, zw.Close())
		return b.Bytes()
	}
	_, err = extract(t, raw(docxBody(`<w:p/>`), func(c int) uint64 { return uint64(c) * (docxRatioLimit + 1) }))
	require.Error(t, err, "a compression ratio over the cap")
	_, err = extract(t, raw(huge, func(c int) uint64 { return uint64(c) * 2 }))
	require.Error(t, err, "a part that lies about its size stops at the inflate cap")

	_, err = extractDocxText(bytes.NewReader(nil), docxInputLimit+1)
	require.Error(t, err, "a file over the input cap is not opened")
}

func TestDocxTextAnswerIsBounded(t *testing.T) {
	out, err := extract(t, docxFixture(t, docxBody(strings.Repeat(`<w:p><w:r><w:t>line</w:t></w:r></w:p>`, docxParagraphLimit+50)), nil))
	require.NoError(t, err)
	require.True(t, out.Truncated)
	require.Len(t, out.Paragraphs, docxParagraphLimit)

	out, err = extract(t, docxFixture(t, docxBody(`<w:p><w:r><w:t>`+strings.Repeat("b", docxTextLimit+100)+`</w:t></w:r></w:p>`), nil))
	require.NoError(t, err)
	require.True(t, out.Truncated)
	require.Len(t, out.Paragraphs, 0, "a paragraph cut at the cap is not shown half")
}

func TestDocxTextRoute(t *testing.T) {
	rig := uploadRig(t)
	const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	code, up := rig.upload("s1", "Quarterly plan.docx", docxType, bytes.NewReader(docxFixture(t, docxBody(`<w:p><w:r><w:t>Quarterly plan</w:t></w:r></w:p><w:p><w:r><w:t>Ship it</w:t></w:r></w:p>`), nil)))
	require.Equal(t, http.StatusCreated, code)
	id := strings.TrimPrefix(up["uri"].(string), "coral://artifacts/")
	code, up = rig.upload("s1", "notes.txt", "text/plain", strings.NewReader("Plain notes for the plan."))
	require.Equal(t, http.StatusCreated, code)
	textID := strings.TrimPrefix(up["uri"].(string), "coral://artifacts/")

	req, err := http.NewRequest("GET", rig.srv.URL+"/api/artifacts/"+id+"/docx-text", nil)
	require.NoError(t, err)
	req.Header.Set(testDashboardHeader, "1")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	require.Equal(t, 200, resp.StatusCode, string(body))
	require.Equal(t, "application/json; charset=utf-8", resp.Header.Get("Content-Type"))
	require.Equal(t, "private, no-store", resp.Header.Get("Cache-Control"))
	require.Equal(t, "nosniff", resp.Header.Get("X-Content-Type-Options"))
	require.Equal(t, "default-src 'none'", resp.Header.Get("Content-Security-Policy"))
	var out docxText
	require.NoError(t, json.Unmarshal(body, &out))
	require.Equal(t, docxText{Paragraphs: []string{"Quarterly plan", "Ship it"}}, out)

	dash := map[string]string{testDashboardHeader: "1"}
	code, _ = hubGet(t, rig.srv.URL+"/api/artifacts/"+textID+"/docx-text", dash)
	require.Equal(t, 404, code, "a file that is not a Word document has no text here")
	code, _ = hubGet(t, rig.srv.URL+"/api/artifacts/"+strings.Repeat("f", 64)+"/docx-text", dash)
	require.Equal(t, 404, code)
	code, _ = hubGet(t, rig.srv.URL+"/api/artifacts/"+id+"/docx-text?url=http://example.invalid", dash)
	require.Equal(t, 400, code, "no parameters")
	code, _ = hubGet(t, rig.srv.URL+"/api/artifacts/"+id+"/docx-text", map[string]string{testAgentHeader: "s1"})
	require.Equal(t, 403, code, "never an agent")
	for _, caller := range hubCallers() {
		withLabel(t, caller.label, nil)
		code, body := hubGet(t, rig.srv.URL+"/api/artifacts/"+id+"/docx-text", caller.header)
		if caller.allow { // the owner; the Hub itself never forwards this route (cloud_routes.golden: never)
			require.Equal(t, 200, code, caller.name+body)
		} else {
			require.Equal(t, 403, code, caller.name+body)
		}
	}

	docxTextSlots <- struct{}{}
	docxTextSlots <- struct{}{}
	defer func() { <-docxTextSlots; <-docxTextSlots }()
	code, _ = hubGet(t, rig.srv.URL+"/api/artifacts/"+id+"/docx-text", dash)
	require.Equal(t, 503, code, "busy fails fast")
}
