package routes

// The words of a Word document, for the preview (task #23285). A .docx opened in the preview is a file card (task #23280); above it the preview shows the document's paragraphs as
// plain text, read here from word/document.xml. Only that one part is read: no macro, no relationship (a link, a linked picture, an attached template) and no other part is opened
// or followed, and nothing is ever run. The XML decoder resolves no external entity and the route refuses a DOCTYPE. The zip is bounded twice: the file's size before it is opened,
// and the bytes inflated from document.xml (its declared size and the bytes actually read), so a zip bomb stops at the cap. The answer is bounded too: a number of paragraphs and of
// characters, past which it says truncated. The gates are the thumbnail's: the owner's dashboard only, never an agent, never a fetch from offloaded storage.

import (
	"archive/zip"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode"

	"github.com/go-chi/chi/v5"
)

const docxInputLimit = 32 << 20    // the .docx file
const docxDocumentLimit = 20 << 20 // word/document.xml inflated
const docxEntryLimit = 10_000      // parts in the zip
const docxTextLimit = 256 << 10    // characters in the answer
const docxParagraphLimit = 5_000   // paragraphs in the answer
const docxRatioLimit = 1_000       // inflated / compressed size of word/document.xml

var errDocxText = errors.New("text unavailable")
var docxTextSlots = make(chan struct{}, 2)

const (
	wordMainNS   = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
	wordStrictNS = "http://purl.oclc.org/ooxml/wordprocessingml/main"
	markupCompat = "http://schemas.openxmlformats.org/markup-compatibility/2006"
)

type docxText struct {
	Paragraphs []string `json:"paragraphs"`
	Truncated  bool     `json:"truncated"`
}

func (h *SessionsHandler) artifactDocxText(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, agent := agentSessionOf(r); agent {
		errForbidden(w, "document text is not available to agents")
		return
	}
	if refuseNonOwner(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	if !validArtifactID(id) {
		errBadRequest(w, "invalid artifact id")
		return
	}
	if len(r.URL.Query()) != 0 {
		errBadRequest(w, "document text parameters are not supported")
		return
	}
	f, _, info, ok := h.openArtifactForRead(w, r, id, false) // a derivative, like a thumbnail: never a fetch
	if !ok {
		return
	}
	defer f.Close()
	if info.Size() > docxInputLimit {
		errNotFound(w, "text unavailable")
		return
	}
	select {
	case docxTextSlots <- struct{}{}:
		defer func() { <-docxTextSlots }()
	default:
		w.Header().Set("Retry-After", "1")
		writeError(w, http.StatusServiceUnavailable, "text_busy", "text unavailable")
		return
	}
	out, err := extractDocxText(f, info.Size())
	if err != nil {
		errNotFound(w, "text unavailable")
		return
	}
	data, err := json.Marshal(out)
	if err != nil {
		errNotFound(w, "text unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Del("X-Coral-Build")
	_, _ = w.Write(data)
}

// extractDocxText reads the paragraphs of word/document.xml from a .docx of size bytes. It never opens another part.
func extractDocxText(ra io.ReaderAt, size int64) (out docxText, err error) {
	defer func() {
		if recover() != nil {
			out, err = docxText{}, errDocxText
		}
	}()
	if size <= 0 || size > docxInputLimit {
		return docxText{}, errDocxText
	}
	zr, err := zip.NewReader(io.NewSectionReader(ra, 0, size), size)
	if err != nil || len(zr.File) > docxEntryLimit {
		return docxText{}, errDocxText
	}
	var doc *zip.File
	for _, zf := range zr.File {
		if zf.Name == "word/document.xml" {
			if doc != nil { // two parts of one name: which one Word reads is not ours to guess
				return docxText{}, errDocxText
			}
			doc = zf
		}
	}
	if doc == nil || doc.UncompressedSize64 > docxDocumentLimit || (doc.CompressedSize64 > 0 && doc.UncompressedSize64/doc.CompressedSize64 > docxRatioLimit) {
		return docxText{}, errDocxText
	}
	rc, err := doc.Open()
	if err != nil {
		return docxText{}, errDocxText
	}
	defer rc.Close()
	return docxParagraphs(&capReader{r: rc, left: docxDocumentLimit})
}

// capReader fails, rather than ends, past its limit: a part that inflates past the cap is unavailable, not quietly cut.
type capReader struct {
	r    io.Reader
	left int64
}

func (c *capReader) Read(p []byte) (int, error) {
	if c.left <= 0 { // at the cap: one more byte means the part is bigger than allowed
		var one [1]byte
		n, err := c.r.Read(one[:])
		if n > 0 {
			return 0, errDocxText
		}
		return 0, err
	}
	if int64(len(p)) > c.left {
		p = p[:c.left]
	}
	n, err := c.r.Read(p)
	c.left -= int64(n)
	return n, err
}

func docxParagraphs(r io.Reader) (docxText, error) {
	dec := xml.NewDecoder(r)
	dec.Strict = true
	dec.Entity = nil // the five XML entities only; nothing is fetched or expanded
	out := docxText{Paragraphs: []string{}}
	var para strings.Builder
	chars, inText, skip, seenBody := 0, 0, 0, false
	word := func(n xml.Name) bool { return n.Space == wordMainNS || n.Space == wordStrictNS }
	add := func(s string) {
		if out.Truncated {
			return
		}
		for _, ch := range s {
			if chars >= docxTextLimit {
				out.Truncated = true
				return
			}
			if ch != '\t' && ch != '\n' && (unicode.IsControl(ch) || (unicode.Is(unicode.Cf, ch) && ch != 0x200d)) {
				continue // no control or invisible formatting characters reach the page
			}
			para.WriteRune(ch)
			chars++
		}
	}
	endParagraph := func() {
		if out.Truncated {
			return
		}
		p := strings.TrimRight(para.String(), " \t\n")
		para.Reset()
		if p == "" && (len(out.Paragraphs) == 0 || out.Paragraphs[len(out.Paragraphs)-1] == "") {
			return // one empty line between paragraphs at most, none at the top
		}
		if len(out.Paragraphs) >= docxParagraphLimit {
			out.Truncated = true
			return
		}
		out.Paragraphs = append(out.Paragraphs, p)
	}
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return docxText{}, errDocxText
		}
		switch t := tok.(type) {
		case xml.Directive:
			return docxText{}, errDocxText // a DOCTYPE: Word never writes one
		case xml.StartElement:
			if skip > 0 || (t.Name.Space == markupCompat && t.Name.Local == "Fallback") {
				skip++ // the fallback repeats what its choice says
				continue
			}
			if !word(t.Name) {
				continue
			}
			switch t.Name.Local {
			case "body":
				seenBody = true
			case "t":
				inText++
			case "tab":
				add("\t")
			case "br", "cr":
				add("\n")
			}
		case xml.EndElement:
			if skip > 0 {
				skip--
				continue
			}
			if !word(t.Name) {
				continue
			}
			switch t.Name.Local {
			case "t":
				if inText > 0 {
					inText--
				}
			case "p":
				endParagraph()
			}
		case xml.CharData:
			if skip == 0 && inText > 0 {
				add(string(t))
			}
		}
	}
	if !seenBody {
		return docxText{}, errDocxText
	}
	if para.Len() > 0 {
		endParagraph()
	}
	for n := len(out.Paragraphs); n > 0 && out.Paragraphs[n-1] == ""; n = len(out.Paragraphs) {
		out.Paragraphs = out.Paragraphs[:n-1]
	}
	return out, nil
}
