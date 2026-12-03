package routes

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #620 revision 2: images attached to feedback. Each test sends through the handler to the fake Hub (feedback_test.go); none reaches a real one.

type feedbackFile struct {
	name, declared string
	data           []byte
}

// postFeedbackWithImages sends the form as the dialog does with images: multipart, a "form" part and one "image" part per file, each with the
// person's file name and the browser's declared type (which the server ignores).
func postFeedbackWithImages(h *FeedbackHandler, report map[string]any, files ...feedbackFile) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	hdr := textproto.MIMEHeader{}
	hdr.Set("Content-Disposition", `form-data; name="form"`)
	hdr.Set("Content-Type", "application/json")
	part, _ := mw.CreatePart(hdr)
	_ = json.NewEncoder(part).Encode(report)
	for _, f := range files {
		hdr := textproto.MIMEHeader{}
		hdr.Set("Content-Disposition", `form-data; name="image"; filename="`+f.name+`"`)
		hdr.Set("Content-Type", f.declared)
		part, _ := mw.CreatePart(hdr)
		_, _ = part.Write(f.data)
	}
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/feedback", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.Send(rec, req)
	return rec
}

var bugReport = map[string]any{"kind": "bug", "message": "The terminal froze, screenshot attached"}

// webpExtended is a WebP with a VP8X header (flags as given), a VP8L picture and the extra chunks.
func webpExtended(flags byte, extra ...[]byte) []byte {
	chunk := func(id string, data []byte) []byte {
		c := append([]byte(id), binary.LittleEndian.AppendUint32(nil, uint32(len(data)))...)
		c = append(c, data...)
		if len(data)%2 == 1 {
			c = append(c, 0)
		}
		return c
	}
	vp8x := []byte{flags, 0, 0, 0, 7, 0, 0, 7, 0, 0} // 8 x 8
	vp8l := append([]byte{0x2f, 0, 0, 0, 0}, make([]byte, 20)...)
	binary.LittleEndian.PutUint32(vp8l[1:], uint32(7)|uint32(7)<<14)
	body := append([]byte("WEBP"), chunk("VP8X", vp8x)...)
	body = append(body, chunk("VP8L", vp8l)...)
	for _, e := range extra {
		body = append(body, e...)
	}
	return append(append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(len(body)))...), body...)
}

func webpChunk(id, data string) []byte {
	c := append([]byte(id), binary.LittleEndian.AppendUint32(nil, uint32(len(data)))...)
	c = append(c, data...)
	if len(data)%2 == 1 {
		c = append(c, 0)
	}
	return c
}

func TestFeedbackImagesAreSentAsTheContractSays(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-7"}`)
	h := feedbackHandlerFor(ts)

	rec := httptest.NewRecorder()
	h.Info(rec, httptest.NewRequest(http.MethodGet, "/api/feedback", nil))
	info := feedbackReply(t, rec)
	assert.Equal(t, "support@subgentic.ai", info["email"], "the support address the Operator gave")
	assert.Equal(t, map[string]any{"max": float64(3), "max_bytes": float64(5 << 20), "types": []any{"image/png", "image/jpeg", "image/gif", "image/webp"}}, info["images"])

	png, jpg, gif, webp := genPNG(t), genJPEG(t), genGIF(t), webpLossless(8, 8)
	rec = postFeedbackWithImages(h, bugReport, feedbackFile{"shot.png", "image/png", png}, feedbackFile{"photo.jpeg", "image/jpeg", jpg}, feedbackFile{"anim.gif", "image/gif", gif})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "fb-7", feedbackReply(t, rec)["id"])
	assert.Equal(t, []string{"report application/json", "image image-1.png image/png", "image image-2.jpg image/jpeg", "image image-3.gif image/gif"}, hub.parts,
		"a report part, then each image under a name Coral makes, never the person's own")
	assert.Equal(t, map[string]any{"kind": "bug", "message": "The terminal froze, screenshot attached", "client": "coral"}, hub.body)
	assert.Equal(t, [][]byte{png, jpg, gif}, hub.images, "a picture with no metadata goes as it came")

	rec = postFeedbackWithImages(h, bugReport, feedbackFile{"a.webp", "image/webp", webp})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, []string{"report application/json", "image image-1.webp image/webp"}, hub.parts)
	assert.Equal(t, [][]byte{webp}, hub.images)

	rec = postFeedback(h, map[string]any{"kind": "feedback", "message": "no pictures"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, []string{"report application/json"}, hub.parts, "without images the Hub gets the same shape, with the report only")
	assert.Equal(t, 3, hub.calls)
}

