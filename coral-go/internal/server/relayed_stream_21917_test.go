package server

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"context"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #21917: with the trusted-device switch on, a signed upload over 1 MiB carries its signed hash in Coral-Device-Body-Sha256; the guard checks the signature on it first, then hashes the bytes as it spools them,
// and the handler runs only on a match. The upload route is POST /api/upload (a hub-write with a raised body limit).

const streamTarget = "/api/upload"

// sendWithHash is send with the Coral-Device-Body-Sha256 header: the hash of the signed body, or the raw values a test sets.
func (g *relayRig) sendWithHash(q relayReq, h map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(q.method, q.target, strings.NewReader(q.body))
	req.Host = "127.0.0.1:8420"
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.RemoteAddr = "127.0.0.1:50000"
	for k, v := range h {
		req.Header.Set(k, v)
	}
	if q.afterEOF != "" {
		req.Body = io.NopCloser(&wireReader{body: strings.NewReader(q.body), later: []byte(q.afterEOF)})
	}
	signed := q.body
	if q.signed != nil {
		signed = *q.signed
	}
	vals := q.hashRaw
	if len(vals) == 0 {
		vals = []string{devicekey.BodySHA256([]byte(signed))}
	}
	for _, v := range vals {
		req.Header.Add(tunnel.DeviceBodyHashHeader, v)
	}
	rec := httptest.NewRecorder()
	g.d.r.srv.Router().ServeHTTP(rec, req)
	return rec
}

func streamRig(t *testing.T) (*relayRig, string) {
	t.Helper()
	g := newRelayRig(t)
	require.NoError(t, store.NewSessionStore(g.d.r.db).SetSetting(context.Background(), routes.HubRequireTrustedDeviceSetting, "true"))
	dir := t.TempDir()
	routes.SetRelayedSpoolDir(dir)
	t.Cleanup(func() { routes.SetRelayedSpoolDir(t.TempDir()) })
	return g, dir
}

func bigBody(n int) string { return strings.Repeat("0123456789abcdef", n/16) }

func spoolLeft(t *testing.T, dir string) int {
	t.Helper()
	es, err := os.ReadDir(dir + "/relayed-spool")
	require.NoError(t, err)
	return len(es)
}

func streamReq(g *relayRig, body string) relayReq {
	return relayReq{kind: devicekey.HubWrite, method: "POST", target: streamTarget, body: body, priv: g.bound, kid: g.bndK, stream: true}
}

func TestASignedUploadOverOneMiBReachesItsHandlerOnlyWithItsSignedHash(t *testing.T) {
	g, dir := streamRig(t)
	body := bigBody(3 << 20)

	// Without the header, a body over 1 MiB stays refused, as before.
	q := streamReq(g, body)
	q.stream = false
	assert.Equal(t, "body_too_large", relayCode(g.signed(q)))

	// With it, the signature verifies and the handler runs: the answer is the upload handler's, not a device code.
	rec := g.signed(streamReq(g, body))
	assert.NotContains(t, rec.Body.String(), "body_hash")
	assert.NotEqual(t, http.StatusForbidden, rec.Code, rec.Body.String())
	assert.NotEqual(t, http.StatusRequestEntityTooLarge, rec.Code, rec.Body.String())
	assert.Zero(t, spoolLeft(t, dir), "no spool file is left")
}

func TestASignedUploadWhoseBytesAreNotTheSignedOnesIsRefusedAndNothingIsKept(t *testing.T) {
	g, dir := streamRig(t)
	body := bigBody(3 << 20)
	flipped := body[:len(body)-1] + "X"
	for name, mut := range map[string]string{"last byte flipped": flipped, "one byte short": body[:len(body)-1], "one byte long": body + "X"} {
		q := streamReq(g, mut)
		q.signed = &body // the signature names the original
		assert.Equal(t, "body_hash", relayCode(g.signed(q)), name)
		assert.Zero(t, spoolLeft(t, dir), name)
	}
}

