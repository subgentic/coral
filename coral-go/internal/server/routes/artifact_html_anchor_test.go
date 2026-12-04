package routes

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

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
	assert.Equal(t, 7, ht.lineAt(at), "the line those words are on in the source, inside a text that starts on line 6")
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

// versionsAs makes cmtDoc (v1) and cmtPic2 (v2) a series of two files of this name and type.
func (rig *cmtRig) versionsAs(name, mediaType string, v1, v2 []byte) {
	rig.t.Helper()
	rig.file(cmtDoc, name, mediaType, v1)
	rig.file(cmtPic2, name, mediaType, v2)
	rig.twoVersions(string(v1), string(v2))
}

func htmlComment(rig *cmtRig, anchor map[string]any) int64 {
	rig.t.Helper()
	code, out := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "on the page", "anchor": anchor, "board": "team-a"})
	require.Equal(rig.t, http.StatusCreated, code, fmt.Sprint(out))
	return int64(out["id"].(float64))
}

func TestHTMLCommentsAreCarriedByRenderedText(t *testing.T) {
	rig := newCmtRig(t)
	v1 := `<h2 id="m">Measurements</h2><table><tr><td>first</td><td id="t1">4 min</td></tr><tr><td>second</td><td>5 min</td></tr></table><p>The build is green.</p><img alt="x" src="data:,">`
	// v2: markup only around the words (bold), the cell's text changed, the second row gone (its cell had no id)
	v2 := `<p>A new intro.</p><h2 id="m">Measurements</h2><table><tr><td>first</td><td id="t1">3 min</td></tr></table><p>The <b>build</b> is <em>green</em>.</p><img alt="y" src="data:,">`
	rig.versionsAs("report.html", "text/html", []byte(v1), []byte(v2))
	green := htmlComment(rig, map[string]any{"space": "html-text", "quote": "build is green"})
	cell := htmlComment(rig, map[string]any{"space": "html-text", "quote": "4 min", "position": 3})
	gone := htmlComment(rig, map[string]any{"space": "html-text", "quote": "5 min"})
	pic := htmlComment(rig, map[string]any{"space": "html-text", "quote": "", "position": 8})
	byID := map[int64]map[string]any{}
	for _, c := range rig.carriedOn() {
		byID[int64(c["id"].(float64))] = c
	}
	require.Len(t, byID, 4)

	assert.Equal(t, "found", byID[green]["carried"], "words wrapped in <b> and <em> read the same, so the comment is carried")
	assert.Equal(t, `h2 "Measurements" > p 1`, byID[green]["carried_anchor"].(map[string]any)["element"])

	assert.Equal(t, "text_changed", byID[cell]["carried"], "its text is gone, its block (the agent's id) is still there")
	ca := byID[cell]["carried_anchor"].(map[string]any)
	assert.Equal(t, "3 min", ca["quote"], "placed on the block as it reads now")
	assert.Equal(t, "t1", ca["block_id"])

	assert.Equal(t, "gone", byID[gone]["carried"], "the text is gone, and so is its block (no id, no block with its locator): no guess")
	assert.Nil(t, byID[gone]["carried_anchor"])

	assert.Equal(t, "found", byID[pic]["carried"], "a picture in the page has no text: found by its block")
}