func TestFeedbackImagesAreJudgedByTheirBytes(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>`)
	cases := []struct {
		name string
		file feedbackFile
		why  string
	}{
		{"an SVG named .png and declared image/png", feedbackFile{"shot.png", "image/png", svg}, feedbackImageWrongType},
		{"an HTML page named .jpg", feedbackFile{"shot.jpg", "image/jpeg", []byte("<!doctype html><script>alert(1)</script>")}, feedbackImageWrongType},
		{"a PDF", feedbackFile{"shot.png", "image/png", []byte("%PDF-1.7\n1 0 obj")}, feedbackImageWrongType},
		{"a TIFF (not one of the four)", feedbackFile{"shot.tif", "image/tiff", []byte("II*\x00\x08\x00\x00\x00")}, feedbackImageWrongType},
		{"an empty file", feedbackFile{"shot.png", "image/png", nil}, feedbackImageWrongType},
		{"a polyglot: GIF magic, then a script", feedbackFile{"x.gif", "image/gif", []byte("GIF89a/*\x00\x00\x00\x00\x00*/=1;alert(document.domain);")}, feedbackImageAppended},
		{"a polyglot: PNG magic, then a page", feedbackFile{"x.png", "image/png", append([]byte("\x89PNG\r\n\x1a\n"), []byte("<html><script>alert(1)</script></html>")...)}, feedbackImageAppended},
		{"a polyglot: a real PNG with a page after IEND", feedbackFile{"x.png", "image/png", append(genPNG(t), []byte("<html><script>alert(1)</script>")...)}, feedbackImageAppended},
		{"a polyglot: a real PNG with a second IEND-ended block after it", feedbackFile{"x.png", "image/png", append(genPNG(t), append([]byte("<html>"), pngChunk("IEND", nil)...)...)}, feedbackImageAppended},
		{"a polyglot: a real GIF with a ZIP after the trailer", feedbackFile{"x.gif", "image/gif", append(genGIF(t), []byte("PK\x03\x04 a zip;")...)}, feedbackImageAppended},
		{"a polyglot: a WebP with bytes after its RIFF size", feedbackFile{"x.webp", "image/webp", append(webpLossless(8, 8), []byte("<script>")...)}, feedbackImageAppended},
		{"a WebP whose first chunk is not a picture", feedbackFile{"x.webp", "image/webp", riffWebP(webpChunk("EXIF", "GPS 37.7"))}, feedbackImageUnread},
		{"a JPEG with no end", feedbackFile{"x.jpg", "image/jpeg", genJPEG(t)[:40]}, feedbackImageUnread},
		{"a PNG larger in pixels than the limit", feedbackFile{"x.png", "image/png", append(pngHeader(20000, 20000), pngChunk("IEND", nil)...)}, feedbackImageTooBig},
		// Coral Hub's limits (#624): above 10,000 on a side, or above 20 megapixels, though auto-attach would take them.
		{"a PNG 10,001 wide", feedbackFile{"x.png", "image/png", append(pngHeader(10001, 100), pngChunk("IEND", nil)...)}, feedbackImageTooBig},
		{"a PNG 10,001 high", feedbackFile{"x.png", "image/png", append(pngHeader(100, 10001), pngChunk("IEND", nil)...)}, feedbackImageTooBig},
		{"a PNG of 20,000,001 pixels", feedbackFile{"x.png", "image/png", append(pngHeader(5000, 4001), pngChunk("IEND", nil)...)}, feedbackImageTooBig},
	}
	for _, c := range cases {
		rec := postFeedbackWithImages(h, bugReport, c.file)
		assert.Equal(t, http.StatusBadRequest, rec.Code, c.name)
		out := feedbackReply(t, rec)
		assert.Equal(t, "invalid", out["code"], c.name)
		assert.Equal(t, "images", out["field"], c.name)
		assert.Equal(t, c.why, out["error"], c.name)
	}
	assert.Zero(t, hub.calls, "nothing refused reaches the Hub")

	// A JPEG is cut at the end of its picture, not refused: phones write a second picture there. What was appended never reaches the Hub.
	withZip := append(genJPEG(t), []byte("PK\x03\x04<script>alert(1)</script>")...)
	rec := postFeedbackWithImages(h, bugReport, feedbackFile{"x.jpg", "image/jpeg", withZip})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hub.images, 1)
	assert.True(t, bytes.HasSuffix(hub.images[0], []byte{0xFF, 0xD9}), "the JPEG ends at its EOI")
	assert.NotContains(t, string(hub.images[0]), "PK\x03\x04")
	assert.NotContains(t, string(hub.images[0]), "<script>")
}

func TestFeedbackImagesAreLimitedInNumberAndSize(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	png := genPNG(t)
	four := []feedbackFile{{"1.png", "image/png", png}, {"2.png", "image/png", png}, {"3.png", "image/png", png}, {"4.png", "image/png", png}}
	rec := postFeedbackWithImages(h, bugReport, four...)
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	assert.Equal(t, map[string]any{"error": "Up to 3 images can be attached", "code": "invalid", "field": "images"}, feedbackReply(t, rec))

	big := make([]byte, feedbackMaxImageBytes+1)
	copy(big, png)
	rec = postFeedbackWithImages(h, bugReport, feedbackFile{"big.png", "image/png", big})
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	assert.Equal(t, map[string]any{"error": "Each image can be at most 5 MB", "code": "invalid", "field": "images"}, feedbackReply(t, rec))

	// A part the dialog does not send is refused before it is read; a form part over its cap is too long.
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	w, _ := mw.CreateFormField("junk")
	_, _ = w.Write(make([]byte, 1<<20))
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/feedback", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec = httptest.NewRecorder()
	h.Send(rec, req)
	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, "bad_request", feedbackReply(t, rec)["code"])
	rec = postFeedbackWithImages(h, map[string]any{"kind": "bug", "message": strings.Repeat("x", feedbackMaxBody)}, feedbackFile{"1.png", "image/png", png})
	assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code, rec.Body.String())

	// The form is still checked: a blank message with an image is refused as blank, and no form part at all is a bad request.
	rec = postFeedbackWithImages(h, map[string]any{"kind": "bug", "message": " "}, feedbackFile{"1.png", "image/png", png})
	assert.Equal(t, "message", feedbackReply(t, rec)["field"])
	var only bytes.Buffer
	mw = multipart.NewWriter(&only)
	fw, _ := mw.CreateFormFile("image", "1.png")
	_, _ = fw.Write(png)
	_ = mw.Close()
	req = httptest.NewRequest(http.MethodPost, "/api/feedback", &only)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec = httptest.NewRecorder()
	h.Send(rec, req)
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	assert.Equal(t, "bad_request", feedbackReply(t, rec)["code"])

	// Exactly three images of exactly 5 MB each are taken. The PNG is padded with an ancillary chunk, which the stripper drops.
	pad := pngChunk("zzPd", make([]byte, feedbackMaxImageBytes-len(png)-12))
	full := append(append(append([]byte{}, png[:33]...), pad...), png[33:]...)
	require.Len(t, full, feedbackMaxImageBytes)
	rec = postFeedbackWithImages(h, bugReport, feedbackFile{"1.png", "image/png", full}, feedbackFile{"2.png", "image/png", full}, feedbackFile{"3.png", "image/png", full})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, 1, hub.calls)
	assert.Equal(t, [][]byte{png, png, png}, hub.images)
}

func TestFeedbackImagesLoseTheirMetadata(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	phone := phoneJPEG(1).bytes() // camera, GPS, XMP, IPTC, a comment, a thumbnail and a second picture after the first
	for _, canary := range []string{canaryGPSArea, canaryMake, canaryXMP} {
		require.Contains(t, string(phone), canary, "the sample carries it")
	}
	webp := webpExtended(0x08|0x04|0x20, webpChunk("EXIF", "GPS 37.7749,-122.4194"), webpChunk("XMP ", "<x:xmpmeta>Jane Doe</x:xmpmeta>"))
	rec := postFeedbackWithImages(h, bugReport,
		feedbackFile{"IMG_0042.jpg", "image/jpeg", phone},
		feedbackFile{"shot.png", "image/png", withPNGText(genPNG(t))},
		feedbackFile{"a.webp", "image/webp", webp})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hub.images, 3)
	got := string(bytes.Join(hub.images, nil))
	for _, canary := range []string{canaryMake, canaryModel, canarySoftware, canaryDate, canaryGPSArea, canaryLens, canarySerial, canaryThumb,
		canaryXMP, canaryIPTC, canaryCOM, canaryMPF, canaryTrailer, "Jane Doe", "GPS 37.7749", "Exif", "EXIF", "XMP "} {
		assert.NotContains(t, got, canary, "the Hub never gets it")
	}
	w := hub.images[2]
	assert.Equal(t, uint32(len(w)-8), binary.LittleEndian.Uint32(w[4:8]), "the WebP's RIFF size matches what is left")
	assert.Equal(t, "VP8X", string(w[12:16]))
	assert.Equal(t, byte(0x00), w[20], "the VP8X flags no longer claim ICC, EXIF or XMP")
	wd, ht, ok := webpSize(w)
	assert.True(t, ok && wd == 8 && ht == 8, "still an 8 x 8 picture")
}

func TestFeedbackImageLogsHoldNoNamesOrBytes(t *testing.T) {
	_, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	png := genPNG(t)
	rec := postFeedbackWithImages(h, bugReport, feedbackFile{"jane-doe-passport-scan.png", "image/png", png}, feedbackFile{"home-address.png", "image/png", png})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	out := logs.String()
	assert.Contains(t, out, "images=2")
	assert.Contains(t, out, "image_bytes="+itoa(int64(2*len(png))))
	for _, never := range []string{"jane-doe", "passport", "home-address", ".png", "IHDR", "screenshot attached"} {
		assert.NotContains(t, out, never)
	}
}

// riffWebP wraps chunks in a RIFF WEBP header with the right size.
func riffWebP(chunks ...[]byte) []byte {
	body := []byte("WEBP")
	for _, c := range chunks {
		body = append(body, c...)
	}
	return append(append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(len(body)))...), body...)
}

// An animation frame keeps its picture and nothing else: an EXIF or unknown subchunk nested in an ANMF is dropped, and a frame with no
// picture in it is refused (#620 security review).
func TestFeedbackImageAnimationFramesKeepOnlyTheirPicture(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	vp8l := append([]byte{0x2f, 0, 0, 0, 0}, make([]byte, 20)...)
	binary.LittleEndian.PutUint32(vp8l[1:], uint32(7)|uint32(7)<<14)
	frameHeader := []byte{0, 0, 0, 0, 0, 0, 7, 0, 0, 7, 0, 0, 100, 0, 0, 0} // at 0,0, 8 x 8, 100 ms
	frame := func(subchunks ...[]byte) []byte {
		p := append([]byte{}, frameHeader...)
		for _, c := range subchunks {
			p = append(p, c...)
		}
		return webpChunk("ANMF", string(p))
	}
	nested := frame(webpChunk("VP8L", string(vp8l)), webpChunk("EXIF", "GPS 51.5007,-0.1246 Jane Doe"), webpChunk("JUNK", "a marker in the frame"))
	animated := webpExtended(0x02|0x10, webpChunk("ANIM", "\x00\x00\x00\x00\x00\x00"), nested)
	rec := postFeedbackWithImages(h, bugReport, feedbackFile{"a.webp", "image/webp", animated})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hub.images, 1)
	w := hub.images[0]
	for _, never := range []string{"GPS 51.5007", "Jane Doe", "a marker in the frame", "EXIF", "JUNK"} {
		assert.NotContains(t, string(w), never, "the Hub never gets it")
	}
	assert.Equal(t, uint32(len(w)-8), binary.LittleEndian.Uint32(w[4:8]), "the RIFF size matches what is left")
	at := bytes.Index(w, []byte("ANMF"))
	require.Greater(t, at, 0)
	kept := frame(webpChunk("VP8L", string(vp8l)))
	assert.Equal(t, kept, w[at:at+len(kept)], "the frame keeps its header and its picture, with its size rewritten")
	assert.Equal(t, byte(0x02|0x10), w[20], "the animation and alpha flags are kept")

	empty := webpExtended(0x02, frame(webpChunk("EXIF", "only metadata")))
	rec = postFeedbackWithImages(h, bugReport, feedbackFile{"b.webp", "image/webp", empty})
	assert.Equal(t, http.StatusBadRequest, rec.Code, "a frame with no picture is refused: %s", rec.Body.String())
}

// Colour profiles are dropped from every format: one can name the device and carry free text (#620 security review).
func TestFeedbackImagesLoseTheirColourProfile(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	const marker = "desc Jane Doe's work laptop"
	icc := "ICC_PROFILE\x00\x01\x01" + marker
	app2 := append([]byte{0xFF, 0xE2, byte((len(icc) + 2) >> 8), byte(len(icc) + 2)}, icc...)
	jpg := genJPEG(t)
	jpg = append(append(append([]byte{}, jpg[:2]...), app2...), jpg[2:]...)
	png := genPNG(t)
	const afterIHDR = 8 + 12 + 13
	png = append(append(append([]byte{}, png[:afterIHDR]...), pngChunk("iCCP", []byte("Display\x00\x00"+marker))...), png[afterIHDR:]...)
	webp := webpExtended(0x20, webpChunk("ICCP", marker))
	for _, img := range [][]byte{jpg, png, webp} {
		require.Contains(t, string(img), marker, "the sample carries it")
	}
	rec := postFeedbackWithImages(h, bugReport, feedbackFile{"a.jpg", "image/jpeg", jpg}, feedbackFile{"b.png", "image/png", png}, feedbackFile{"c.webp", "image/webp", webp})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hub.images, 3)
	for i, img := range hub.images {
		for _, never := range []string{marker, "ICC_PROFILE", "iCCP", "ICCP"} {
			assert.NotContains(t, string(img), never, "image %d", i+1)
		}
	}
	assert.Equal(t, genJPEG(t), hub.images[0], "the JPEG is its picture again")
	assert.Equal(t, genPNG(t), hub.images[1], "the PNG is its picture again")
	assert.Equal(t, byte(0x00), hub.images[2][20], "the VP8X ICC flag is cleared")
}

// A Hub answers 400 to an image it cannot take: too large for it, or one it cannot read (#628: some progressive JPEGs, WebP and 16-bit PNG
// well under 20 MP), or images switched off there. The dialog is told the image may be too large or unreadable, so it can offer to send
// without them; nothing is resent by itself, and the same report without its image is taken.
func TestFeedbackImagesRefusedByTheHubOfferToSendWithout(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"0123456789abcdef"}`)
	hub.imageReply = `{"error":"image could not be processed"}`
	h := feedbackHandlerFor(ts)
	rec := postFeedbackWithImages(h, map[string]any{"kind": "bug", "message": "look"}, feedbackFile{"shot.png", "image/png", genPNG(t)})
	assert.Equal(t, http.StatusBadGateway, rec.Code)
	out := feedbackReply(t, rec)
	assert.Equal(t, "hub_image_refused", out["code"])
	assert.Contains(t, out["error"], "too large or unreadable")
	assert.Contains(t, out["error"], "image could not be processed", "the Hub's own words go with it")
	assert.NotContains(t, out["error"], "switched off")
	assert.Equal(t, 1, hub.calls, "not retried without the images: the person decides")
	assert.Equal(t, []string{"report application/json", "image image-1.png image/png"}, hub.parts)
	assert.Empty(t, hub.cte)
	assert.Empty(t, hub.header.Get("Origin"))

	rec = postFeedback(h, map[string]any{"kind": "bug", "message": "look"}) // Send without images
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, 2, hub.calls)
	assert.Equal(t, []string{"report application/json"}, hub.parts)
}

// An image exactly at Coral Hub's limits (#624), 10,000 on a side and 20 megapixels in all, is sent.
func TestFeedbackImageAtTheHubsPixelLimitsIsSent(t *testing.T) {
	for _, wh := range [][2]int{{10000, 2000}, {2000, 10000}, {5000, 4000}} {
		hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
		rec := postFeedbackWithImages(feedbackHandlerFor(ts), bugReport, feedbackFile{"x.png", "image/png", append(pngHeader(wh[0], wh[1]), pngChunk("IEND", nil)...)})
		require.Equal(t, http.StatusOK, rec.Code, "%dx%d: %s", wh[0], wh[1], rec.Body.String())
		assert.Len(t, hub.images, 1, "%dx%d", wh[0], wh[1])
	}
}
