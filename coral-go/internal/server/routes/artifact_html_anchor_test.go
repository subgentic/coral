package routes

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #622: comments on a place in an HTML preview and on an area of a picture. The browser names the text (a quote and which copy) or the block
// (its position, with its text), or the area; the server finds it in the file and writes the rest.

const (
	cmtHTML  = "4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e"
	cmtPhoto = "9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a"
)

const reportHTML = `<!doctype html>
<html><head><title>Not shown</title><style>p { color: red }</style>
<link rel="preconnect" href="https://example.invalid/"></head>
<body>
<h1>Weekly   report</h1>
<p>The <b>build</b> is green.
   It took 4 minutes.</p>
<script>document.write("drawn by a script")</script>
<noscript><p>only without scripts</p></noscript>
<h2 id="m">Measurements</h2>
<table>
<tr><th>Run</th><th>Time</th></tr>
<tr><td>first</td><td>4 min</td></tr>
<tr><td>second</td><td id="t2">4 min</td></tr>
</table>
<p>The build is green again.</p>
<img src="data:," alt="chart">
<iframe srcdoc="<p>inside a frame</p>"></iframe>
</body></html>
`

func (rig *cmtRig) file(id, name, mediaType string, body []byte) {
	rig.artifact(id, name, mediaType)
	require.NoError(rig.t, os.WriteFile(filepath.Join(rig.h.artifactDir(), id), body, 0o644))
}

func TestRenderedHTMLTextFollowsTheMarkingScriptsRules(t *testing.T) {
	ht, ok := renderedHTMLText([]byte(reportHTML))
	require.True(t, ok)
	assert.Equal(t, "Weekly report\nThe build is green. It took 4 minutes.\nMeasurements\nRun\nTime\nfirst\n4 min\nsecond\n4 min\nThe build is green again.", ht.Text,
		"white space collapsed, a line per block; head, style, script, noscript, link and iframe skipped")
	var locs []string
	for i, b := range ht.Blocks {
		locs = append(locs, fmt.Sprintf("%s|%s|%s", b.Locator, ht.blockText(i), b.ID))
	}
	assert.Equal(t, []string{
		`h1 "Weekly report"|Weekly report|`,
		`h1 "Weekly report" > p 1|The build is green. It took 4 minutes.|`,
		`h2 "Measurements"|Measurements|m`,
		`h2 "Measurements" > table 1 > row 1|Run` + "\n" + `Time|`,
		`h2 "Measurements" > table 1 > row 1 > cell 1|Run|`,
		`h2 "Measurements" > table 1 > row 1 > cell 2|Time|`,
		`h2 "Measurements" > table 1 > row 2|first` + "\n" + `4 min|`,
		`h2 "Measurements" > table 1 > row 2 > cell 1|first|`,
		`h2 "Measurements" > table 1 > row 2 > cell 2|4 min|`,
		`h2 "Measurements" > table 1 > row 3|second` + "\n" + `4 min|`,
		`h2 "Measurements" > table 1 > row 3 > cell 1|second|`,
		`h2 "Measurements" > table 1 > row 3 > cell 2|4 min|t2`,
		`h2 "Measurements" > p 1|The build is green again.|`,
		`h2 "Measurements" > img 1||`,
	}, locs)
	at := strings.Index(ht.Text, "It took")
	assert.Equal(t, 6, ht.lineAt(at), "the paragraph's text starts on line 6 of the source")
	assert.Equal(t, 1, ht.blockAt(at), "inside the first paragraph")
}

func TestRenderedHTMLTextLimits(t *testing.T) {
	_, ok := renderedHTMLText(bytes.Repeat([]byte("a"), htmlTextMaxBytes+1))
	assert.False(t, ok, "over 4 MB: whole-document comments only")
	_, ok = renderedHTMLText([]byte(strings.Repeat("<div>", htmlTextMaxDepth+10) + "deep"))
	assert.False(t, ok, "nested deeper than 256: whole-document comments only")
	_, ok = renderedHTMLText([]byte(strings.Repeat("<div>", 100) + "fine"))
	assert.True(t, ok)
	nested, ok := renderedHTMLText([]byte(`<table><tr><td><table><tr><td>in</td></tr></table></td><td>out</td></tr></table>`))
	require.True(t, ok)
	var last string
	for _, b := range nested.Blocks {
		last = b.Locator
	}
	assert.Equal(t, "table 1 > row 1 > cell 2", last, "a nested table's rows do not count in the outer one")
}

func TestHTMLSelectionCommentIsPlacedByTheServer(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	// the browser's prefix, suffix, element and lines are not kept: the server writes them
	code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "why green?", "anchor": map[string]any{
		"space": "html-text", "quote": "build is green", "occurrence": 1, "prefix": "forged", "suffix": "forged", "element": "forged", "start_line": 99, "end_line": 99, "block_id": "forged"}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	a := out["anchor"].(map[string]any)
	assert.Equal(t, "html-text", a["space"])
	assert.Equal(t, "build is green", a["quote"])
	assert.True(t, strings.HasSuffix(a["prefix"].(string), "4 min\nThe "), "the second copy: the one after the table")
	assert.Equal(t, " again.", a["suffix"])
	assert.Equal(t, `h2 "Measurements" > p 1`, a["element"])
	assert.Equal(t, float64(16), a["start_line"])
	assert.Nil(t, a["block_id"])
	assert.Nil(t, a["occurrence"], "where it is is the context's, not a count kept from the browser")

	code, out = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "first", "anchor": map[string]any{"space": "html-text", "quote": "build is green"}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	a = out["anchor"].(map[string]any)
	assert.Equal(t, `h1 "Weekly report" > p 1`, a["element"], "occurrence 0 is the first copy")
	assert.Equal(t, float64(6), a["start_line"])
}