func TestAnAreaIsCarriedOnlyToAPictureOfTheSameSize(t *testing.T) {
	rig := newCmtRig(t)
	rig.versionsAs("shot.png", "image/png", pngOf(t, 40, 30), pngOf(t, 40, 30))
	same := int64(0)
	code, out := rig.do("POST", cp(cmtDoc), cmtAsOwner, map[string]any{"body": "here", "board": "team-a", "anchor": map[string]any{"region": map[string]any{"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	same = int64(out["id"].(float64))
	c := rig.carriedOn()
	require.Len(t, c, 1)
	assert.Equal(t, float64(same), c[0]["id"])
	assert.Equal(t, "found", c[0]["carried"])
	assert.Equal(t, float64(0.1), c[0]["carried_anchor"].(map[string]any)["region"].(map[string]any)["x"])

	require.NoError(t, os.WriteFile(filepath.Join(rig.h.artifactDir(), cmtPic2), pngOf(t, 80, 30), 0o644))
	c = rig.carriedOn()
	require.Len(t, c, 1)
	assert.Equal(t, "gone", c[0]["carried"], "another size: shown unplaced")
	assert.Nil(t, c[0]["carried_anchor"])
}

func TestAnAgentsListRedactsACarriedAnchorsNewText(t *testing.T) {
	views := []commentView{{Body: "b", CarriedAnchor: &commentAnchor{Quote: "config: api_key=hunterhunterhunter1 here", Element: "p 1"}}}
	require.True(t, redactCommentViews(views))
	assert.NotContains(t, views[0].CarriedAnchor.Quote, "hunterhunterhunter1", "a carried anchor can hold the new version's text: it is checked like the rest")
}

// Security, #622 step 1 fixes, INFO 4: a carried anchor's context is redacted over the wide window before it is cut, as a new one's is: a
// token the 64-byte cut would split is not left half in the suffix.
func TestACarriedAnchorsContextIsRedactedBeforeItIsCut(t *testing.T) {
	const tok = "ghp_aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5"
	filler := strings.Repeat("x", htmlContextBytes-12)
	v2, ok := renderedHTMLText([]byte("<p>the marked words " + filler + " " + tok + " end</p><p>other</p>"))
	require.True(t, ok)
	cut := contextAfter(v2.Text, strings.Index(v2.Text, "marked words")+len("marked words"), htmlContextBytes)
	require.Contains(t, cut, "ghp_aB3", "the cut alone splits the token")
	for _, a := range []commentAnchor{
		{Space: anchorSpaceHTMLText, Quote: "marked words"},                         // found by its text
		{Space: anchorSpaceHTMLText, Quote: "words no longer here", Element: "p 1"}, // text_changed: placed on its block
	} {
		state, na := reanchorHTML(v2, a)
		require.NotNil(t, na, state)
		assert.NotContains(t, na.Suffix, "ghp_aB3", "%s: redacted before the cut", state)
		assert.NotContains(t, na.Quote+na.Prefix+na.Suffix, "\x00")
	}
}

func TestRenderedHTMLTextBoundsItsBlocks(t *testing.T) {
	_, ok := renderedHTMLText([]byte(strings.Repeat("<p>x</p>", htmlTextMaxBlocks+1)))
	assert.False(t, ok, "more blocks than the cap: whole-document comments only")
	_, ok = renderedHTMLText([]byte(strings.Repeat("<p>x</p>", 1000)))
	assert.True(t, ok)
	// Security's file: a long heading name, then empty paragraphs, each with the heading in its locator
	src := "<h1>" + strings.Repeat("\U000E0001", 40) + "</h1>" + strings.Repeat("</p>", (htmlTextMaxBytes-200)/4)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	_, ok = renderedHTMLText([]byte(src))
	runtime.ReadMemStats(&after)
	assert.False(t, ok, "a million blocks: refused")
	assert.Less(t, after.TotalAlloc-before.TotalAlloc, uint64(128<<20), "refused before it holds them all")
}

// Security, #622 step 1 point 1: a review draft is placed as a comment is (it is sent as one).
func TestReviewDraftAnchorsArePlacedAsCommentsAre(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	rig.file(cmtPhoto, "shot.png", "image/png", pngOf(t, 40, 30))
	dp := func(id string) string { return "/api/artifacts/" + id + "/review-drafts" }
	code, out := rig.do("POST", dp(cmtHTML), cmtAsOwner, map[string]any{"board": "team-a", "body": "x", "anchor": map[string]any{
		"space": "html-text", "quote": "not in the file", "prefix": "forged", "element": "forged\x1b[31m", "block_id": "forged", "start_line": 7}})
	assert.Equal(t, http.StatusBadRequest, code, fmt.Sprint(out))
	assert.Equal(t, "not_in_text", out["code"])
	code, out = rig.do("POST", dp(cmtHTML), cmtAsOwner, map[string]any{"board": "team-a", "body": "x", "anchor": map[string]any{"region": map[string]any{"x": -5, "y": 0, "w": 100, "h": 1}}})
	assert.Equal(t, http.StatusUnsupportedMediaType, code, "an area is a picture's only: %v", out)
	code, out = rig.do("POST", dp(cmtPhoto), cmtAsOwner, map[string]any{"board": "team-a", "body": "x", "anchor": map[string]any{"region": map[string]any{"x": -5, "y": 0, "w": 100, "h": 1}}})
	assert.Equal(t, http.StatusBadRequest, code, fmt.Sprint(out))
	assert.Equal(t, "bad_area", out["code"])

	code, out = rig.do("POST", dp(cmtHTML), cmtAsOwner, map[string]any{"board": "team-a", "body": "x", "anchor": map[string]any{"space": "html-text", "quote": "build is green", "prefix": "forged", "element": "forged"}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	raw := fmt.Sprint(out)
	assert.NotContains(t, raw, "forged", "the draft keeps the server's context and locator, not the browser's")
	assert.Contains(t, raw, `h1 "Weekly report" > p 1`)
	code, out = rig.do("POST", dp(cmtPhoto), cmtAsOwner, map[string]any{"board": "team-a", "body": "x", "anchor": map[string]any{"region": map[string]any{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}}})
	require.Equal(t, http.StatusCreated, code, "a picture's area can be drafted: %v", out)
}

// Security, #622 step 1 point 5: a refused anchor still counts as a write, so files are not read without limit.
func TestRefusedAnchorsCountAsWrites(t *testing.T) {
	rig := newCmtRig(t)
	rig.file(cmtHTML, "report.html", "text/html", []byte(reportHTML))
	last := 0
	for i := 0; i <= maxCommentWrites; i++ {
		last, _ = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": "nowhere"}})
	}
	assert.Equal(t, http.StatusTooManyRequests, last, "the write after the minute's limit is refused before the file is read")
}

// Security, #622 step 1 points 2-4: hostile files cost one pass, not a tree that re-creates every open formatting element, nor a rescan.
func TestRenderedHTMLTextCostIsBounded(t *testing.T) {
	cases := map[string]string{}
	var b strings.Builder
	b.WriteString("<p>")
	for i := 0; i < 200; i++ {
		fmt.Fprintf(&b, "<b a=%d>", i)
	}
	b.WriteString("</p>")
	for b.Len() < 320<<10 {
		b.WriteString("<p>x</p>")
	}
	cases["200 open formatting elements, then many paragraphs"] = b.String()
	cases["125 nested headings around a large text"] = strings.Repeat("<h1><div>", 125) + strings.Repeat("word ", 700_000)
	var c strings.Builder
	c.WriteString("<script>" + strings.Repeat("s", 1<<20) + "</script>")
	for c.Len() < 2<<20 {
		c.WriteString("<p>a</x>b</p>")
	}
	cases["text the tokenizer splits, after a large script"] = c.String()
	for name, src := range cases {
		var before, after runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&before)
		start := time.Now()
		_, _ = renderedHTMLText([]byte(src))
		took := time.Since(start)
		runtime.ReadMemStats(&after)
		allocated := after.TotalAlloc - before.TotalAlloc
		assert.Less(t, allocated, uint64(64*len(src)+(64<<20)), "%s: %d bytes allocated for a %d byte file", name, allocated, len(src))
		assert.Less(t, took, 3*time.Second, name)
	}
}

// #622 (Security's review of step 3a, NIT): a block longer than a quote may be is commented on by its first 2 KB, cut on a character as the browser cuts it; its whole text, or a cut
// that is not the block's start, is still refused.
func TestAnElementCommentOnALongBlockQuotesItsStart(t *testing.T) {
	rig := newCmtRig(t)
	long := strings.Repeat("é long paragraph text ", 200) // over 2 KB, with two-byte characters so the cut falls on a character
	rig.file(cmtHTML, "long.html", "text/html", []byte("<h1>Title</h1><p>"+long+"</p>"))
	block := strings.TrimSpace(long)
	cut := cutQuote(block)
	require.Less(t, len(cut), len(block))
	require.True(t, utf8.ValidString(cut))
	code, out := rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "long", "anchor": map[string]any{"space": "html-text", "quote": cut, "position": 1}})
	require.Equal(t, http.StatusCreated, code, fmt.Sprint(out))
	assert.Equal(t, cut, out["anchor"].(map[string]any)["quote"])
	for _, q := range []string{block, cut[1:], cut[:len(cut)-3]} {
		code, _ = rig.do("POST", cp(cmtHTML), cmtAsOwner, map[string]any{"body": "x", "anchor": map[string]any{"space": "html-text", "quote": q, "position": 1}})
		assert.Equal(t, http.StatusBadRequest, code)
	}
}