func TestAHashHeaderThatIsNotTheSignedOneFailsTheSignatureBeforeAnyByteIsRead(t *testing.T) {
	g, _ := streamRig(t)
	body := bigBody(3 << 20)
	q := streamReq(g, body)
	q.hashRaw = []string{devicekey.BodySHA256([]byte("something else"))}
	assert.Equal(t, "bad_signature", relayCode(g.signed(q)))
}

func TestTheBodyHashHeaderIsExactlyOneValueOf64LowerCaseHex(t *testing.T) {
	g, _ := streamRig(t)
	good := devicekey.BodySHA256([]byte("x"))
	for name, vals := range map[string][]string{
		"two values": {good, good},
		"upper case": {strings.ToUpper(good)},
		"short":      {good[:63]},
		"newline":    {good[:63] + "\n"},
		"not hex":    {strings.Repeat("g", 64)},
	} {
		q := streamReq(g, bigBody(3<<20))
		q.hashRaw = vals
		assert.Equal(t, "wrong_request", relayCode(g.signed(q)), name)
	}
}

func TestTheBodyHashHeaderIsOnlyForTheGenericWriteOnARouteWithARaisedLimit(t *testing.T) {
	g, _ := streamRig(t)
	named := relayReq{kind: devicekey.BoardPost, method: "POST", target: "/api/board/team1/messages", body: `{"content":"x"}`, priv: g.bound, kid: g.bndK, stream: true}
	assert.Equal(t, "wrong_request", relayCode(g.signed(named)), "a named kind never streams")
	small := relayReq{kind: devicekey.HubWrite, method: "DELETE", target: "/api/saved/x1", priv: g.bound, kid: g.bndK, stream: true}
	assert.Equal(t, "wrong_request", relayCode(g.signed(small)), "a route with no raised limit never streams")
}

func TestAReplayedStreamedRequestSpendsNoSpool(t *testing.T) {
	g, dir := streamRig(t)
	body := bigBody(3 << 20)
	q := streamReq(g, body)
	q.nonce = "AAAAAAAAAAAAAAAAAAAAAA"
	assert.NotEqual(t, http.StatusForbidden, g.signed(q).Code)
	q2 := q
	assert.Equal(t, "nonce_repeat", relayCode(g.signed(q2)), "the nonce was spent by the first")
	assert.Zero(t, spoolLeft(t, dir))
}

// wireReader serves the body and its end once (what the guard hashes), then other bytes to anyone who reads on: what a handler would see if it read the network again after the hash was taken.
type wireReader struct {
	body  *strings.Reader
	later []byte
	ended bool
}

func (e *wireReader) Read(p []byte) (int, error) {
	if !e.ended {
		n, err := e.body.Read(p)
		if err == io.EOF {
			e.ended = true
			if n > 0 {
				return n, nil
			}
			return 0, io.EOF
		}
		return n, err
	}
	return copy(p, e.later), nil
}

// a multipart upload of one file of n bytes: the body, and the file's content
func uploadBody(t *testing.T, n int) (string, string) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", "big.png")
	require.NoError(t, err)
	content := bigBody(n)
	_, _ = fw.Write([]byte(content))
	require.NoError(t, mw.Close())
	return buf.String(), mw.FormDataContentType()
}

// The core property: the bytes the signature covers are the bytes the handler parses. The handler gets the spool's file, not the network: a wire that serves other bytes after the signed ones are read changes nothing the
// handler sees, and the stored file is exactly the signed one.
func TestTheHandlerOfASignedUploadParsesTheSpooledBytesNotTheWire(t *testing.T) {
	g, dir := streamRig(t)
	body, ctype := uploadBody(t, 3<<20)
	q := streamReq(g, body)
	q.afterEOF = "--tampered after the hash was taken--"
	q.ctype = ctype
	rec := g.signed(q)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var got map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got), rec.Body.String())
	assert.EqualValues(t, 3<<20, got["size"], "the stored file is the signed one, byte for byte in length: %v", got)
	assert.Zero(t, spoolLeft(t, dir))
}