func TestHTMLCommentOnTextNotInTheFileIsRefused(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	for _, q := range []string{"drawn by a script", "only without scripts", "inside a frame", "Not shown", "color: red", "green.  It"} {
		code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": q}})
		assert.Equal(t, http.StatusBadRequest, code, q)
		assert.Equal(t, "not_in_text", out["code"], q)
	}
	code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": "build is green", "occurrence": 2}})
	assert.Equal(t, http.StatusBadRequest, code, "there are two copies, not three")
	assert.Equal(t, "not_in_text", out["code"])
	code, out = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": "build", "occurrence": -1}})
	assert.Equal(t, http.StatusBadRequest, code, fmt.Sprint(out))
	code, out = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "elsewhere", "quote": "build"}})
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "bad_anchor", out["code"])
	code, out = rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": "text"}})
	assert.Equal(t, http.StatusUnsupportedMediaType, code, "a Markdown file has no rendered page")
	assert.Equal(t, "not_html", out["code"])
}

func TestHTMLElementCommentIsPlacedByPosition(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "slow?", "anchor": map[string]any{"space": "html-text", "quote": "4 min", "position": 11}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	a := out["anchor"].(map[string]any)
	assert.Equal(t, `h2 "Measurements" > table 1 > row 3 > cell 2`, a["element"])
	assert.Equal(t, "t2", a["block_id"], "the agent's id is kept to carry the comment")
	assert.Equal(t, float64(11), a["position"])
	assert.Equal(t, "4 min", a["quote"])

	code, out = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "the chart", "anchor": map[string]any{"space": "html-text", "quote": "", "position": 13}})
	require.Equal(t, http.StatusCreated, code, "a picture in the page has no text and is still a place: %v", out)
	assert.Equal(t, `h2 "Measurements" > img 1`, out["anchor"].(map[string]any)["element"])

	for _, c := range []map[string]any{
		{"space": "html-text", "quote": "first", "position": 11}, // the text of another block: the page is not the one the server reads
		{"space": "html-text", "quote": "4 min", "position": 14},
		{"space": "html-text", "quote": "4 min", "position": -1},
	} {
		code, out = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": c})
		assert.Equal(t, http.StatusBadRequest, code, fmt.Sprint(c))
		assert.Equal(t, "not_in_text", out["code"], fmt.Sprint(c))
	}
}

func TestHTMLCommentOnAFileTooLargeToReadIsRefused(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "big.html", "text/html", []byte("<p>"+strings.Repeat("a", htmlTextMaxBytes)+"</p>"))
	code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": "aaa"}})
	assert.Equal(t, http.StatusRequestEntityTooLarge, code)
	assert.Equal(t, "too_large_to_anchor", out["code"])
	code, _ = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"whole": true}})
	assert.Equal(t, http.StatusCreated, code, "the whole document still takes a comment")
}

func pngOf(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	require.NoError(t, png.Encode(&b, image.NewRGBA(image.Rect(0, 0, w, h))))
	return b.Bytes()
}

func TestAreaCommentOnAPicture(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtPhoto, "shot.png", "image/png", pngOf(t, 40, 30))
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	code, out := rig.do("POST", cp(cmtPhoto), cmtAsOwner, map[string]any{"body": "this button", "anchor": map[string]any{
		"region": map[string]any{"x": 0.25, "y": 0.5, "w": 0.5, "h": 0.25, "width": 9999, "height": 9999}, "quote": "forged", "space": "html-text"}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	a := out["anchor"].(map[string]any)
	assert.Equal(t, map[string]any{"x": 0.25, "y": 0.5, "w": 0.5, "h": 0.25, "width": float64(40), "height": float64(30)}, a["region"], "the size is read from the picture")
	assert.Equal(t, "", a["quote"])
	assert.Nil(t, a["space"])

	for _, r := range []map[string]any{
		{"x": -0.1, "y": 0, "w": 0.5, "h": 0.5},
		{"x": 0.6, "y": 0, "w": 0.5, "h": 0.5},
		{"x": 0, "y": 0, "w": 0, "h": 0.5},
		{"x": 0, "y": 0.9, "w": 0.5, "h": 0.2},
	} {
		code, out = rig.do("POST", cp(cmtPhoto), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"region": r}})
		assert.Equal(t, http.StatusBadRequest, code, fmt.Sprint(r))
		assert.Equal(t, "bad_area", out["code"], fmt.Sprint(r))
	}
	for _, id := range []string{cmtHTML, cmtDoc} {
		code, out = rig.do("POST", cp(id), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"region": map[string]any{"x": 0, "y": 0, "w": 0.5, "h": 0.5}}})
		assert.Equal(t, http.StatusUnsupportedMediaType, code, "an area is a picture's only")
		assert.Equal(t, "not_image", out["code"])
	}
	rig.file(cmtPic2, "fake.png", "image/png", []byte("not a picture"))
	code, out = rig.do("POST", cp(cmtPic2), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"region": map[string]any{"x": 0, "y": 0, "w": 0.5, "h": 0.5}}})
	assert.Equal(t, http.StatusUnsupportedMediaType, code, "a file named as a picture that is not one: %v", out)
}

func TestPlainTextAnchorKeepsNoneOfThePlacedFields(t *testing.T) {
	rig := newCmtRig(t)
	anchor := anchorOf("text")
	anchor["element"], anchor["block_id"], anchor["position"], anchor["occurrence"] = "forged", "forged", 3, 2
	code, out := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "x", "anchor": anchor})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	a := out["anchor"].(map[string]any)
	for _, k := range []string{"element", "block_id", "position", "occurrence", "space", "region"} {
		assert.Nil(t, a[k], k)
	}
	assert.Equal(t, "text", a["quote"])
}
